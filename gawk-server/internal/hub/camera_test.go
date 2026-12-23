package hub

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/events"
	"github.com/Tuhis/gawk/gawk-server/screening"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R89 (docs/93 D8, D12, §5.2): a camera is an ordinary broadcast whose hub
// knows the room it belongs to from the moment it exists, on an origin and
// on an edge alike. It counts toward MaxBroadcasts, is labelled in both
// snapshots, and its origin hub caps what the publisher sends.
func TestCameraHubIsMarkedLabelledAndCounted(t *testing.T) {
	r := NewRegistry(discardLog, Options{MaxBroadcasts: 2})
	camID, camPub, err := r.StartCameraPublish("faces", 0)
	if err != nil {
		t.Fatal(err)
	}
	defer camPub.Close()
	streamID, streamPub, err := r.StartPublish("")
	if err != nil {
		t.Fatal(err)
	}
	defer streamPub.Close()

	if room, ok := r.CameraRoom(camID); !ok || room != "faces" {
		t.Fatalf("CameraRoom(camera) = %q, %v", room, ok)
	}
	if _, ok := r.CameraRoom(streamID); ok {
		t.Fatal("a stream is a camera")
	}
	if _, ok := r.CameraRoom("ZZZZZZ"); ok {
		t.Fatal("an unknown ID is a camera")
	}
	st := r.Stats().Broadcasts
	if st[r.ObfuscateID(camID)].Kind != KindCamera || st[r.ObfuscateID(streamID)].Kind != "" {
		t.Fatalf("kinds: camera %q, stream %q", st[r.ObfuscateID(camID)].Kind, st[r.ObfuscateID(streamID)].Kind)
	}
	for _, row := range r.AdminStats() {
		wantKind, wantRoom := "", ""
		if row.ID == camID {
			wantKind, wantRoom = KindCamera, "faces"
		}
		if row.Kind != wantKind || row.CameraRoom != wantRoom {
			t.Fatalf("admin row %+v", row)
		}
	}
	// A camera took one of the two broadcast slots.
	if _, _, err := r.StartCameraPublish("faces", 0); err != ErrMaxBroadcasts {
		t.Fatalf("a third broadcast: %v, want ErrMaxBroadcasts", err)
	}
	if _, _, err := r.StartPublish(""); err != ErrMaxBroadcasts {
		t.Fatalf("a third broadcast: %v, want ErrMaxBroadcasts", err)
	}
}

// An edge hub is marked as it is created: there is no moment at which a
// viewer could find it unmarked. An existing hub keeps its own mark.
func TestEdgeHubOfACameraIsMarkedAtCreation(t *testing.T) {
	r := NewRegistry(discardLog, Options{})
	if _, pub, err := r.EdgePublishCamera("ABCDEF", "faces"); err != nil {
		t.Fatal(err)
	} else {
		defer pub.Close()
	}
	if room, ok := r.CameraRoom("abcdef"); !ok || room != "faces" {
		t.Fatalf("edge hub: %q, %v", room, ok)
	}
	if st := r.Stats().Broadcasts[r.ObfuscateID("ABCDEF")]; st.Kind != KindCamera || st.Role != "edge" {
		t.Fatalf("edge row = %+v", st)
	}
	// A stream's edge pull, through the same call with no room.
	if _, pub, err := r.EdgePublishCamera("QWERTY", ""); err != nil {
		t.Fatal(err)
	} else {
		defer pub.Close()
	}
	if _, ok := r.CameraRoom("QWERTY"); ok {
		t.Fatal("a stream's edge hub is a camera")
	}
}

// StopBroadcast ends a broadcast with 4014 to everyone watching: how the
// room's home ends a camera (§5.2 step 8). A live publisher gets 4000, as
// the relay never sends 4014 to a publisher (wire.go).
func TestStopBroadcastClosesWith4014(t *testing.T) {
	r := NewRegistry(discardLog, Options{})
	id, pub, err := r.StartCameraPublish("faces", 0)
	if err != nil {
		t.Fatal(err)
	}
	pubConn := &fakePublisherConn{}
	if !pub.BindConn(pubConn) {
		t.Fatal("BindConn")
	}
	viewer := &fakeSender{}
	if _, err := r.Subscribe(id, viewer, SubscribeSpec{}); err != nil {
		t.Fatal(err)
	}
	if !r.StopBroadcast(id) {
		t.Fatal("StopBroadcast removed nothing")
	}
	viewer.mu.Lock()
	code, closed := viewer.closeCode, viewer.closed
	viewer.mu.Unlock()
	if !closed || code != wire.CloseCodeBroadcasterStopped {
		t.Fatalf("viewer closed=%v code=%d, want 4014", closed, code)
	}
	if code, closed := pubConn.getCloseInfo(); !closed || code != wire.CloseCodeBroadcastEnded {
		t.Fatalf("publisher closed=%v code=%d, want 4000", closed, code)
	}
	if _, _, known := r.BroadcastState(id); known {
		t.Fatal("the hub survived")
	}
	if r.StopBroadcast(id) || r.StopBroadcast("!!") {
		t.Fatal("StopBroadcast of nothing reported a removal")
	}
	pub.Close() // a deposed publisher's late Close is a no-op
}

