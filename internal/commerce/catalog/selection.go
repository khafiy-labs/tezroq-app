package catalog

import (
	"errors"
	"math"
	"strings"
)

type Axis struct {
	Name   string
	Values []string
}

// Count computes the preview size without allocating the Cartesian product.
func Count(axes []Axis) (int, error) {
	if len(axes) == 0 {
		return 0, errors.New("missing axes")
	}
	names := map[string]bool{}
	total := 1
	for _, axis := range axes {
		if strings.TrimSpace(axis.Name) == "" || names[axis.Name] || len(axis.Values) == 0 {
			return 0, errors.New("invalid axis")
		}
		names[axis.Name] = true
		seen := map[string]bool{}
		for _, v := range axis.Values {
			if strings.TrimSpace(v) == "" || seen[v] {
				return 0, errors.New("invalid option")
			}
			seen[v] = true
		}
		if total > math.MaxInt/len(axis.Values) {
			return 0, errors.New("combination count overflow")
		}
		total *= len(axis.Values)
	}
	return total, nil
}

type Choice struct {
	Index        int
	SKU, Barcode string
}

// Select returns only the chosen variants. Indices start at zero and the last axis varies fastest.
func Select(axes []Axis, choices []Choice) ([]Variant, error) {
	total, err := Count(axes)
	if err != nil {
		return nil, err
	}
	if len(choices) == 0 {
		return nil, errors.New("empty selection")
	}
	seen := map[int]bool{}
	variants := make([]Variant, 0, len(choices))
	for _, c := range choices {
		if c.Index < 0 || c.Index >= total || seen[c.Index] {
			return nil, errors.New("invalid combination index")
		}
		seen[c.Index] = true
		options := map[string]string{}
		index := c.Index
		for i := len(axes) - 1; i >= 0; i-- {
			a := axes[i]
			options[a.Name] = a.Values[index%len(a.Values)]
			index /= len(a.Values)
		}
		variants = append(variants, Variant{SKU: c.SKU, Barcode: c.Barcode, Options: options})
	}
	return variants, nil
}
