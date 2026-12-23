package catalog

import (
	"strings"
	"testing"

	"github.com/xuri/excelize/v2"
)

func TestImportCSVAndExcel(t *testing.T) {
	header := strings.Join(createHeaders, ",")
	csv := []byte(header + "\nshirt,Paxta ko‘ylak,dona,ABC-S,000123,50000.50,4,Rang,Oq,O‘lcham,S\nshirt,Paxta ko‘ylak,dona,ABC-M,,55000,6,Rang,Oq,O‘lcham,M\n")
	rows, issues := parseImport(csv, "csv", "create")
	if len(issues) != 0 || len(rows) != 2 || rows[0].Barcode != "000123" || *rows[0].Price != "5000050" || rows[0].Options["O‘lcham"] != "S" {
		t.Fatalf("rows=%+v issues=%v", rows, issues)
	}
	f := excelize.NewFile()
	defer f.Close()
	for i, line := range strings.Split(strings.TrimSpace(string(csv)), "\n") {
		cells := strings.Split(line, ",")
		for j, cell := range cells {
			id, _ := excelize.CoordinatesToCellName(j+1, i+1)
			if err := f.SetCellStr("Sheet1", id, cell); err != nil {
				t.Fatal(err)
			}
		}
	}
	b, err := f.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	got, bad := parseImport(b.Bytes(), "xlsx", "create")
	if len(bad) != 0 || len(got) != 2 || *got[0].Price != "5000050" {
		t.Fatalf("xlsx rows=%+v issues=%v", got, bad)
	}
	if err := f.SetCellFormula("Sheet1", "F2", "1+2"); err != nil {
		t.Fatal(err)
	}
	b, err = f.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	if _, bad = parseImport(b.Bytes(), "xlsx", "create"); len(bad) == 0 {
		t.Fatal("formula accepted")
	}
}
func TestImportRejectsInvalid(t *testing.T) {
	cases := map[string]string{
		"duplicate": "group,name,unit,sku,barcode,price,stock,option1,value1,option2,value2\na,A,dona,X,,5,1,,,,\nb,B,dona,X,,5,1,,,,",
		"fraction":  "group,name,unit,sku,barcode,price,stock,option1,value1,option2,value2\na,A,dona,X,,5,1.2,,,,",
		"negative":  "sku,price,stock\nX,-1,2",
		"blank":     "sku,price,stock\nX,,",
		"wrong":     "sku,price,other\nX,100,5",
		"too many":  "sku,price,stock\n" + strings.Repeat("x,1,1\n", 101),
	}
	for name, data := range cases {
		t.Run(name, func(t *testing.T) {
			mode := "update"
			if strings.HasPrefix(data, "group") {
				mode = "create"
			}
			if _, issues := parseImport([]byte(data), "csv", mode); len(issues) == 0 {
				t.Fatal("invalid accepted")
			}
		})
	}
	rows, bad := parseImport([]byte("\ufeffsku;price;stock\nABC;5000,25;0"), "csv", "update")
	if len(bad) != 0 || len(rows) != 1 || *rows[0].Price != "500025" || *rows[0].Stock != "0" {
		t.Fatalf("semicolon: %v %v", rows, bad)
	}
}
