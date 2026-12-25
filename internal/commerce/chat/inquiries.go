package chat

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events/outbox"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// InquiryLine is the buyer's selection, not a price or a reservation.
type InquiryLine struct {
	Variant  string `json:"variant_id"`
	Quantity string `json:"quantity"`
}
type inquiryItem struct {
	InquiryLine
	Name    string   `json:"name"`
	Options []string `json:"options"`
}
type inquiryInput struct {
	Text          string        `json:"text"`
	Lines         []InquiryLine `json:"lines"`
	RequestedDate string        `json:"requested_date,omitempty"`
}

func canonicalLines(lines []InquiryLine) ([]InquiryLine, error) {
	if len(lines) > 50 {
		return nil, invalid("lines")
	}
	out := append([]InquiryLine{}, lines...)
	seen := map[string]bool{}
	for i := range out {
		l := &out[i]
		l.Variant = strings.ToLower(l.Variant)
		var id pgtype.UUID
		n, err := strconv.Atoi(l.Quantity)
		if id.Scan(l.Variant) != nil || !id.Valid || err != nil || n < 1 || n > 99 || seen[l.Variant] {
			return nil, invalid("lines")
		}
		l.Variant = id.String()
		if seen[l.Variant] {
			return nil, invalid("lines")
		}
		seen[l.Variant] = true
		l.Quantity = strconv.Itoa(n)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Variant < out[j].Variant })
	return out, nil
}
func (h handler) inquiry(w http.ResponseWriter, r *http.Request) {
	if h.stores.Origin == "" || r.Header.Get("Origin") != h.stores.Origin {
		store.Fail(w, &api.Error{Status: 403, Code: "INVALID_ORIGIN"})
		return
	}
	if !h.Enabled() {
		store.Fail(w, errDisabled)
		return
	}
	var in inquiryInput
	if !decode(w, r, &in) {
		store.Fail(w, errJSON)
		return
	}
	in.Text = clean(in.Text)
	if in.RequestedDate != "" {
		parsed, e := time.Parse("2006-01-02", in.RequestedDate)
		if e != nil || parsed.Format("2006-01-02") != in.RequestedDate {
			store.Fail(w, invalid("requested_date"))
			return
		}
	}
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	lines, err := canonicalLines(in.Lines)
	if err != nil || key == "" || len(key) > 128 || units(in.Text) > 2000 || (in.Text == "" && len(lines) == 0) {
		store.Fail(w, invalid("inquiry"))
		return
	}
	in.Lines = lines
	raw, _ := json.Marshal(in)
	digest := sha256.Sum256(raw)
	var msg, conversation string
	err = h.buyer(r, func(tx pgx.Tx, shop store.Shop, telegram string, id int64, name string) error {
		if shop.Suspended {
			return errClosed
		}
		if id == 0 {
			return errDisabled
		}
		sales, err := store.HoldSales(r.Context(), tx, shop.OrganizationID, shop.StoreID)
		if err != nil {
			return err
		}
		org, st, ctx := shop.OrganizationID, shop.StoreID, r.Context()
		// Serialize the buyer's messages with Telegram ingress. A replay returns prior evidence even after closure.
		if _, err = tx.Exec(ctx, `INSERT INTO tezroq.chat_conversations(organization_id,store_id,telegram_id) VALUES($1,$2,$3) ON CONFLICT (organization_id,store_id,telegram_id) DO NOTHING`, org, st, telegram); err != nil {
			return err
		}
		var seq int64
		if err = tx.QueryRow(ctx, `SELECT id::text,last_seq+1 FROM tezroq.chat_conversations WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3 FOR UPDATE`, org, st, telegram).Scan(&conversation, &seq); err != nil {
			return err
		}
		var hash []byte
		err = tx.QueryRow(ctx, `SELECT id::text,inquiry_hash FROM tezroq.chat_messages WHERE organization_id=$1 AND store_id=$2 AND conversation_id=$3 AND inquiry_key=$4`, org, st, conversation, key).Scan(&msg, &hash)
		if err == nil {
			if !bytes.Equal(hash, digest[:]) {
				return &api.Error{Status: 409, Code: "IDEMPOTENCY_KEY_REUSED"}
			}
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if in.RequestedDate != "" && in.RequestedDate < time.Now().In(time.FixedZone("Tashkent", 5*60*60)).Format("2006-01-02") {
			return invalid("requested_date")
		}
		questions, err := policy.LoadQuestions(ctx, tx, org, st, sales, h.Enabled(), h.shared() != 0)
		if err != nil {
			return err
		}
		switch questions.Status {
		case policy.QuestionsClosed:
			return errClosed
		case policy.QuestionsDown:
			return errDisabled
		}
		items := make([]inquiryItem, 0, len(lines))
		for _, l := range lines {
			item := inquiryItem{InquiryLine: l}
			err = tx.QueryRow(ctx, `SELECT p.name,v.combination FROM tezroq.variants v JOIN tezroq.products p ON (p.organization_id,p.store_id,p.id)=(v.organization_id,v.store_id,v.product_id) WHERE v.organization_id=$1 AND v.store_id=$2 AND v.id=$3 AND p.status='published'`, org, st, l.Variant).Scan(&item.Name, &item.Options)
			if errors.Is(err, pgx.ErrNoRows) {
				return invalid("lines")
			}
			if err != nil {
				return err
			}
			items = append(items, item)
		}
		snapshot, err := json.Marshal(items)
		if err != nil {
			return err
		}
		text := in.Text
		if text == "" {
			text = strings.Join([]string{"Mahsulotlar haqida savol", "Вопрос о товарах"}, "\n")
		}
		if err = tx.QueryRow(ctx, `INSERT INTO tezroq.chat_messages(organization_id,store_id,conversation_id,seq,direction,bot_id,telegram_id,body,status,inquiry_key,inquiry_hash,inquiry_cart,inquiry_requested_date) VALUES($1,$2,$3,$4,'in',$5,$6,$7,'received',$8,$9,$10,nullif($11,'')::date) RETURNING id::text`, org, st, conversation, seq, id, telegram, text, key, digest[:], snapshot, in.RequestedDate).Scan(&msg); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `UPDATE tezroq.chat_conversations SET status='open',bot_id=$4,last_seq=$5,telegram_name=coalesce(nullif($6,''),telegram_name),unread=unread+1,last_message_at=clock_timestamp(),updated_at=clock_timestamp() WHERE organization_id=$1 AND store_id=$2 AND id=$3`, org, st, conversation, id, seq, cut(strings.Join(strings.Fields(clean(name)), " "), 130)); err != nil {
			return err
		}
		return outbox.Publish(ctx, tx, org, st, eventMessage, "")
	})
	reply(w, 200, map[string]string{"id": msg, "conversation_id": conversation}, err)
}

