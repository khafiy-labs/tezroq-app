package integrations

import (
	"context"
	"net/url"
	"testing"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

func TestImageURLStaysTheSame(t *testing.T) {
	c, err := minio.New("media.test", &minio.Options{Creds: credentials.NewStaticV4("key", "fixture", ""), Secure: true, Region: "us-east-1"})
	if err != nil {
		t.Fatal(err)
	}
	b := &Bucket{client: c, name: "media"}
	sign := func(key string, at time.Time) string {
		t.Helper()
		u, err := b.urlAt(context.Background(), key, at)
		if err != nil {
			t.Fatal(err)
		}
		return u
	}
	now := time.Now()
	first := sign("a", now)
	if sign("a", now.Add(urlReuse-time.Second)) != first || sign("b", now) == first {
		t.Fatal("one key must keep one URL")
	}
	u, _ := url.Parse(first)
	if q := u.Query(); q.Get("X-Amz-Expires") != "1800" || q.Get("response-cache-control") == "" {
		t.Fatal(first)
	}
	sign("a", now.Add(urlReuse))
	if !b.urls["a"].at.Equal(now.Add(urlReuse)) {
		t.Fatal("an old URL must get a new signature")
	}
}
