package store

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"mime"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

type Objects interface {
	Put(context.Context, string, string, []byte) error
	URL(context.Context, string) (string, error)
	Delete(context.Context, string) error
}

// SignedURL returns an address that the browser can load, or an empty text.
func SignedURL(ctx context.Context, media Objects, org, shop, id, suffix string) string {
	if media == nil || id == "" {
		return ""
	}
	url, err := media.URL(ctx, org+"/"+shop+"/"+id+suffix)
	if err != nil {
		return ""
	}
	return url
}

// Preview returns the address of the small picture of an upload, or an empty text.
func (h Handler) Preview(ctx context.Context, org, shop, id string) string {
	return SignedURL(ctx, h.Media, org, shop, id, ".png")
}

const maxUpload = 10 << 20
const maxTemporaryUploads = 100

// previewSide is the longest side of a preview, in pixels.
const previewSide = 480

var invalidImage = &api.Error{Status: 422, Code: "INVALID_IMAGE", Field: "image"}
var unavailable = &api.Error{Status: 503, Code: "MEDIA_UNAVAILABLE"}

func preview(data []byte, content string) ([]byte, image.Config, error) {
	typ, _, err := mime.ParseMediaType(content)
	cfg, format, e := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || e != nil || typ != "image/"+format || (format != "webp" && format != "jpeg" && format != "png") || len(data) > maxUpload || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 8192 || cfg.Height > 8192 || cfg.Width*cfg.Height > 16000000 {
		return nil, cfg, invalidImage
	}
	src, f, e := image.Decode(bytes.NewReader(data))
	if e != nil || f != format || src.Bounds().Size() != image.Pt(cfg.Width, cfg.Height) {
		return nil, cfg, invalidImage
	}
	scale := max(previewSide, cfg.Width, cfg.Height)
	dst := image.NewRGBA(image.Rect(0, 0, max(1, cfg.Width*previewSide/scale), max(1, cfg.Height*previewSide/scale)))
	draw.ApproxBiLinear.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Src, nil)
	var buf bytes.Buffer
	// A photo is much smaller as JPEG, but JPEG has no transparency.
	if dst.Opaque() {
		e = jpeg.Encode(&buf, dst, &jpeg.Options{Quality: 82})
	} else {
		e = png.Encode(&buf, dst)
	}
	return buf.Bytes(), cfg, e
}

func (h Handler) registerMedia(r chi.Router) {
	const base = "/api/v1/stores/{store_id}/media/"
	r.Post(base+"uploads", h.media)
	r.Post(base+"{id}/complete", h.media)
	r.Get(base+"{id}", h.media)
}

