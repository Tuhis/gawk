package api_test

// R89 CM7 (docs/93 D12, D23, D25): room cameras in the portal's API. A camera
// is screened and flagged exactly as a stream is and says it is a camera
// everywhere a moderator or a report reads it; a static room's camera setting
// is written to its CR on create and by the operator's switch.

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-admin/internal/api"
	"github.com/Tuhis/gawk/gawk-admin/internal/config"
	"github.com/Tuhis/gawk/gawk-admin/internal/kube"
	"github.com/Tuhis/gawk/gawk-admin/internal/relayscan"
	"github.com/Tuhis/gawk/gawk-admin/internal/store"
	"github.com/Tuhis/gawk/gawk-server/events"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/screening"
)

const (
	camID    = "CAM234"
	camKey   = "aaaaaaaaaaaa"
	camEpoch = "c0ffee0011223344"
	camRoom  = "faces"
)

func cameraBroadcast() relayscan.Aggregate {
	agg := originBroadcast(camID, camKey, camEpoch)
	agg.Kind, agg.CameraRoom = screening.KindCamera, camRoom
	return agg
}

// wireKindFlag is a content flag as the portal reads it, declared
// independently so a renamed property fails here.
type wireKindFlag struct {
	ID          int64  `json:"id"`
	BroadcastID string `json:"broadcastId"`
	Kind        string `json:"kind"`
	Links       *struct {
		Watch string `json:"watch"`
	} `json:"links"`
}

