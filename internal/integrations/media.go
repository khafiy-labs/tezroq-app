package integrations

import (
	"bytes"
	"context"
	"errors"
	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
	"io"
	"net/url"
	"sync"
	"time"
)

// A new signature gives a new URL, and the browser then loads the image again.
// One URL stays in use for urlReuse, so it is always valid for 15 minutes more.
const (
	urlLife  = 30 * time.Minute
	urlReuse = 15 * time.Minute
	maxURLs  = 10000
)

type signedURL struct {
	url string
	at  time.Time
}

type Bucket struct {
	client *minio.Client
	name   string
	mu     sync.Mutex
	urls   map[string]signedURL
}

// PrivateBucket requires a pre-provisioned bucket without anonymous grants.
func PrivateBucket(ctx context.Context, endpoint, name, key, secret string) (*Bucket, error) {
	if endpoint == "" || name == "" || key == "" || secret == "" {
		return nil, errors.New("incomplete MEDIA configuration")
	}
	c, err := minio.New(endpoint, &minio.Options{Creds: credentials.NewStaticV4(key, secret, ""), Secure: true})
	if err != nil {
		return nil, errors.New("invalid MEDIA_ENDPOINT")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	policy, err := c.GetBucketPolicy(ctx, name)
	if err != nil || policy != "" {
		return nil, errors.New("cannot verify private media bucket")
	}
	return &Bucket{client: c, name: name}, nil
}
func (b *Bucket) Put(ctx context.Context, key, typ string, data []byte) error {
	_, err := b.client.PutObject(ctx, b.name, key, bytes.NewReader(data), int64(len(data)), minio.PutObjectOptions{ContentType: typ, DisableMultipart: true})
	return err
}
func (b *Bucket) URL(ctx context.Context, key string) (string, error) {
	return b.urlAt(ctx, key, time.Now())
}
func (b *Bucket) urlAt(ctx context.Context, key string, now time.Time) (string, error) {
	b.mu.Lock()
	old, ok := b.urls[key]
	b.mu.Unlock()
	if ok && now.Sub(old.at) < urlReuse {
		return old.url, nil
	}
	// The content of a key never changes.
	u, err := b.client.PresignedGetObject(ctx, b.name, key, urlLife, url.Values{"response-cache-control": {"private, max-age=86400, immutable"}})
	if err != nil {
		return "", err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.urls == nil || len(b.urls) >= maxURLs {
		b.urls = map[string]signedURL{}
	}
	b.urls[key] = signedURL{u.String(), now}
	return u.String(), nil
}

// Get reads one object that has at most limit bytes.
func (b *Bucket) Get(ctx context.Context, key string, limit int64) ([]byte, error) {
	object, err := b.client.GetObject(ctx, b.name, key, minio.GetObjectOptions{})
	if err != nil {
		return nil, err
	}
	defer object.Close()
	data, err := io.ReadAll(io.LimitReader(object, limit+1))
	if err == nil && int64(len(data)) > limit {
		err = errors.New("object is too large")
	}
	return data, err
}
func (b *Bucket) Delete(ctx context.Context, key string) error {
	return b.client.RemoveObject(ctx, b.name, key, minio.RemoveObjectOptions{})
}

// SensitiveURL signs a receipt without browser caching or the product-photo
// URL cache. Each access must be authorized before this method is called.
func (b *Bucket) SensitiveURL(ctx context.Context, key string) (string, error) {
	u, err := b.client.PresignedGetObject(ctx, b.name, key, 2*time.Minute, url.Values{"response-cache-control": {"private, no-store, max-age=0"}})
	if err != nil {
		return "", err
	}
	return u.String(), nil
}
