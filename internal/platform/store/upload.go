package store

import (
	"context"
	"crypto/sha256"
	"image"
	"io"
	"mime"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// Upload is a checked private image of a user who is not a member of the store.
// The caller authorizes the owner in each transaction: Reserve, then Send
// without a transaction, then Keep or Drop.
type Upload struct {
	ID string
	// Hash identifies the file, so a repeated upload can be found.
	Hash        []byte
	owner, key  string
	mime        string
	data, thumb []byte
	size        image.Config
	lease       time.Time
}

// ReadUpload reads one image and checks its type, size and content. Release
// gives back the upload slot of the owner.
func ReadUpload(r *http.Request, owner string) (u *Upload, release func(), err error) {
	if !uploads.acquire(owner) {
		return nil, nil, &api.Error{Status: 429, Code: "UPLOAD_LIMIT"}
	}
	defer func() {
		if err != nil {
			uploads.release(owner)
		}
	}()
	data, err := io.ReadAll(io.LimitReader(r.Body, maxUpload+1))
	if err != nil {
		return nil, nil, invalidImage
	}
	thumb, size, err := preview(data, r.Header.Get("Content-Type"))
	if err != nil {
		return nil, nil, err
	}
	hash := sha256.Sum256(data)
	u = &Upload{Hash: hash[:], owner: owner, data: data, thumb: thumb, size: size}
	u.mime, _, _ = mime.ParseMediaType(r.Header.Get("Content-Type"))
	return u, func() { uploads.release(owner) }, nil
}

// Image is a checked JPEG, PNG or WebP file and its preview.
type Image struct {
	Data, Preview []byte
	Mime          string
	Width, Height int
}

// ParseImage applies the limits of every upload to an image that did not come
// through ReadUpload.
func ParseImage(data []byte, content string) (Image, error) {
	thumb, size, err := preview(data, content)
	if err != nil {
		return Image{}, invalidImage
	}
	typ, _, _ := mime.ParseMediaType(content)
	return Image{data, thumb, typ, size.Width, size.Height}, nil
}

// Reserve records the image before it is stored. The cleanup removes the
// objects of a reservation that nobody keeps.
func (u *Upload) Reserve(ctx context.Context, tx pgx.Tx, org, storeID string) error {
	if err := tenant.Actor(ctx, tx, u.owner); err != nil {
		return err
	}
	err := tx.QueryRow(ctx, `INSERT INTO tezroq.media(organization_id,store_id,owner_id,expires_at,uploading_until)
 VALUES ($1,$2,$3,clock_timestamp()+interval '1 hour',clock_timestamp()+interval '2 minutes') RETURNING id::text,uploading_until`, org, storeID, u.owner).Scan(&u.ID, &u.lease)
	u.key = org + "/" + storeID + "/" + u.ID
	return err
}

// Send stores the image and its preview. It must run without a transaction.
func (u *Upload) Send(ctx context.Context, media Objects) error {
	ctx, cancel := context.WithDeadline(ctx, uploadDeadline(u.lease.Add(-time.Second)))
	defer cancel()
	if media == nil || media.Put(ctx, u.key, u.mime, u.data) != nil || media.Put(ctx, u.key+".png", http.DetectContentType(u.thumb), u.thumb) != nil {
		return unavailable
	}
	return nil
}

// Keep makes the image permanent while its lease is valid.
func (u *Upload) Keep(ctx context.Context, tx pgx.Tx) error {
	if err := tenant.Actor(ctx, tx, u.owner); err != nil {
		return err
	}
	tag, err := tx.Exec(ctx, `UPDATE tezroq.media SET expires_at=NULL,mime=$2,width=$3,height=$4,uploading_until=NULL
 WHERE id=$1 AND uploading_until=$5 AND uploading_until>clock_timestamp()`, u.ID, u.mime, u.size.Width, u.size.Height, u.lease)
	if err == nil && tag.RowsAffected() != 1 {
		return ErrMediaUnavailable
	}
	return err
}

// Drop lets the cleanup delete the image now. It does not touch a kept image.
func (u *Upload) Drop(ctx context.Context, tx pgx.Tx) error {
	if err := tenant.Actor(ctx, tx, u.owner); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, "UPDATE tezroq.media SET expires_at=clock_timestamp(),uploading_until=NULL WHERE id=$1 AND expires_at IS NOT NULL", u.ID)
	return err
}

// Links are temporary private addresses of one image.
type Links struct {
	URL     string `json:"url"`
	Preview string `json:"preview_url"`
}

// MediaLinks signs the addresses of an image. The caller has checked that the
// user may see it.
func MediaLinks(ctx context.Context, media Objects, org, storeID, id string) (Links, error) {
	if media == nil {
		return Links{}, unavailable
	}
	var l Links
	var err error
	key := org + "/" + storeID + "/" + id
	if l.URL, err = media.URL(ctx, key); err == nil {
		l.Preview, err = media.URL(ctx, key+".png")
	}
	if err != nil {
		return Links{}, unavailable
	}
	return l, nil
}

// SensitiveMediaLinks is for payment receipts and other private documents,
// not the publicly cacheable product-image signing path. Fail closed when
// a storage adapter cannot provide the short-lived no-store signing policy.
func SensitiveMediaLinks(ctx context.Context, media Objects, org, storeID, id string) (Links, error) {
	signer, ok := media.(interface {
		SensitiveURL(context.Context, string) (string, error)
	})
	if !ok {
		return Links{}, unavailable
	}
	key := org + "/" + storeID + "/" + id
	original, err := signer.SensitiveURL(ctx, key)
	if err != nil {
		return Links{}, unavailable
	}
	preview, err := signer.SensitiveURL(ctx, key+".png")
	if err != nil {
		return Links{}, unavailable
	}
	return Links{URL: original, Preview: preview}, nil
}
