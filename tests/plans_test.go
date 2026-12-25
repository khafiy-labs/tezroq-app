package tests

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestPlanThreatModel(t *testing.T) {
	const model = "../docs/plans-threat-model.md"
	links := regexp.MustCompile(`\]\(([^)]+)\)`)
	for _, file := range []string{model, "../docs/plans-evidence.md", "../docs/adr/ADR-002.md"} {
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		for _, link := range links.FindAllStringSubmatch(string(data), -1) {
			if _, err := os.Stat(filepath.Join(filepath.Dir(file), link[1])); err != nil {
				t.Error(err)
			}
		}
	}
	data, err := os.ReadFile(model)
	if err != nil {
		t.Fatal(err)
	}
	owner := regexp.MustCompile(`^KHA-(17[4-9]|18[0-3])(, KHA-(17[4-9]|18[0-3]))*$`)
	threats := 0
	for line := range strings.Lines(string(data)) {
		if !strings.HasPrefix(line, "| P") {
			continue
		}
		threats++
		cells := strings.Split(strings.Trim(strings.TrimSpace(line), "|"), "|")
		if len(cells) != 6 {
			t.Fatalf("threat %d has %d cells", threats, len(cells))
		}
		for i := range cells {
			cells[i] = strings.TrimSpace(cells[i])
		}
		if want := fmt.Sprintf("P%02d", threats); cells[0] != want {
			t.Errorf("threat ID %s, want %s", cells[0], want)
		}
		if cells[3] == "" || cells[4] == "" {
			t.Errorf("%s needs a control and an acceptance test", cells[0])
		}
		if !owner.MatchString(cells[5]) {
			t.Errorf("%s has no B22 task: %q", cells[0], cells[5])
		}
	}
	if threats == 0 {
		t.Error("no threats found")
	}
	checkEvidence(t, threats)
}

// checkEvidence makes sure that each threat and each acceptance scenario names
// tests that exist.
func checkEvidence(t *testing.T, threats int) {
	names := map[string]bool{}
	declared := regexp.MustCompile(`(?m)^func (Test\w+|check\w+)\(t \*testing\.T`)
	err := filepath.WalkDir("..", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && (d.Name() == "node_modules" || strings.HasPrefix(d.Name(), ".") && d.Name() != "..") {
			return filepath.SkipDir
		}
		if strings.HasSuffix(path, ".spec.ts") {
			names[d.Name()] = true
		}
		if !strings.HasSuffix(path, "_test.go") {
			return nil
		}
		data, err := os.ReadFile(path)
		for _, m := range declared.FindAllStringSubmatch(string(data), -1) {
			names[m[1]] = true
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile("../docs/plans-evidence.md")
	if err != nil {
		t.Fatal(err)
	}
	row := regexp.MustCompile(`^\| ([PA])(\d{2}) \|`)
	quoted := regexp.MustCompile("`(Test\\w+|check\\w+|[\\w-]+\\.spec\\.ts)`")
	next := map[string]int{"P": 1, "A": 1}
	for line := range strings.Lines(string(data)) {
		m := row.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		if want := fmt.Sprintf("%02d", next[m[1]]); m[2] != want {
			t.Errorf("row %s%s, want %s%s", m[1], m[2], m[1], want)
		}
		next[m[1]]++
		tests := quoted.FindAllStringSubmatch(line, -1)
		if len(tests) == 0 {
			t.Errorf("%s%s names no test", m[1], m[2])
		}
		for _, name := range tests {
			if !names[name[1]] {
				t.Errorf("%s%s names a missing test %s", m[1], m[2], name[1])
			}
		}
	}
	if next["P"]-1 != threats || next["A"]-1 < 20 {
		t.Errorf("evidence for %d threats of %d and %d scenarios", next["P"]-1, threats, next["A"]-1)
	}
}
