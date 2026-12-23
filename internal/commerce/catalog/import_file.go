package catalog

import (
	"archive/zip"
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/xuri/excelize/v2"
)

const (
	importFileLimit = 1 << 20
	importZipLimit  = 16 << 20
	importRowLimit  = 100
)

var (
	createHeaders  = []string{"group", "name", "unit", "sku", "barcode", "price", "stock", "option1", "value1", "option2", "value2"}
	updateHeaders  = []string{"sku", "price", "stock"}
	importMoney    = regexp.MustCompile(`^(0|[1-9][0-9]{0,14})(\.[0-9]{1,2})?$`)
	importQuantity = regexp.MustCompile(`^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$`)
)

type importRow struct {
	Line    int               `json:"line"`
	Group   string            `json:"group,omitempty"`
	Name    string            `json:"name,omitempty"`
	Unit    string            `json:"unit,omitempty"`
	SKU     string            `json:"sku"`
	Barcode string            `json:"barcode,omitempty"`
	Price   *string           `json:"price_minor,omitempty"`
	Stock   *string           `json:"stock,omitempty"`
	Options map[string]string `json:"options,omitempty"`
}
type importIssue struct {
	Line int    `json:"line"`
	Code string `json:"code"`
}

func issue(line int, code string) importIssue { return importIssue{line, code} }

func spreadsheet(data []byte, format string, limit int) ([][]string, error) {
	if len(data) == 0 || len(data) > importFileLimit {
		return nil, errors.New("size")
	}
	if format == "csv" {
		data = bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf})
		if !utf8.Valid(data) {
			return nil, errors.New("encoding")
		}
		reader := csv.NewReader(bytes.NewReader(data))
		if first, _, _ := bytes.Cut(data, []byte("\n")); bytes.Count(first, []byte(";")) > bytes.Count(first, []byte(",")) {
			reader.Comma = ';'
		}
		reader.FieldsPerRecord = -1
		var rows [][]string
		for {
			values, err := reader.Read()
			if err == io.EOF {
				return rows, nil
			}
			if err != nil || len(values) > limit || len(rows) >= importRowLimit+1 {
				return nil, errors.New("rows")
			}
			rows = append(rows, values)
		}
	}
	if format != "xlsx" {
		return nil, errors.New("format")
	}
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(z.File) > 128 {
		return nil, errors.New("archive")
	}
	var total uint64
	for _, f := range z.File {
		if f.UncompressedSize64 > importZipLimit || total+f.UncompressedSize64 > importZipLimit || strings.Contains(f.Name, "..") || strings.HasPrefix(f.Name, "/") {
			return nil, errors.New("archive size")
		}
		total += f.UncompressedSize64
		// Never accept macros, linked workbooks or embedded objects.
		name := strings.ToLower(f.Name)
		if strings.Contains(name, "vbaproject") || strings.Contains(name, "externallinks/") || strings.Contains(name, "embeddings/") {
			return nil, errors.New("external workbook")
		}
	}
	file, err := excelize.OpenReader(bytes.NewReader(data), excelize.Options{RawCellValue: true, UnzipSizeLimit: importZipLimit, UnzipXMLSizeLimit: importZipLimit})
	if err != nil {
		return nil, err
	}
	defer file.Close()
	sheets := file.GetSheetList()
	if len(sheets) != 1 {
		return nil, errors.New("one sheet")
	}
	iter, err := file.Rows(sheets[0])
	if err != nil {
		return nil, err
	}
	defer iter.Close()
	var rows [][]string
	for iter.Next() {
		values, err := iter.Columns()
		if err != nil || len(values) > limit || len(rows) >= importRowLimit+1 {
			return nil, errors.New("rows")
		}
		for col := range values {
			cell, _ := excelize.CoordinatesToCellName(col+1, len(rows)+1)
			formula, err := file.GetCellFormula(sheets[0], cell)
			if err != nil || formula != "" {
				return nil, errors.New("formula")
			}
		}
		rows = append(rows, values)
	}
	return rows, iter.Error()
}

