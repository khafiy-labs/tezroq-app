package tests

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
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

// tableOwners lists the tables each module of §2.1 may write. Other modules
// call the owner's Go functions. Subpackages belong to their module.
var tableOwners = map[string]string{
	"platform/login":        "users identities sessions login_links",
	"platform/organization": "organizations stores branches warehouses memberships store_creations",
	// The store package manages what the organization package provisions.
	"platform/store":       "stores memberships member_scopes invitations settings_versions quota_usage media sales_exports",
	"platform/bot":         "store_bots",
	"platform/events":      "outbox inbox deliveries_log",
	"commerce/catalog":     "categories products variants attributes option_values product_media",
	"commerce/inventory":   "stock_balances stock_movements reservations reservation_items calendar_slots",
	"commerce/customer":    "customers customer_channels customer_orders addresses recipients consents buyers contact_requests",
	"commerce/cart":        "carts orders order_items order_history",
	"commerce/chat":        "buyer_chats chat_links chat_conversations chat_messages chat_photos",
	"commerce/payment":     "payments refund_holds disbursements payment_methods payment_attempts receipt_reviews provider_transactions",
	"modules/quote":        "quotes quote_versions production_tasks",
	"integrations/webhook": "telegram_updates",
}

// dynamic stands for a part of a string that is only known at run time.
const dynamic = "\x00"

var (
	writes = regexp.MustCompile(`(?i)(\bfor\s+|\bfor\s+no\s+key\s+|\bdo\s+)?\b(insert\s+into|merge\s+into|delete\s+from|truncate|update)\s+(?:table\s+)?(?:only\s+)?([\w."%\x00]*)`)
	scope  = regexp.MustCompile(`(?i)set_config\(\s*'app\.(organization_id|store_id|user_id|actor_id|request_id)'`)
)

// foreignWrites describes every write in sql that module does not own.
func foreignWrites(module, sql string) []string {
	owned := func(dir, table string) bool {
		return (module == dir || strings.HasPrefix(module, dir+"/")) && slices.Contains(strings.Fields(tableOwners[dir]), table)
	}
	var out []string
	for _, m := range writes.FindAllStringSubmatch(sql, -1) {
		if m[1] != "" { // FOR UPDATE and ON CONFLICT DO UPDATE name no table.
			continue
		}
		target := strings.ToLower(strings.ReplaceAll(m[3], `"`, ""))
		table, qualified := strings.CutPrefix(target, "tezroq.")
		known, mine := false, false
		for dir, tables := range tableOwners {
			known = known || slices.Contains(strings.Fields(tables), table)
			mine = mine || owned(dir, table)
		}
		switch {
		case strings.ContainsAny(target, dynamic+"%"), target == "" && !strings.EqualFold(m[2], "update"):
			out = append(out, m[2]+" with a dynamic table name")
		case mine:
		case known:
			out = append(out, m[2]+" "+table+" of another module")
		case qualified:
			out = append(out, m[2]+" "+table+" without an owner in tableOwners")
		}
	}
	return out
}

// text joins the string literals of an expression. Everything else in it
// becomes dynamic.
func text(e ast.Expr) string {
	switch x := ast.Unparen(e).(type) {
	case *ast.BasicLit:
		if s, err := strconv.Unquote(x.Value); err == nil && x.Kind == token.STRING {
			return s
		}
	case *ast.BinaryExpr:
		if x.Op == token.ADD {
			return text(x.X) + text(x.Y)
		}
	}
	return dynamic
}

func violations(module string, file *ast.File) map[token.Pos][]string {
	out := map[token.Pos][]string{}
	joined := map[ast.Expr]bool{}
	ast.Inspect(file, func(n ast.Node) bool {
		e, ok := n.(ast.Expr)
		if !ok {
			return true
		}
		if sel, ok := e.(*ast.SelectorExpr); ok && sel.Sel.Name == "CopyFrom" {
			out[e.Pos()] = append(out[e.Pos()], "CopyFrom hides its table from this test")
		}
		inner := joined[e]
		switch x := e.(type) {
		case *ast.ParenExpr:
			joined[x.X] = inner
			return true
		case *ast.BinaryExpr:
			if x.Op != token.ADD {
				return true
			}
			joined[x.X], joined[x.Y] = true, true
		case *ast.BasicLit:
		default:
			return true
		}
		if inner { // Already part of the enclosing concatenation.
			return true
		}
		sql := text(e)
		found := foreignWrites(module, sql)
		if scope.MatchString(sql) && module != "platform/tenant" {
			found = append(found, "set the tenant context through internal/platform/tenant")
		}
		if len(found) > 0 {
			out[e.Pos()] = append(out[e.Pos()], found...)
		}
		return true
	})
	return out
}

func TestTableOwnerRule(t *testing.T) {
	for _, c := range []struct {
		module, code string
		want         int
	}{
		{"modules/quote", "`INSERT INTO tezroq.orders(id) VALUES($1)`", 1},
		{"modules/quote", "`WITH x AS (UPDATE tezroq.orders SET total=1 RETURNING id) INSERT INTO tezroq.outbox SELECT * FROM x`", 2},
		{"modules/quote", "`update only \"tezroq\".\"reservations\" set status=$1`", 1},
		{"modules/quote", "`DELETE FROM consents`", 1},
		{"modules/quote", `"UPDATE tezroq." + "orders" + " SET total=1"`, 1},
		{"modules/quote", `"DELETE FROM " + table + " WHERE id=$1"`, 1},
		{"modules/quote", `fmt.Sprintf("DELETE FROM %s", table)`, 1},
		{"modules/quote", `tx.CopyFrom(ctx, table, columns, rows)`, 1},
		{"modules/quote", "`INSERT INTO tezroq.new_table VALUES(1)`", 1},
		{"commerce/cartoon", "`UPDATE tezroq.orders SET total=1`", 1},
		{"commerce/cart", "`SELECT set_config('app.store_id',$1,true)`", 1},
		{"commerce/cart", "`UPDATE tezroq.orders SET total=1`", 0},
		{"commerce/cart/orders", "`UPDATE tezroq.orders SET total=1`", 0},
		{"platform/tenant", "`SELECT set_config('app.store_id',$1,true)`", 0},
		{"modules/quote", "`SELECT total FROM tezroq.orders WHERE id=$1 FOR UPDATE`", 0},
		{"modules/quote", "`SELECT id FROM tezroq.orders o FOR NO KEY UPDATE OF o`", 0},
		{"modules/quote", "`INSERT INTO tezroq.quotes(id) VALUES($1) ON CONFLICT (id) DO UPDATE SET version=2`", 0},
	} {
		file, err := parser.ParseFile(token.NewFileSet(), "", "package p\nvar _ = "+c.code, 0)
		if err != nil {
			t.Fatal(err)
		}
		got := 0
		for _, found := range violations(c.module, file) {
			got += len(found)
		}
		if got != c.want {
			t.Errorf("%s: %s: got %d violations, want %d", c.module, c.code, got, c.want)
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
		module := strings.TrimPrefix(filepath.ToSlash(filepath.Dir(path)), "../internal/")
		if strings.HasSuffix(path, ".sql") {
			raw, err := os.ReadFile(path)
			for _, found := range foreignWrites(module, string(raw)) {
				t.Errorf("%s: %s", path, found)
			}
			return err
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(files, path, nil, 0)
		if err != nil {
			return err
		}
		for pos, found := range violations(module, file) {
			t.Errorf("%s: %s", files.Position(pos), strings.Join(found, "; "))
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
