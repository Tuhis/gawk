package api_test

// R103: the room join on GET /broadcasts and the activity feed's state
// (docs/106 BG2, BG4).

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-admin/internal/api"
	"github.com/Tuhis/gawk/gawk-admin/internal/eventbus"
	"github.com/Tuhis/gawk/gawk-admin/internal/kube"
	"github.com/Tuhis/gawk/gawk-admin/internal/relayscan"
	"github.com/Tuhis/gawk/gawk-admin/internal/store"
	"github.com/Tuhis/gawk/gawk-server/rooms"
)

type wireBroadcastRooms struct {
	Broadcasts []struct {
		ID   string `json:"id"`
		Room string `json:"room"`
	} `json:"broadcasts"`
	Rooms []struct {
		Name         string `json:"name"`
		Code         string `json:"code"`
		Kind         string `json:"kind"`
		Key          string `json:"key"`
		Live         bool   `json:"live"`
		Participants *[]struct {
			Nickname string `json:"nickname"`
		} `json:"participants"`
	} `json:"rooms"`
	RoomsKnown bool `json:"roomsKnown"`
	Activity   *struct {
		State string `json:"state"`
	} `json:"activity"`
}

func (w wireBroadcastRooms) roomOf(t *testing.T, id string) string {
	t.Helper()
	for _, b := range w.Broadcasts {
		if b.ID == id {
			return b.Room
		}
	}
	t.Fatalf("no row for %s in %+v", id, w.Broadcasts)
	return ""
}

func (w wireBroadcastRooms) names() []string {
	out := []string{}
	for _, r := range w.Rooms {
		out = append(out, r.Name)
	}
	return out
}

// countingRooms counts CR lists: a healthy fleet must not cost any.
type countingRooms struct {
	*fakeRooms
	lists int
}

func (c *countingRooms) List(ctx context.Context) ([]kube.RoomObject, error) {
	c.lists++
	return c.fakeRooms.List(ctx)
}

func withCountedRooms(c *countingRooms) harnessOption {
	return func(o *api.Options, _ *harness) { o.Rooms, o.Recorder = c, &memoryRecorder{} }
}

func upPod(name string) relayscan.Pod { return relayscan.Pod{Name: name, Reachable: true} }

func scan(pods []relayscan.Pod, ids ...string) relayscan.Snapshot {
	snap := relayscan.Snapshot{Pods: pods, PodsResolved: len(pods)}
	for _, p := range pods {
		if p.Reachable {
			snap.PodsAnswered++
		}
	}
	for _, id := range ids {
		snap.Broadcasts = append(snap.Broadcasts, relayscan.Aggregate{
			ID: id, Key: "key-" + id, PublisherActive: true, OriginPod: "relay-0", StartedAt: time.Now().Add(-time.Hour),
		})
	}
	return snap
}

func room(code, kind string, created time.Time, ids ...string) relayscan.RoomAggregate {
	r := relayscan.RoomAggregate{Pod: "relay-0", Room: relayscan.Room{
		Code: code, Key: "key-" + code, Kind: kind, DisplayCode: code, CreatedAt: created,
		Participants: []relayscan.RoomParticipant{{ID: 1, Nickname: "Alice", ClientKind: "native"}},
	}}
	for _, id := range ids {
		r.Attachments = append(r.Attachments, relayscan.RoomAttachment{BroadcastID: id, Live: true})
	}
	return r
}

func crWith(name, holder, pop string, ids ...string) kube.RoomObject {
	obj := dynamicRoomObject(name, "key-"+name, holder, 0)
	obj.Room.Spec.Pop = pop
	for _, id := range ids {
		obj.Room.Status.Attachments = append(obj.Room.Status.Attachments, rooms.Attachment{BroadcastID: id})
	}
	return obj
}

func getBroadcastRooms(h *harness) wireBroadcastRooms {
	h.t.Helper()
	var out wireBroadcastRooms
	h.decode(http.MethodGet, "/api/v1/broadcasts", nil, http.StatusOK, &out)
	return out
}