// A camera is listed as a screening target like any broadcast and marked; its
// flag is stored, listed, rendered and delivered as a camera's; a stream's is
// untouched by any of it.
func TestACameraFlagSaysItIsACamera(t *testing.T) {
	h, _ := screeningHarness(t)
	h.fleet.set(fleetOf(originBroadcast(flagID, flagKey, flagEpoch), cameraBroadcast()))

	// The target list: the camera is there, in the same shard rule, marked.
	h.identity.Roles = []string{"flagger"}
	var targets screening.TargetsResponse
	h.decode(http.MethodGet, "/api/v1/screening/targets?shard=0&of=1", nil, http.StatusOK, &targets)
	kinds := map[string]string{}
	for _, tg := range targets.Targets {
		kinds[tg.BroadcastID] = tg.Kind
		if tg.Exempt || tg.Muted {
			t.Errorf("target %+v: a camera or a stream was exempted or muted by its kind", tg)
		}
	}
	if len(kinds) != 2 || kinds[camID] != screening.KindCamera || kinds[flagID] != "" {
		t.Fatalf("target kinds = %v, want the camera marked and the stream not", kinds)
	}
	_, raw := h.raw(http.MethodGet, "/api/v1/screening/targets?shard=0&of=1", nil)
	if strings.Count(raw, `"kind"`) != 1 {
		t.Fatalf("a stream's target carries a kind: %s", raw)
	}

	// The sampler's POSTs: one for the camera, with the kind, one for the stream.
	camReport := report(camID, camEpoch, screening.ModeFlag, screening.StateTripped)
	camReport.Kind = screening.KindCamera
	cam := h.postFlag(camReport, http.StatusCreated)
	stream := h.postFlag(report(flagID, flagEpoch, screening.ModeFlag, screening.StateTripped), http.StatusCreated)
	if cam.Status != screening.FlagStatusRaised || stream.Status != screening.FlagStatusRaised {
		t.Fatalf("POSTs = %+v, %+v", cam, stream)
	}
	if f := h.flag(cam.FlagID); f.Kind != screening.KindCamera || f.Body.Kind != screening.KindCamera {
		t.Fatalf("stored camera flag: kind %q, body kind %q", f.Kind, f.Body.Kind)
	}
	if f := h.flag(stream.FlagID); f.Kind != "" {
		t.Fatalf("stored stream flag has kind %q", f.Kind)
	}
	// An update keeps the kind, and one from a sampler that knows no kinds
	// does not erase it.
	h.postFlag(report(camID, camEpoch, screening.ModeFlag, screening.StateTripped), http.StatusOK)
	if f := h.flag(cam.FlagID); f.Kind != screening.KindCamera {
		t.Fatalf("a kindless update erased the flag's kind: %q", f.Kind)
	}
	// A malformed kind is the sampler's bug: 400, nothing stored.
	bad := report(camID, camEpoch, screening.ModeObserve, screening.StateTripped)
	bad.Kind = "Not A Kind"
	h.errorCode(http.MethodPost, "/api/v1/content-flags", bad, http.StatusBadRequest)

	// The portal's list, whole and by kind.
	h.asOperator()
	list := func(query string) map[int64]wireKindFlag {
		t.Helper()
		var page struct {
			ContentFlags []wireKindFlag `json:"contentFlags"`
		}
		h.decode(http.MethodGet, "/api/v1/content-flags"+query, nil, http.StatusOK, &page)
		out := map[int64]wireKindFlag{}
		for _, f := range page.ContentFlags {
			out[f.ID] = f
		}
		return out
	}
	all := list("")
	if len(all) != 2 || all[cam.FlagID].Kind != screening.KindCamera || all[stream.FlagID].Kind != "" {
		t.Fatalf("list = %+v", all)
	}
	// A camera plays only inside its room: no watch link that would never play.
	if all[cam.FlagID].Links != nil {
		t.Fatalf("a camera's flag has a watch link: %+v", all[cam.FlagID].Links)
	}
	if l := all[stream.FlagID].Links; l == nil || !strings.HasSuffix(l.Watch, "/#/view/"+flagID) {
		t.Fatalf("a stream's flag lost its watch link: %+v", l)
	}
	for query, want := range map[string][]int64{
		"?kind=camera": {cam.FlagID}, "?kind=stream": {stream.FlagID}, "?kind=all": {cam.FlagID, stream.FlagID},
	} {
		got := list(query)
		if len(got) != len(want) {
			t.Errorf("%s returned %d flags, want %d", query, len(got), len(want))
		}
		for _, id := range want {
			if _, ok := got[id]; !ok {
				t.Errorf("%s lacks flag %d", query, id)
			}
		}
	}
	h.errorCode(http.MethodGet, "/api/v1/content-flags?kind=Not%20A%20Kind", nil, http.StatusBadRequest)

	// The broadcast view: the row says camera and names the room; it has no
	// watch link, and the stream's row is as it was.
	var page struct {
		Broadcasts []struct {
			ID         string `json:"id"`
			Kind       string `json:"kind"`
			CameraRoom string `json:"cameraRoom"`
			Links      *struct {
				Watch string `json:"watch"`
			} `json:"links"`
			ContentFlag *wireKindFlag `json:"contentFlag"`
		} `json:"broadcasts"`
	}
	h.decode(http.MethodGet, "/api/v1/broadcasts", nil, http.StatusOK, &page)
	if len(page.Broadcasts) != 2 {
		t.Fatalf("broadcasts = %+v", page.Broadcasts)
	}
	for _, b := range page.Broadcasts {
		switch b.ID {
		case camID:
			if b.Kind != screening.KindCamera || b.CameraRoom != camRoom || (b.Links != nil && b.Links.Watch != "") ||
				b.ContentFlag == nil || b.ContentFlag.Kind != screening.KindCamera {
				t.Errorf("camera row = %+v (flag %+v)", b, b.ContentFlag)
			}
		case flagID:
			if b.Kind != "" || b.CameraRoom != "" || b.Links == nil || b.Links.Watch == "" || b.ContentFlag == nil || b.ContentFlag.Kind != "" {
				t.Errorf("stream row = %+v (flag %+v)", b, b.ContentFlag)
			}
		}
	}

	// The events: a camera's raise says so in its row and its sentence, and
	// the accessor a delivery is built from reads the contract's word.
	raised := h.flagEvents(store.EventContentFlag)
	if len(raised) != 2 {
		t.Fatalf("%d content_flag.raised rows, want 2", len(raised))
	}
	for _, ev := range raised {
		kind, summary := ev.ContentFlag().Kind, ev.PayloadString(store.PayloadSummary)
		if ev.BroadcastID == camID {
			if kind != events.BroadcastKindCamera || !strings.Contains(summary, "camera "+camID) {
				t.Errorf("camera raise: kind %q, summary %q", kind, summary)
			}
		} else if kind != "" || strings.Contains(summary, "camera") {
			t.Errorf("stream raise: kind %q, summary %q", kind, summary)
		}
		// CLAUDE.md: no event carries a publisher IP, a camera's included.
		if strings.Contains(string(ev.Payload), "10.42.") {
			t.Errorf("a flag event carries an address: %s", ev.Payload)
		}
	}
}

