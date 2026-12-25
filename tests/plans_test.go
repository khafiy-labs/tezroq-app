package tests

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestPlanThreatModel(t *testing.T) {
	const model = "../docs/plans-threat-model.md"
	links := regexp.MustCompile(`\]\(([^)]+)\)`)
	for _, file := range []string{model, "../docs/adr/ADR-002.md"} {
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
}
