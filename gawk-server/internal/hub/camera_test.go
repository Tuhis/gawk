package hub

import (
	"testing"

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

// StopBroadcast ends a broadcast with 4014 to everyone on it, a live
// publisher included: how the room's home ends a camera (§5.2 step 8).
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
	if _, err := r.Subscribe(id, viewer); err != nil {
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
