package api

// Which room each broadcast is in (R103, docs/106 D1-D4), for the grouped
// Broadcasts view. The scan that produced the rows also carries every live
// room with its attachments and people, so the join happens on one snapshot.
// The Room CRs are read only when the scan cannot answer by itself.

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/Tuhis/gawk/gawk-admin/internal/kube"
	"github.com/Tuhis/gawk/gawk-admin/internal/relayscan"
	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// roomListTimeout bounds the Room CR list. It runs just when a pod has already
// cost the scan its own timeout, and the view polls every 5 s and drops an
// answer that takes longer.
const roomListTimeout = time.Second

// broadcastRoomJSON is one room that a row of the broadcasts list is in.
type broadcastRoomJSON struct {
	// Name is the normalized code: what broadcastJSON.Room refers to.
	Name        string `json:"name"`
	Code        string `json:"code"`
	DisplayName string `json:"displayName,omitempty"`
	Kind        string `json:"kind,omitempty"`
	Key         string `json:"key,omitempty"`
	// Live is false when the room's home pod did not answer: who is there is
	// then unknown, and Participants is absent rather than empty.
	Live         bool                   `json:"live"`
	Participants *[]roomParticipantJSON `json:"participants,omitempty"`

	createdAt string
}

// joinRooms sets Room on every row whose room is known and returns the rooms
// those rows name, in the rooms view's order. known is false when a row
// without a room may still be in one.
func (a *API) joinRooms(ctx context.Context, rows []broadcastJSON, snap relayscan.Snapshot) (list []broadcastRoomJSON, known bool) {
	byName := map[string]broadcastRoomJSON{}
	// in lists each broadcast's rooms. More than one is a party broadcast that
	// is on its PoP's wall and in a room as well (docs/76 OD17).
	in := map[string][]string{}
	attach := func(id, room string) {
		id = strings.ToUpper(id)
		for _, r := range in[id] {
			if r == room {
				return
			}
		}
		in[id] = append(in[id], room)
	}
	twoRooms := false
	for _, r := range snap.Rooms {
		byName[r.Code] = scannedRoom(r)
		for _, at := range r.Attachments {
			attach(at.BroadcastID, r.Code)
		}
	}
	for _, names := range in {
		twoRooms = twoRooms || len(names) > 1
	}

	answered := map[string]bool{}
	known = snap.PodsAnswered >= snap.PodsResolved
	for _, p := range snap.Pods {
		if p.Reachable && p.RoomsErr == "" {
			answered[p.Name] = true
		} else {
			known = false
		}
	}

	complete := known
	walls := map[string]bool{}
	if (!known || twoRooms) && a.opts.Rooms != nil {
		listCtx, cancel := context.WithTimeout(ctx, roomListTimeout)
		crs, err := a.opts.Rooms.List(listCtx)
		cancel()
		if err != nil {
			a.log.Warn("listing rooms for the broadcast view failed; grouping by the scan alone", "err", err)
		} else {
			known = true
			for _, obj := range crs {
				if obj.Err != nil {
					// Unreadable. If a pod is missing, this may be the room of a
					// stream nothing else places.
					if _, live := byName[obj.Name]; !live && !complete {
						known = false
					}
					continue
				}
				walls[obj.Name] = obj.Room.Spec.Pop != ""
				lease := obj.Room.Status.Lease
				if _, live := byName[obj.Name]; live || lease == nil || lease.Holder == "" || answered[lease.Holder] {
					// The scan has the room, or its home answered and does
					// not: the CR adds nothing true.
					continue
				}
				byName[obj.Name] = crRoom(obj)
				for _, at := range obj.Room.Status.Attachments {
					attach(at.BroadcastID, obj.Name)
				}
			}
		}
	}

	used := map[string]bool{}
	for i := range rows {
		b := &rows[i]
		switch {
		case b.CameraRoom != "":
			b.Room = b.CameraRoom
			if _, ok := byName[b.Room]; !ok {
				byName[b.Room] = broadcastRoomJSON{Name: b.Room, Code: b.Room}
			}
		default:
			b.Room = pickRoom(in[strings.ToUpper(b.ID)], walls)
		}
		if b.Room != "" {
			used[b.Room] = true
		}
	}
	list = make([]broadcastRoomJSON, 0, len(used))
	for name := range used {
		list = append(list, byName[name])
	}
	sort.Slice(list, func(i, j int) bool {
		x, y := list[i], list[j]
		if xs, ys := x.Kind == rooms.KindStatic, y.Kind == rooms.KindStatic; xs != ys {
			return xs
		}
		if x.createdAt != y.createdAt {
			return x.createdAt > y.createdAt
		}
		return x.Name < y.Name
	})
	return list, known
}

// pickRoom prefers an ordinary room to a party wall.
func pickRoom(names []string, walls map[string]bool) string {
	for _, n := range names {
		if !walls[n] {
			return n
		}
	}
	if len(names) > 0 {
		return names[0]
	}
	return ""
}

func scannedRoom(r relayscan.RoomAggregate) broadcastRoomJSON {
	parts := make([]roomParticipantJSON, 0, len(r.Participants))
	for _, p := range r.Participants {
		parts = append(parts, renderParticipant(p))
	}
	return broadcastRoomJSON{
		Name: r.Code, Code: r.DisplayCode, DisplayName: r.DisplayName, Kind: r.Kind, Key: r.Key,
		Live: true, Participants: &parts, createdAt: formatTime(r.CreatedAt),
	}
}

func crRoom(obj kube.RoomObject) broadcastRoomJSON {
	r := renderRoom(obj)
	return broadcastRoomJSON{
		Name: r.Name, Code: r.Code, DisplayName: r.DisplayName, Kind: r.Kind, Key: r.Key, createdAt: r.CreatedAt,
	}
}
