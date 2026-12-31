package bridge

import (
	"testing"

	"github.com/Tuhis/gawk/gawk-mumble-bridge/internal/mumble"
	"github.com/Tuhis/gawk/gawk-mumble-bridge/internal/murmurice"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// A user's badges must not depend on whether the roster came over Ice.
func TestRoomFlagsSameOverIce(t *testing.T) {
	for _, tc := range []struct {
		name string
		u    mumble.User
		ice  murmurice.User
		want uint8
	}{
		{"none", mumble.User{}, murmurice.User{}, 0},
		{"mute", mumble.User{Mute: true}, murmurice.User{Mute: true}, wire.RoomVoiceUserMute},
		{"deaf", mumble.User{Deaf: true}, murmurice.User{Deaf: true}, wire.RoomVoiceUserDeaf},
		{"suppress", mumble.User{Suppress: true}, murmurice.User{Suppress: true}, wire.RoomVoiceUserSuppressed},
		{"self mute", mumble.User{SelfMute: true}, murmurice.User{SelfMute: true}, wire.RoomVoiceUserSelfMute},
		{"self deaf", mumble.User{SelfDeaf: true}, murmurice.User{SelfDeaf: true}, wire.RoomVoiceUserSelfDeaf},
	} {
		if got := roomFlags(tc.u); got != tc.want {
			t.Errorf("%s: roomFlags = %#x, want %#x", tc.name, got, tc.want)
		}
		if got := iceRoomFlags(tc.ice); got != tc.want {
			t.Errorf("%s: iceRoomFlags = %#x, want %#x", tc.name, got, tc.want)
		}
	}
}
