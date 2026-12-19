package integrations

import (
	"bytes"
	"context"
	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
	"os"
	"time"
)

type Bucket struct {
	client *minio.Client
	name   string
}

// PrivateBucket requires a pre-provisioned bucket without anonymous grants.
func PrivateBucket(ctx context.Context) *Bucket {
	endpoint, name, key, secret := os.Getenv("MEDIA_ENDPOINT"), os.Getenv("MEDIA_BUCKET"), os.Getenv("MEDIA_ACCESS_KEY"), os.Getenv("MEDIA_SECRET_KEY")
	if endpoint == "" || name == "" || key == "" || secret == "" {
		return nil
	}
	c, err := minio.New(endpoint, &minio.Options{Creds: credentials.NewStaticV4(key, secret, ""), Secure: true})
	if err != nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	policy, err := c.GetBucketPolicy(ctx, name)
	if err != nil || policy != "" {
		return nil
	}
	return &Bucket{c, name}
}
func (b *Bucket) Put(ctx context.Context, key, typ string, data []byte) error {
	_, err := b.client.PutObject(ctx, b.name, key, bytes.NewReader(data), int64(len(data)), minio.PutObjectOptions{ContentType: typ, DisableMultipart: true})
	return err
}
func (b *Bucket) URL(ctx context.Context, key string) (string, error) {
	u, err := b.client.PresignedGetObject(ctx, b.name, key, 5*time.Minute, nil)
	if err != nil {
		return "", err
	}
	return u.String(), nil
}
func (b *Bucket) Delete(ctx context.Context, key string) error {
	return b.client.RemoveObject(ctx, b.name, key, minio.RemoveObjectOptions{})
}
