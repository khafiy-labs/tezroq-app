package tests

import (
	"os"
	"strings"
	"testing"
)

func TestLocalDefaults(t *testing.T) {
	data, err := os.ReadFile("../.env.example")
	if err != nil {
		t.Fatal(err)
	}
	for line := range strings.Lines(string(data)) {
		key, value, ok := strings.Cut(strings.TrimSpace(line), "=")
		if key == "APP_ENV" && ok && value == "local" {
			return
		}
	}
	t.Fatal("expected APP_ENV=local in .env.example")
}
