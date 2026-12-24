// Package location describes the delivery point that a person confirmed on a
// map. The coordinates come from a client, so they never prove a real place.
package location

import (
	"errors"
	"math"
	"time"
)

const (
	// GPS is a device position that the person confirmed without moving the pin.
	GPS = "gps"
	// Manual is a pin that the person placed on the map.
	Manual = "manual"
)

// Statuses of the address of a delivery.
const (
	Confirmed = "confirmed"
	// Approximate is a confirmed device position with a poor accuracy.
	Approximate = "approximate"
	// Unconfirmed means that only the text of the address is known.
	Unconfirmed = "unconfirmed"
)

// approximateFrom is the accuracy in meters after which a position can be at
// another house or street.
const approximateFrom = 100

// ErrInvalid never contains the coordinates, because errors reach the logs.
var ErrInvalid = errors.New("invalid delivery location")

// Input is a point in a request. Other data of the device, for example the
// altitude or the speed, is not a part of it.
type Input struct {
	Lat    *float64 `json:"lat"`
	Lng    *float64 `json:"lng"`
	Source string   `json:"source"`
	// Accuracy is the radius in meters. Only a GPS point can have it.
	Accuracy *float64 `json:"accuracy,omitempty"`
	// Confirmed is true after the person accepted the pin on the map.
	Confirmed bool `json:"confirmed"`
}

// Point is a confirmed point as the database stores it.
type Point struct {
	Lat      float64  `json:"lat"`
	Lng      float64  `json:"lng"`
	Source   string   `json:"source"`
	Accuracy *float64 `json:"accuracy,omitempty"`
	// ConfirmedAt is the time of the server.
	ConfirmedAt time.Time `json:"confirmed_at"`
}

func round(v, digits float64) float64 { return math.Round(v*digits) / digits }

// Confirm checks the input. It returns nil for a request without a point.
func (in *Input) Confirm(now time.Time) (*Point, error) {
	if in == nil {
		return nil, nil
	}
	if in.Lat == nil || in.Lng == nil || !in.Confirmed || in.Source != GPS && in.Source != Manual {
		return nil, ErrInvalid
	}
	// Six decimals are about ten centimeters.
	p := &Point{Lat: round(*in.Lat, 1e6), Lng: round(*in.Lng, 1e6), Source: in.Source, ConfirmedAt: now.UTC().Truncate(time.Second)}
	// A NaN is not in the range either. 0,0 is the value of a missing position.
	if !(math.Abs(p.Lat) <= 90 && math.Abs(p.Lng) <= 180) || p.Lat == 0 && p.Lng == 0 {
		return nil, ErrInvalid
	}
	if a := in.Accuracy; a != nil {
		if in.Source != GPS || !(*a >= 0 && *a <= 1e6) {
			return nil, ErrInvalid
		}
		meters := round(*a, 10)
		p.Accuracy = &meters
	}
	return p, nil
}

// Status tells the staff how far they can trust the point.
func (p *Point) Status() string {
	switch {
	case p == nil:
		return Unconfirmed
	case p.Accuracy != nil && *p.Accuracy > approximateFrom:
		return Approximate
	}
	return Confirmed
}

// View is the point in an answer. An unconfirmed address has no coordinates.
type View struct {
	Status string `json:"status"`
	*Point
}

// Show returns nil for a pickup, which has no delivery point.
func Show(p *Point, delivery bool) *View {
	if !delivery {
		return nil
	}
	return &View{Status: p.Status(), Point: p}
}
