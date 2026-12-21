package store

import (
	"bytes"
	"context"
	"image"
	_ "image/jpeg"
	"image/png"
	"io"
	"mime"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

type Objects interface {
	Put(context.Context, string, string, []byte) error
	URL(context.Context, string) (string, error)
	Delete(context.Context, string) error
}

const maxUpload = 10 << 20

var invalidImage = &apiError{422, "INVALID_IMAGE", "image"}
var unavailable = &apiError{503, "MEDIA_UNAVAILABLE", ""}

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
	scale := max(320, cfg.Width, cfg.Height)
	dst := image.NewRGBA(image.Rect(0, 0, max(1, cfg.Width*320/scale), max(1, cfg.Height*320/scale)))
	draw.ApproxBiLinear.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Src, nil)
	var buf bytes.Buffer
	e = png.Encode(&buf, dst)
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
		if _, err := tx.Exec(ctx, "SELECT set_config('app.actor_id',$1,true)", user); err != nil {
			return nil, err
		}
		if upload {
			cookie, _ := r.Cookie("__Host-session")
			ok, err := login.ReserveMedia(ctx, tx, cookie.Value)
			if err != nil {
				return nil, err
			}
			if !ok {
				return nil, &apiError{429, "SESSION_QUOTA", ""}
			}
			err = tx.QueryRow(ctx, "INSERT INTO tezroq.media(organization_id,store_id,owner_id) VALUES ($1,$2,$3) RETURNING id::text", s.OrganizationID, s.StoreID, user).Scan(&id)
			return map[string]string{"id": id}, err
		}
		if !uuidPattern.MatchString(id) {
			return nil, errNotFound
		}
		var ready bool
		err := tx.QueryRow(ctx, "SELECT expires_at IS NULL FROM tezroq.media WHERE id=$1 AND (expires_at IS NULL OR expires_at>clock_timestamp()) FOR UPDATE", id).Scan(&ready)
		if err == pgx.ErrNoRows {
			return nil, errNotFound
		}
		if err != nil {
			return nil, err
		}
		key := s.OrganizationID + "/" + s.StoreID + "/" + id
		if r.Method == "POST" {
			if ready {
				return nil, &apiError{409, "ALREADY_COMPLETE", ""}
			}
			data, err := io.ReadAll(io.LimitReader(r.Body, maxUpload+1))
			if err != nil {
				return nil, invalidImage
			}
			thumb, cfg, err := preview(data, r.Header.Get("Content-Type"))
			if err != nil {
				return nil, err
			}
			typ, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if h.Media.Put(ctx, key, typ, data) != nil || h.Media.Put(ctx, key+".png", "image/png", thumb) != nil {
				return nil, unavailable
			}
			if _, err = tx.Exec(ctx, "UPDATE tezroq.media SET expires_at=NULL,mime=$2,width=$3,height=$4 WHERE id=$1", id, typ, cfg.Width, cfg.Height); err != nil {
				return nil, err
			}
		} else if !ready {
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

// Keep the reservation until both idempotent deletes succeed. Row locks
// serialize cleanup with completion and other API replicas.
func (h Handler) Cleanup(ctx context.Context) error {
	return pgx.BeginFunc(ctx, h.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SET LOCAL app.media_cleanup='on'"); err != nil {
			return err
		}
		var key string
		err := tx.QueryRow(ctx, `DELETE FROM tezroq.media WHERE expires_at<=now() AND (organization_id,store_id,id) IN
 (SELECT organization_id,store_id,id FROM tezroq.media WHERE expires_at<=now() ORDER BY expires_at LIMIT 1)
 RETURNING organization_id::text||'/'||store_id::text||'/'||id::text`).Scan(&key)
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
