package transport

import (
	"errors"
	"io"
	"testing"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// The home's close code must reach a proxied participant however the copy
// from the home ended. The home's CloseWithError resets its streams and
// queues the close capsule; the reset can arrive first, so the copy ends
// with a stream error or EOF and the code is only on the session.
// TestStaticRoomCRIsJoinableOnBothPods caught this as an occasional 4002
// where 4007 was sent (CI, 2026-12-07).
func TestUpstreamSessionErrorReadsTheSessionWhenTheStreamEndedFirst(t *testing.T) {
	ended := &webtransport.SessionError{ErrorCode: webtransport.SessionErrorCode(wire.CloseCodeRoomEnded), Message: "room ended", Remote: true}
	for _, streamErr := range []error{io.EOF, &webtransport.StreamError{ErrorCode: 0, Remote: true}, nil} {
		got := upstreamSessionError(streamErr, func() error { return ended })
		if got == nil || uint32(got.ErrorCode) != wire.CloseCodeRoomEnded {
			t.Fatalf("copy ended with %v: session error = %v, want 4007 from the session", streamErr, got)
		}
	}
}

func TestUpstreamSessionErrorPrefersTheCopysOwn(t *testing.T) {
	own := &webtransport.SessionError{ErrorCode: webtransport.SessionErrorCode(wire.CloseCodeRoomEnded)}
	got := upstreamSessionError(own, func() error { t.Fatal("asked the session although the copy carried the code"); return nil })
	if got != own {
		t.Fatalf("got %v, want the copy's own session error", got)
	}
}

func TestUpstreamSessionErrorWithoutACodeIsNil(t *testing.T) {
	for _, closeErr := range []error{nil, errors.New("connection lost")} {
		if got := upstreamSessionError(io.EOF, func() error { return closeErr }); got != nil {
			t.Fatalf("session closed with %v: got %v, want nil (the caller's non-terminal default)", closeErr, got)
		}
	}
}
