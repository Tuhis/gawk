package poplink

import (
	"encoding/json"
	"time"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
	"github.com/Tuhis/gawk/gawk-server/pops"
)

// Record type names: the "t" of every frame. A name is the protocol; never
// rename one, add a new type instead.
const (
	// PoP → home.
	THello   = "hello"
	TReserve = "reserve"
	TRelease = "release"
	// THeld (2026-12): the PoP's whole reservation set, after every (re)link.
	THeld   = "held"
	TState  = "state"
	TWall   = "wall"
	TRefuse = "refuse"
	TCSR    = "csr"
	TStats  = "stats"
	THealth = "health"
	// R77 (docs/78 D2, D7): token requests and the PoP's relay-side view.
	TTelemetryMint = "telemetryMint"
	TTelemetryObs  = "telemetryObs"
	// Home → PoP.
	TCredential  = "credential"
	TConfig      = "config"
	TReserved    = "reserved"
	TWant        = "want"
	TBan         = "ban"
	TCertificate = "certificate"
	TBye         = "bye"
	// R77 (docs/78 D2): minted tokens, or why not.
	TTelemetryTokens  = "telemetryTokens"
	TTelemetryRefused = "telemetryRefused"
	// The first record on a room-proxy bidi stream (W3-wall).
	TRoomOpen = "roomOpen"
)

// Enumerated string values.
const (
	WallAttach = "attach"
	WallDetach = "detach"

	RefuseBudget  = "budget"
	RefuseUnknown = "unknown"

	// Reserved results (docs/76 item 14).
	//
	// ReservedOK: the ID is now this PoP's reservation.
	ReservedOK = "ok"
	// ReservedConflict: the ID is taken (a home broadcast or any PoP's
	// reservation); the PoP keeps the broadcast local-only.
	ReservedConflict = "conflict"
	// ReservedLimit: the PoP is at its spec.limits.maxBroadcasts; the
	// broadcast stays party-only.
	ReservedLimit = "limit"

	// Bye reasons (docs/76 item 11): the console tells them apart, which
	// close code 4006 alone cannot.
	ByeRepair  = "repair"
	ByeRevoked = "revoked"
	ByeExpired = "expired"

	// TelemetryRefused reasons (docs/78 D4).
	TelemetryRefusedScope = "scope"
	TelemetryRefusedRate  = "rate"
	// TelemetryRefusedError: home failed to mint; ask again later.
	TelemetryRefusedError = "error"
)

// MaxTelemetryMint is the most tokens one TelemetryMint may ask for.
const MaxTelemetryMint = 8

// DefaultRelayPort is the port a PoP relay serves WebTransport on unless
// gawk-relay -addr says otherwise.
const DefaultRelayPort = 4433

// Hello is the PoP's first record on a link, and is sent again whenever
// what it carries changes (a certificate rotation, a new LAN address).
// NamedHost is the name the PoP already holds a certificate for, so home
// can tell a fresh install from a restart. LanAddr is an IP literal, with
// ":port" when the relay listens elsewhere than DefaultRelayPort.
type Hello struct {
	Version       string   `json:"version,omitempty"`
	Proto         int      `json:"proto,omitempty"`
	LanAddr       string   `json:"lanAddr,omitempty"`
	LanCandidates []string `json:"lanCandidates,omitempty"`
	PinnedHashes  []string `json:"pinnedHashes,omitempty"`
	NamedHost     string   `json:"namedHost,omitempty"`
}

// Reserve asks home to reserve broadcast IDs minted at the PoP; home
// answers one Reserved per ID.
type Reserve struct {
	IDs []string `json:"ids,omitempty"`
}

// Release gives reserved IDs back.
type Release struct {
	IDs []string `json:"ids,omitempty"`
}

// Held is every broadcast the PoP holds a reservation for, or is waiting on
// one for, sent once after each (re)link, after that link's Reserve. Home
// releases the reservations it has for the PoP that are not listed: the
// ones whose Release was lost while the link was down, and all of a relay
// that restarted. A home that predates the record ignores it.
type Held struct {
	IDs []string `json:"ids,omitempty"`
}

// State is a broadcast's live/away state at the PoP.
type State struct {
	ID               string `json:"id,omitempty"`
	Live             bool   `json:"live,omitempty"`
	Label            string `json:"label,omitempty"`
	PublisherLanAddr string `json:"publisherLanAddr,omitempty"`
}