// LinkInquiry associates the explicit question with this buyer's newly placed
// order only if the original basket matches. No chat state or order is changed.
func LinkInquiry(ctx context.Context, tx pgx.Tx, org, shop, telegram, id, order string, lines []InquiryLine) error {
	if id == "" {
		return nil
	}
	wanted, err := canonicalLines(lines)
	if err != nil {
		return err
	}
	var saved []byte
	var prior *string
	err = tx.QueryRow(ctx, `SELECT inquiry_cart,order_id::text FROM tezroq.chat_messages WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3 AND id::text=$4 AND inquiry_key IS NOT NULL FOR UPDATE`, org, shop, telegram, id).Scan(&saved, &prior)
	if errors.Is(err, pgx.ErrNoRows) {
		return &api.Error{Status: 404, Code: "NOT_FOUND"}
	}
	if err != nil {
		return err
	}
	if prior != nil {
		if *prior == order {
			return nil
		}
		return &api.Error{Status: 409, Code: "INQUIRY_ALREADY_ORDERED"}
	}
	var items []inquiryItem
	if err = json.Unmarshal(saved, &items); err != nil {
		return err
	}
	if len(items) != len(wanted) {
		return invalid("inquiry_id")
	}
	for i, item := range items {
		if item.InquiryLine != wanted[i] {
			return invalid("inquiry_id")
		}
	}
	_, err = tx.Exec(ctx, `UPDATE tezroq.chat_messages SET order_id=$5 WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3 AND id::text=$4`, org, shop, telegram, id, order)
	if err != nil {
		return err
	}
	return outbox.Publish(ctx, tx, org, shop, eventUpdated, "")
}

// LinkQuoteInquiry relates a negotiated order to the original inquiry. Unlike
// a direct checkout the buyer can agree to changed quantities in the offer.
// An erased chat does not erase the previously stored quote agreement.
func LinkQuoteInquiry(ctx context.Context, tx pgx.Tx, org, shop, telegram, id, order string) error {
	var prior *string
	err := tx.QueryRow(ctx, `SELECT order_id::text FROM tezroq.chat_messages WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3 AND id::text=$4 AND inquiry_key IS NOT NULL FOR UPDATE`, org, shop, telegram, id).Scan(&prior)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if prior != nil {
		if *prior == order {
			return nil
		}
		return &api.Error{Status: 409, Code: "INQUIRY_ALREADY_ORDERED"}
	}
	_, err = tx.Exec(ctx, `UPDATE tezroq.chat_messages SET order_id=$5 WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3 AND id::text=$4`, org, shop, telegram, id, order)
	if err != nil {
		return err
	}
	return outbox.Publish(ctx, tx, org, shop, eventUpdated, "")
}
