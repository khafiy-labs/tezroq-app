package tests

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

func TestReleaseReferences(t *testing.T) {
	data, err := os.ReadFile("../docs/release.md")
	if err != nil {
		t.Fatal(err)
	}
	for _, link := range regexp.MustCompile(`\]\(([^)]+)\)`).FindAllStringSubmatch(string(data), -1) {
		if !strings.HasPrefix(link[1], "https://") {
			if _, err := os.Stat("../docs/" + link[1]); err != nil {
				t.Error(err)
			}
		}
	}
	p0, p1, ok := strings.Cut(string(data), "## P1")
	if !ok || strings.Contains(p0, "T11") || !strings.Contains(p1, "T11") {
		t.Error("T11 belongs to P1")
	}
}