// A room exempt from screening (docs/71 D11) exempts the streams attached to
// it. A camera is not an attachment, so the room's cameras are still listed
// to be screened: an exemption granted for a trusted room's game streams is
// not silently an exemption for faces.
func TestAnExemptRoomsCamerasAreStillScreened(t *testing.T) {
	exempt := kube.RoomObject{Name: camRoom}
	exempt.Room.Name = camRoom
	exempt.Room.Spec = rooms.RoomSpec{Kind: rooms.KindStatic, Cameras: true, Screening: rooms.ScreeningExempt,
		AttachSecretRef: &rooms.SecretKeyRef{Name: "room-" + camRoom, Key: kube.RoomSecretKey}}
	exempt.Room.Status.Attachments = []rooms.Attachment{{BroadcastID: flagID}}
	h, _ := screeningHarness(t, withRooms(newFakeRooms(exempt), &memoryRecorder{}))
	h.fleet.set(fleetOf(originBroadcast(flagID, flagKey, flagEpoch), cameraBroadcast()))

	h.identity.Roles = []string{"flagger"}
	var targets screening.TargetsResponse
	h.decode(http.MethodGet, "/api/v1/screening/targets?shard=0&of=1", nil, http.StatusOK, &targets)
	got := map[string]bool{}
	for _, tg := range targets.Targets {
		got[tg.BroadcastID] = tg.Exempt
	}
	if len(got) != 2 || !got[flagID] || got[camID] {
		t.Fatalf("exempt = %v, want the attached stream exempt and the room's camera not", got)
	}
}

// OD18: gawk-admin applies one set of rules to a flag whatever its kind. The
// same reports, on a camera and on a stream, get the same answers at every
// step in both modes: raise, update, the auto-kill tier, clear.
func TestACameraFlagIsHandledAsAStreamFlagIs(t *testing.T) {
	policy, err := config.ParseAutoKillPolicy("score>=0.9,hits>=3/3")
	if err != nil {
		t.Fatal(err)
	}
	h, clock := screeningHarness(t, withConfig(func(c *config.Config) { c.ContentFlagAutoKill = policy }))
	h.fleet.set(fleetOf(originBroadcast(flagID, flagKey, flagEpoch), cameraBroadcast()))

	type step struct {
		mode, state string
		recent      []float64
	}
	steps := []step{
		{screening.ModeObserve, screening.StateTripped, nil},
		{screening.ModeObserve, screening.StateTripped, nil},
		{screening.ModeObserve, screening.StateCleared, nil},
		{screening.ModeFlag, screening.StateTripped, []float64{0.5, 0.95, 0.5}},
		{screening.ModeFlag, screening.StateTripped, []float64{0.5, 0.95, 0.95}},
		// Three consecutive samples at 0.9: the policy tier kills either kind.
		{screening.ModeFlag, screening.StateTripped, []float64{0.95, 0.95, 0.95}},
	}
	for i, st := range steps {
		clock.advance(5 * time.Second)
		streamBody := report(flagID, flagEpoch, st.mode, st.state, st.recent...)
		camBody := report(camID, camEpoch, st.mode, st.state, st.recent...)
		camBody.Kind = screening.KindCamera
		h.identity.Roles = []string{"flagger"}
		sStatus, sRaw := h.raw(http.MethodPost, "/api/v1/content-flags", streamBody)
		cStatus, cRaw := h.raw(http.MethodPost, "/api/v1/content-flags", camBody)
		if sStatus != cStatus {
			t.Fatalf("step %d (%s %s): the stream got %d and the camera %d\n%s\n%s", i, st.mode, st.state, sStatus, cStatus, sRaw, cRaw)
		}
	}
	byBroadcast := map[string][]store.ContentFlag{}
	for _, f := range h.allFlags() {
		byBroadcast[f.BroadcastID] = append(byBroadcast[f.BroadcastID], f)
	}
	s, c := byBroadcast[flagID], byBroadcast[camID]
	if len(s) != 2 || len(c) != 2 {
		t.Fatalf("flags: stream %d, camera %d, want an observed and a paged one each", len(s), len(c))
	}
	for i := range s {
		if s[i].Mode != c[i].Mode || s[i].State != c[i].State || s[i].Resolution != c[i].Resolution ||
			s[i].ResolutionReason != c[i].ResolutionReason || s[i].Trips != c[i].Trips {
			t.Errorf("flag %d differs by kind:\nstream %+v\ncamera %+v", i, s[i], c[i])
		}
	}
	killed := 0
	for _, f := range append(s, c...) {
		if f.Resolution == events.ContentFlagResolutionAutoKilled {
			killed++
		}
	}
	if killed != 2 {
		t.Fatalf("%d flags auto-killed, want the stream's and the camera's", killed)
	}
}

