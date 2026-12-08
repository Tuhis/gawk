package serve

import (
	"crypto/x509"
	"fmt"
	"log/slog"
	"os"

	"github.com/Tuhis/gawk/gawk-server/internal/cluster"
	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/ops"
	"github.com/Tuhis/gawk/gawk-server/internal/popsrv"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/internal/transport"
)

// registryOptions maps the parsed config onto hub.Options. Every knob must be
// plumbed through here (flag + GAWK_* env + Helm value) — a knob that parses
// but isn't mapped is silently inert in production while wired-by-hand tests
// stay green.
func registryOptions(cfg config.Config) hub.Options {
	return hub.Options{
		MaxSubscribers:                cfg.MaxSubscribers,
		BroadcastGrace:                cfg.BroadcastGrace,
		PublisherStallTimeout:         cfg.PublisherStallTimeout,
		PublisherStallEnds:            cfg.PublisherStallEnds,
		MaxBroadcasts:                 cfg.MaxBroadcasts,
		MaxTotalSubscribers:           cfg.MaxTotalSubscribers,
		MaxBandwidthBytes:             cfg.MaxBandwidthBytes,
		MaxKeyframeBytes:              cfg.MaxKeyframeBytes,
		KeyframeWriteTimeout:          cfg.KeyframeWriteTimeout,
		DVR:                           hub.DVROptions{Window: cfg.DVRWindow, MaxBytes: cfg.DVRMaxBytes},
		DVRMaxCatchup:                 cfg.DVRMaxCatchup,
		DVRAudio:                      cfg.DVRAudio,
		LiveEdgeAudioOnReliableStream: cfg.LiveEdgeAudioOnReliableStream,
		// Also the ceiling on any subscriber's parity level.
		ParityDefault: cfg.ParityDefault,
		// The transport reads cfg directly for the dial gate and capability
		// bit; this mirror keeps the hub's options honest and the
		// carry-all-limits test complete.
		StripedDelivery: cfg.StripedDelivery,
		// The hub gates a DVR primary's StripeState and DVR leg admission on
		// it (docs/91 D7, D8).
		StripedDVR: cfg.StripedDVR,
		// The same for R73's uplink knobs: the transport advertises the
		// capability, routes carriers and sizes the receive windows from cfg;
		// the hub reads UplinkCarriers to gate the uplink /metrics series.
		UplinkCarriers:        cfg.UplinkCarriers,
		UplinkMaxBitrateBytes: cfg.UplinkMaxBitrateBytes,
		StatsKey:              cfg.StatsKey,
	}
}

// popIDReserved chains the R74 PoP reservation check onto the mint's
// IDReserved (docs/76 item 14): prev(id) || a PoP owns id, so a home mint
// never draws a reserved ID (the claim's ErrReserved redraw is the backstop
// for a reservation the cache has not seen). res is late-bound — cluster
// mode builds the set with the coordinator, after the hub — and nil answers
// false. Owner is non-blocking, as IDReserved runs under the hub's lock.
func popIDReserved(prev func(string) bool, res func() popsrv.Reservations) func(string) bool {
	return func(id string) bool {
		if prev != nil && prev(id) {
			return true
		}
		r := res()
		if r == nil {
			return false
		}
		_, owned := r.Owner(id)
		return owned
	}
}

// popReservationsFor is the reservation set a -pops home runs: the gawk/pop
// Leases in cluster mode (nil until coord exists), an in-memory set on a
// single pod, and none with -pops off.
func popReservationsFor(cfg config.Config, coord *cluster.Coordinator) popsrv.Reservations {
	switch {
	case !cfg.Pops:
		return nil
	case cfg.ClusterMode:
		if coord == nil {
			return nil
		}
		return popsrv.NewClusterReservations(coord)
	default:
		return popsrv.NewMemReservations()
	}
}

// roomOptions maps the parsed config onto roomsrv.Options — registryOptions'
// twin, under the same rule: every -room-* knob crosses here
// (TestRoomOptionsCarryAllKnobs). Wiring-only fields are set by Run.
func roomOptions(cfg config.Config) roomsrv.Options {
	var secret []byte
	if cfg.VoiceTicketSecret != "" {
		secret = []byte(cfg.VoiceTicketSecret)
	}
	return roomsrv.Options{
		EmptyGrace:      cfg.RoomEmptyGrace,
		MaxRooms:        cfg.MaxRooms,
		MaxBroadcasts:   cfg.MaxRoomBroadcasts,
		MaxParticipants: cfg.MaxRoomParticipants,
		CreateSecret:    cfg.RoomCreateSecret,
		// R89 (docs/93 D8): the registry's camera knobs. The ingest cap,
		// -camera-max-bandwidth, is the transport's: it reads cfg when it
		// mints a camera's hub (transport.startMint).
		Cameras: roomsrv.CameraOptions{
			Enabled:    cfg.RoomCameras,
			MaxPerRoom: cfg.MaxRoomCameras,
		},
		// R91 (docs/95 D2, D3): calls. The publish-secret gate of a call
		// mint is the transport's and reads cfg, as /publish does.
		Calls: roomsrv.CallOptions{
			Enabled:  cfg.RoomCalls,
			MaxPerIP: cfg.MaxCallsPerIP,
		},
		// R91 CL9 (docs/95 §5.9): the peek caps. Both are the registry's:
		// the per-address count is kept on the pod the peeker reached, the
		// per-room one on the room's home.
		Peeks: roomsrv.PeekOptions{
			MaxPerRoom: cfg.RoomMaxPeeks,
			MaxPerIP:   cfg.RoomMaxPeeksPerIP,
		},
		// R97 (docs/100 §5.8): the knock caps and timeout. The store seam is
		// cluster mode's, installed by wireRoomClusterSeams.
		Ask: roomsrv.AskOptions{
			MaxPerRoom: cfg.RoomMaxKnocks,
			MaxPerIP:   cfg.RoomMaxKnocksPerIP,
			Timeout:    cfg.RoomKnockTimeout,
		},
		// R79 (docs/80 §11.4): the registry's half of the voice knobs. The
		// observer dial's half (address, PSK, TLS name, roots) is the
		// transport's, mapped by voiceBridgeOptions.
		Voice: roomsrv.VoiceOptions{
			Enabled:         cfg.VoiceConfigured(),
			PublicURL:       cfg.VoiceBridgePublicURL,
			TicketSecret:    secret,
			MaxRooms:        cfg.VoiceMaxRooms,
			MaxUsersPerRoom: cfg.VoiceMaxUsersPerRoom,
		},
	}
}

