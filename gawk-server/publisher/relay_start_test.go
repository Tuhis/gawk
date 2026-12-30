package publisher_test

import (
	"net"
	"sync"
	"testing"
)

// startRelay picks the relay's ports before the relay binds them, so another
// process (a parallel test's relay, an ephemeral socket) can take a port in
// between. CI hit it twice in one PR (2026-12, the ops port: "bind: address
// already in use", and the test then dialled a relay that never started).
// A port taken on the first try must cost a retry, not the test.
func TestStartRelaySurvivesATakenPort(t *testing.T) {
	t.Parallel()
	squat, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer squat.Close()
	taken := squat.LocalAddr().(*net.UDPAddr).Port

	var once sync.Once
	pick := func(t *testing.T) int {
		first := false
		once.Do(func() { first = true })
		if first {
			return taken
		}
		return freePort(t)
	}
	relayURL, opsAddr := startRelayWith(t, pick)
	if relayURL == "" || opsAddr == "" {
		t.Fatal("no relay")
	}
	st := fetchStatusz(t, opsAddr)
	if st.Totals.Broadcasts != 0 {
		t.Errorf("a fresh relay reports %d broadcasts", st.Totals.Broadcasts)
	}
}
