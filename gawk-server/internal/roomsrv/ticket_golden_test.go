package roomsrv

import (
	"encoding/hex"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Any pod of a fleet verifies a ticket another minted, so a mixed-version
// fleet depends on these exact bytes.
func TestTicketBytesAreStable(t *testing.T) {
	key := make([]byte, 32)
	var nonce [wire.CameraNonceSize]byte
	for i := range key {
		key[i] = byte(i)
	}
	for i := range nonce {
		nonce[i] = byte(0xa0 + i)
	}
	expiry := time.UnixMilli(1_800_000_000_000)
	camera, err := MintCameraTicket(key, CameraTicket{
		Kind: CameraTicketPublish, Code: "5up4xw", Participant: 7, Nonce: nonce, Epoch: 42, Expiry: expiry,
	})
	if err != nil {
		t.Fatal(err)
	}
	share, err := MintShareTicket(key, ShareTicket{
		Code: "5up4xw", Participant: 7, Nonce: nonce, Epoch: 42, Expiry: expiry,
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name string
		got  []byte
		want string
	}{
		{"camera", camera, "0101063575703478770007a0a1a2a3a4a5a6a7a8a9aaabacadaeaf000000000000002a000001a3185c50008d18c2ae12eadacb319350e23ede8d819494127ca2e6c126e66fc83eaa2847eb"},
		{"share", share, "01063575703478770007a0a1a2a3a4a5a6a7a8a9aaabacadaeaf000000000000002a000001a3185c50008e5080b1edeb7f0d6b49b9c173774c82d93d756dab6103b76810cccf0857e9d3"},
	} {
		if got := hex.EncodeToString(tc.got); got != tc.want {
			t.Errorf("%s ticket = %s, want %s", tc.name, got, tc.want)
		}
	}
}
