package transport

// R89 CM2 (docs/93 §9), across pods: the room's home on one pod, the camera
// on another, viewers on a third. What crosses pods is the nonce consumed on
// the home, the confirm and the end sent to the holding pod, the camera's
// room read from its origin Lease by an edge, and the deny-list and the
// room's setting read from the Room CR by every pod.

import (
	"context"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// staticCameraRoomObject is a static Room CR with spec.cameras.
func staticCameraRoomObject(t *testing.T, name string, cameras bool) *unstructured.Unstructured {
	t.Helper()
	r := &rooms.Room{TypeMeta: metav1.TypeMeta{APIVersion: rooms.SchemeGroupVersion.String(), Kind: rooms.Kind},
		Spec: rooms.RoomSpec{Kind: rooms.KindStatic, Cameras: cameras}}
	r.Name = name
	r.Namespace = "gawk"
	raw, err := runtime.DefaultUnstructuredConverter.ToUnstructured(r)
	if err != nil {
		t.Fatal(err)
	}
	return &unstructured.Unstructured{Object: raw}
}

// setRoomCameras rewrites a CR's spec.cameras, as an operator's edit would.
func (f *roomFleet) setRoomCameras(t *testing.T, ctx context.Context, name string, on bool) {
	t.Helper()
	// The write gawk-admin's room form makes (kube.RoomClient.SetCameras,
	// docs/93 D25): a JSON merge patch that sets spec.cameras to true, or to
	// null, which REMOVES the key. Restated here byte for byte, as gawk-admin's
	// TestRoomClientCameras pins it on its side, because the two modules share
	// no test code: what this test proves the relay does, it does on the
	// portal's own write, not on a `cameras: false` nobody sends.
	patch := portalCamerasOffPatch
	if on {
		patch = portalCamerasOnPatch
	}
	res := f.client.Resource(rooms.GroupVersionResource).Namespace("gawk")
	if _, err := res.Patch(ctx, name, types.MergePatchType, []byte(patch), metav1.PatchOptions{}); err != nil {
		t.Fatal(err)
	}
	u, err := res.Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	got, present, _ := unstructured.NestedBool(u.Object, "spec", "cameras")
	if got != on || present != on {
		t.Fatalf("after the portal's patch spec.cameras is %v (present %v), want %v and present only when on", got, present, on)
	}
}

// The portal's two camera writes (gawk-admin/internal/kube.SetCameras).
const (
	portalCamerasOnPatch  = `{"spec":{"cameras":true}}`
	portalCamerasOffPatch = `{"spec":{"cameras":null}}`
)

// awaitRoomOn waits until every pod's informer shows the room homed on
// holder at generation gen, and returns it. A gen of 0 is the CR's first
// lease, whose generation is the time of that take (firstGeneration), so
// any generation is that one.
func awaitRoomOn(t *testing.T, code, holder string, gen int64, pods ...*roomPod) int64 {
	t.Helper()
	for _, p := range pods {
		waitFor(t, 15*time.Second, func() bool {
			cr, ok := p.store.Lookup(code)
			if !ok || cr.Status.Lease == nil || cr.Status.Lease.Holder != holder || (gen != 0 && cr.Status.Lease.Generation != gen) {
				return false
			}
			gen = cr.Status.Lease.Generation
			return true
		}, p.name+" to see "+holder+" as the home")
	}
	return gen
}

// The whole path with the home on pod-a, the camera on pod-b and a viewer on
// pod-c, which is neither.
func TestCameraAcrossPods(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	f := newRoomFleet(t, staticCameraRoomObject(t, "others", true))
	f.cameras = true
	a := f.startRoomPod(t, ctx, "pod-a")
	b := f.startRoomPod(t, ctx, "pod-b")
	c := f.startRoomPod(t, ctx, "pod-c")
	pods := []*roomPod{a, b, c}

	// A dynamic room minted with cameras on pod-a: the CR carries the
	// setting from its first write.
	stream, streamID, streamTok := dialPublisherHandshake(t, ctx, a.port, f.clientTLS)
	defer stream.CloseWithError(0, "")
	alice := helloCaps(t, ctx, dial(t, ctx, a.url("/room/new?broadcast="+streamID+"&resume="+streamTok+"&cameras=1"), f.clientTLS), "alice", wire.RoomCapCamera)
	st := alice.nextState(t)
	if st.Caps != wire.RoomCapCamera {
		t.Fatalf("minted room caps = 0x%02x", st.Caps)
	}
	code := strings.ToLower(st.Code)
	if cr := f.roomCR(t, code); !cr.Spec.Cameras {
		t.Fatalf("the CR does not carry the camera setting: %+v", cr.Spec)
	}
	gen := awaitRoomOn(t, code, "pod-a", 0, pods...)

	// Alice's camera is published on pod-b, which has the home consume the
	// nonce. The same ticket on pod-c afterwards is a replay.
	ticket, nonce := cameraTicket(t, alice)
	pub := dial(t, ctx, b.url("/publish?camera="+ticket), f.clientTLS)
	camID, tokHex := readPublisherHandshake(t, ctx, pub)
	expectStatus(t, ctx, c.url("/publish?camera="+ticket), f.clientTLS, http.StatusForbidden)
	expectStatus(t, ctx, a.url("/publish?camera="+ticket), f.clientTLS, http.StatusForbidden)
	// The attach goes to the home, which asks pod-b to confirm the broadcast.
	// A broadcast pod-b did not publish with that nonce is refused.
	token := mustHex(t, tokHex)
	alice.command(t, wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: streamID, ResumeToken: mustHex(t, streamTok), CameraNonce: nonce})
	if e := alice.nextEvent(t, wire.RoomEventCommandRejected); e.Reason != wire.RoomRejectNotFound {
		t.Fatalf("attaching another broadcast = %+v, want NotFound", e)
	}
	alice.command(t, wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: camID, ResumeToken: token, CameraNonce: nonce})
	rosterWith(t, alice, camID)
	if row := b.hub.Stats().Broadcasts[b.hub.ObfuscateID(camID)]; row.Kind != hub.KindCamera || row.Role != "origin" {
		t.Fatalf("origin row = %+v", row)
	}
	waitFor(t, 15*time.Second, func() bool {
		o, _, _, ok := c.coord.Lookup(camID)
		return ok && o.CameraRoom == code
	}, "the camera's Lease to name its room")

	// Bob joins through pod-c (proxied to the home) and gets a view ticket.
	bob, _ := joinCamera(t, ctx, c.url("/room/"+code), f.clientTLS, "bob")
	view := viewTicket(t, bob)
	sub := "/subscribe/" + camID
	outsider, _ := joinCamera(t, ctx, a.url("/room/others"), f.clientTLS, "outsider")
	otherView := viewTicket(t, outsider)
	for _, p := range pods {
		// No ticket, and another room's: refused on the origin, on the home
		// and on the edge that is neither.
		expectStatus(t, ctx, p.url(sub), f.clientTLS, http.StatusForbidden)
		expectStatus(t, ctx, p.url(sub+"?camera="+otherView), f.clientTLS, http.StatusForbidden)
	}
	if row := c.hub.Stats().Broadcasts[c.hub.ObfuscateID(camID)]; row.Kind != hub.KindCamera || row.Role != "edge" {
		t.Fatalf("edge row = %+v: an edge must know the broadcast it pulls is a camera", row)
	}
	// A stream's subscribe is unchanged on every pod.
	for _, p := range pods {
		dial(t, ctx, p.url("/subscribe/"+streamID), f.clientTLS).CloseWithError(0, "")
	}

	var bobSessions []*webtransport.Session
	for _, p := range pods {
		bobSessions = append(bobSessions, dial(t, ctx, p.url(sub+"?camera="+view), f.clientTLS))
	}
	waitFor(t, 15*time.Second, func() bool {
		return localViewers(a.hub, camID) == 1 && localViewers(b.hub, camID) == 1 && localViewers(c.hub, camID) == 1
	}, "bob's camera sessions on all three pods")
	carol, _ := joinCamera(t, ctx, c.url("/room/"+code), f.clientTLS, "carol")
	carolSess := dial(t, ctx, c.url(sub+"?camera="+viewTicket(t, carol)), f.clientTLS)

	// Bob leaves. His camera sessions close on every pod, and his ticket,
	// still inside its lifetime, opens nothing on any of them.
	var bobCloses []*closeWatch
	for _, s := range bobSessions {
		bobCloses = append(bobCloses, watchClose(ctx, s))
	}
	bob.sess.CloseWithError(0, "")
	for i, w := range bobCloses {
		w.want(t, "bob's session on "+pods[i].name, wire.CloseCodeBroadcastEnded)
	}
	for _, p := range pods {
		expectStatus(t, ctx, p.url(sub+"?camera="+view), f.clientTLS, http.StatusForbidden)
	}
	if cr := f.roomCR(t, code); len(cr.Status.CameraDenied) != 1 || cr.Status.CameraDenied[0].Generation != gen {
		t.Fatalf("CR deny-list = %+v", cr.Status.CameraDenied)
	}
	if localViewers(c.hub, camID) != 1 {
		t.Fatal("bob's removal closed carol's session too")
	}

	// Alice leaves: the home tells pod-b to end the camera. Its viewers,
	// here through an edge, read 4014, never the operator's 4006; the
	// publisher reads the terminal 4000.
	carolClose, pubClose := watchClose(ctx, carolSess), watchClose(ctx, pub)
	alice.sess.CloseWithError(0, "")
	carolClose.want(t, "carol's session on the edge", wire.CloseCodeBroadcasterStopped)
	pubClose.want(t, "the camera's publisher", wire.CloseCodeBroadcastEnded)
	waitFor(t, 15*time.Second, func() bool {
		_, _, _, leased := a.coord.Lookup(camID)
		return !hubHas(b.hub, camID) && !leased
	}, "the camera and its Lease to be gone")
}