func TestBroadcastsNameTheirRooms(t *testing.T) {
	c := &countingRooms{fakeRooms: newFakeRooms()}
	h := newHarnessWithoutPostgres(t, withCountedRooms(c))
	old, recent := time.Now().Add(-time.Hour), time.Now()
	snap := scan([]relayscan.Pod{upPod("relay-0"), upPod("relay-1")}, "AAA222", "BBB333", "CCC444", "DDD555")
	snap.Broadcasts[3].Kind, snap.Broadcasts[3].CameraRoom = "camera", "friday"
	snap.Rooms = []relayscan.RoomAggregate{
		room("olddyn", rooms.KindDynamic, old, "BBB333"),
		room("newdyn", rooms.KindDynamic, recent, "CCC444"),
		room("friday", rooms.KindStatic, old),
		room("nobodystreams", rooms.KindStatic, recent),
	}
	h.fleet.set(snap)

	got := getBroadcastRooms(h)
	for id, want := range map[string]string{"AAA222": "", "BBB333": "olddyn", "CCC444": "newdyn", "DDD555": "friday"} {
		if r := got.roomOf(t, id); r != want {
			t.Errorf("%s is in %q, want %q", id, r, want)
		}
	}
	// Static first, then newest; a room without a stream is not listed.
	if n := got.names(); !slices.Equal(n, []string{"friday", "newdyn", "olddyn"}) {
		t.Errorf("rooms = %v", n)
	}
	r := got.Rooms[0]
	if !r.Live || r.Key != "key-friday" || r.Participants == nil || (*r.Participants)[0].Nickname != "Alice" {
		t.Errorf("room = %+v", r)
	}
	if !got.RoomsKnown {
		t.Error("a complete scan left roomsKnown false")
	}
	if c.lists != 0 {
		t.Errorf("a healthy fleet cost %d Room CR lists, want 0", c.lists)
	}
	if got.Activity != nil {
		t.Errorf("activity = %+v with no bus", got.Activity)
	}
}

// The room's home pod is down, an edge still carries its stream: the CR names
// the room, and who is there is unknown.
func TestBroadcastsKeepTheirRoomWhenItsHomeIsDown(t *testing.T) {
	c := &countingRooms{fakeRooms: newFakeRooms(
		crWith("friday", "relay-1", "", "AAA222"),
		// Homed on a pod that answered without it: over, whatever the CR says.
		crWith("stale1", "relay-0", "", "BBB333"),
		// Never homed.
		crWith("stale2", "", "", "BBB333"),
	)}
	h := newHarnessWithoutPostgres(t, withCountedRooms(c))
	h.fleet.set(scan([]relayscan.Pod{upPod("relay-0"), {Name: "10.0.0.2:2112"}}, "AAA222", "BBB333"))

	got := getBroadcastRooms(h)
	if got.roomOf(t, "AAA222") != "friday" || got.roomOf(t, "BBB333") != "" {
		t.Errorf("rows = %+v", got.Broadcasts)
	}
	if len(got.Rooms) != 1 || got.Rooms[0].Live || got.Rooms[0].Participants != nil {
		t.Errorf("rooms = %+v, want friday, not live, with no participants field", got.Rooms)
	}
	if !got.RoomsKnown {
		t.Error("the CRs answered, so BBB333 is known to be outside")
	}
}

// Nothing can say: the pod is down and the CRs cannot be read.
func TestBroadcastsSayWhenRoomsAreUnknown(t *testing.T) {
	failing := newFakeRooms()
	failing.err = errors.New("the API server is down")
	roomsErr := upPod("relay-1")
	roomsErr.RoomsErr = "timed out"
	for name, tc := range map[string]struct {
		opts []harnessOption
		pod  relayscan.Pod
	}{
		"CR list fails":         {[]harnessOption{withRooms(failing, &memoryRecorder{})}, relayscan.Pod{Name: "relay-1"}},
		"rooms feature off":     {nil, relayscan.Pod{Name: "relay-1"}},
		"only its rooms failed": {nil, roomsErr},
	} {
		t.Run(name, func(t *testing.T) {
			h := newHarnessWithoutPostgres(t, tc.opts...)
			h.fleet.set(scan([]relayscan.Pod{upPod("relay-0"), tc.pod}, "AAA222"))
			if got := getBroadcastRooms(h); got.RoomsKnown || got.roomOf(t, "AAA222") != "" {
				t.Errorf("page = %+v, want roomsKnown false", got)
			}
		})
	}
	t.Run("rooms feature off, everything answered", func(t *testing.T) {
		h := newHarnessWithoutPostgres(t)
		h.fleet.set(scan([]relayscan.Pod{upPod("relay-0")}, "AAA222"))
		if !getBroadcastRooms(h).RoomsKnown {
			t.Error("a complete scan needs no CRs")
		}
	})
}

