package serve

import (
	"context"
	"fmt"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/roomcluster"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// wireRoomClusterSeams installs the registry's cluster seams (docs/44 §4.5)
// on top of a store that may not exist yet: the CR create is the code
// reservation (Unreserve gives it back on the local re-check race), the
// attach secret is read from the room's Secret per join, and the status
// writes follow the room's life. Before the store exists the gates fail
// closed and the notifications are no-ops. One function so a test can prove
// every seam is wired.
//
// It also sets UnknownIsExpired: with the broadcast source fleet-wide,
// "unknown" means no hub here and no origin lease anywhere, and the poll must
// remove the attachment because the hub's expiry hook fires on the origin
// pod, not on the room's home.
func wireRoomClusterSeams(ro *roomsrv.Options, store func() *roomcluster.Store) {
	ro.UnknownIsExpired = true
	ro.Reserve = func(ctx context.Context, room *rooms.Room) error {
		st := store()
		if st == nil {
			return roomsrv.ErrUnavailable
		}
		return st.Reserve(ctx, room)
	}
	ro.Unreserve = func(ctx context.Context, code string) {
		if st := store(); st != nil {
			st.Unreserve(ctx, code)
		}
	}
	ro.AttachSecret = func(code string) (string, bool, error) {
		st := store()
		if st == nil {
			return "", false, fmt.Errorf("%w: room store not installed", roomsrv.ErrUnavailable)
		}
		return st.AttachSecret(code)
	}
	ro.OnRoomEnded = func(code string, reason uint8) {
		if st := store(); st != nil {
			st.RoomEnded(code, reason)
		}
	}
	ro.OnRoomEmpty = func(code string, empty bool) {
		if st := store(); st != nil {
			st.RoomEmpty(code, empty)
		}
	}
	ro.OnAttachmentsChanged = func(code string, list []rooms.Attachment) {
		if st := store(); st != nil {
			st.AttachmentsChanged(code, list)
		}
	}
	// R79 (docs/80 D7, D23): a room's voice epoch is its lease generation —
	// none without the store, so VoiceJoin answers Unavailable and a
	// registration is refused, never minted under a guess — and
	// -voice-max-rooms counts fleet-wide from the CRs.
	ro.VoiceEpoch = func(code string) (uint64, bool) {
		st := store()
		if st == nil {
			return 0, false
		}
		gen, held := st.Holding(code)
		return uint64(gen), held
	}
	// R97 (docs/100 D13, D26): the admission state lives on the CR. Without
	// the store every write fails closed.
	ro.Ask.Store = askStoreSeam{store}
	ro.VoiceRoomsInUse = func() int {
		if st := store(); st != nil {
			return st.CountVoiceDynamic()
		}
		return 0
	}
}

// wireRoomCameraSeams installs the registry's three camera hooks (R89,
// docs/93 §5.2) onto the transport, which carries each to the pod it is
// for. Called only with -room-cameras. One function so a test can prove
// every seam is wired: a registry without them would mint tickets and then
// neither confirm an attach against the holding pod nor end a camera.
func wireRoomCameraSeams(ro *roomsrv.Options, srv roomCameraServer) {
	ro.CameraConfirm = srv.CameraConfirm
	ro.OnCameraEnd = srv.CameraEnd
	ro.OnCameraRevoked = srv.CameraRevoked
}

// roomCameraServer is the transport slice wireRoomCameraSeams needs.
type roomCameraServer interface {
	CameraConfirm(ctx context.Context, ref roomsrv.CameraRef) error
	CameraEnd(ref roomsrv.CameraRef)
	CameraRevoked(rev roomsrv.CameraRevocation)
}

// installRooms puts the room registry on the transport and returns the rooms
// stats source for /statusz and the metrics collector (the transport's
// "proxy" rows merged over the registry's "home" rows). Nil with -rooms off.
// One function because the ORDER is the contract: the source is nil until
// the registry is installed.
func installRooms(srv roomsServer, reg *roomsrv.Registry) metrics.RoomStatsSource {
	if reg == nil {
		return nil
	}
	srv.SetRooms(reg)
	return srv.RoomStatsSource()
}

// roomsServer is the transport slice installRooms needs.
type roomsServer interface {
	SetRooms(*roomsrv.Registry)
	RoomStatsSource() metrics.RoomStatsSource
}

// askStoreSeam is roomsrv.AskStore over a store that may not exist yet:
// every write fails closed until it does.
type askStoreSeam struct{ store func() *roomcluster.Store }

func (a askStoreSeam) SetOverride(ctx context.Context, code string, o *rooms.AskToJoinOverride) error {
	st := a.store()
	if st == nil {
		return roomsrv.ErrUnavailable
	}
	return st.SetOverride(ctx, code, o)
}

func (a askStoreSeam) Revoke(ctx context.Context, code string, epoch, passID uint32) error {
	st := a.store()
	if st == nil {
		return roomsrv.ErrUnavailable
	}
	return st.Revoke(ctx, code, epoch, passID)
}

func (a askStoreSeam) Advance(ctx context.Context, code string, from uint32, due func(*time.Time) bool) (uint32, bool, error) {
	st := a.store()
	if st == nil {
		return from, false, roomsrv.ErrUnavailable
	}
	return st.Advance(ctx, code, from, due)
}

func (a askStoreSeam) Occupied(code string) {
	if st := a.store(); st != nil {
		st.Occupied(code)
	}
}