// The ingest cap drops what a camera sends above its rate, datagrams and
// keyframes alike, and counts the bytes; a hub without a cap drops nothing.
func TestCameraIngestCap(t *testing.T) {
	r := NewRegistry(discardLog, Options{})
	id, pub, err := r.StartCameraPublish("faces", 1000) // 1000 B/s, 1000 B burst
	if err != nil {
		t.Fatal(err)
	}
	defer pub.Close()
	junk := make([]byte, 400)
	for i := 0; i < 5; i++ {
		pub.HandleDatagram(junk)
	}
	st := r.Stats().Broadcasts[r.ObfuscateID(id)]
	// Two fit the burst (counted as bad: they are not gawk datagrams); the
	// other three never reached the parser.
	if st.IngestCapDroppedBytes != 1200 || st.BadDatagrams != 2 {
		t.Fatalf("dropped %d bytes, %d bad datagrams; want 1200 and 2", st.IngestCapDroppedBytes, st.BadDatagrams)
	}
	sid, spub, err := r.StartPublish("")
	if err != nil {
		t.Fatal(err)
	}
	defer spub.Close()
	for i := 0; i < 5; i++ {
		spub.HandleDatagram(junk)
	}
	if st := r.Stats().Broadcasts[r.ObfuscateID(sid)]; st.IngestCapDroppedBytes != 0 || st.BadDatagrams != 5 {
		t.Fatalf("a stream was capped: %+v", st)
	}
}

// R89 CM7 (docs/93 D12, OD20): a camera's start and stop are bus events like
// any broadcast's, and every one of them says it is a camera, so a consumer
// that announces streams can skip them without remembering the start. A
// stream's events carry no kind, which is what they carried before R89.
func TestCameraEventsCarryTheKind(t *testing.T) {
	rec := &busRecorder{}
	r := NewRegistry(discardLog, Options{Hooks: Hooks{OnEvent: rec.hook}})
	camID, _, err := r.StartCameraPublish("faces", 0)
	if err != nil {
		t.Fatal(err)
	}
	streamID, _, err := r.StartPublish("")
	if err != nil {
		t.Fatal(err)
	}
	r.PumpViewerCounts(time.Now())
	// The room's home ends a camera with StopBroadcast; the stream is killed.
	if !r.StopBroadcast(camID) {
		t.Fatal("StopBroadcast did not remove the camera")
	}
	if !r.TerminateBroadcast(streamID, uint32(wire.CloseCodeTerminatedByOperator), "x") {
		t.Fatal("terminate did not remove the stream")
	}

	kinds := map[string]map[string]string{} // type → subject → kind
	note := func(typ, subject, kind string) {
		if kinds[typ] == nil {
			kinds[typ] = map[string]string{}
		}
		kinds[typ][subject] = kind
	}
	rec.mu.Lock()
	for _, ev := range rec.evs {
		switch d := ev.Data.(type) {
		case events.BroadcastStartedData:
			note(ev.Type, ev.Subject, d.Kind)
		case events.BroadcastEndedData:
			note(ev.Type, ev.Subject, d.Kind)
		case events.BroadcastViewersData:
			note(ev.Type, ev.Subject, d.Kind)
		}
		// docs/52 D4 and CLAUDE.md: no event names a publisher address. The
		// data types have no field that could; this holds the marshalled
		// form to it for a camera too.
		raw, err := json.Marshal(ev.Data)
		if err != nil {
			t.Fatal(err)
		}
		for _, banned := range []string{"publisherIp", "publisherIP", "remoteAddr", "\"ip\""} {
			if strings.Contains(string(raw), banned) {
				t.Fatalf("%s carries %s: %s", ev.Type, banned, raw)
			}
		}
	}
	rec.mu.Unlock()
	for _, typ := range []string{events.TypeBroadcastStarted, events.TypeBroadcastViewers, events.TypeBroadcastEnded} {
		if got, ok := kinds[typ][camID]; !ok || got != events.BroadcastKindCamera {
			t.Errorf("%s for the camera: kind %q (present %v), want %q", typ, got, ok, events.BroadcastKindCamera)
		}
		if got, ok := kinds[typ][streamID]; !ok || got != "" {
			t.Errorf("%s for the stream: kind %q (present %v), want none", typ, got, ok)
		}
	}
	ended := rec.only(events.TypeBroadcastEnded)
	for _, ev := range ended {
		d := ev.Data.(events.BroadcastEndedData)
		if ev.Subject == camID && d.Reason != events.BroadcastEndedStopped {
			t.Errorf("a camera ended by its room: reason %q, want stopped", d.Reason)
		}
	}
	// A stream's event marshals without the property at all.
	raw, _ := json.Marshal(events.BroadcastStartedData{BroadcastKey: "k", Role: events.RoleOrigin})
	if strings.Contains(string(raw), "kind") {
		t.Fatalf("a stream's broadcast.started carries a kind: %s", raw)
	}
}