func (h Handler) media(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	upload := r.Method == "POST" && id == ""
	status := 200
	if upload {
		status = 201
	}
	w.Header().Set("Cache-Control", "no-store")
	if !upload && r.Method == "POST" {
		h.complete(w, r, id)
		return
	}
	h.sellerStatus(w, r, r.Method == "POST", status, upload, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		if s.StoreID != chi.URLParam(r, "store_id") {
			return nil, errNotFound
		}
		if _, err := active(ctx, tx, user, s, access.MediaWrite); err != nil {
			return nil, err
		}
		if h.Media == nil {
			return nil, unavailable
		}
		if err := tenant.Actor(ctx, tx, user); err != nil {
			return nil, err
		}
		if upload {
			// A new login must not bypass the pending-upload quota. Scope is
			// already checked and RLS restricts this count to this owner.
			if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))", "media/"+s.OrganizationID+"/"+s.StoreID+"/"+user); err != nil {
				return nil, err
			}
			var pending int
			if err := tx.QueryRow(ctx, "SELECT count(*) FROM tezroq.media WHERE organization_id=$1 AND store_id=$2 AND owner_id=$3 AND expires_at>clock_timestamp()", s.OrganizationID, s.StoreID, user).Scan(&pending); err != nil {
				return nil, err
			}
			if pending >= maxTemporaryUploads {
				return nil, &api.Error{Status: 429, Code: "UPLOAD_LIMIT"}
			}
			cookie, _ := r.Cookie("__Host-session")
			ok, err := login.ReserveMedia(ctx, tx, cookie.Value)
			if err != nil {
				return nil, err
			}
			if !ok {
				return nil, &api.Error{Status: 429, Code: "SESSION_QUOTA"}
			}
			err = tx.QueryRow(ctx, "INSERT INTO tezroq.media(organization_id,store_id,owner_id) VALUES ($1,$2,$3) RETURNING id::text", s.OrganizationID, s.StoreID, user).Scan(&id)
			return map[string]string{"id": id}, err
		}
		if !uuidPattern.MatchString(id) {
			return nil, errNotFound
		}
		var ready bool
		err := tx.QueryRow(ctx, "SELECT mime IS NOT NULL FROM tezroq.media WHERE id=$1 AND (expires_at IS NULL OR expires_at>clock_timestamp()) FOR UPDATE", id).Scan(&ready)
		if err == pgx.ErrNoRows {
			return nil, errNotFound
		}
		if err != nil {
			return nil, err
		}
		key := s.OrganizationID + "/" + s.StoreID + "/" + id
		if !ready {
			return nil, errNotFound
		}
		original, err := h.Media.URL(ctx, key)
		if err != nil {
			return nil, unavailable
		}
		small, err := h.Media.URL(ctx, key+".png")
		if err != nil {
			return nil, unavailable
		}
		return map[string]string{"id": id, "url": original, "preview_url": small}, nil
	})
}

// ErrMediaUnavailable means an upload is unfinished, expired or not the owner's.
var ErrMediaUnavailable = errors.New("media not available to its owner")

// AttachMedia keeps the owner's finished uploads permanently. It runs in the
// caller's authorized tenant transaction. Roll back on error.
func AttachMedia(ctx context.Context, tx pgx.Tx, org, storeID, owner string, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	if err := tenant.Actor(ctx, tx, owner); err != nil {
		return err
	}
	for _, id := range ids {
		tag, err := tx.Exec(ctx, `UPDATE tezroq.media SET expires_at=NULL WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND owner_id=$4 AND mime IS NOT NULL AND (expires_at IS NULL OR expires_at>clock_timestamp())`, org, storeID, id, owner)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return ErrMediaUnavailable
		}
	}
	return nil
}

// Keep the reservation until both idempotent deletes succeed. Row locks
// serialize cleanup workers. The cleanup policy skips active upload leases.
func (h Handler) Cleanup(ctx context.Context) error {
	return pgx.BeginFunc(ctx, h.DB, func(tx pgx.Tx) error {
		var key string
		err := tx.QueryRow(ctx, "SELECT k FROM tezroq.take_expired_media() k WHERE k IS NOT NULL").Scan(&key)
		if err == pgx.ErrNoRows {
			return nil
		}
		if err != nil {
			return err
		}
		if err = h.Media.Delete(ctx, key); err != nil {
			return err
		}
		return h.Media.Delete(ctx, key+".png")
	})
}

