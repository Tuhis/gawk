package transport

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
)

// A failed pod-to-pod POST is logged by its callers, and its URL carries the
// cluster PSK: the error keeps the cause and drops the URL.
func TestPodPostErrorsNeverCarryThePSK(t *testing.T) {
	const psk = "fleet-psk"
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	const addr = "127.0.0.1:1"

	_, err := newCameraPoster("localhost", psk, nil)(ctx, addr, "/internal/camera/x?gen=1", cameraRPC{Op: cameraOpEnd})
	if !errors.Is(err, context.Canceled) || strings.Contains(err.Error(), psk) {
		t.Errorf("camera call error = %v, want the cancellation without the PSK", err)
	}
	err = newRoomVoucher("localhost", psk, nil)(ctx, addr, "lan", 1, roomVouchRequest{})
	if !errors.Is(err, roomsrv.ErrUnavailable) || strings.Contains(err.Error(), psk) {
		t.Errorf("room vouch error = %v, want ErrUnavailable without the PSK", err)
	}
}

// An address that doesn't parse fails before anything is dialed, with an
// error that quotes the whole URL: no internal dial may pass that on.
func TestMalformedPodAddressErrorsNeverCarryThePSK(t *testing.T) {
	const psk, addr = "fleet-psk", "bad host:4433"
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	dials := map[string]func() error{
		"camera call": func() error {
			_, err := newCameraPoster("localhost", psk, nil)(ctx, addr, "/internal/camera/x?gen=1", cameraRPC{Op: cameraOpEnd})
			return err
		},
		"room vouch": func() error {
			return newRoomVoucher("localhost", psk, nil)(ctx, addr, "lan", 1, roomVouchRequest{})
		},
		"room proxy": func() error {
			_, _, err := newRoomProxyDialer("localhost", psk, nil)(ctx, addr, "/internal/room/x?gen=1")
			return err
		},
		"edge": func() error {
			_, err := newEdgeDialer("localhost", psk, nil, log)(ctx, addr, "/internal/subscribe/x?gen=1")
			return err
		},
		"voice observer": func() error {
			_, err := newVoiceObserverDialer(addr, "localhost", psk, nil)(ctx)
			return err
		},
	}
	for name, dial := range dials {
		err := dial()
		if err == nil || strings.Contains(err.Error(), psk) || !strings.Contains(err.Error(), "invalid character") {
			t.Errorf("%s error = %v, want the cause without the PSK", name, err)
		}
	}
}
