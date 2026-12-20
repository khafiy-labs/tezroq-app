package tests

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

var industry = regexp.MustCompile(`(?i)^(industry|industryid|industrytype|industrycode)$`)

func industryBranch(n ast.Node) bool {
	switch x := n.(type) {
	case *ast.BinaryExpr:
		if x.Op == token.EQL || x.Op == token.NEQ {
			return industryField(x.X) || industryField(x.Y)
		}
	case *ast.SwitchStmt:
		return industryField(x.Tag)
	}
	return false
}

func industryField(e ast.Expr) bool {
	switch v := ast.Unparen(e).(type) {
	case *ast.Ident:
		return industry.MatchString(v.Name)
	case *ast.SelectorExpr:
		return industry.MatchString(v.Sel.Name)
	}
	return false
}

func TestIndustryRule(t *testing.T) {
	for expr, want := range map[string]bool{`industry == "bakery"`: true, `"foo" != shop.IndustryCode`: true, `shop.Enabled == true`: false} {
		node, err := parser.ParseExpr(expr)
		if err != nil || industryBranch(node) != want {
			t.Errorf("unexpected result for %s", expr)
		}
	}
}

func TestCoreBoundaries(t *testing.T) {
	files := token.NewFileSet()
	err := filepath.WalkDir("..", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && path != ".." && path != "../apps" && path != "../internal" && !strings.HasPrefix(path, "../apps/") && !strings.HasPrefix(path, "../internal/") {
			return filepath.SkipDir
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(files, path, nil, 0)
		if err != nil {
			return err
		}
		if !strings.HasPrefix(path, "../internal/industries/") {
			for _, imp := range file.Imports {
				name, err := strconv.Unquote(imp.Path.Value)
				if err != nil || strings.HasSuffix(name, "/internal/industries") {
					t.Errorf("%s: keep templates outside core", path)
				}
			}
		}
		ast.Inspect(file, func(n ast.Node) bool {
			if industryBranch(n) {
				t.Errorf("%s: use module configuration", files.Position(n.Pos()))
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