// Completion keeps an unreferenced upload temporary; AttachMedia makes it
// durable when its business record is committed.
// Claim the reservation before external I/O. Recheck the session, tenant,
// permission and lease on commit. A crashed uploader cannot block it forever.
func (h Handler) complete(w http.ResponseWriter, r *http.Request, id string) {
	var owner, key string
	var lease time.Time
	var cfg image.Config
	var typ string
	finish := false
	stage := func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		ctx := r.Context()
		if s.StoreID != chi.URLParam(r, "store_id") {
			return nil, errNotFound
		}
		if _, err := active(ctx, tx, user, s, access.MediaWrite); err != nil {
			return nil, err
		}
		if h.Media == nil {
			return nil, unavailable
		}
		if err := tenant.Actor(ctx, tx, user); err != nil {
			return nil, err
		}

		if !uuidPattern.MatchString(id) {
			return nil, errNotFound
		}
		k := s.OrganizationID + "/" + s.StoreID + "/" + id
		if finish {
			if owner != user || key != k {
				return nil, errForbidden
			}
			tag, err := tx.Exec(ctx, "UPDATE tezroq.media SET expires_at=clock_timestamp()+interval '1 day',mime=$2,width=$3,height=$4,uploading_until=NULL WHERE id=$1 AND uploading_until=$5 AND uploading_until>clock_timestamp() AND expires_at>clock_timestamp()", id, typ, cfg.Width, cfg.Height, lease)
			if err != nil {
				return nil, err
			}
			if tag.RowsAffected() != 1 {
				return nil, errNotFound
			}
			return nil, nil
		}
		owner, key = user, k
		var ready, busy bool
		err := tx.QueryRow(ctx, "SELECT mime IS NOT NULL,coalesce(uploading_until>clock_timestamp(),false) FROM tezroq.media WHERE id=$1 AND (expires_at IS NULL OR expires_at>clock_timestamp()) FOR UPDATE", id).Scan(&ready, &busy)
		if err == pgx.ErrNoRows {
			return nil, errNotFound
		}
		if err != nil {
			return nil, err
		}
		if ready || busy {
			return nil, &api.Error{Status: 409, Code: "ALREADY_COMPLETE"}
		}
		return nil, tx.QueryRow(ctx, "UPDATE tezroq.media SET uploading_until=clock_timestamp()+interval '2 minutes' WHERE id=$1 RETURNING uploading_until", id).Scan(&lease)
	}
	if _, err := h.sellerTx(r, true, false, stage); err != nil {
		fail(w, err)
		return
	}
	defer func() {
		if finish {
			return
		}
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 3*time.Second)
		defer cancel()
		_, _ = h.sellerTx(r.WithContext(ctx), true, false, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
			if user != owner || key != s.OrganizationID+"/"+s.StoreID+"/"+id {
				return nil, errForbidden
			}
			if _, err := active(ctx, tx, user, s, access.MediaWrite); err != nil {
				return nil, err
			}
			_, err := tx.Exec(ctx, "UPDATE tezroq.media SET uploading_until=NULL WHERE id=$1 AND uploading_until=$2", id, lease)
			return nil, err
		})
	}()
	if !uploads.acquire(owner) {
		fail(w, &api.Error{Status: 429, Code: "UPLOAD_LIMIT"})
		return
	}
	defer uploads.release(owner)
	data, err := io.ReadAll(io.LimitReader(r.Body, maxUpload+1))
	if err != nil {
		fail(w, invalidImage)
		return
	}
	thumb, cfg, err := preview(data, r.Header.Get("Content-Type"))
	if err != nil {
		fail(w, err)
		return
	}
	typ, _, _ = mime.ParseMediaType(r.Header.Get("Content-Type"))
	ctx, cancel := context.WithDeadline(r.Context(), uploadDeadline(lease.Add(-time.Second)))
	defer cancel()
	// The preview key always ends in .png. The stored content type gives the real format.
	if h.Media.Put(ctx, key, typ, data) != nil || h.Media.Put(ctx, key+".png", http.DetectContentType(thumb), thumb) != nil {
		fail(w, unavailable)
		return
	}
	finish = true
	if _, err = h.sellerTx(r, true, false, stage); err != nil {
		fail(w, err)
		return
	}
	original, err := h.Media.URL(ctx, key)
	if err != nil {
		fail(w, unavailable)
		return
	}
	small, err := h.Media.URL(ctx, key+".png")
	if err != nil {
		fail(w, unavailable)
		return
	}
	api.JSON(w, 200, map[string]string{"id": id, "url": original, "preview_url": small})
}
func uploadDeadline(end time.Time) time.Time {
	limit := time.Now().Add(30 * time.Second)
	if limit.Before(end) {
		return limit
	}
	return end
}
