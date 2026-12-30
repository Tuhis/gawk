package ops

// R100's admin routes (docs/103 D8, D15), on the ops listener behind the
// same credential gate as the rest of /internal/admin/*:
//
//	GET  /internal/admin/reports?after=&boot=                      the queue
//	GET  /internal/admin/rooms/{code}/participants/{id}?epoch=     an address
//	POST /internal/admin/rooms/{code}/participants/{id}/remove?epoch=
//
// The first two carry addresses (a reporter's, a participant's), on the
// terms docs/42 D8 sets for publisher IPs: ClusterIP-only, credential-gated,
// never routed publicly. Neither handler logs one.
//
// Remove is the admin API's one write verb, and it is not enforcement: it
// ends a session once, like a keeper's Remove (R97). The IP ban that makes
// it stick still goes through the Ban CR, written by gawk-admin first
// (docs/103 D15), so docs/42 D2's single write path into enforcement holds.

import (
	"errors"
	"log/slog"
	"net/http"
	"strconv"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
)

// ErrParticipantNotFound and ErrParticipantStaleEpoch are what the
// participant hooks return for 404 and 409.
var (
	ErrParticipantNotFound   = errors.New("ops: participant not found here")
	ErrParticipantStaleEpoch = errors.New("ops: stale room epoch")
)

// ReportSource is the queue GET /internal/admin/reports reads.
type ReportSource interface {
	Boot() string
	After(boot string, seq uint64, limit int) ([]adminapi.ReportRecord, bool)
}

func registerReportRoutes(mux *http.ServeMux, opts *AdminOptions, log *slog.Logger) {
	if opts.Reports != nil {
		mux.Handle("GET /internal/admin/reports",
			opts.guard(log, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				q := r.URL.Query()
				var after uint64
				if v := q.Get("after"); v != "" {
					n, err := strconv.ParseUint(v, 10, 64)
					if err != nil {
						http.Error(w, "after: want a sequence number", http.StatusBadRequest)
						return
					}
					after = n
				}
				recs, more := opts.Reports.After(q.Get("boot"), after, adminapi.MaxReportsPage)
				writeAdminJSON(w, log, adminapi.ReportsResponse{
					Schema: adminapi.SchemaReports, Pod: opts.Pod, Boot: opts.Reports.Boot(),
					Reports: recs, More: more,
				})
			})))
	}
	if opts.RoomParticipant != nil {
		mux.Handle("GET /internal/admin/rooms/{code}/participants/{id}",
			opts.guard(log, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				code, epoch, pid, ok := participantArgs(w, r)
				if !ok {
					return
				}
				out, err := opts.RoomParticipant(code, epoch, pid)
				if !participantStatus(w, err) {
					return
				}
				out.Pod = opts.Pod
				writeAdminJSON(w, log, out)
			})))
	}
	if opts.RoomRemove != nil {
		mux.Handle("POST /internal/admin/rooms/{code}/participants/{id}/remove",
			opts.guard(log, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				code, epoch, pid, ok := participantArgs(w, r)
				if !ok {
					return
				}
				if !participantStatus(w, opts.RoomRemove(code, epoch, pid)) {
					return
				}
				w.Header().Set("Cache-Control", "no-store")
				w.WriteHeader(http.StatusNoContent)
			})))
	}
}

// participantArgs parses {code}, {id} and ?epoch=, answering 400 itself.
func participantArgs(w http.ResponseWriter, r *http.Request) (string, uint64, uint16, bool) {
	id, err := strconv.ParseUint(r.PathValue("id"), 10, 16)
	if err != nil || id == 0 {
		http.Error(w, "id: want a participant ID", http.StatusBadRequest)
		return "", 0, 0, false
	}
	epoch, err := strconv.ParseUint(r.URL.Query().Get("epoch"), 10, 64)
	if err != nil {
		http.Error(w, "epoch: want the room's home epoch", http.StatusBadRequest)
		return "", 0, 0, false
	}
	return r.PathValue("code"), epoch, uint16(id), true
}

// participantStatus maps a hook's error onto 404, 409 or 500, writing the
// answer; true means go on.
func participantStatus(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, ErrParticipantNotFound):
		http.Error(w, "no such participant in a room this pod homes", http.StatusNotFound)
	case errors.Is(err, ErrParticipantStaleEpoch):
		http.Error(w, "the room has moved home since that epoch", http.StatusConflict)
	default:
		http.Error(w, "the removal could not be saved", http.StatusServiceUnavailable)
	}
	return false
}