// Found by the kind e2e (docs/93 CM8). The cluster-wide broadcast cap binds
// when a minted ID's origin Lease is created, which is after the upgrade and
// after the home has consumed the ticket's nonce. A stream refused there
// leaves its hub to the broadcast grace: nobody knows the ID. A camera did
// the same, and a camera never sits out a grace (D6): the app asks for a new
// ticket and publishes again, three times a press of the Camera button, so
// each press left three hubs for five minutes on a fleet that was full
// already, and the pod's own cap filled with them.
func TestCameraRefusedAtTheClusterCapLeavesNoHub(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	f := newRoomFleet(t)
	f.cameras = true
	// The room's stream is the fleet's one allowed broadcast.
	f.maxBroadcasts = 1
	a := f.startRoomPod(t, ctx, "pod-a")
	b := f.startRoomPod(t, ctx, "pod-b")

	stream, streamID, streamTok := dialPublisherHandshake(t, ctx, a.port, f.clientTLS)
	defer stream.CloseWithError(0, "")
	alice := helloCaps(t, ctx, dial(t, ctx, a.url("/room/new?broadcast="+streamID+"&resume="+streamTok+"&cameras=1"), f.clientTLS), "alice", wire.RoomCapCamera)
	st := alice.nextState(t)
	awaitRoomOn(t, strings.ToLower(st.Code), "pod-a", 0, a, b)

	cameraHubs := func(p *roomPod) int {
		n := 0
		for _, row := range p.hub.Stats().Broadcasts {
			if row.Kind == hub.KindCamera {
				n++
			}
		}
		return n
	}
	// On the home and on another pod: the ticket is good, the pod has room,
	// the session is upgraded, and the Lease create is where the fleet says
	// no. The session is closed with 429 and no camera hub stays behind.
	for _, pod := range []*roomPod{a, b} {
		ticket, _ := cameraTicket(t, alice)
		pub := dial(t, ctx, pod.url("/publish?camera="+ticket), f.clientTLS)
		if code := sessionCloseCode(t, pub); code != 429 {
			t.Fatalf("%s: a camera past the cluster cap was closed with %d, want 429", pod.name, code)
		}
		waitFor(t, 5*time.Second, func() bool { return cameraHubs(pod) == 0 },
			pod.name+": the refused camera's hub to be removed, not left to the broadcast grace")
	}
}