// A replay reports the cameras' share apart, so "do faces false-flag at the
// stream thresholds" is a number an operator can read (docs/93 §11).
func TestReplayReportsCamerasApart(t *testing.T) {
	h, _ := screeningHarness(t)
	labels := screening.DefaultLabels()
	sc := func(v float64) map[string]float64 {
		return map[string]float64{labels[0]: v, labels[1]: 0, labels[2]: 0}
	}
	hits := func(n int) []screening.Sample {
		var out []screening.Sample
		for i := 1; i <= n; i++ {
			out = append(out, screening.Sample{Position: i, At: flagT0.Add(time.Duration(i-1) * 5 * time.Second), Scores: sc(0.9)})
		}
		return out
	}
	batch := screening.SampleBatch{Schema: screening.SchemaSamples, SamplerID: "gawk-sampler-0", Mode: screening.ModeObserve,
		Floor: 0.3, Labels: labels, Sessions: []screening.SessionSamples{
			// A stream that never reaches four hits, and a camera that does.
			{BroadcastID: flagID, BroadcastKey: flagKey, PublisherEpoch: flagEpoch, Taken: 720,
				FirstAt: flagT0, LastAt: flagT0.Add(time.Hour), Samples: hits(2)},
			{BroadcastID: camID, BroadcastKey: camKey, PublisherEpoch: camEpoch, Kind: screening.KindCamera, Taken: 360,
				FirstAt: flagT0, LastAt: flagT0.Add(30 * time.Minute), Samples: hits(4)},
		}}
	h.identity.Roles = []string{"flagger"}
	h.decode(http.MethodPost, "/api/v1/screening/samples", batch, http.StatusOK, nil)
	// A later batch from a sampler that knows no kinds keeps the session a camera's.
	later := batch
	later.Sessions = []screening.SessionSamples{{BroadcastID: camID, BroadcastKey: camKey, PublisherEpoch: camEpoch, Taken: 1,
		FirstAt: flagT0.Add(30 * time.Minute), LastAt: flagT0.Add(30 * time.Minute), Samples: []screening.Sample{}}}
	h.decode(http.MethodPost, "/api/v1/screening/samples", later, http.StatusOK, nil)

	h.asOperator()
	req := screening.ReplayRequest{Threshold: 0.8, Window: 6, WindowHits: 4, From: flagT0.Add(-time.Hour), To: flagT0.Add(2 * time.Hour)}
	var out screening.ReplayResponse
	h.decode(http.MethodPost, "/api/v1/screening/replay", req, http.StatusOK, &out)
	if out.Sessions != 2 || out.WouldTrips != 1 || len(out.Trips) != 1 || out.Trips[0].BroadcastID != camID || out.Trips[0].Kind != screening.KindCamera {
		t.Fatalf("replay = %+v", out)
	}
	cams := out.Cameras
	if cams == nil || cams.Sessions != 1 || cams.WouldTrips != 1 || cams.BroadcastHours != 0.5 || cams.WouldTripsPer100h != 200 {
		t.Fatalf("camera share = %+v, want 1 session, 1 trip over 0.5 h", cams)
	}
	if got := out.BroadcastHours - cams.BroadcastHours; got != 1 {
		t.Fatalf("streams' share is %v broadcast-hours, want 1", got)
	}

	// With no camera session in range the share is absent, not zeros.
	req.From, req.To = flagT0.Add(-48*time.Hour), flagT0.Add(-24*time.Hour)
	_, raw := h.raw(http.MethodPost, "/api/v1/screening/replay", req)
	if strings.Contains(raw, `"cameras"`) {
		t.Fatalf("a replay with no camera reports cameras: %s", raw)
	}
}

