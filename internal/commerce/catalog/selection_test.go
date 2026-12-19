package catalog

import "testing"

func TestSelection(t *testing.T) {
	axes := []Axis{{"color", []string{"red", "blue", "black"}}, {"size", []string{"S", "M", "L", "XL"}}}
	if n, err := Count(axes); err != nil || n != 12 {
		t.Fatal(n, err)
	}
	vs, err := Select(axes, []Choice{{Index: 6, SKU: "blue-L"}})
	if err != nil || len(vs) != 1 || vs[0].Options["color"] != "blue" || vs[0].Options["size"] != "L" {
		t.Fatal(vs, err)
	}
	for _, choices := range [][]Choice{nil, {{Index: -1}}, {{Index: 12}}, {{Index: 2}, {Index: 2}}} {
		if _, err := Select(axes, choices); err == nil {
			t.Fatal(choices)
		}
	}
	for _, invalid := range [][]Axis{nil, {{Name: "empty"}}, {axes[0], axes[0]}, {{"size", []string{"S", "S"}}}} {
		if _, err := Count(invalid); err == nil {
			t.Fatal(invalid)
		}
	}
}
