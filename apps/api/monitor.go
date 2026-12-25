package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"syscall"
	"time"

	"github.com/getsentry/sentry-go"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/database"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/sdk/trace"
)

func telemetry(ctx context.Context) func() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	if os.Getenv("SENTRY_DSN") != "" {
		if err := sentry.Init(sentry.ClientOptions{BeforeSend: func(e *sentry.Event, _ *sentry.EventHint) *sentry.Event {
			return &sentry.Event{EventID: e.EventID, Timestamp: e.Timestamp, Level: sentry.LevelError, Message: "HTTP server error", Tags: map[string]string{"request_id": e.Tags["request_id"]}}
		}}); err != nil {
			slog.Warn("Sentry unavailable")
		}
	}
	var opts []trace.TracerProviderOption
	if os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT") != "" || os.Getenv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT") != "" {
		exporter, err := otlptracehttp.New(ctx)
		if err == nil {
			opts = append(opts, trace.WithBatcher(exporter))
		} else {
			slog.Warn("trace exporter unavailable")
		}
	}
	provider := trace.NewTracerProvider(opts...)
	otel.SetTracerProvider(provider)
	return func() {
		sentry.Flush(2 * time.Second)
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = provider.Shutdown(ctx)
	}
}

func observe(reg *prometheus.Registry) func(http.Handler) http.Handler {
	requests := prometheus.NewCounterVec(prometheus.CounterOpts{Name: "tezroq_http_requests_total", Help: "Completed HTTP requests."}, []string{"status"})
	duration := prometheus.NewHistogram(prometheus.HistogramOpts{Name: "tezroq_http_duration_seconds", Help: "HTTP latency."})
	reg.MustRegister(requests, duration)
	for _, code := range []string{"200", "503"} {
		requests.WithLabelValues(code)
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			ctx, span := otel.Tracer("tezroq").Start(r.Context(), "HTTP request")
			defer span.End()
			id := middleware.GetReqID(ctx)
			writer := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
			next.ServeHTTP(writer, r.WithContext(ctx))
			status := writer.Status()
			if status == 0 {
				status = 200
			}
			seconds := time.Since(start).Seconds()
			requests.WithLabelValues(strconv.Itoa(status)).Inc()
			duration.Observe(seconds)
			span.SetAttributes(attribute.Int("http.response.status_code", status), attribute.String("request_id", id))
			slog.Info("HTTP request", "request_id", id, "status", status, "seconds", seconds)
			if status >= 500 {
				sentry.WithScope(func(s *sentry.Scope) { s.SetTag("request_id", id); sentry.CaptureMessage("HTTP server error") })
			}
		})
	}
}

func ready(primary bool, version int64) error {
	if !primary || version < database.RequiredSchemaVersion() {
		return errors.New("database not ready")
	}
	return nil
}

func monitored(pool *pgxpool.Pool) chi.Router {
	reg := prometheus.NewRegistry()
	router := health(func(ctx context.Context) error {
		primary, err := dbsql.New(pool).IsPrimary(ctx)
		if err != nil {
			return err
		}
		var version int64
		if err = pool.QueryRow(ctx, "SELECT version FROM tezroq.schema_version").Scan(&version); err != nil {
			return err
		}
		return ready(primary, version)
	}, observe(reg))
	router.Get("/health/worker", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		var fresh bool
		if err := pool.QueryRow(ctx, "SELECT dispatched > now()-interval '30 seconds' AND version >= $1 FROM tezroq.monitor CROSS JOIN tezroq.schema_version", database.RequiredSchemaVersion()).Scan(&fresh); err != nil || !fresh {
			w.WriteHeader(503)
		}
	})
	metrics := promhttp.HandlerFor(reg, promhttp.HandlerOpts{})
	gauges := map[string]prometheus.Gauge{}
	for _, name := range []string{"pgxpool_total", "pgxpool_acquired", "river_queued", "river_discarded", "oldest_pending_seconds", "disk_used_ratio", "stock_discrepancies", "journal_discrepancies", "tenant_violations", "plan_discrepancies", "plan_shadow_refusals", "plan_open_requests"} {
		g := prometheus.NewGauge(prometheus.GaugeOpts{Name: "tezroq_" + name, Help: name})
		reg.MustRegister(g)
		gauges[name] = g
	}
	router.Get("/metrics", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		var queued, discarded, age, stock, journal, violations float64
		var disk syscall.Statfs_t
		err := pool.QueryRow(ctx, `SELECT queued,discarded,greatest(0,extract(epoch from now()-oldest)),
 coalesce(stock::float8,'NaN'),coalesce(journal::float8,'NaN'),
 (SELECT count(*) FROM tezroq.stock_balances)
 FROM tezroq.monitor CROSS JOIN tezroq.queue_counts()`).Scan(&queued, &discarded, &age, &stock, &journal, &violations)
		if err != nil || syscall.Statfs("/", &disk) != nil || disk.Blocks == 0 {
			w.WriteHeader(503)
			return
		}
		plans, err := dbsql.New(pool).GetPlanHealth(ctx)
		if err != nil {
			w.WriteHeader(503)
			return
		}
		gauges["plan_discrepancies"].Set(float64(plans.Drift))
		gauges["plan_shadow_refusals"].Set(float64(plans.Refusals))
		gauges["plan_open_requests"].Set(float64(plans.OpenRequests))
		// An unscoped API connection must never see a tenant balance.
		gauges["tenant_violations"].Set(violations)
		gauges["disk_used_ratio"].Set(1 - float64(disk.Bfree)/float64(disk.Blocks))
		gauges["stock_discrepancies"].Set(stock)
		gauges["journal_discrepancies"].Set(journal)
		gauges["oldest_pending_seconds"].Set(age)
		gauges["river_queued"].Set(queued)
		gauges["river_discarded"].Set(discarded)
		stat := pool.Stat()
		gauges["pgxpool_total"].Set(float64(stat.TotalConns()))
		gauges["pgxpool_acquired"].Set(float64(stat.AcquiredConns()))
		metrics.ServeHTTP(w, r)
	})
	return router
}
