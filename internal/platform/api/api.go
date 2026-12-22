// Package api holds the HTTP error bodies and the request limiter that every
// module shares.
package api

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5/middleware"
)

// JSON writes body with status. A nil body writes only the status.
func JSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if body != nil {
		_ = json.NewEncoder(w).Encode(body)
	}
}

// Error is the short error body: a code and, for input errors, the field.
type Error struct {
	Status      int
	Code, Field string
}

func (e *Error) Error() string { return e.Code }

func (e *Error) WriteError(w http.ResponseWriter) {
	body := map[string]string{"code": e.Code}
	if e.Field != "" {
		body["field"] = e.Field
	}
	JSON(w, e.Status, map[string]any{"error": body})
}

// Problem is the full error body of §6.1 with a message key and request ID.
type Problem struct {
	Status                int
	Module, Code, Request string
	// Fields lists the request fields that caused the error.
	Fields []any
	// Extra adds top-level members next to "error".
	Extra map[string]any
}

// NewProblem describes a failed request. An empty code uses the status text.
func NewProblem(r *http.Request, module string, status int, code string) Problem {
	if code == "" {
		code = strings.ReplaceAll(strings.ToUpper(http.StatusText(status)), " ", "_")
	}
	return Problem{Status: status, Module: module, Code: code, Request: middleware.GetReqID(r.Context())}
}

func (p Problem) Error() string { return p.Code }

func (p Problem) WriteError(w http.ResponseWriter) {
	fields := p.Fields
	if fields == nil {
		fields = []any{}
	}
	body := map[string]any{"error": map[string]any{
		"code": p.Code, "message_key": p.Module + "." + strings.ToLower(p.Code), "request_id": p.Request, "fields": fields,
	}}
	for key, value := range p.Extra {
		body[key] = value
	}
	JSON(w, p.Status, body)
}

// Limiter bounds concurrent requests per API process. It refuses the excess
// at once instead of queueing it on the shared connection pool.
type Limiter chan struct{}

func NewLimiter(capacity int) Limiter { return make(Limiter, capacity) }

// Wrap answers a refused request with 429, module and code.
func (l Limiter) Wrap(module, code string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		select {
		case l <- struct{}{}:
			defer func() { <-l }()
		default:
			NewProblem(r, module, http.StatusTooManyRequests, code).WriteError(w)
			return
		}
		next(w, r)
	}
}
