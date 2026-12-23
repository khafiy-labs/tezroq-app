package main

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"net/http/httptest"
	"net/url"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/database"
	"github.com/prometheus/client_golang/prometheus"
)

func TestSafeRequest(t *testing.T) {
	var buf bytes.Buffer
	old := slog.Default()
	defer slog.SetDefault(old)
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	router := health(func(context.Context) error { return ready(false, 48) }, observe(prometheus.NewRegistry()))
	r := httptest.NewRequest("GET", "/health/ready?initData=private", strings.NewReader("private"))
	for _, h := range []string{"Authorization", "Cookie", "X-Request-ID"} {
		r.Header.Set(h, "private")
	}
	w := httptest.NewRecorder()
	router.ServeHTTP(w, r)
	id := w.Header().Get("X-Request-ID")
	if ready(true, 47) == nil || w.Code != 503 || id == "" || !strings.Contains(buf.String(), id) || strings.Contains(buf.String(), "private") {
		t.Fatal("unsafe log or incorrect readiness")
	}
}

func TestRequiredSchemaReadiness(t *testing.T) {
	latest := database.RequiredSchemaVersion()
	if latest < 61 {
		t.Fatalf("embedded schema version too old: %d", latest)
	}
	for _, v := range []int64{0, 48, latest - 1} {
		if ready(true, v) == nil {
			t.Fatalf("accepted old schema %d", v)
		}
	}
	if ready(false, latest) == nil || ready(true, latest) != nil || ready(true, latest+1) != nil {
		t.Fatal("unexpected primary/schema readiness result")
	}
}

func TestMonitoringPostgres(t *testing.T) {
	raw := os.Getenv("TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("requires disposable PostgreSQL")
	}
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	admin, err := pgx.Connect(ctx, raw)
	must(err)
	defer admin.Close(ctx)
	name := fmt.Sprintf("monitor_%d", time.Now().UnixNano())
	_, err = admin.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate")
	must(err)
	defer admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)")
	u, err := url.Parse(raw)
	must(err)
	u.Path = "/" + name
	open := func(role string) *pgxpool.Pool {
		u.User = url.User(role)
		p, err := database.Open(ctx, u.String(), role, "1", time.Minute)
		must(err)
		return p
	}
	owner := open(database.Migrator)
	defer owner.Close()
	must(database.Migrate(ctx, owner))
	api := open(database.API)
	defer api.Close()
	worker := open(database.Worker)
	defer worker.Close()
	router := monitored(api)
	check := func(path string, status int) string {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Header().Get("X-Request-ID") == "" {
			t.Fatalf("%s missing request ID", path)
		}
		if w.Code != status {
			t.Fatalf("%s got %d", path, w.Code)
		}
		return w.Body.String()
	}
	check("/health/ready", 200)
	// Simulate a database one release behind, even with a fresh worker heartbeat.
	_, err = worker.Exec(ctx, "UPDATE jobs.monitor SET dispatched=now()")
	must(err)
	_, err = owner.Exec(ctx, fmt.Sprintf("CREATE OR REPLACE VIEW tezroq.schema_version AS SELECT %d::bigint AS version", database.RequiredSchemaVersion()-1))
	must(err)
	check("/health/ready", 503)
	check("/health/worker", 503)
	_, err = owner.Exec(ctx, "CREATE OR REPLACE VIEW tezroq.schema_version AS SELECT max(version_id) AS version FROM public.goose_db_version WHERE is_applied")
	must(err)
	check("/health/ready", 200)
	check("/health/worker", 200)
	_, err = worker.Exec(ctx, "UPDATE jobs.monitor SET dispatched=NULL")
	must(err)
	_, err = owner.Exec(ctx, "CREATE OR REPLACE VIEW tezroq.readiness AS SELECT false AS primary_node")
	must(err)
	check("/health/ready", 503)
	check("/health/worker", 503)
	check("/metrics", 200)
	_, err = worker.Exec(ctx, "UPDATE jobs.monitor SET dispatched=now(),stock=tezroq.stock_alerts(),journal=(SELECT count(*) FROM tezroq.report_alerts())")
	must(err)
	check("/health/worker", 200)
	_, err = worker.Exec(ctx, "UPDATE jobs.monitor SET dispatched=now()-interval '31 seconds'")
	must(err)
	check("/health/worker", 503)
	body := check("/metrics", 200)
	for _, file := range []string{"alerts.yml", "alerts.test.yml"} {
		rules, err := os.ReadFile("../../ops/monitoring/" + file)
		must(err)
		for _, metric := range regexp.MustCompile("tezroq_[a-z_]+").FindAllString(string(rules), -1) {
			if !strings.Contains(body, "\n"+metric) {
				t.Errorf("missing %s", metric)
			}
		}
	}
}
