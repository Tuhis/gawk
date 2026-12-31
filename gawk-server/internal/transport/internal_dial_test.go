package transport

import (
	"context"
	"errors"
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