func mustHex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// No publish is admitted while the room's home cannot be asked (D7).
func TestCameraPublishRefusedWhileTheHomeIsUnreachable(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	f := newRoomFleet(t, staticCameraRoomObject(t, "faces", true))
	f.cameras = true
	a := f.startRoomPod(t, ctx, "pod-a")
	b := f.startRoomPod(t, ctx, "pod-b")
	alice, _ := joinCamera(t, ctx, a.url("/room/faces"), f.clientTLS, "alice")
	awaitRoomOn(t, "faces", "pod-a", 0, a, b)

	// The wiring is published atomically; swap a copy, as SetRoomCluster
	// would, so handlers never read a field while it changes.
	real := b.srv.roomClusterWiring()
	broken := *real
	broken.camera = func(context.Context, string, string, cameraRPC) (int, error) {
		return 0, errors.New("no route to the home")
	}
	b.srv.roomCluster.Store(&broken)
	ticket, _ := cameraTicket(t, alice)
	expectStatus(t, ctx, b.url("/publish?camera="+ticket), f.clientTLS, http.StatusServiceUnavailable)
	if n := len(b.hub.Stats().Broadcasts); n != 0 {
		t.Fatalf("pod-b minted %d broadcasts on its own word", n)
	}
	// The nonce was not spent: with the home back, the same ticket works.
	b.srv.roomCluster.Store(real)
	pub := dial(t, ctx, b.url("/publish?camera="+ticket), f.clientTLS)
	defer pub.CloseWithError(0, "")
	readPublisherHandshake(t, ctx, pub)
}

