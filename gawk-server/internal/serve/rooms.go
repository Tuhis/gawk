package serve

import (
	"context"

	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
)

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
