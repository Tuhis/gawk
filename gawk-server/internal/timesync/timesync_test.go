package timesync

import "testing"

func TestLowestRTTOfTheWindowWins(t *testing.T) {
	var e Estimator
	if _, _, ok := e.Best(); ok {
		t.Fatal("an empty estimator has a best sample")
	}
	e.Record(1000, 5000, 1400) // rtt 400, offset 5000-1200 = 3800
	e.Record(2000, 6100, 2100) // rtt 100, offset 6100-2050 = 4050
	e.Record(3000, 7000, 3300) // rtt 300
	off, rtt, ok := e.Best()
	if !ok || rtt != 100 || off != 4050 {
		t.Fatalf("Best = %d, %d, %v; want 4050, 100, true", off, rtt, ok)
	}

	// An impossible exchange is ignored.
	e.Record(5000, 9000, 4000)
	if _, rtt, _ := e.Best(); rtt != 100 {
		t.Fatalf("a reply that arrived before it was sent changed the estimate (rtt %d)", rtt)
	}

	// The window slides: SampleWindow slower samples push the fast one out.
	for i := range uint64(SampleWindow) {
		e.Record(10_000+i*1000, 20_000+i*1000, 10_500+i*1000)
	}
	if _, rtt, _ := e.Best(); rtt != 500 {
		t.Fatalf("rtt = %d after the fast sample left the window, want 500", rtt)
	}
}