// An operator's kill of a camera held by a pod that is not the room's home:
// the home drops the roster entry at once, from its own ban event, and its
// owner gets no new camera in that room session.
func TestCameraKilledOnANonHomePod(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	f := newRoomFleet(t, staticCameraRoomObject(t, "faces", true))
	f.cameras = true
	a := f.startRoomPod(t, ctx, "pod-a")
	b := f.startRoomPod(t, ctx, "pod-b")
	alice, _ := joinCamera(t, ctx, a.url("/room/faces"), f.clientTLS, "alice")
	awaitRoomOn(t, "faces", "pod-a", 0, a, b)
	pub, camID, _ := startCamera(t, ctx, alice, b.url(""), f.clientTLS)

	// A broadcast-ID ban reaches every pod's informer.
	pubClose := watchClose(ctx, pub)
	b.srv.HandleBanAdded(idBan(camID, "kill"))
	pubClose.want(t, "the killed camera's publisher", wire.CloseCodeTerminatedByOperator)
	a.srv.HandleBanAdded(idBan(camID, "kill"))
	rosterWith(t, alice)
	alice.command(t, wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
	if e := alice.nextEvent(t, wire.RoomEventCommandRejected); e.Command != wire.RoomCommandCameraStart || e.Reason != wire.RoomRejectForbidden {
		t.Fatalf("CameraStart after the kill = %+v, want Forbidden", e)
	}
}

// A home move (§5.2): the room keeps its camera setting, the old camera is
// ended by the pod holding it, a new one starts on the new home, and a
// deny-list entry of the old home does not refuse the participant who got
// the same ID from the new one.
func TestCamerasAcrossAHomeMove(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	f := newRoomFleet(t, staticCameraRoomObject(t, "faces", true))
	f.cameras = true
	aCtx, aCancel := context.WithCancel(ctx)
	defer aCancel()
	a := f.startRoomPod(t, aCtx, "pod-a")
	b := f.startRoomPod(t, ctx, "pod-b")
	c := f.startRoomPod(t, ctx, "pod-c")

	alice, _ := joinCamera(t, ctx, a.url("/room/faces"), f.clientTLS, "alice") // participant 1
	first := awaitRoomOn(t, "faces", "pod-a", 0, a, b, c)
	pub, oldID, _ := startCamera(t, ctx, alice, b.url(""), f.clientTLS)
	// Dave, participant 2 of this home, takes a view ticket and leaves: the
	// CR now denies (this generation, participant 2).
	dave, dst := joinCamera(t, ctx, a.url("/room/faces"), f.clientTLS, "dave")
	viewTicket(t, dave)
	dave.sess.CloseWithError(0, "")
	waitFor(t, 15*time.Second, func() bool {
		cr := f.roomCR(t, "faces")
		return len(cr.Status.CameraDenied) == 1 && cr.Status.CameraDenied[0].Participant == int(dst.YourID)
	}, "dave's denial in the CR")
	erin, _ := joinCamera(t, ctx, a.url("/room/faces"), f.clientTLS, "erin")
	erinSess := dial(t, ctx, c.url("/subscribe/"+oldID+"?camera="+viewTicket(t, erin)), f.clientTLS)
	waitFor(t, 15*time.Second, func() bool { return localViewers(c.hub, oldID) == 1 }, "erin's camera session on pod-c")

	// pod-a drains. The first rejoin lands on pod-b, which adopts the room
	// at the next generation, with its cameras.
	pubClose, erinClose := watchClose(ctx, pub), watchClose(ctx, erinSess)
	aCancel()
	select {
	case <-a.done:
	case <-time.After(10 * time.Second):
		t.Fatal("pod-a did not drain")
	}
	alice2, st := joinCamera(t, ctx, b.url("/room/faces"), f.clientTLS, "alice")
	if gen, held := b.store.Holding("faces"); !held || gen != first+1 {
		t.Fatalf("pod-b after adoption: gen=%d held=%v", gen, held)
	}
	if st.YourID != 1 {
		t.Fatalf("the new home issued participant %d first, want 1 again", st.YourID)
	}
	// The old camera belonged to the first generation: pod-b, which holds it, ends
	// it, and erin's session on pod-c goes with it or with the generation
	// (4014). The drain also ended erin's own control session on the old
	// home, which revokes her tickets, so her 4000 may arrive first: both are
	// what the table in docs/93 §5.2 says.
	pubClose.want(t, "the old camera's publisher", wire.CloseCodeBroadcastEnded)
	erinClose.want(t, "erin's session on pod-c", wire.CloseCodeBroadcasterStopped, wire.CloseCodeBroadcastEnded)
	waitFor(t, 15*time.Second, func() bool { return !hubHas(b.hub, oldID) }, "the old camera to be ended")

	// A new start succeeds on the new home.
	_, newID, _ := startCamera(t, ctx, alice2, b.url(""), f.clientTLS)
	// The participant who now has ID 2 is not Dave. The old entry is still
	// in the CR, and pod-c, which reads it, lets the new participant in.
	frank, fst := joinCamera(t, ctx, c.url("/room/faces"), f.clientTLS, "frank")
	if fst.YourID != dst.YourID {
		t.Fatalf("frank is participant %d, dave was %d: the test needs them equal", fst.YourID, dst.YourID)
	}
	if cr := f.roomCR(t, "faces"); !cr.Status.Denies(first, dst.YourID, time.Now()) || cr.Status.Denies(first+1, fst.YourID, time.Now()) {
		t.Fatalf("CR deny-list = %+v, want the old home's entry for participant %d still there and none for the new home", cr.Status.CameraDenied, dst.YourID)
	}
	awaitRoomOn(t, "faces", "pod-b", first+1, c)
	frankSess := dial(t, ctx, c.url("/subscribe/"+newID+"?camera="+viewTicket(t, frank)), f.clientTLS)
	defer frankSess.CloseWithError(0, "")
	waitFor(t, 15*time.Second, func() bool { return localViewers(c.hub, newID) == 1 }, "frank's camera session on pod-c")
}

// A static room takes its setting from the CR on every pod, and turning it
// off while the room is live ends the cameras and the viewer sessions on the
// pods that hold them, and refuses what was minted before.
func TestStaticRoomCRCamerasOffAcrossPods(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	f := newRoomFleet(t, staticCameraRoomObject(t, "faces", true), staticCameraRoomObject(t, "plain", false))
	f.cameras = true
	a := f.startRoomPod(t, ctx, "pod-a")
	b := f.startRoomPod(t, ctx, "pod-b")
	c := f.startRoomPod(t, ctx, "pod-c")

	// The plain room has no cameras, joined on any pod.
	plain := helloCaps(t, ctx, dial(t, ctx, b.url("/room/plain"), f.clientTLS), "p", wire.RoomCapCamera)
	if st := plain.nextState(t); st.Caps != 0 {
		t.Fatalf("a CR without cameras: caps 0x%02x", st.Caps)
	}
	alice, _ := joinCamera(t, ctx, a.url("/room/faces"), f.clientTLS, "alice")
	awaitRoomOn(t, "faces", "pod-a", 0, a, b, c)
	bob, _ := joinCamera(t, ctx, c.url("/room/faces"), f.clientTLS, "bob") // proxied: the bit travels
	pub, camID, _ := startCamera(t, ctx, alice, b.url(""), f.clientTLS)
	view := viewTicket(t, bob)
	sub := "/subscribe/" + camID + "?camera=" + view
	onEdge := dial(t, ctx, c.url(sub), f.clientTLS)
	onOrigin := dial(t, ctx, b.url(sub), f.clientTLS)
	waitFor(t, 15*time.Second, func() bool {
		return localViewers(c.hub, camID) == 1 && localViewers(b.hub, camID) == 1
	}, "bob's camera sessions")
	pending, _ := cameraTicket(t, bob)

	pubClose, edgeClose, originClose := watchClose(ctx, pub), watchClose(ctx, onEdge), watchClose(ctx, onOrigin)
	f.setRoomCameras(t, ctx, "faces", false)
	for _, cl := range []*roomClient{alice, bob} {
		for {
			if st, err := wire.ParseRoomState(cl.next(t)); err == nil {
				if st.Caps != 0 {
					t.Fatalf("caps after cameras off = 0x%02x", st.Caps)
				}
				break
			}
		}
	}
	pubClose.want(t, "the publisher", wire.CloseCodeBroadcastEnded)
	// Cameras off revokes nobody's own access: 4014, never 4000.
	edgeClose.want(t, "the viewer on the edge", wire.CloseCodeBroadcasterStopped)
	originClose.want(t, "the viewer on the origin", wire.CloseCodeBroadcasterStopped)
	waitFor(t, 15*time.Second, func() bool { return !hubHas(b.hub, camID) }, "the camera to be ended")
	// What was minted before the change opens nothing, on any pod.
	for _, p := range []*roomPod{a, b, c} {
		expectStatus(t, ctx, p.url("/publish?camera="+pending), f.clientTLS, http.StatusForbidden)
	}
	// Nor does bob's view ticket, still inside its lifetime: each pod's gate
	// refuses it while the setting is off, the home from its registry and
	// the others from the CR.
	for _, p := range []*roomPod{a, b, c} {
		waitFor(t, 15*time.Second, func() bool {
			ok, _ := p.srv.cameraViewerCheck(&cameraViewer{code: "faces", epoch: 1, pid: 2})
			return !ok
		}, p.name+" to refuse view tickets while cameras are off")
	}

	// On again: the bit comes back to those who asked for it, and a camera
	// started now is not opened by the view ticket from before.
	f.setRoomCameras(t, ctx, "faces", true)
	if st := alice.nextState(t); st.Caps != wire.RoomCapCamera {
		t.Fatalf("caps after cameras on = 0x%02x", st.Caps)
	}
	waitFor(t, 15*time.Second, func() bool {
		cr, ok := c.store.Lookup("faces")
		return ok && cr.Spec.Cameras
	}, "pod-c to see cameras on again")
	_, camID2, _ := startCamera(t, ctx, alice, b.url(""), f.clientTLS)
	expectStatus(t, ctx, a.url("/subscribe/"+camID2+"?camera="+view), f.clientTLS, http.StatusForbidden)
}

// A camera never reconnects on its resume token (D6), and the refusal does
// not hang on this pod's Lease cache: here the coordinator's informer never
// ran, so isCameraBroadcast cannot see the mark, and the claim refuses on
// the Lease it reads. 403, the Lease untouched, and no hub left behind.
func TestCameraReclaimRefusedByTheLeaseItself(t *testing.T) {
	srv, _, reg := newOutcomeServer(t, config.Config{}, hub.Options{})
	cs := fake.NewClientset()
	other := newPopTestCoordinator(t, cs, "pod-other")
	const id = "K7XQ2M"
	if _, err := other.ClaimCamera(context.Background(), id, "faces"); err != nil {
		t.Fatal(err)
	}
	srv.SetCluster(newPopTestCoordinator(t, cs, "pod-self"), "pod-self")
	if srv.isCameraBroadcast(id) {
		t.Fatal("the cache already knows the camera: this test would not reach the claim")
	}
	token := hex.EncodeToString(srv.resume.mint(id))
	w := httptest.NewRecorder()
	srv.handlePublish(w, connectReq("https://relay/publish/"+id+"?resume="+token, map[string]string{"id": id}))
	if w.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", w.Code)
	}
	if l := getLease(t, cs, id); *l.Spec.HolderIdentity != "pod-other" || l.Annotations["gawk/origin-generation"] != "1" {
		t.Fatalf("the refused reclaim moved the Lease: %+v", l)
	}
	if err := reg.CheckSubscribe(id); !errors.Is(err, hub.ErrNotFound) {
		t.Errorf("the refused reclaim left a hub: %v", err)
	}
}

