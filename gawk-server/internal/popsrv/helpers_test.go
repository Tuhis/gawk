package popsrv

import (
	"io"
	"log/slog"
	"net"
	"testing"
	"time"
)

// The in-package tests' own small helpers. The fleet harness lives in
// popsrvtest, which imports this package, so tests in here cannot use it;
// the tests that need a fleet are in package popsrv_test.

const popName = "assembly-2026"

// WaitFor polls cond for up to 10 s.
func WaitFor(t testing.TB, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// listenUDP is popsrvtest.ListenUDP, which this package's own tests cannot
// import.
func listenUDP(t testing.TB) *net.UDPConn {
	t.Helper()
	conn, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return conn
}

func harnessLog(testing.TB) *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}
