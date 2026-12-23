package store

import (
	"bytes"
	"encoding/hex"
	"image"
	"image/jpeg"
	"image/png"
	"testing"
)

func TestPreview(t *testing.T) {
	src := image.NewRGBA(image.Rect(0, 0, 640, 240))
	photo := image.NewGray(image.Rect(0, 0, 640, 240))
	var p, j, wide bytes.Buffer
	png.Encode(&p, src)
	jpeg.Encode(&j, photo, nil)
	png.Encode(&wide, image.NewRGBA(image.Rect(0, 0, 8193, 1)))
	webp, _ := hex.DecodeString("524946461e000000574542505650384c110000002f000000000750b18675acff8188e87f0000")
	for typ, data := range map[string][]byte{"image/png": p.Bytes(), "image/jpeg": j.Bytes(), "image/webp": webp} {
		thumb, _, err := preview(data, typ)
		if err != nil {
			t.Fatal(typ, err)
		}
		dst, format, err := image.Decode(bytes.NewReader(thumb))
		want := image.Pt(480, 180)
		if typ == "image/webp" {
			want = image.Pt(1, 1)
		}
		if err != nil || dst.Bounds().Size() != want {
			t.Fatal(typ, "bad preview")
		}
		if typ == "image/png" && format != "png" || typ == "image/jpeg" && format != "jpeg" {
			t.Fatal(typ, "preview format", format)
		}
	}
	if _, _, err := preview(append(p.Bytes(), make([]byte, maxUpload-p.Len())...), "image/png"); err != nil {
		t.Fatal(err)
	}
	for _, data := range [][]byte{nil, p.Bytes()[:35], wide.Bytes(), j.Bytes(), append(p.Bytes(), make([]byte, maxUpload)...)} {
		if _, _, err := preview(data, "image/png"); err == nil {
			t.Fatal("accepted invalid upload")
		}
	}
}