// On a pod that is not the room's home, which checks a view ticket on its
// MAC, its expiry and the Room CR alone: a ticket past its expiry is
// refused, on the camera's origin and on an edge, while the same
// participant's fresh one is admitted; an IP ban closes the sessions the
// edge holds with 4000; and once the camera is gone a dial with a good
// ticket reads 4014 there, not a 404.
func TestCameraViewTicketsAtANonHomePod(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	f := newRoomFleet(t, staticCameraRoomObject(t, "faces", true))
	f.cameras = true
	f.cameraOpts.ViewTicketTTL = 800 * time.Millisecond
	f.cameraOpts.PublisherGrace = time.Minute
	a := f.startRoomPod(t, ctx, "pod-a")
	b := f.startRoomPod(t, ctx, "pod-b")
	c := f.startRoomPod(t, ctx, "pod-c")
	alice, _ := joinCamera(t, ctx, a.url("/room/faces"), f.clientTLS, "alice")
	awaitRoomOn(t, "faces", "pod-a", 0, a, b, c)
	pub, camID, _ := startCamera(t, ctx, alice, b.url(""), f.clientTLS)
	sub := "/subscribe/" + camID
	waitFor(t, 15*time.Second, func() bool {
		o, _, _, ok := c.coord.Lookup(camID)
		return ok && o.CameraRoom == "faces"
	}, "pod-c to see the camera's Lease")

	bob, _ := joinCamera(t, ctx, c.url("/room/faces"), f.clientTLS, "bob")
	stale := viewTicket(t, bob)
	time.Sleep(time.Second)
	for _, p := range []*roomPod{b, c} {
		expectStatus(t, ctx, p.url(sub+"?camera="+stale), f.clientTLS, http.StatusForbidden)
	}
	edgeView := dial(t, ctx, c.url(sub+"?camera="+viewTicket(t, bob)), f.clientTLS)
	waitFor(t, 15*time.Second, func() bool { return localViewers(c.hub, camID) == 1 }, "bob's fresh ticket to be admitted on the edge")

	// The publisher drops (it shares the test's one address with bob, and a
	// live one would be killed by the ban); the camera stays in its grace.
	pub.CloseWithError(0, "network drop")
	for {
		if e := rosterWith(t, alice, camID); !e.Cameras[0].Live {
			break
		}
	}
	closed := watchClose(ctx, edgeView)
	rec := ipBan("127.0.0.1/32", "test")
	for _, p := range []*roomPod{a, b, c} {
		p.srv.SetModeration(banSet(t, rec))
		p.srv.HandleBanAdded(rec)
	}
	closed.want(t, "the banned address's session on the edge", wire.CloseCodeBroadcastEnded)
	expectStatus(t, ctx, c.url(sub+"?camera="+viewTicket(t, bob)), f.clientTLS, http.StatusForbidden)
	for _, p := range []*roomPod{a, b, c} {
		p.srv.SetModeration(banSet(t))
	}

	// The camera ends: a dial on the edge with a good ticket reads 4014.
	view := viewTicket(t, bob)
	alice.command(t, wire.RoomCommand{Kind: wire.RoomCommandCameraStop})
	waitFor(t, 15*time.Second, func() bool {
		_, _, _, leased := c.coord.Lookup(camID)
		return !hubHas(b.hub, camID) && !hubHas(c.hub, camID) && !leased
	}, "the camera and its Lease to be gone")
	if code := camCloseCode(t, ctx, dial(t, ctx, c.url(sub+"?camera="+view), f.clientTLS)); code != wire.CloseCodeBroadcasterStopped {
		t.Fatalf("a dial on the edge to a camera that ended closed with %d, want 4014", code)
	}
	expectStatus(t, ctx, c.url(sub), f.clientTLS, http.StatusNotFound)
}

