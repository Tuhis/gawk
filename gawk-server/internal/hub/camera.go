package hub

import (
	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Room cameras (R89, docs/93). A camera is an ordinary broadcast (D1) with
// three facts recorded on its hub when the hub is created, under the
// registry lock, so no viewer can reach it before they are in place:
//
//   - the room it belongs to (cameraRoom). The transport reads it to demand a
//     view ticket for that room on /subscribe (D22), to label the broadcast
//     (D12) and to refuse a resume-token reclaim (D6). It never changes for
//     the hub's life.
//   - on an origin hub, the ingest cap (-camera-max-bandwidth, D8).
//
// The hub knows nothing else about rooms: who may watch is the transport's
// and the room registry's business.

// KindCamera is Stats.Kind, the admin row's kind, the bus events' kind and the
// screening route's kind for a camera (D12, D23). One word everywhere: the
// events and screening contracts spell it themselves, and
// TestCameraKindIsOneWord holds the three equal.
const KindCamera = "camera"

// StartCameraPublish is StartPublish("") for a camera of room: it mints an
// ID and claims the publisher slot of a hub marked as that room's camera and
// capped at ingestBytesPerSec of publisher ingress (0 = no cap). It counts
// against MaxBroadcasts like any mint (D8).
func (r *Registry) StartCameraPublish(room string, ingestBytesPerSec int64) (string, *Publisher, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.opts.MaxBroadcasts > 0 && len(r.hubs) >= r.opts.MaxBroadcasts {
		return "", nil, ErrMaxBroadcasts
	}
	id, err := r.drawIDLocked()
	if err != nil {
		return "", nil, err
	}
	b := r.newHubLocked(id)
	b.cameraRoom = room
	if ingestBytesPerSec > 0 {
		b.ingestCap = newBandwidthLimiter(float64(ingestBytesPerSec))
	}
	pub, err := r.claimPublisherLocked(b)
	if err != nil {
		delete(r.hubs, id)
		return "", nil, err
	}
	r.setRoleLocked(b, false)
	r.busStarted(id, KindCamera)
	return id, pub, nil
}

// EdgePublishCamera is EdgePublish for a broadcast whose origin Lease says
// it is room's camera: a hub this call creates is marked before it can be
// subscribed to. An existing hub keeps the mark it has (an edge hub of a
// camera was created by this call; an origin hub being demoted carries its
// own).
func (r *Registry) EdgePublishCamera(id, room string) (string, *Publisher, error) {
	return r.edgePublish(id, room)
}

// CameraRoom returns the room a broadcast is a camera of, ok false for a
// stream or an unknown ID.
func (r *Registry) CameraRoom(id string) (room string, ok bool) {
	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return "", false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	b, exists := r.hubs[normID]
	if !exists || b.cameraRoom == "" {
		return "", false
	}
	return b.cameraRoom, true
}

// StopBroadcast ends a broadcast now as if its publisher had stopped on
// purpose: the hub is removed and every subscriber is closed with 4014, a
// live publisher included (docs/93 §5.2 step 8: the room's home ends a
// camera this way, never with the operator's 4006). The caller closes its
// own publisher session first if the publisher should read another code.
// It reports whether a hub was removed.
func (r *Registry) StopBroadcast(id string) bool {
	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return false
	}
	return r.removeBroadcast(normID, func(*broadcastHub) bool { return true },
		true, uint32(wire.CloseCodeBroadcasterStopped), "broadcaster stopped")
}

// ingestAllowed charges n publisher bytes against the hub's ingest cap and
// reports whether they fit. A hub without a cap always allows.
func (b *broadcastHub) ingestAllowed(n int) bool {
	if b.ingestCap == nil || b.ingestCap.consume(n) {
		return true
	}
	r := b.registry
	r.mu.Lock()
	b.ingestCapDroppedBytes += uint64(n)
	r.mu.Unlock()
	return false
}

// cameraKind is the kind label of a hub: KindCamera or "".
func cameraKind(b *broadcastHub) string {
	if b.cameraRoom != "" {
		return KindCamera
	}
	return ""
}
