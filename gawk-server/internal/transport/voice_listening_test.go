package transport

// R91 CL11 (docs/95 OD15) over real QUIC: a session link's Joined says the
// browser is listen-only, and the room's voice participants are told with
// the out-of-sequence VoiceListening, a proxied one included. The registry
// tests (internal/roomsrv/voice_listening_test.go) cover the set in full.

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/voice"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// nextListening reads to the next VoiceListening and returns its set,
// checking that it carries seq without having taken one.
func nextListening(t *testing.T, c *roomClient, seq uint32) []uint16 {
	t.Helper()
	e := c.nextVoice(t, wire.RoomEventVoiceListening)
	if e.Seq != seq {
		t.Fatalf("voice listening at seq %d, want the room's current seq %d", e.Seq, seq)
	}
	return e.VoiceListening
}

func TestVoiceListeningOverTheLinksAndThroughAProxy(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	f := newRoomFleet(t)
	f.cameras = true
	f.voiceBridge = startFakeBridge(t)
	a := f.startRoomPod(t, ctx, "pod-a")
	b := f.startRoomPod(t, ctx, "pod-b")

	// A dynamic room with cameras and voice, minted and homed on pod-a.
	pub, id, tokenHex := dialPublisherHandshake(t, ctx, a.port, f.clientTLS)
	defer pub.CloseWithError(0, "")
	ann := helloCaps(t, ctx, dial(t, ctx, a.url("/room/new?broadcast="+id+"&resume="+tokenHex+"&voice=1&cameras=1"), f.clientTLS), "ann",
		wire.RoomCapVoice|wire.RoomCapCamera)
	st := ann.nextState(t)
	// Nobody is listening: the state is followed by the roster, the privacy
	// and the camera roster, with no VoiceListening among them.
	for _, kind := range []uint8{wire.RoomEventVoiceRosterUpdated, wire.RoomEventVoicePrivacy, wire.RoomEventCameraRosterUpdated} {
		e, err := wire.ParseRoomEvent(ann.next(t))
		if err != nil || e.Kind != kind || e.Seq != st.Seq {
			t.Fatalf("after RoomState: %+v, %v; want kind 0x%02x at seq %d", e, err, kind, st.Seq)
		}
	}
	code := strings.ToLower(st.Code)
	obs := f.voiceBridge.nextLink(t)
	obs.roster(t, voice.Message{Available: true})
	waitFor(t, 5*time.Second, func() bool { return voiceStats(a.reg).VoiceObserver == "available" }, "observer available")
	awaitRoomOn(t, code, "pod-a", 1, a, b)

	// Bea dials pod-b and is proxied home.
	bea := helloCaps(t, ctx, dial(t, ctx, b.url("/room/"+st.Code), f.clientTLS), "bea", wire.RoomCapVoice)
	bst := bea.nextState(t)
	linkURL := b.url("/internal/voice/" + code + "?psk=" + testVoicePSK)

	// Her voice session joins listen-only: both participants are told who,
	// at the room's seq.
	l, acc := register(t, ctx, linkURL, f.clientTLS, voiceTicket(t, bea), "198.51.100.1:1")
	if acc.Type != voice.TypeAccepted {
		t.Fatalf("accepted = %+v", acc)
	}
	l.send(t, voice.Message{Type: voice.TypeJoined, Session: 4, Name: "bea [web]", Private: true, ListenOnly: true})
	for who, c := range map[string]*roomClient{"bea": bea, "ann": ann} {
		if got := nextListening(t, c, bst.Seq); len(got) != 1 || got[0] != bst.YourID {
			t.Fatalf("%s was told %v, want [%d]", who, got, bst.YourID)
		}
	}

	// Someone who joins now hears it after their own RoomState; their join
	// is the next sequenced event, so the listening events took no seq.
	cy := helloCaps(t, ctx, dial(t, ctx, a.url("/room/"+st.Code), f.clientTLS), "cy", wire.RoomCapVoice)
	cst := cy.nextState(t)
	if cst.Seq != bst.Seq+1 {
		t.Fatalf("cy's state seq %d after %d", cst.Seq, bst.Seq)
	}
	if got := nextListening(t, cy, cst.Seq); len(got) != 1 || got[0] != bst.YourID {
		t.Fatalf("a late joiner was told %v, want [%d]", got, bst.YourID)
	}

	// She unmutes: the app opens a new voice session with a microphone
	// (docs/95 D7). Its Register replaces the listening one, and the mark
	// is taken back before the new session has joined.
	l2, acc2 := register(t, ctx, linkURL, f.clientTLS, voiceTicket(t, bea), "198.51.100.1:1")
	if acc2.Type != voice.TypeAccepted {
		t.Fatalf("accepted = %+v", acc2)
	}
	for who, c := range map[string]*roomClient{"bea": bea, "ann": ann, "cy": cy} {
		if got := nextListening(t, c, cst.Seq); len(got) != 0 {
			t.Fatalf("%s was told %v after the unmute, want nobody", who, got)
		}
	}
	// A Joined without the field (also what a bridge before CL11 sends)
	// marks nobody: the next voice record ann sees after it is the roster
	// the observer then reports, not a VoiceListening.
	l2.send(t, voice.Message{Type: voice.TypeJoined, Session: 5, Name: "bea [web]", Private: true})
	waitFor(t, 5*time.Second, func() bool { return voiceStats(a.reg).VoicePrivate }, "the new session joined")
	obs.roster(t, voice.Message{Available: true, Users: []voice.User{{Session: 5, Name: "bea [web]"}}})
	for {
		e, err := wire.ParseRoomEvent(ann.next(t))
		if err != nil {
			t.Fatal(err)
		}
		if e.Kind == wire.RoomEventVoiceListening {
			t.Fatalf("a voice listening event after a Joined that did not say listen-only: %+v", e)
		}
		if e.Kind == wire.RoomEventVoiceRosterUpdated && len(e.VoiceRoster) == 1 {
			if v := e.VoiceRoster[0]; v.Kind != wire.RoomVoiceKindGawk || v.ParticipantID != bst.YourID {
				t.Fatalf("roster entry = %+v", v)
			}
			break
		}
	}
}