// The home's "end" for a camera another pod holds is the only thing that
// ends it there when its publisher keeps publishing (a client that ignores
// its removal): nothing else tells the holder. So a call the holder does not
// answer is tried again with a backoff, not given up after one retry
// (review of #875).
func TestCameraEndIsRetriedUntilTheHolderHearsIt(t *testing.T) {
	old := cameraEndBackoff
	cameraEndBackoff = 20 * time.Millisecond
	t.Cleanup(func() { cameraEndBackoff = old })
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	f := newRoomFleet(t, staticCameraRoomObject(t, "faces", true))
	f.cameras = true
	a := f.startRoomPod(t, ctx, "pod-a")
	b := f.startRoomPod(t, ctx, "pod-b")
	alice, _ := joinCamera(t, ctx, a.url("/room/faces"), f.clientTLS, "alice")
	awaitRoomOn(t, "faces", "pod-a", 0, a, b)
	pub, camID, _ := startCamera(t, ctx, alice, b.url(""), f.clientTLS)
	defer pub.CloseWithError(0, "")

	// The holder is unreachable for the home's first four "end" calls.
	wiring := *a.srv.roomCluster.Load()
	real := wiring.camera
	var ends atomic.Int32
	wiring.camera = func(ctx context.Context, addr, path string, body cameraRPC) (int, error) {
		if body.Op == cameraOpEnd && ends.Add(1) <= 4 {
			return 0, errors.New("holder away")
		}
		return real(ctx, addr, path, body)
	}
	a.srv.roomCluster.Store(&wiring)

	// The publisher stays connected: only the home's call can end it.
	alice.command(t, wire.RoomCommand{Kind: wire.RoomCommandCameraStop})
	waitFor(t, 10*time.Second, func() bool { return !hubHas(b.hub, camID) },
		"the camera to end on the pod that holds it once the home's call gets through")
}
