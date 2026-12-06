package transport

// R91 CL3 (docs/95 D13, §5.3) over real QUIC, against a fake bridge: the
// relay asks for a private channel on Observe and on Accepted, reads the
// answer from each session link's Joined, and tells the room's voice
// participants with the out-of-sequence VoicePrivacy. The registry tests
// (internal/roomsrv/voice_privacy_test.go) cover the aggregate in full.

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/voice"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// startCallVoiceRelay is a relay with rooms, cameras, calls and voice
// against b.
func startCallVoiceRelay(t *testing.T, ctx context.Context, b *fakeBridge) *callRelay {
	t.Helper()
	cfg := voiceConfig(b.addr)
	cfg.RoomCameras, cfg.MaxRoomCameras = true, 8
	port, clientTLS, r, _, srv := startTestServerCfgLogSrv(t, ctx, cfg, discardLog)
	opts := roomsrv.Options{Broadcasts: srv.RoomBroadcasts(), Obfuscate: r.ObfuscateID, Log: discardLog, EmptyGrace: time.Hour,
		Voice: roomsrv.VoiceOptions{Enabled: true, PublicURL: cfg.VoiceBridgePublicURL, TicketSecret: []byte(cfg.VoiceTicketSecret),
			MaxRooms: cfg.VoiceMaxRooms, MaxUsersPerRoom: cfg.VoiceMaxUsersPerRoom},
		OnVoiceChanged: srv.VoiceChanged}
	callsOn(&opts)
	wireCameraHooks(&opts, srv)
	reg := roomsrv.NewRegistry(opts)
	srv.SetRooms(reg)
	fastVoiceManager(srv)
	srv.StartVoice(ctx, VoiceBridgeOptions{Addr: b.addr, ServerName: "localhost", RootCAs: b.pool})
	return &callRelay{port: port, tls: clientTLS, srv: srv, reg: reg}
}

// nextPrivacy reads to the next VoicePrivacy and returns its value, checking
// that it carries seq without having taken one.
func nextPrivacy(t *testing.T, c *roomClient, seq uint32) bool {
	t.Helper()
	e := c.nextVoice(t, wire.RoomEventVoicePrivacy)
	if e.Seq != seq {
		t.Fatalf("voice privacy at seq %d, want the room's current seq %d", e.Seq, seq)
	}
	return e.VoicePrivacyFlags&wire.RoomVoicePrivacyFlagPrivate != 0
}