func importText(s string, max int, required bool) bool {
	return (!required || s != "") && utf8.RuneCountInString(s) <= max &&
		!strings.ContainsFunc(s, unicode.IsControl) && !strings.HasPrefix(s, "=")
}
func decimalInput(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(strings.TrimSpace(s), " ", ""), "\u00a0", ""), ",", ".")
}
func moneyInput(s string) (string, bool) {
	s = decimalInput(s)
	if !importMoney.MatchString(s) {
		return "", false
	}
	whole, frac, _ := strings.Cut(s, ".")
	frac = (frac + "00")[:2]
	n, err := strconv.ParseInt(whole+frac, 10, 64)
	if err != nil {
		return "", false
	}
	return strconv.FormatInt(n, 10), true
}
func parseImport(data []byte, format, mode string) ([]importRow, []importIssue) {
	headers := createHeaders
	if mode == "update" {
		headers = updateHeaders
	} else if mode != "create" {
		return nil, []importIssue{issue(0, "MODE")}
	}
	values, err := spreadsheet(data, format, len(headers))
	if err != nil || len(values) < 2 {
		return nil, []importIssue{issue(0, "FILE")}
	}
	if len(values[0]) != len(headers) {
		return nil, []importIssue{issue(1, "HEADER")}
	}
	for i, h := range headers {
		if strings.ToLower(strings.TrimSpace(values[0][i])) != h {
			return nil, []importIssue{issue(1, "HEADER")}
		}
	}
	rows := []importRow{}
	bad := []importIssue{}
	skus := map[string]bool{}
	groups := map[string]importRow{}
	combos := map[string]bool{}
	for i, cells := range values[1:] {
		line := i + 2
		c := make([]string, len(headers))
		for j, s := range cells {
			c[j] = strings.TrimSpace(s)
		}
		if strings.Join(c, "") == "" {
			continue
		}
		r := importRow{Line: line}
		price, stock := "", ""
		if mode == "create" {
			r.Group, r.Name, r.Unit, r.SKU, r.Barcode = c[0], c[1], c[2], c[3], c[4]
			if r.Group == "" {
				r.Group = r.SKU
			}
			if r.Unit == "" {
				r.Unit = "dona"
			}
			if !importText(r.Group, 100, true) || !importText(r.Name, 200, true) || !importText(r.Barcode, 100, false) || !validImportUnit(r.Unit) {
				bad = append(bad, issue(line, "PRODUCT"))
			}
			r.Options = map[string]string{}
			for j := 7; j < 11; j += 2 {
				if c[j] == "" && c[j+1] == "" {
					continue
				}
				if !importText(c[j], 100, true) || !importText(c[j+1], 100, true) || r.Options[c[j]] != "" {
					bad = append(bad, issue(line, "OPTION"))
					continue
				}
				r.Options[c[j]] = c[j+1]
			}
			if prior, ok := groups[r.Group]; ok && (prior.Name != r.Name || prior.Unit != r.Unit || len(prior.Options) != len(r.Options)) {
				bad = append(bad, issue(line, "GROUP"))
			}
			if prior, ok := groups[r.Group]; ok {
				for key := range prior.Options {
					if _, ok := r.Options[key]; !ok {
						bad = append(bad, issue(line, "GROUP"))
					}
				}
			}
			groups[r.Group] = r
			encoded, _ := json.Marshal(r.Options)
			k := r.Group + "\x00" + string(encoded)
			if combos[k] {
				bad = append(bad, issue(line, "COMBINATION"))
			}
			combos[k] = true
			price, stock = c[5], c[6]
		} else {
			r.SKU = c[0]
			price, stock = c[1], c[2]
		}
		if !importText(r.SKU, 100, true) {
			bad = append(bad, issue(line, "SKU"))
		}
		if skus[r.SKU] {
			bad = append(bad, issue(line, "DUPLICATE_SKU"))
		}
		skus[r.SKU] = true
		if price != "" {
			v, ok := moneyInput(price)
			if !ok {
				bad = append(bad, issue(line, "PRICE"))
			} else {
				r.Price = &v
			}
		}
		if stock != "" {
			v := decimalInput(stock)
			if !importQuantity.MatchString(v) {
				bad = append(bad, issue(line, "STOCK"))
			} else {
				r.Stock = &v
				if mode == "create" && r.Unit == "dona" && !wholeQuantity(v) {
					bad = append(bad, issue(line, "STOCK"))
				}
			}
		}
		if mode == "update" && r.Price == nil && r.Stock == nil {
			bad = append(bad, issue(line, "EMPTY_UPDATE"))
		}
		rows = append(rows, r)
	}
	if len(rows) == 0 {
		bad = append(bad, issue(0, "EMPTY"))
	}
	return rows, bad
}

func validImportUnit(s string) bool {
	switch s {
	case "dona", "kg", "litr", "metr":
		return true
	}
	return false
}

func wholeQuantity(s string) bool {
	_, fraction, _ := strings.Cut(s, ".")
	return strings.Trim(fraction, "0") == ""
}
