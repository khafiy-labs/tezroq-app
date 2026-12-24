package main

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"go.yaml.in/yaml/v2"
)

type server struct{ URL string }

// documented returns the operations of one contract as "METHOD /path".
func documented(t *testing.T, raw []byte) []string {
	t.Helper()
	var spec struct {
		Servers []server
		Paths   map[string]struct {
			Servers                       []server
			Get, Post, Put, Patch, Delete map[string]any
			Head, Options, Trace          map[string]any
		}
	}
	if err := yaml.Unmarshal(raw, &spec); err != nil {
		t.Fatal(err)
	}
	var out []string
	for path, item := range spec.Paths {
		servers := spec.Servers
		if len(item.Servers) > 0 {
			servers = item.Servers
		}
		if len(servers) != 1 {
			t.Fatalf("%s: want one server, got %d", path, len(servers))
		}
		for method, operation := range map[string]map[string]any{
			"GET": item.Get, "POST": item.Post, "PUT": item.Put, "PATCH": item.Patch, "DELETE": item.Delete,
			"HEAD": item.Head, "OPTIONS": item.Options, "TRACE": item.Trace,
		} {
			if operation != nil {
				out = append(out, method+" "+strings.TrimSuffix(servers[0].URL, "/")+path)
			}
		}
	}
	return out
}

func TestContractMatchesRoutes(t *testing.T) {
	router := monitored(nil)
	// The sandbox webhooks are mounted only with their configuration.
	routes(router, &login.Service{}, store.Handler{}, &bot.Service{}, &chat.Service{Bots: &bot.Service{}}, apiConfig{sandbox: payment.Sandbox{Fake: payment.Fake{Secret: make([]byte, 32)}}, payments: []payment.Connection{payment.ClickConnection(payment.Recorder{}, payment.ClickAdapter{})}})
	registered := map[string]bool{}
	if err := chi.Walk(router, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		registered[method+" "+route] = true
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	files, err := filepath.Glob("../../contracts/openapi/*.yaml")
	if err != nil || len(files) == 0 {
		t.Fatal("contracts not found", err)
	}
	contract := map[string]string{}
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		for _, operation := range documented(t, raw) {
			if first := contract[operation]; first != "" {
				t.Errorf("%s is in both %s and %s", operation, first, file)
			}
			contract[operation] = file
			if !registered[operation] {
				t.Errorf("%s: %s has no route", filepath.Base(file), operation)
			}
		}
	}
	for operation := range registered {
		if contract[operation] == "" {
			t.Errorf("%s is missing from contracts/openapi", operation)
		}
	}
}
