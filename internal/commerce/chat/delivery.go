package chat

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events/outbox"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Files is the private storage of the photos.
type Files interface {
	store.Objects
	Get(ctx context.Context, key string, limit int64) ([]byte, error)
	SensitiveURL(ctx context.Context, key string) (string, error)
}

// Status values of a message that a store sends. Telegram never says that a
// person got or read it, so there is no such status.
const (
	statusReceived  = "received"
	statusPending   = "pending"
	statusSending   = "sending"
	statusRetry     = "retry"
	statusSent      = "sent"
	statusFailed    = "failed"
	statusUncertain = "uncertain"
)

const (
	codeUncertain    = "DELIVERY_UNCERTAIN"
	codeDisconnected = "BOT_DISCONNECTED"
	codeRevoked      = "BOT_TOKEN_REVOKED"
	codeStorage      = "MEDIA_UNAVAILABLE"
	codeImage        = "INVALID_IMAGE"
)

const (
	maxAttempts = 8
	// A claim lasts 90 seconds. The work and its result must fit in it.
	workTime    = 60 * time.Second
	settleTime  = 10 * time.Second
	senders     = 4
	downloaders = 2
)

// backoff waits from 5 seconds to 10 minutes. Telegram can ask for more.
func backoff(attempt int) time.Duration {
	return min(5*time.Second<<min(max(attempt-1, 0), 10), 10*time.Minute)
}

type outcome struct {
	status, code string
	telegram     int64
	wait         time.Duration
	blocked      bool
}

// result decides what happens after one try. A call without an answer may
// have worked, and Telegram offers no way to ask. So only a person can send
// such a message again.
func result(err error, attempt int) outcome {
	if err == nil {
		return outcome{status: statusSent}
	}
	out := outcome{status: statusFailed, code: failure(err)}
	var e *integrations.BotError
	if !errors.As(err, &e) {
		out.status, out.code = statusUncertain, codeUncertain
		return out
	}
	switch {
	case e.Kind == integrations.BotBlocked:
		out.blocked = true
	case e.Kind == integrations.BotUnavailable && !e.Unsent:
		out.status, out.code = statusUncertain, codeUncertain
	case e.Kind == integrations.BotLimited || e.Kind == integrations.BotUnavailable:
		if attempt < maxAttempts {
			out.status, out.wait = statusRetry, max(backoff(attempt), e.RetryAfter)
		}
	}
	return out
}

// Loops returns the background work of the chats. Each runs until ctx ends.
// History expiry requires an enabled feature and explicit retention. Private
// unlinked photos can expire independently of chat history.
func (s *Service) Loops() []func(context.Context) {
	if !s.Enabled() && !s.Photos() {
		return nil
	}
	var out []func(context.Context)
	if s.Photos() || s.Enabled() && s.Keep > 0 {
		out = append(out, func(ctx context.Context) { repeat(ctx, "chat cleanup", time.Minute, s.Clean) })
	}
	if !s.Enabled() {
		return out
	}
	// Reuse a sender's connection budget for materializing committed notices.
	out = append(out, func(ctx context.Context) {
		repeat(ctx, "chat delivery", time.Second, func(ctx context.Context) (bool, error) {
			queued, err := s.QueueNextNotice(ctx)
			if err != nil && ctx.Err() == nil {
				log.Print("buyer notice queue failed")
			}
			sent, err := s.SendNext(ctx)
			return queued || sent, err
		})
	})
	for i := 1; i < senders; i++ {
		out = append(out, func(ctx context.Context) { repeat(ctx, "chat delivery", time.Second, s.SendNext) })
	}
	if s.Photos() {
		for range downloaders {
			out = append(out, func(ctx context.Context) { repeat(ctx, "chat download", time.Second, s.FetchNext) })
		}
	}
	return out
}

func repeat(ctx context.Context, name string, pause time.Duration, step func(context.Context) (bool, error)) {
	timer := time.NewTimer(pause)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		for ctx.Err() == nil {
			more, err := step(ctx)
			if err != nil && ctx.Err() == nil {
				// The error can hold an address with a signature, so do not log it.
				log.Print(name + " failed")
			}
			if err != nil || !more {
				break
			}
		}
		timer.Reset(pause)
	}
}

// SendNext sends the next due message. It returns false without one.
func (s *Service) SendNext(ctx context.Context) (bool, error) {
	var org, shop, id string
	var lease time.Time
	var stale bool
	err := s.Bots.DB.QueryRow(ctx, "SELECT org::text,shop::text,message::text,lease,stale FROM tezroq.claim_chat_message()").Scan(&org, &shop, &id, &lease, &stale)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	// A stop of the API must not cut a request that Telegram may already have.
	ctx = context.WithoutCancel(ctx)
	out := outcome{status: statusUncertain, code: codeUncertain}
	if !stale {
		work, cancel := context.WithTimeout(ctx, workTime)
		out, err = s.send(work, org, shop, id)
		cancel()
		if err != nil {
			return false, err
		}
	}
	ctx, cancel := context.WithTimeout(ctx, settleTime)
	defer cancel()
	return true, s.settle(ctx, org, shop, id, lease, out)
}