type wireCameraRoom struct {
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	Cameras bool   `json:"cameras"`
}

// D25, OD22: a static room is created with cameras by the operator's form or
// by the rooms-manager bot, and the setting lands in the CR's spec.cameras. A
// create that does not ask leaves the CR without it.
func TestRoomsCreateWithCameras(t *testing.T) {
	for _, role := range []string{"operator", "rooms-manager"} {
		t.Run(role, func(t *testing.T) {
			f := newFakeRooms()
			h := newHarnessWithoutPostgres(t, withRooms(f, &memoryRecorder{}))
			h.identity.Roles = []string{role}

			var out struct {
				Room wireCameraRoom `json:"room"`
			}
			h.decode(http.MethodPost, "/api/v1/rooms", map[string]any{"code": "faces-on", "cameras": true}, http.StatusCreated, &out)
			if !out.Room.Cameras || !f.rooms["faces-on"].Room.Spec.Cameras {
				t.Fatalf("created with cameras: response %+v, CR spec %+v", out.Room, f.rooms["faces-on"].Room.Spec)
			}
			status, raw := h.raw(http.MethodPost, "/api/v1/rooms", map[string]any{"code": "faces-off"})
			if status != http.StatusCreated || strings.Contains(raw, `"cameras"`) || f.rooms["faces-off"].Room.Spec.Cameras {
				t.Fatalf("created without cameras = %d: %s (CR %+v)", status, raw, f.rooms["faces-off"].Room.Spec)
			}
			status, raw = h.raw(http.MethodPost, "/api/v1/rooms", map[string]any{"code": "faces-false", "cameras": false})
			if status != http.StatusCreated || f.rooms["faces-false"].Room.Spec.Cameras {
				t.Fatalf("cameras: false = %d: %s", status, raw)
			}
			// Cameras and voice are independent (D9): both in one create.
			h.decode(http.MethodPost, "/api/v1/rooms", map[string]any{
				"code": "faces-voice", "cameras": true, "mumble": map[string]any{"channel": "Friends"},
			}, http.StatusCreated, nil)
			if spec := f.rooms["faces-voice"].Room.Spec; !spec.Cameras || spec.Integrations.Mumble == nil {
				t.Fatalf("cameras with voice: %+v", spec)
			}
		})
	}
}

