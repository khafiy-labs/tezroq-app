package bot

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"strings"
	"unicode"

	"golang.org/x/image/draw"
	"golang.org/x/image/font"
	"golang.org/x/image/font/gofont/gobold"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/math/fixed"
)

// initials returns the first letters of at most two words.
func initials(name string) string {
	var out []rune
	for _, word := range strings.Fields(name) {
		for _, r := range word {
			if unicode.IsLetter(r) || unicode.IsDigit(r) {
				out = append(out, unicode.ToUpper(r))
				break
			}
		}
		if len(out) == 2 {
			break
		}
	}
	return string(out)
}

// avatar draws the initials on a neutral background as a JPEG.
func avatar(name string) ([]byte, error) {
	parsed, err := opentype.Parse(gobold.TTF)
	if err != nil {
		return nil, errPhoto
	}
	face, err := opentype.NewFace(parsed, &opentype.FaceOptions{Size: 260, DPI: 72})
	if err != nil {
		return nil, errPhoto
	}
	defer face.Close()
	dst := image.NewRGBA(image.Rect(0, 0, photoSide, photoSide))
	draw.Draw(dst, dst.Bounds(), image.NewUniform(color.RGBA{0xe8, 0xec, 0xf1, 0xff}), image.Point{}, draw.Src)
	text := initials(name)
	box, width := font.BoundString(face, text)
	pen := font.Drawer{Dst: dst, Src: image.NewUniform(color.RGBA{0x33, 0x41, 0x55, 0xff}), Face: face, Dot: fixed.Point26_6{
		X: (fixed.I(photoSide) - width) / 2, Y: (fixed.I(photoSide) - box.Min.Y - box.Max.Y) / 2,
	}}
	pen.DrawString(text)
	var out bytes.Buffer
	err = jpeg.Encode(&out, dst, &jpeg.Options{Quality: 90})
	return out.Bytes(), err
}