// A party broadcast is on its PoP's wall and may be in one room too: the room
// wins (docs/76 OD17). On the wall alone, it is under the wall.
func TestAnOrdinaryRoomBeatsThePartyWall(t *testing.T) {
	c := &countingRooms{fakeRooms: newFakeRooms(
		crWith("awall", "relay-0", "assembly"), crWith("friday", "relay-0", ""),
	)}
	h := newHarnessWithoutPostgres(t, withCountedRooms(c))
	snap := scan([]relayscan.Pod{upPod("relay-0")}, "AAA222", "BBB333")
	snap.Rooms = []relayscan.RoomAggregate{
		room("awall", rooms.KindStatic, time.Now(), "AAA222", "BBB333"),
		room("friday", rooms.KindStatic, time.Now(), "AAA222"),
	}
	h.fleet.set(snap)
	got := getBroadcastRooms(h)
	if got.roomOf(t, "AAA222") != "friday" || got.roomOf(t, "BBB333") != "awall" {
		t.Errorf("rows = %+v", got.Broadcasts)
	}
	if c.lists != 1 {
		t.Errorf("CR lists = %d, want 1", c.lists)
	}
}

type fakeBus struct{ state eventbus.FeedState }

func (f fakeBus) Health(context.Context) *eventbus.Health { return nil }
func (f fakeBus) Feed(context.Context) eventbus.FeedState { return f.state }

func withBus(state eventbus.FeedState) harnessOption {
	return func(o *api.Options, _ *harness) { o.Bus = fakeBus{state} }
}

func TestActivityStateComesFromTheBus(t *testing.T) {
	for state, want := range map[eventbus.FeedState]string{
		eventbus.FeedOff: "", eventbus.FeedOK: "ok", eventbus.FeedBehind: "behind", eventbus.FeedUnknown: "unknown",
	} {
		h := newHarnessWithoutPostgres(t, withBus(state))
		h.fleet.set(scan([]relayscan.Pod{upPod("relay-0")}, "AAA222"))
		got := getBroadcastRooms(h).Activity
		if (got == nil) != (want == "") || got != nil && got.State != want {
			t.Errorf("bus %q: activity = %+v, want %q", state, got, want)
		}
	}
}

// A typed-nil consumer is how main.go says "no bus".
func TestActivityIsAbsentForANilConsumer(t *testing.T) {
	h := newHarnessWithoutPostgres(t, func(o *api.Options, _ *harness) { o.Bus = (*eventbus.Consumer)(nil) })
	h.fleet.set(scan([]relayscan.Pod{upPod("relay-0")}))
	if got := getBroadcastRooms(h).Activity; got != nil {
		t.Errorf("activity = %+v, want absent", got)
	}
}

// The relay's half of the feed: a stream that started minutes ago with no
// stored start means events are not arriving.
func TestActivityIsBehindWhenAStartWasNeverStored(t *testing.T) {
	h := newHarness(t, withBus(eventbus.FeedOK))
	now := time.Now()
	set := func(age time.Duration, mutate func(*relayscan.Aggregate)) {
		snap := scan([]relayscan.Pod{upPod("relay-0")}, "AAA222")
		snap.Broadcasts[0].StartedAt = now.Add(-age)
		if mutate != nil {
			mutate(&snap.Broadcasts[0])
		}
		h.fleet.set(snap)
	}
	check := func(what, want string) {
		t.Helper()
		if got := getBroadcastRooms(h).Activity; got == nil || got.State != want {
			t.Errorf("%s: activity = %+v, want %q", what, got, want)
		}
	}
	started := func(age time.Duration, id string) {
		if _, err := h.store.AppendBusEvent(t.Context(), store.Event{
			Type: store.EventBroadcastStarted, Category: store.CategoryActivity, Actor: "system",
			BroadcastKey: "key-AAA222", OccurredAt: now.Add(-age), Payload: json.RawMessage(`{}`),
		}, id, nil); err != nil {
			t.Fatal(err)
		}
	}
	set(20*time.Second, nil)
	check("too fresh to judge", "ok")
	set(time.Hour, nil)
	check("too old to be recent", "ok")
	set(5*time.Minute, nil)
	check("no start stored", "behind")
	set(5*time.Minute, func(a *relayscan.Aggregate) { a.OriginPod = "" })
	check("only an edge answered", "ok")
	set(5*time.Minute, func(a *relayscan.Aggregate) { a.PublisherActive = false })
	check("nobody publishing", "ok")

	// An earlier session's start, before a relay restart, is not this one's.
	started(8*time.Minute, "pod-a:1")
	set(5*time.Minute, nil)
	check("only an older start stored", "behind")
	started(5*time.Minute-time.Second, "pod-a:2")
	check("its start stored", "ok")
}