// The operator's switch on an existing static room: on, off, and the rooms it
// refuses. The CR write is the portal's whole effect; that the relay then ends
// the room's cameras and their viewers' sessions is proven on the relay, by
// gawk-server's TestStaticRoomCRCamerasOffAcrossPods, which applies the same
// merge patch internal/kube's TestRoomClientCameras pins.
func TestRoomsSetCameras(t *testing.T) {
	static := kube.RoomObject{Name: "lobby", Managed: true}
	static.Room.Name = "lobby"
	static.Room.Spec = rooms.RoomSpec{Kind: rooms.KindStatic, DisplayName: "Lobby",
		Integrations: rooms.Integrations{Mumble: &rooms.MumbleIntegration{Channel: "Friends"}}}
	static.Room.Status.Key = "9c1d2e3f4a5b"
	wall := kube.RoomObject{Name: "partywall", Managed: true}
	wall.Room.Name = "partywall"
	wall.Room.Spec = rooms.RoomSpec{Kind: rooms.KindStatic, Pop: "assembly-2026"}
	dyn := dynamicRoomObject("r7k3mx", "1c1d2e3f4a5b", "gawk-server-0", 0)
	f := newFakeRooms(static, wall, dyn)
	rec := &memoryRecorder{}
	h := newHarnessWithoutPostgres(t, withRooms(f, rec))

	var room wireCameraRoom
	h.decode(http.MethodPut, "/api/v1/rooms/Lobby/cameras", map[string]any{"cameras": true}, http.StatusOK, &room)
	if room.Name != "lobby" || !room.Cameras {
		t.Fatalf("after switching on: %+v", room)
	}
	if spec := f.rooms["lobby"].Room.Spec; !spec.Cameras || spec.DisplayName != "Lobby" || spec.Integrations.Mumble == nil {
		t.Fatalf("stored spec = %+v: the switch must change cameras and nothing else", spec)
	}
	var detail wireCameraRoom
	h.decode(http.MethodGet, "/api/v1/rooms/lobby", nil, http.StatusOK, &detail)
	if !detail.Cameras {
		t.Fatalf("detail = %+v", detail)
	}
	_, raw := h.raw(http.MethodPut, "/api/v1/rooms/lobby/cameras", map[string]any{"cameras": false})
	if strings.Contains(raw, `"cameras"`) || f.rooms["lobby"].Room.Spec.Cameras {
		t.Fatalf("after switching off: %s (CR %+v)", raw, f.rooms["lobby"].Room.Spec)
	}

	// A body without the field must not switch anything off.
	h.decode(http.MethodPut, "/api/v1/rooms/lobby/cameras", map[string]any{"cameras": true}, http.StatusOK, nil)
	for _, body := range []map[string]any{{}, {"cameras": nil}, {"camera": true}} {
		if code := h.errorCode(http.MethodPut, "/api/v1/rooms/lobby/cameras", body, http.StatusBadRequest); code != api.CodeBadRequest {
			t.Errorf("PUT %v: code %q", body, code)
		}
	}
	if !f.rooms["lobby"].Room.Spec.Cameras {
		t.Fatal("a refused PUT switched cameras off")
	}

	if code := h.errorCode(http.MethodPut, "/api/v1/rooms/r7k3mx/cameras", map[string]any{"cameras": true}, http.StatusConflict); code != api.CodeRoomNotStatic {
		t.Fatalf("a dynamic room: code %q", code)
	}
	h.errorCode(http.MethodPut, "/api/v1/rooms/partywall/cameras", map[string]any{"cameras": true}, http.StatusBadRequest)
	if f.rooms["r7k3mx"].Room.Spec.Cameras || f.rooms["partywall"].Room.Spec.Cameras {
		t.Fatal("a refused PUT wrote a room")
	}
	// Off is always allowed on a wall: it can only remove a stray setting.
	h.decode(http.MethodPut, "/api/v1/rooms/partywall/cameras", map[string]any{"cameras": false}, http.StatusOK, nil)
	h.errorCode(http.MethodPut, "/api/v1/rooms/nosuchroom/cameras", map[string]any{"cameras": true}, http.StatusNotFound)
	f.rooms["broken"] = kube.RoomObject{Name: "broken", Err: errBrokenRoom}
	h.errorCode(http.MethodPut, "/api/v1/rooms/broken/cameras", map[string]any{"cameras": true}, http.StatusConflict)

	if evs := rec.all(); len(evs) != 0 {
		t.Fatalf("events = %+v: no event type exists for a camera switch", evs)
	}

	// The switch is the operator's; with rooms off it does not exist.
	for _, role := range []string{"rooms-manager", "rooms-reader", "flagger"} {
		h.identity.Roles = []string{role}
		if status, _ := h.raw(http.MethodPut, "/api/v1/rooms/lobby/cameras", map[string]any{"cameras": false}); status != http.StatusForbidden {
			t.Errorf("PUT cameras as %s = %d, want 403", role, status)
		}
	}
	if !f.rooms["lobby"].Room.Spec.Cameras {
		t.Fatal("a caller without the operator role switched cameras off")
	}
	off := newHarnessWithoutPostgres(t)
	off.errorCode(http.MethodPut, "/api/v1/rooms/lobby/cameras", map[string]any{"cameras": true}, http.StatusNotFound)
}
