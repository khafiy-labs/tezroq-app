package bot

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"time"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const (
	photoSide = 640
	// maxPhoto is the upload limit of the media flow.
	maxPhoto = 10 << 20
)

var errPhoto = errors.New("bot photo unavailable")

// photo loads the uploaded image. The media flow has already limited its size.
func (s *Service) photo(ctx context.Context, b *Bot) ([]byte, error) {
	if s.Media == nil || b.Photo == "" {
		return nil, errPhoto
	}
	url, err := s.Media.URL(ctx, b.org+"/"+b.shop+"/"+b.Photo)
	if err != nil {
		return nil, errPhoto
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, errPhoto
	}
	client := http.Client{Transport: s.Transport, Timeout: 5 * time.Second}
	res, err := client.Do(req)
	if err != nil {
		return nil, errPhoto
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxPhoto+1))
	if err != nil || res.StatusCode != 200 || len(data) > maxPhoto {
		return nil, errPhoto
	}
	return square(data)
}

// square crops the center and returns a JPEG on a white background.
func square(data []byte) ([]byte, error) {
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, errPhoto
	}
	area := src.Bounds()
	side := min(area.Dx(), area.Dy())
	corner := area.Min.Add(image.Pt((area.Dx()-side)/2, (area.Dy()-side)/2))
	dst := image.NewRGBA(image.Rect(0, 0, photoSide, photoSide))
	draw.Draw(dst, dst.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	draw.ApproxBiLinear.Scale(dst, dst.Bounds(), src, image.Rectangle{Min: corner, Max: corner.Add(image.Pt(side, side))}, draw.Over, nil)
	var out bytes.Buffer
	err = jpeg.Encode(&out, dst, &jpeg.Options{Quality: 90})
	return out.Bytes(), err
}
