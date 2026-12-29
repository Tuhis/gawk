package relayscan

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
)

// R100's three relay routes (docs/103 D8, D15), on the same ops listener and
// credential as the scan: the report queue the leader pulls, and the two
// participant routes Remove and Remove and ban call on the room's home pod.
//
// These responses carry ADDRESSES — the reporter's on the queue, the
// participant's on the address read — so nothing here logs a body, and
// callers drop an address as soon as they have used it (D10, D15).

// SchemaReports and SchemaRoomParticipantAddress are checked rather than
// assumed, like the scan's schemas.
const (
	SchemaReports                = adminapi.SchemaReports
	SchemaRoomParticipantAddress = adminapi.SchemaRoomParticipantAddress
)

// ReportsResponse is GET /internal/admin/reports — the relay's own type.
type ReportsResponse = adminapi.ReportsResponse

// ReportRecord is one queued report — the relay's own type.
type ReportRecord = adminapi.ReportRecord

// RoomParticipantAddress is the participant address read — the relay's own
// type.
type RoomParticipantAddress = adminapi.RoomParticipantAddress

// Sentinels for the participant routes and the queue. Check with errors.Is.
var (
	// ErrNotFound: 404 — the route is off (a relay without -reports, or
	// older), the pod is not the room's home, or the participant is gone.
	ErrNotFound = errors.New("relayscan: not found")
	// ErrStaleEpoch: 409 — the room moved home since the epoch was read, so
	// the participant ID names nobody (docs/103 D15).
	ErrStaleEpoch = errors.New("relayscan: stale room epoch")
)

// Reports reads one page of a pod's report queue after seq `after` of boot
// `boot` (D8). A 404 is ErrNotFound: the pod takes no reports, which the
// caller treats as "nothing here", not as a failure.
func (s *Scanner) Reports(ctx context.Context, addr string, after uint64, boot string) (ReportsResponse, error) {
	q := url.Values{}
	q.Set("after", strconv.FormatUint(after, 10))
	if boot != "" {
		q.Set("boot", boot)
	}
	var out ReportsResponse
	if err := s.call(ctx, http.MethodGet, addr, "/internal/admin/reports?"+q.Encode(), &out); err != nil {
		return ReportsResponse{}, err
	}
	if out.Schema != SchemaReports {
		return ReportsResponse{}, fmt.Errorf("relayscan: unexpected schema %q (want %q)", out.Schema, SchemaReports)
	}
	return out, nil
}

// ParticipantAddress reads a room participant's address from the room's home
// pod (D15).
func (s *Scanner) ParticipantAddress(ctx context.Context, addr, code string, id int, epoch uint64) (RoomParticipantAddress, error) {
	var out RoomParticipantAddress
	if err := s.call(ctx, http.MethodGet, addr, participantPath(code, id, epoch, ""), &out); err != nil {
		return RoomParticipantAddress{}, err
	}
	if out.Schema != SchemaRoomParticipantAddress {
		return RoomParticipantAddress{}, fmt.Errorf("relayscan: unexpected schema %q (want %q)", out.Schema, SchemaRoomParticipantAddress)
	}
	return out, nil
}

// RemoveParticipant removes a participant from a room on its home pod, as
// R97's Remove does (D15).
func (s *Scanner) RemoveParticipant(ctx context.Context, addr, code string, id int, epoch uint64) error {
	return s.call(ctx, http.MethodPost, addr, participantPath(code, id, epoch, "/remove"), nil)
}

func participantPath(code string, id int, epoch uint64, suffix string) string {
	return "/internal/admin/rooms/" + url.PathEscape(code) + "/participants/" + strconv.Itoa(id) + suffix +
		"?epoch=" + strconv.FormatUint(epoch, 10)
}

// call is get() for the R100 routes: any method, 404 and 409 typed, and a
// body decoded only on 200 (204 decodes nothing).
func (s *Scanner) call(ctx context.Context, method, addr, path string, out any) error {
	req, err := http.NewRequestWithContext(ctx, method, "http://"+addr+path, nil)
	if err != nil {
		return err
	}
	if s.opts.Token != "" {
		req.Header.Set("Authorization", "Bearer "+s.opts.Token)
	}
	resp, err := s.opts.Client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
		if out == nil {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
			return nil
		}
		return decodeLimited(resp.Body, out)
	case http.StatusNoContent:
		return nil
	case http.StatusNotFound:
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
		return ErrNotFound
	case http.StatusConflict:
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
		return ErrStaleEpoch
	default:
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
		// The path, never the query: it is a route name, and the status is
		// what the operator needs.
		route, _, _ := strings.Cut(path, "?")
		return fmt.Errorf("relayscan: %s %s returned %d", method, route, resp.StatusCode)
	}
}