func TestActivityIsUnknownWhenPostgresIsDown(t *testing.T) {
	h := newHarnessWithoutPostgres(t, withBus(eventbus.FeedOK))
	snap := scan([]relayscan.Pod{upPod("relay-0")}, "AAA222")
	snap.Broadcasts[0].StartedAt = time.Now().Add(-5 * time.Minute)
	h.fleet.set(snap)
	if got := getBroadcastRooms(h).Activity; got == nil || got.State != "unknown" {
		t.Errorf("activity = %+v, want unknown", got)
	}
}

// A CR that cannot be read may be the room of a stream nothing else places.
// That matters only while a pod has not answered.
func TestAnUnreadableRoomLeavesStreamsUnknown(t *testing.T) {
	bad := kube.RoomObject{Name: "friday", Err: errors.New("spec: wrong type")}
	h := newHarnessWithoutPostgres(t, withRooms(newFakeRooms(bad), &memoryRecorder{}))
	h.fleet.set(scan([]relayscan.Pod{upPod("relay-0"), {Name: "10.0.0.2:2112"}}, "AAA222"))
	if getBroadcastRooms(h).RoomsKnown {
		t.Error("a pod is down and a CR is unreadable, but roomsKnown is true")
	}

	complete := scan([]relayscan.Pod{upPod("relay-0")}, "AAA222")
	complete.Rooms = []relayscan.RoomAggregate{
		room("one", rooms.KindStatic, time.Now(), "AAA222"), room("two", rooms.KindStatic, time.Now(), "AAA222"),
	}
	h.fleet.set(complete)
	if !getBroadcastRooms(h).RoomsKnown {
		t.Error("every pod answered, so the unreadable CR hides nothing")
	}
}

// slowFleet, stuckRooms and slowBus are an outage that takes a relay pod, the
// API server and NATS with it.
type slowFleet struct {
	snap relayscan.Snapshot
	wait time.Duration
}

func (f slowFleet) Snapshot(context.Context) (relayscan.Snapshot, error) {
	time.Sleep(f.wait)
	return f.snap, nil
}

func (slowFleet) Invalidate() {}

type stuckRooms struct{ *fakeRooms }

func (stuckRooms) List(ctx context.Context) ([]kube.RoomObject, error) {
	// Not for ever: a caller that sets no limit must fail the test, not hang it.
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(6 * time.Second):
		return nil, errors.New("nobody gave up on it")
	}
}

type slowBus struct{ wait time.Duration }

func (slowBus) Health(context.Context) *eventbus.Health { return nil }
func (b slowBus) Feed(context.Context) eventbus.FeedState {
	time.Sleep(b.wait)
	return eventbus.FeedUnknown
}

// The page polls every 5 s and drops an answer that takes longer, so what the
// rooms and the feed add to a slow scan is bounded (docs/106 §5).
func TestBroadcastsAnswerDuringAnOutage(t *testing.T) {
	const slow = 2 * time.Second
	h := newHarnessWithoutPostgres(t, func(o *api.Options, _ *harness) {
		o.Fleet = slowFleet{scan([]relayscan.Pod{upPod("relay-0"), {Name: "10.0.0.2:2112"}}, "AAA222"), slow}
		o.Rooms, o.Recorder = stuckRooms{newFakeRooms()}, &memoryRecorder{}
		o.Bus = slowBus{slow}
	})
	start := time.Now()
	page := getBroadcastRooms(h)
	// The scan and the feed side by side, then the bounded CR list.
	if took, limit := time.Since(start), slow+1800*time.Millisecond; took > limit {
		t.Errorf("answered in %v, want under %v", took, limit)
	}
	if page.RoomsKnown || page.Activity == nil || page.Activity.State != "unknown" {
		t.Errorf("page = %+v", page)
	}
}