// voiceBridgeOptions maps the config onto the observer dial (docs/80 D4) —
// the production call site of -voice-bridge-addr, -voice-bridge-server-name
// and -voice-bridge-ca-file (TestVoiceBridgeOptionsCarryEveryKnob). The CA
// file is read here, so an unreadable or empty one refuses to start rather
// than failing every dial. -voice-bridge-psk is read by the transport from
// the config, as -internal-psk is.
func voiceBridgeOptions(cfg config.Config) (transport.VoiceBridgeOptions, error) {
	o := transport.VoiceBridgeOptions{Addr: cfg.VoiceBridgeAddr, ServerName: cfg.VoiceBridgeServerName}
	if cfg.VoiceBridgeCAFile == "" {
		return o, nil
	}
	pem, err := os.ReadFile(cfg.VoiceBridgeCAFile)
	if err != nil {
		return o, fmt.Errorf("voice-bridge-ca-file: %w", err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(pem) {
		return o, fmt.Errorf("voice-bridge-ca-file %s: no PEM certificates", cfg.VoiceBridgeCAFile)
	}
	o.RootCAs = pool
	return o, nil
}

// screeningOptions maps the parsed config onto the R40 keyframe route
// (docs/71 D1) — the production call site of -screening-token, under the
// registryOptions rule (TestScreeningOptionsCarryTheToken). -screening-notice
// needs no mapping: the transport reads cfg directly.
func screeningOptions(cfg config.Config, r *hub.Registry, log *slog.Logger) *ops.ScreeningOptions {
	return &ops.ScreeningOptions{Registry: r, Token: cfg.ScreeningToken, Log: log}
}

// limits is the configured caps as gawk_limit series (docs/61). The names
// follow the flags; 0 = unlimited, as there.
func limits(cfg config.Config) metrics.Limits {
	l := metrics.Limits{
		"max_broadcasts":        float64(cfg.MaxBroadcasts),
		"max_subscribers":       float64(cfg.MaxSubscribers),
		"max_total_subscribers": float64(cfg.MaxTotalSubscribers),
		"max_bandwidth_bytes":   float64(cfg.MaxBandwidthBytes),
		"dvr_max_bytes":         float64(cfg.DVRMaxBytes),
		"max_rooms":             float64(cfg.MaxRooms),
		"max_room_broadcasts":   float64(cfg.MaxRoomBroadcasts),
		"max_room_participants": float64(cfg.MaxRoomParticipants),
		"conn_rate_limit":       cfg.ConnRateLimit,
		"conn_burst_limit":      float64(cfg.ConnBurstLimit),
	}
	// R79's caps only where voice is on: a relay without a bridge exports
	// no voice series at all.
	if cfg.VoiceConfigured() {
		l["voice_max_rooms"] = float64(cfg.VoiceMaxRooms)
		l["voice_max_users_per_room"] = float64(cfg.VoiceMaxUsersPerRoom)
	}
	// R89's caps only where cameras are on, for the same reason.
	if cfg.RoomCameras {
		l["max_room_cameras"] = float64(cfg.MaxRoomCameras)
		l["camera_max_bandwidth_bytes"] = float64(cfg.CameraMaxBandwidthBytes)
	}
	// R91's cap only where calls are on.
	if cfg.RoomCalls {
		l["max_calls_per_ip"] = float64(cfg.MaxCallsPerIP)
	}
	// The peek caps only where rooms are on: without them there is no peek
	// route, and a relay without rooms exports the series it always did.
	if cfg.Rooms {
		l["room_max_peeks"] = float64(cfg.RoomMaxPeeks)
		l["room_max_peeks_per_ip"] = float64(cfg.RoomMaxPeeksPerIP)
		l["room_max_knocks"] = float64(cfg.RoomMaxKnocks)
		l["room_max_knocks_per_ip"] = float64(cfg.RoomMaxKnocksPerIP)
		l["room_knock_timeout_seconds"] = cfg.RoomKnockTimeout.Seconds()
	}
	return l
}