func TestCallVoicePrivacyOverTheLinks(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	b := startFakeBridge(t)
	relay := startCallVoiceRelay(t, ctx, b)

	// A call: the observer link's Observe asks for a private channel.
	creator := helloCaps(t, ctx, dial(t, ctx, relay.url("/room/new?call=1"), relay.tls), "ann", wire.RoomCapVoice|wire.RoomCapCamera)
	st := creator.nextState(t)
	if st.Caps != wire.RoomCapVoice|wire.RoomCapCamera {
		t.Fatalf("caps = 0x%02x", st.Caps)
	}
	// After the RoomState: the voice roster, the voice privacy, the camera
	// roster, all at the state's seq.
	for _, kind := range []uint8{wire.RoomEventVoiceRosterUpdated, wire.RoomEventVoicePrivacy, wire.RoomEventCameraRosterUpdated} {
		e, err := wire.ParseRoomEvent(creator.next(t))
		if err != nil || e.Kind != kind || e.Seq != st.Seq || e.VoicePrivacyFlags != 0 {
			t.Fatalf("after RoomState: %+v, %v; want kind 0x%02x at seq %d", e, err, kind, st.Seq)
		}
	}
	obs := b.nextLink(t)
	if !obs.observe.Private || !obs.observe.Temporary {
		t.Fatalf("observe = %+v, want private and temporary", obs.observe)
	}
	code := strings.ToLower(st.Code)
	// The call is the only voice-live room until the last part of the test.
	row := func() roomsrv.RoomStats { return voiceStats(relay.reg) }
	// The observer's roster says private; the relay does not count it.
	obs.roster(t, voice.Message{Available: true, Private: true})
	waitFor(t, 5*time.Second, func() bool { return row().VoiceObserver == "available" }, "observer available")
	if r := row(); !r.VoicePrivateRequested || r.VoicePrivate {
		t.Fatalf("stats row = %+v: private from the observer's roster", r)
	}

	// The session link's Accepted asks too; its Joined answers.
	linkURL := relay.url(fmt.Sprintf("/internal/voice/%s?psk=%s", code, testVoicePSK))
	al, acc := register(t, ctx, linkURL, relay.tls, voiceTicket(t, creator), "198.51.100.7:50000")
	if acc.Type != voice.TypeAccepted || !acc.Private || !acc.Temporary {
		t.Fatalf("accepted = %+v, want private and temporary", acc)
	}
	al.send(t, voice.Message{Type: voice.TypeJoined, Session: 5, Name: "ann [web]", Private: true})
	if !nextPrivacy(t, creator, st.Seq) {
		t.Fatal("not private after the only session joined private")
	}

	// A guest is told after its own RoomState. Its join is the next
	// sequenced event the creator sees: the privacy events took no seq.
	guest := helloCaps(t, ctx, dial(t, ctx, relay.url("/room/"+st.Code), relay.tls), "bea", wire.RoomCapVoice)
	gst := guest.nextState(t)
	if gst.Seq != st.Seq+1 || !nextPrivacy(t, guest, gst.Seq) {
		t.Fatalf("guest state seq %d after %d, or not told private", gst.Seq, st.Seq)
	}
	if e := creator.nextEvent(t, wire.RoomEventParticipantJoined); e.Seq != st.Seq+1 {
		t.Fatalf("joined seq %d, want %d", e.Seq, st.Seq+1)
	}
	// The guest's session is hosted by a bridge pod that does not know the
	// field: its Joined never says private, so the room is not.
	gl, _ := register(t, ctx, linkURL, relay.tls, voiceTicket(t, guest), "198.51.100.8:50000")
	gl.send(t, voice.Message{Type: voice.TypeJoined, Session: 6, Name: "bea [web]"})
	if nextPrivacy(t, creator, gst.Seq) || nextPrivacy(t, guest, gst.Seq) {
		t.Fatal("private with a joined session that never said so")
	}
	// That session link is lost: the room is private again.
	_ = gl.sess.CloseWithError(0, "")
	if !nextPrivacy(t, creator, gst.Seq) || !nextPrivacy(t, guest, gst.Seq) {
		t.Fatal("not private again after the not-private session's link was lost")
	}
	// The bridge reports the last session Left: nobody is in voice.
	al.send(t, voice.Message{Type: voice.TypeLeft, CloseCode: wire.CloseCodeVoiceUnavailable, Reason: "channel removed"})
	if nextPrivacy(t, creator, gst.Seq) {
		t.Fatal("private with nobody in voice")
	}
	if r := row(); !r.VoicePrivateRequested || r.VoicePrivate || r.VoiceSessions != 0 {
		t.Fatalf("stats row = %+v", r)
	}

	// A dynamic room without cameras on the same relay: no request on its
	// Observe, and no privacy event after its RoomState.
	pub, id, tokenHex := dialPublisherHandshake(t, ctx, relay.port, relay.tls)
	defer pub.CloseWithError(0, "")
	plain := openVoiceControl(t, ctx, relay.url(fmt.Sprintf("/room/new?broadcast=%s&resume=%s&voice=1", id, tokenHex)), relay.tls, "cy")
	pst := plain.nextState(t)
	if pst.Caps != wire.RoomCapVoice {
		t.Fatalf("plain voice room caps = 0x%02x", pst.Caps)
	}
	if obs2 := b.nextLink(t); obs2.observe.Private || !obs2.observe.Temporary {
		t.Fatalf("observe of a room without cameras = %+v", obs2.observe)
	}
	// A resync's answer is state, then the roster, then nothing voice: the
	// next record after those is the answer to the command behind it.
	plain.nextVoice(t, wire.RoomEventVoiceRosterUpdated)
	plain.command(t, wire.RoomCommand{Kind: wire.RoomCommandResync})
	plain.command(t, wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
	plain.nextState(t)
	for {
		e, err := wire.ParseRoomEvent(plain.next(t))
		if err != nil {
			t.Fatal(err)
		}
		if e.Kind == wire.RoomEventVoicePrivacy {
			t.Fatalf("voice privacy in a room without cameras: %+v", e)
		}
		if e.Kind == wire.RoomEventCommandRejected {
			break
		}
	}
}

// A participant whose control session is proxied from another pod gets the
// VoicePrivacy the home sends, as it gets the voice roster: the proxy pipes
// the home's records without reading them.
func TestVoicePrivacyReachesAProxiedParticipant(t *testing.T) {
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
	if st.Caps != wire.RoomCapVoice|wire.RoomCapCamera {
		t.Fatalf("caps = 0x%02x", st.Caps)
	}
	if nextPrivacy(t, ann, st.Seq) {
		t.Fatal("private before any voice session")
	}
	code := strings.ToLower(st.Code)
	obs := f.voiceBridge.nextLink(t)
	if !obs.observe.Private || !obs.observe.Temporary || obs.observe.Code != code {
		t.Fatalf("observe = %+v", obs.observe)
	}
	obs.roster(t, voice.Message{Available: true})
	waitFor(t, 5*time.Second, func() bool { return voiceStats(a.reg).VoiceObserver == "available" }, "observer available")
	awaitRoomOn(t, code, "pod-a", 1, a, b)

	// Bea dials pod-b and is proxied home: not private yet, said after her
	// RoomState.
	bea := helloCaps(t, ctx, dial(t, ctx, b.url("/room/"+st.Code), f.clientTLS), "bea", wire.RoomCapVoice)
	bst := bea.nextState(t)
	if rows := roomStatszRows(t, ctx, b, f.clientTLS); len(rows) != 1 {
		t.Fatalf("pod-b rooms = %+v, want the one proxy row", rows)
	} else {
		for _, row := range rows {
			if row.Role != "proxy" {
				t.Fatalf("pod-b row = %+v, want a proxy", row)
			}
		}
	}
	if nextPrivacy(t, bea, bst.Seq) {
		t.Fatal("private before any voice session")
	}
	// Her voice session registers through pod-b's session link route and
	// joins private: both participants are told, at the room's seq.
	l, acc := register(t, ctx, b.url("/internal/voice/"+code+"?psk="+testVoicePSK), f.clientTLS, voiceTicket(t, bea), "198.51.100.1:1")
	if acc.Type != voice.TypeAccepted || !acc.Private {
		t.Fatalf("accepted = %+v, want private", acc)
	}
	l.send(t, voice.Message{Type: voice.TypeJoined, Session: 4, Name: "bea [web]", Private: true})
	if !nextPrivacy(t, bea, bst.Seq) || !nextPrivacy(t, ann, bst.Seq) {
		t.Fatal("not private after the only session joined private")
	}
	// The home's /statusz row carries both bits.
	var home roomsrv.RoomStats
	for _, row := range roomStatszRows(t, ctx, a, f.clientTLS) {
		if row.Role == "home" {
			home = row
		}
	}
	if !home.VoicePrivateRequested || !home.VoicePrivate {
		t.Fatalf("home /statusz row = %+v", home)
	}
}