// send tries one message. An error means that the database failed before any
// call to Telegram.
func (s *Service) send(ctx context.Context, org, shop, id string) (outcome, error) {
	var telegram, body, photo string
	var number, reply int64
	var attempt int
	var linked, blocked bool
	err := s.scoped(ctx, org, shop, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT m.telegram_id,m.bot_id,m.body,m.attempts,coalesce(r.telegram_message_id,0),coalesce(p.id::text,''),
 c.bot_id IS NOT NULL,c.blocked_at IS NOT NULL FROM tezroq.chat_messages m
 LEFT JOIN tezroq.chat_messages r ON (r.organization_id,r.store_id,r.id,r.bot_id)=(m.organization_id,m.store_id,m.reply_to_id,m.bot_id)
 LEFT JOIN tezroq.chat_photos p ON (p.organization_id,p.store_id,p.message_id)=(m.organization_id,m.store_id,m.id)
 LEFT JOIN tezroq.buyer_chats c ON (c.organization_id,c.store_id,c.bot_id,c.telegram_id)=(m.organization_id,m.store_id,m.bot_id,m.telegram_id)
 WHERE m.organization_id=$1 AND m.store_id=$2 AND m.id=$3`, org, shop, id).Scan(&telegram, &number, &body, &attempt, &reply, &photo, &linked, &blocked)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return outcome{status: statusFailed}, nil // Deleted. Nothing remains to settle.
	}
	if err != nil {
		return outcome{}, err
	}
	switch {
	case !linked:
		return outcome{status: statusFailed, code: codeDisconnected}, nil
	case blocked:
		return outcome{status: statusFailed, code: "BOT_BLOCKED"}, nil
	}
	account, err := strconv.ParseInt(telegram, 10, 64)
	if err != nil {
		return outcome{status: statusFailed, code: "BOT_REJECTED"}, nil
	}
	var data []byte
	if photo != "" {
		if s.Files != nil {
			data, err = s.Files.Get(ctx, key(org, shop, photo), integrations.MaxFile)
		}
		if err != nil || data == nil {
			if attempt < maxAttempts {
				return outcome{status: statusRetry, code: codeStorage, wait: backoff(attempt)}, nil
			}
			return outcome{status: statusFailed, code: codeStorage}, nil
		}
	}
	var message int64
	var callErr error
	called := false
	err = s.withBotToken(ctx, org, shop, number, func(token string) error {
		called = true
		if photo == "" {
			message, callErr = s.client(token).SendText(ctx, account, body, reply)
		} else {
			message, callErr = s.client(token).SendPhoto(ctx, account, data, body, reply)
		}
		return callErr
	})
	if err != nil {
		if called {
			// A database failure after the call cannot prove delivery failed.
			return outcome{status: statusUncertain, code: codeUncertain}, nil
		}
		if errors.Is(err, bot.ErrNotFound) {
			return outcome{status: statusFailed, code: codeDisconnected}, nil
		}
		return outcome{status: statusFailed, code: codeRevoked}, nil
	}
	err = callErr
	out := result(err, attempt)
	out.telegram = message
	return out, nil
}

// settle records the result while the claim is still ours.
func (s *Service) settle(ctx context.Context, org, shop, id string, lease time.Time, out outcome) error {
	return s.scoped(ctx, org, shop, func(tx pgx.Tx) error {
		// The same lock order as a new message: first the conversation.
		tag, err := tx.Exec(ctx, `UPDATE tezroq.chat_conversations SET updated_at=clock_timestamp() WHERE organization_id=$1 AND store_id=$2
 AND id=(SELECT conversation_id FROM tezroq.chat_messages WHERE organization_id=$1 AND store_id=$2 AND id=$3)`, org, shop, id)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		tag, err = tx.Exec(ctx, `UPDATE tezroq.chat_messages SET status=$5,error_code=$6,telegram_message_id=nullif($7::bigint,0),lease_until=NULL,
 sent_at=CASE WHEN $5='sent' THEN clock_timestamp() END,next_attempt_at=CASE WHEN $5='retry' THEN clock_timestamp()+$8::float8*interval '1 second' END
 WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND status='sending' AND lease_until=$4`,
			org, shop, id, lease, out.status, out.code, out.telegram, out.wait.Seconds())
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		if out.blocked {
			if _, err = tx.Exec(ctx, `UPDATE tezroq.buyer_chats b SET blocked_at=coalesce(b.blocked_at,now()) FROM tezroq.chat_messages m
 WHERE m.organization_id=$1 AND m.store_id=$2 AND m.id=$3 AND (b.organization_id,b.store_id,b.bot_id,b.telegram_id)=(m.organization_id,m.store_id,m.bot_id,m.telegram_id)`, org, shop, id); err != nil {
				return err
			}
		}
		return outbox.Publish(ctx, tx, org, shop, eventStatus, "")
	})
}

// key is separate from the product media and the payment receipts.
func key(org, shop, photo string) string { return org + "/" + shop + "/chat/" + photo }

func (s *Service) put(ctx context.Context, name string, image store.Image) error {
	// The preview key always ends in .png, as in the media flow.
	return errors.Join(s.Files.Put(ctx, name, image.Mime, image.Data),
		s.Files.Put(ctx, name+".png", http.DetectContentType(image.Preview), image.Preview))
}

func (s *Service) remove(ctx context.Context, name string) error {
	return errors.Join(s.Files.Delete(ctx, name), s.Files.Delete(ctx, name+".png"))
}

// FetchNext downloads the next photo of a buyer into the private storage.
func (s *Service) FetchNext(ctx context.Context) (bool, error) {
	var org, shop, id string
	var lease time.Time
	err := s.Bots.DB.QueryRow(ctx, "SELECT org::text,shop::text,photo::text,lease FROM tezroq.claim_chat_photo()").Scan(&org, &shop, &id, &lease)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	ctx = context.WithoutCancel(ctx)
	work, cancel := context.WithTimeout(ctx, workTime)
	image, code, retry, err := s.fetch(work, org, shop, id)
	cancel()
	if err != nil {
		return false, err
	}
	ctx, cancel = context.WithTimeout(ctx, settleTime)
	defer cancel()
	kept := false
	err = s.scoped(ctx, org, shop, func(tx pgx.Tx) error {
		kept = false
		status := "ready"
		if code != "" {
			status = statusFailed
		}
		if retry > 0 {
			status = statusPending
		}
		tag, err := tx.Exec(ctx, `UPDATE tezroq.chat_photos SET status=$5,error_code=$6,lease_until=NULL,next_attempt_at=clock_timestamp()+$7::float8*interval '1 second',
 mime=nullif($8,''),width=nullif($9::int,0),height=nullif($10::int,0)
 WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND lease_until=$4 AND message_id IS NOT NULL`,
			org, shop, id, lease, status, code, retry.Seconds(), image.Mime, image.Width, image.Height)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		kept = true
		if status == statusPending {
			return nil
		}
		return outbox.Publish(ctx, tx, org, shop, eventMessage, "")
	})
	if err == nil && !kept && code == "" {
		// The message was deleted during the download.
		err = s.remove(ctx, key(org, shop, id))
	}
	return true, err
}

// fetch returns a code for a failure, and a time when a later try can help.
func (s *Service) fetch(ctx context.Context, org, shop, id string) (image store.Image, code string, retry time.Duration, err error) {
	var file string
	var number int64
	var attempt int
	err = s.scoped(ctx, org, shop, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT p.file_id,m.bot_id,p.attempts FROM tezroq.chat_photos p
 JOIN tezroq.chat_messages m ON (m.organization_id,m.store_id,m.id)=(p.organization_id,p.store_id,p.message_id)
 WHERE p.organization_id=$1 AND p.store_id=$2 AND p.id=$3`, org, shop, id).Scan(&file, &number, &attempt)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return image, codeDisconnected, 0, nil
	}
	if err != nil {
		return image, "", 0, err
	}
	again := func(code string, wait time.Duration) (store.Image, string, time.Duration, error) {
		if attempt >= maxAttempts {
			wait = 0
		}
		return store.Image{}, code, wait, nil
	}
	var data []byte
	var callErr error
	err = s.withBotToken(ctx, org, shop, number, func(token string) error {
		data, callErr = s.client(token).File(ctx, file)
		return callErr
	})
	if errors.Is(err, bot.ErrNotFound) {
		return image, codeDisconnected, 0, nil
	}
	if err != nil {
		return image, codeRevoked, 0, nil
	}
	err = callErr
	if err != nil {
		var e *integrations.BotError
		if errors.As(err, &e) && (e.Kind == integrations.BotLimited || e.Kind == integrations.BotUnavailable) {
			return again(failure(err), max(backoff(attempt), e.RetryAfter))
		}
		return image, failure(err), 0, nil
	}
	// The content decides the type. Telegram and the buyer do not.
	image, err = store.ParseImage(data, http.DetectContentType(data))
	if err != nil {
		return store.Image{}, codeImage, 0, nil
	}
	if s.put(ctx, key(org, shop, id), image) != nil {
		return again(codeStorage, backoff(attempt))
	}
	return image, "", 0, nil
}

// Clean deletes expired messages and one photo that lost its message.
func (s *Service) Clean(ctx context.Context) (bool, error) {
	expire := s.Enabled() && s.Keep > 0
	if !expire && !s.Photos() {
		return false, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var expired int
	if expire {
		if err := s.Bots.DB.QueryRow(ctx, "SELECT tezroq.expire_chats($1)", s.Keep).Scan(&expired); err != nil {
			return false, err
		}
	}
	if s.Files == nil {
		return expired > 0, nil
	}
	more := expired > 0
	err := pgx.BeginFunc(ctx, s.Bots.DB, func(tx pgx.Tx) error {
		var name string
		err := tx.QueryRow(ctx, "SELECT k FROM tezroq.take_expired_chat_photo() k WHERE k IS NOT NULL").Scan(&name)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		more = true
		return s.remove(ctx, name)
	})
	return more, err
}