// The camera's kind is one word in the three contracts that carry it: the
// hub's label (/statusz, the admin row), the events' data and the screening
// route. They are separate packages on purpose; this holds them equal.
func TestCameraKindIsOneWord(t *testing.T) {
	for contract, word := range map[string]string{
		"events": events.BroadcastKindCamera, "screening": screening.KindCamera,
	} {
		if word != KindCamera {
			t.Errorf("%s spells the camera kind %q, the hub %q", contract, word, KindCamera)
		}
	}
}

// The screening read of a camera says so, and a stream's does not (D23).
func TestScreeningKeyframeCarriesTheKind(t *testing.T) {
	r := NewRegistry(discardLog, Options{})
	camID, camPub, err := r.StartCameraPublish("faces", 0)
	if err != nil {
		t.Fatal(err)
	}
	defer camPub.Close()
	streamID, streamPub, err := r.StartPublish("")
	if err != nil {
		t.Fatal(err)
	}
	defer streamPub.Close()
	for _, p := range []*Publisher{camPub, streamPub} {
		ingestKeyframe(t, p, keyframeMsg(t, 7, "avc1.42E02A", "idr-payload"))
	}
	if f, ok := r.ScreeningKeyframe(camID); !ok || f.Kind != KindCamera {
		t.Fatalf("camera keyframe: kind %q, found %v", f.Kind, ok)
	}
	if f, ok := r.ScreeningKeyframe(streamID); !ok || f.Kind != "" {
		t.Fatalf("stream keyframe: kind %q, found %v", f.Kind, ok)
	}
}

// A camera's viewers never read the terminal 4000 for the camera's own end
// (docs/93 §5.2): on a camera, 4000 means only that the viewer's access was
// revoked. Every way the hub ends a camera with the stream code (its
// broadcast grace expiring, a Lease gone, a silent publisher's stall kick)
// closes its subscribers with 4014 instead. The publisher still reads 4000:
// a camera never reconnects (D6). A stream is unchanged.
func TestACameraEndingClosesItsViewersWith4014(t *testing.T) {
	r := NewRegistry(discardLog, Options{})
	viewerCode := func(v *fakeSender) (uint32, bool) {
		v.mu.Lock()
		defer v.mu.Unlock()
		return v.closeCode, v.closed
	}
	for _, tc := range []struct {
		name string
		end  func(id string) bool
	}{
		{"grace or Lease gone", func(id string) bool { r.EndBroadcast(id); _, _, known := r.BroadcastState(id); return !known }},
		{"stall kick", func(id string) bool {
			return r.TerminateBroadcast(id, uint32(wire.CloseCodeBroadcastEnded), "no datagrams from the publisher for 5m")
		}},
	} {
		for _, camera := range []bool{true, false} {
			var (
				id  string
				pub *Publisher
				err error
			)
			if camera {
				id, pub, err = r.StartCameraPublish("faces", 0)
			} else {
				id, pub, err = r.StartPublish("")
			}
			if err != nil {
				t.Fatal(err)
			}
			pubConn := &fakePublisherConn{}
			pub.BindConn(pubConn)
			viewer := &fakeSender{}
			if _, err := r.Subscribe(id, viewer, SubscribeSpec{}); err != nil {
				t.Fatal(err)
			}
			if tc.name != "stall kick" {
				pub.Close() // the grace path needs no live publisher
			}
			if !tc.end(id) {
				t.Fatalf("%s: the hub was not removed", tc.name)
			}
			want := uint32(wire.CloseCodeBroadcastEnded)
			if camera {
				want = wire.CloseCodeBroadcasterStopped
			}
			if code, closed := viewerCode(viewer); !closed || code != want {
				t.Errorf("%s, camera=%v: viewer closed=%v code=%d, want %d", tc.name, camera, closed, code, want)
			}
			if tc.name == "stall kick" {
				if code, closed := pubConn.getCloseInfo(); !closed || code != wire.CloseCodeBroadcastEnded {
					t.Errorf("%s, camera=%v: publisher closed=%v code=%d, want 4000", tc.name, camera, closed, code)
				}
			}
		}
	}
}