// Wall attaches a broadcast to, or detaches it from, the party wall.
type Wall struct {
	Op    string `json:"op,omitempty"`
	ID    string `json:"id,omitempty"`
	Label string `json:"label,omitempty"`
}

// Refuse answers a Want the PoP cannot meet.
type Refuse struct {
	ID     string `json:"id,omitempty"`
	Reason string `json:"reason,omitempty"`
}

// CSR carries the named tier's certificate request.
type CSR struct {
	PEM string `json:"pem,omitempty"`
}

// Stats is the PoP's periodic use report. Uplink and Downlink are the
// host-lowered ceilings (zero fields: not lowered).
type Stats struct {
	UplinkMbps      float64                 `json:"uplinkMbps,omitempty"`
	UplinkStreams   int                     `json:"uplinkStreams,omitempty"`
	Uplink          pops.Budget             `json:"uplink,omitempty"`
	Downlink        pops.Budget             `json:"downlink,omitempty"`
	DownlinkStreams int                     `json:"downlinkStreams,omitempty"`
	GuestsConnected int                     `json:"guestsConnected,omitempty"`
	Broadcasts      []adminapi.PopBroadcast `json:"broadcasts,omitempty"`
}

// Health is the PoP's self-check, sent when it changes.
type Health struct {
	Lines []adminapi.HealthLine `json:"lines,omitempty"`
}

// Credential is the first record home sends after a pairing redeem, once.
type Credential struct {
	Credential string `json:"credential,omitempty"`
}

// Config is what home tells a linked PoP, sent after its Hello and again
// whenever the Pop changes.
type Config struct {
	PopName         string      `json:"popName,omitempty"`
	UID             string      `json:"uid,omitempty"`
	DisplayName     string      `json:"displayName,omitempty"`
	HomeOrigin      string      `json:"homeOrigin,omitempty"`
	WallCode        string      `json:"wallCode,omitempty"`
	NamedHost       string      `json:"namedHost,omitempty"`
	Uplink          pops.Budget `json:"uplink,omitempty"`
	Downlink        pops.Budget `json:"downlink,omitempty"`
	MaxBroadcasts   int         `json:"maxBroadcasts,omitempty"`
	AutoSwitch      bool        `json:"autoSwitch,omitempty"`
	ScreeningNotice bool        `json:"screeningNotice,omitempty"`
	HomeRooms       bool        `json:"homeRooms,omitempty"`
	NotAfter        *time.Time  `json:"notAfter,omitempty"`
	// Telemetry is set while home collects telemetry (docs/78 D2): the PoP
	// then asks home for tokens and sends its sessions hellos. Absent, the
	// PoP sends none, as before R77.
	Telemetry *TelemetryConfig `json:"telemetry,omitempty"`
}

// TelemetryConfig is what a PoP's telemetry hellos and ingest-URL records
// carry, so they are byte-identical to a home pod's.
type TelemetryConfig struct {
	ReportIntervalMs uint16 `json:"reportIntervalMs,omitempty"`
	AdvertiseURL     string `json:"advertiseURL,omitempty"`
}

// TelemetryMint asks home for up to N tokens (at most MaxTelemetryMint) for
// sessions of broadcast ID in Role ("viewer" or "broadcaster").
type TelemetryMint struct {
	ID   string `json:"id,omitempty"`
	Role string `json:"role,omitempty"`
	N    int    `json:"n,omitempty"`
}

// TelemetryTokens answers a TelemetryMint: hex tokens minted by home under
// the fleet key, over home's BroadcastKey (hex) for ID, each marked with
// this PoP's issuer key (docs/78 D3).
type TelemetryTokens struct {
	ID           string   `json:"id,omitempty"`
	Role         string   `json:"role,omitempty"`
	BroadcastKey string   `json:"broadcastKey,omitempty"`
	Tokens       []string `json:"tokens,omitempty"`
}

// TelemetryRefused answers a TelemetryMint home will not mint for.
type TelemetryRefused struct {
	ID     string `json:"id,omitempty"`
	Role   string `json:"role,omitempty"`
	Reason string `json:"reason,omitempty"`
}

// TelemetryObs is one broadcast's relay-side view at the PoP (docs/78 D7):
// its hub's /statusz entry by raw ID. Part 0 carries Broadcast (the entry
// without its subscriber details) and starts a new snapshot; Subscribers are
// the details, split over parts 0..n so a record stays under MaxRecordBytes.
type TelemetryObs struct {
	ID          string            `json:"id,omitempty"`
	Part        int               `json:"part,omitempty"`
	Broadcast   json.RawMessage   `json:"broadcast,omitempty"`
	Subscribers []json.RawMessage `json:"subscribers,omitempty"`
}

// Reserved answers one Reserve ID.
type Reserved struct {
	ID     string `json:"id,omitempty"`
	Result string `json:"result,omitempty"`
}

// Want asks the PoP to forward a broadcast home (an outside viewer).
type Want struct {
	ID string `json:"id,omitempty"`
}

// Ban forwards an ID ban for a broadcast the PoP owns. Until nil is
// permanent. An Until already past lifts a ban forwarded earlier on the
// link (an operator removed it, or ended a cooldown early): home sends
// BanLifted, which a PoP that predates lifting ignores as an expired ban.
type Ban struct {
	ID    string     `json:"id,omitempty"`
	Until *time.Time `json:"until,omitempty"`
}

// BanLifted is the Until of a lift record: any time in the past would do.
var BanLifted = time.Unix(1, 0).UTC()

// Certificate delivers the named tier's chain for one CSR.
type Certificate struct {
	ChainPEM     string `json:"chainPEM,omitempty"`
	ForCSRSHA256 string `json:"forCSRSHA256,omitempty"`
}

// Bye is the last record before home closes the link with 4006.
type Bye struct {
	Reason string `json:"reason,omitempty"`
}

// RoomOpen is the first record on a room-proxy stream; raw room-control
// bytes follow it.
type RoomOpen struct {
	Path     string `json:"path,omitempty"`
	RawQuery string `json:"rawQuery,omitempty"`
}

// Record is one of this package's record types, by value or by pointer. Read
// returns pointers.
type Record interface{ recordType() string }

func (Hello) recordType() string            { return THello }
func (Reserve) recordType() string          { return TReserve }
func (Release) recordType() string          { return TRelease }
func (Held) recordType() string             { return THeld }
func (State) recordType() string            { return TState }
func (Wall) recordType() string             { return TWall }
func (Refuse) recordType() string           { return TRefuse }
func (CSR) recordType() string              { return TCSR }
func (Stats) recordType() string            { return TStats }
func (Health) recordType() string           { return THealth }
func (TelemetryMint) recordType() string    { return TTelemetryMint }
func (TelemetryObs) recordType() string     { return TTelemetryObs }
func (Credential) recordType() string       { return TCredential }
func (Config) recordType() string           { return TConfig }
func (Reserved) recordType() string         { return TReserved }
func (Want) recordType() string             { return TWant }
func (Ban) recordType() string              { return TBan }
func (Certificate) recordType() string      { return TCertificate }
func (Bye) recordType() string              { return TBye }
func (TelemetryTokens) recordType() string  { return TTelemetryTokens }
func (TelemetryRefused) recordType() string { return TTelemetryRefused }
func (RoomOpen) recordType() string         { return TRoomOpen }

// TypeOf returns a record's type name.
func TypeOf(rec Record) string { return rec.recordType() }

// factories maps a type name to a fresh record.
var factories = func() map[string]func() Record {
	m := map[string]func() Record{}
	for _, mk := range []func() Record{
		func() Record { return new(Hello) },
		func() Record { return new(Reserve) },
		func() Record { return new(Release) },
		func() Record { return new(Held) },
		func() Record { return new(State) },
		func() Record { return new(Wall) },
		func() Record { return new(Refuse) },
		func() Record { return new(CSR) },
		func() Record { return new(Stats) },
		func() Record { return new(Health) },
		func() Record { return new(TelemetryMint) },
		func() Record { return new(TelemetryObs) },
		func() Record { return new(Credential) },
		func() Record { return new(Config) },
		func() Record { return new(Reserved) },
		func() Record { return new(Want) },
		func() Record { return new(Ban) },
		func() Record { return new(Certificate) },
		func() Record { return new(Bye) },
		func() Record { return new(TelemetryTokens) },
		func() Record { return new(TelemetryRefused) },
		func() Record { return new(RoomOpen) },
	} {
		m[TypeOf(mk())] = mk
	}
	return m
}()
