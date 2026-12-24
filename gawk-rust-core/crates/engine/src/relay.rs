//! The relay seam (docs/38 §5): a narrow trait, not an abstraction for its
//! own sake — the send policy is defined by what happens when sends FAIL,
//! and only a seam lets tests script those failures. Mirrors the Go engine's
//! `RelaySession` interface (gawk-server/internal/pubsim/engine/relay.go).

use std::future::Future;
use std::pin::Pin;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Why a datagram send failed. `TooLarge` is the one the send policy reacts
/// to structurally (shrink the chunk budget once and re-chunk); everything
/// else drops the frame remainder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SendDatagramError {
    /// The datagram exceeds the path's max size. The transport's currently
    /// reported maximum rides along so the budget can shrink to fit.
    TooLarge { max_datagram_size: Option<usize> },
    /// The session is dead or the send failed for any other reason.
    Failed(String),
}

/// What happened to a keyframe stream write.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeyframeOutcome {
    /// Written and finished cleanly.
    Sent,
    /// Reset because a newer keyframe superseded it (code 1) or teardown
    /// aborted it.
    Cancelled,
    /// The write or finish failed.
    Failed(String),
}

/// Fires to abandon an in-flight keyframe write; the payload is the stream
/// error code (`KEYFRAME_SUPERSEDED_CODE` in practice).
pub type CancelSignal = tokio::sync::oneshot::Receiver<u32>;

/// One reliable uni stream carrying one keyframe. The whole write lifecycle
/// is a single consuming call so the select-on-cancel mechanics live in the
/// adapter (or the test fake), while the policy — one in flight, newest wins
/// — stays in the sender.
pub trait KeyframeWriter: Send {
    /// Writes `msg`, then finishes the stream — unless `cancel` fires first,
    /// in which case the stream is reset with the delivered code.
    fn write(
        self: Box<Self>,
        msg: Vec<u8>,
        cancel: CancelSignal,
    ) -> BoxFuture<'static, KeyframeOutcome>;
    /// Resets the stream without writing (used when the sender is already
    /// closed by teardown when the stream comes back from open).
    fn abort(self: Box<Self>, code: u32);
    /// Sets the stream's send priority, before anything is written: the
    /// keyframe stream goes ahead of an uplink carrier (docs/75 D3). A
    /// no-op for a transport without priorities.
    fn set_priority(&self, _priority: i32) {}
}

/// One uplink carrier (R73, docs/75 D1): a publisher-opened uni stream
/// carrying one GOP's delta records. The policy — what to write, when to
/// give up on it — is the carrier lane's (`crate::carrier`); this is only
/// the stream.
pub trait CarrierStream: Send {
    /// Sets the stream's send priority, before anything is written.
    fn set_priority(&mut self, priority: i32);
    /// Writes all of `buf`, resolving once the transport has taken it (QUIC
    /// flow control may hold it). Dropping the future abandons the write;
    /// the caller then resets the stream.
    fn write<'a>(&'a mut self, buf: &'a [u8]) -> BoxFuture<'a, Result<(), String>>;
    /// Finishes the stream (FIN) and resolves once the peer has
    /// acknowledged every byte — the only acknowledgement quinn exposes
    /// (docs/75 D3) — or with an error if the stream or connection failed.
    fn finish(&mut self) -> BoxFuture<'_, Result<(), String>>;
    /// Resets the stream with an application error code.
    fn reset(&mut self, code: u32);
}

/// A server-initiated uni stream (announce, resume token, capabilities,
/// telemetry hello). The caller bounds the read; the deadline is the
/// caller's (`tokio::time::timeout`).
pub trait ServerStream: Send {
    /// Reads to end of stream, erroring if it exceeds `limit` bytes.
    fn read_to_end(&mut self, limit: usize) -> BoxFuture<'_, Result<Vec<u8>, String>>;
}

/// Why a session ended, as far as the transport can say.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionClose {
    /// The relay closed the session with a WebTransport application close
    /// code (4000/4002/4004…). The resume supervisor's terminal/resumable
    /// split keys off this.
    Code(u32),
    /// Ordinary abrupt death — idle timeout, stateless reset, the connection
    /// simply going away. Precisely the case auto-resume exists for.
    Abrupt(String),
}

/// The narrow session seam. Datagram sends are synchronous (the transport
/// queues); stream operations are async.
pub trait RelaySession: Send + Sync + 'static {
    fn send_datagram(&self, dgram: &[u8]) -> Result<(), SendDatagramError>;
    /// Opens a reliable uni stream for one keyframe.
    fn open_keyframe_stream(&self) -> BoxFuture<'_, Result<Box<dyn KeyframeWriter>, String>>;
    /// Accepts the next server-initiated uni stream.
    fn accept_uni(&self) -> BoxFuture<'_, Result<Box<dyn ServerStream>, String>>;
    /// Receives the next datagram.
    fn receive_datagram(&self) -> BoxFuture<'_, Result<Vec<u8>, String>>;
    /// Resolves when the session dies, with the best available cause.
    fn closed(&self) -> BoxFuture<'_, SessionClose>;
    /// Closes the session cleanly (application close code 0), the way the
    /// Go engine's `Stop` does with `CloseWithError(0)`: the relay learns
    /// the publisher left NOW — viewers see "streamer away", a room shows
    /// the attachment as away — instead of at the QUIC idle timeout, which
    /// is what a shell that still holds the session would otherwise get.
    /// A no-op for a session with nothing to close.
    fn close(&self) {}
    /// Ends the session with an application close code the relay reads as
    /// the SESSION's close error (R78, docs/79 D2): a
    /// CLOSE_WEBTRANSPORT_SESSION capsule, delivered before the connection
    /// closes. [`RelaySession::close`] cannot carry one — its code is the
    /// QUIC connection's, which the relay never reads as the session's.
    /// Bounded by the transport ([`crate::transport::SESSION_CLOSE_WAIT`]);
    /// the connection is closed when it resolves either way. The default,
    /// for a transport without session close codes, closes plainly.
    fn close_with_code(&self, _code: u32) -> BoxFuture<'_, ()> {
        self.close();
        Box::pin(async {})
    }
    /// The QUIC stack's own packet counters for this connection — the one
    /// local view of leg-A loss (docs/57 D5). A datagram lost in the air
    /// "sent" fine as far as every other counter knows; QUIC's ack-based
    /// loss detection is what sees it. `None` for a transport without them.
    fn path_counters(&self) -> Option<PathCounters> {
        None
    }
    /// The relay's address, so a platform can tell which interface carries
    /// the broadcast (Wi-Fi or not, docs/57 D7). `None` when unknown.
    fn remote_address(&self) -> Option<std::net::SocketAddr> {
        None
    }
    /// Opens a uni stream for an uplink carrier (R73, docs/75 D1); the
    /// caller writes the prologue. Only ever called after the relay
    /// advertised `CAP_UPLINK_CARRIERS` on this session — an older relay
    /// resets a publisher's 0x0A stream as bad input (D2).
    fn open_uplink_carrier(&self) -> BoxFuture<'_, Result<Box<dyn CarrierStream>, String>> {
        Box::pin(async { Err("this transport has no uplink carriers".to_owned()) })
    }
    /// R100 (docs/103 D4): one request and its answer on a client-opened
    /// bidirectional stream: writes `msg`, finishes the send side, and reads
    /// the answer to its end, erroring past `limit` bytes. The caller bounds
    /// the time. A transport without bidirectional streams errors.
    fn request_bidi(&self, _msg: Vec<u8>, _limit: usize) -> BoxFuture<'_, Result<Vec<u8>, String>> {
        Box::pin(async { Err("this transport has no bidirectional streams".to_owned()) })
    }
}

/// Dials a reclaim of the running broadcast (`/publish/{id}?resume=…`): the
/// seam the session's resume path dials through, so tests can script what a
/// reclaim finds — the counterpart of [`crate::room::RoomDialer`].
pub trait PublishDialer: Send + Sync + 'static {
    fn dial(
        &self,
        url: &str,
    ) -> BoxFuture<'_, Result<std::sync::Arc<dyn RelaySession>, StartError>>;
}

/// Cumulative counters of one connection: QUIC packets sent and declared
/// lost, and datagrams offered to the stack against the DATAGRAM frames it
/// actually wrote (docs/75 D8).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PathCounters {
    pub sent: u64,
    pub lost: u64,
    /// Datagrams the session accepted (`send_datagram` returned `Ok`).
    pub datagrams_offered: u64,
    /// DATAGRAM frames the QUIC stack wrote into packets (quinn's
    /// `frame_tx.datagram`). Offered minus this is what the stack dropped
    /// from its own send buffer, plus whatever is still queued in it.
    pub datagrams_sent: u64,
    /// UDP payload bytes the connection put on the wire (quinn's
    /// `udp_tx.bytes`): the stream as the uplink carries it — media, parity,
    /// retransmissions and QUIC's own overhead (R75, docs/85 D2).
    pub wire_bytes: u64,
    /// The path's minimum RTT in microseconds (quinn's `path.min_rtt`, its
    /// initial estimate until the first sample; docs/85 D2). 0 for a
    /// transport that cannot tell.
    pub min_rtt_us: u64,
}

/// Which phase a start failure happened in. The shells' "Start a new
/// broadcast instead" offer is gated on `Connect` — a capture-phase failure
/// deliberately never offers a mint (R1's orphaned-viewers bug).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartPhase {
    Connect,
    Capture,
}

/// A failed start, carrying the HTTP status of a refused CONNECT when there
/// was one (401 wrong secret / 403 token refused / 404 unknown / 409 held /
/// 429 relay full / 451 banned by the operator, R39 docs/42 D15; 0 = the dial
/// never got an HTTP answer).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartError {
    pub phase: StartPhase,
    pub status: u16,
    pub message: String,
}

impl std::fmt::Display for StartError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.phase {
            StartPhase::Connect => write!(
                f,
                "connect failed (status {}): {}",
                self.status, self.message
            ),
            StartPhase::Capture => write!(f, "capture failed: {}", self.message),
        }
    }
}

impl std::error::Error for StartError {}

/// Builds the publish URL the way both Linux shells do
/// (gawk-server/internal/pubsim/engine/relay.go `PublishURL`): `/publish` to
/// mint, `/publish/{id}` to reclaim; the secret and the hex-encoded resume
/// token ride as query parameters because the relay only reads query params
/// (the browser WebTransport API cannot set headers, and the two
/// broadcasters must authenticate identically). The token is only sent when
/// BOTH an ID and a token are present.
///
/// Every dial also names the client for the relay's usage metrics (R59,
/// docs/61 D1): this distribution's `app` (`desktop`, or `ios` for the iOS
/// app, docs/67 D5) and the build target's `os`. New vs resumed the
/// relay tells from the path.
pub fn publish_url(
    relay_url: &str,
    broadcast_id: &str,
    secret: &str,
    resume_token_hex: &str,
) -> Result<String, String> {
    let mut url = url::Url::parse(relay_url).map_err(|e| format!("bad relay URL: {e}"))?;
    if !matches!(url.scheme(), "https") {
        return Err(format!("relay URL must be https, got {}", url.scheme()));
    }
    if broadcast_id.is_empty() {
        url.set_path("/publish");
    } else {
        url.set_path(&format!("/publish/{broadcast_id}"));
    }
    {
        let mut q = url.query_pairs_mut();
        if !secret.is_empty() {
            q.append_pair("secret", secret);
        }
        if !broadcast_id.is_empty() && !resume_token_hex.is_empty() {
            q.append_pair("resume", resume_token_hex);
        }
        q.append_pair("app", crate::defaults::this().app);
        q.append_pair("os", CLIENT_OS);
    }
    Ok(url.into())
}

/// R94 (docs/98 D7): the publish URL of a room camera (docs/93 D7). The
/// room's single-use camera ticket, lowercase hex, stands in for the
/// publish secret, and nothing else of a stream's publish applies: no
/// secret, no reclaim path, no resume token. It still names the client
/// for the usage metrics, as every dial does.
pub fn camera_publish_url(relay_url: &str, ticket_hex: &str) -> Result<String, String> {
    let mut url = url::Url::parse(relay_url).map_err(|e| format!("bad relay URL: {e}"))?;
    if !matches!(url.scheme(), "https") {
        return Err(format!("relay URL must be https, got {}", url.scheme()));
    }
    if ticket_hex.is_empty() {
        return Err("a camera publish needs its ticket".into());
    }
    url.set_path("/publish");
    url.set_query(None);
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("camera", &ticket_hex.to_ascii_lowercase());
        q.append_pair("app", crate::defaults::this().app);
        q.append_pair("os", CLIENT_OS);
    }
    Ok(url.into())
}

/// The `os` this build reports on its dials, from the relay's closed
/// vocabulary (docs/61 D1).
#[cfg(target_os = "windows")]
pub const CLIENT_OS: &str = "windows";
#[cfg(target_os = "macos")]
pub const CLIENT_OS: &str = "macos";
#[cfg(target_os = "ios")]
pub const CLIENT_OS: &str = "ios";
#[cfg(target_os = "android")]
pub const CLIENT_OS: &str = "android";
#[cfg(not(any(
    target_os = "windows",
    target_os = "macos",
    target_os = "ios",
    target_os = "android"
)))]
pub const CLIENT_OS: &str = "linux";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mint_reclaim_and_credential_rules() {
        let id = format!("app=desktop&os={CLIENT_OS}");
        // Mint: no ID, no resume param even if a stale token exists.
        assert_eq!(
            publish_url("https://api.gawk.ioio.fi:4433", "", "s3cret", "deadbeef").unwrap(),
            format!("https://api.gawk.ioio.fi:4433/publish?secret=s3cret&{id}")
        );
        // Reclaim: ID and token both present.
        assert_eq!(
            publish_url(
                "https://api.gawk.ioio.fi:4433",
                "K7XQ2M",
                "s3cret",
                "deadbeef"
            )
            .unwrap(),
            format!(
                "https://api.gawk.ioio.fi:4433/publish/K7XQ2M?secret=s3cret&resume=deadbeef&{id}"
            )
        );
        // No secret configured: parameter omitted entirely.
        assert_eq!(
            publish_url("https://localhost:4433", "", "", "").unwrap(),
            format!("https://localhost:4433/publish?{id}")
        );
        // Token without an ID is never sent (a mint must not carry a stale
        // token), and an ID without a token sends a bare reclaim the R17
        // relay will refuse with 403 — but that refusal is the relay's call.
        assert_eq!(
            publish_url("https://localhost:4433", "K7XQ2M", "", "").unwrap(),
            format!("https://localhost:4433/publish/K7XQ2M?{id}")
        );
        assert!(publish_url("http://localhost:4433", "", "", "").is_err());
        assert!(publish_url("not a url", "", "", "").is_err());
    }

    #[test]
    fn a_camera_publish_carries_its_ticket_and_no_secret() {
        let id = format!("app=desktop&os={CLIENT_OS}");
        assert_eq!(
            camera_publish_url("https://api.gawk.ioio.fi:4433/", "A0B1C2").unwrap(),
            format!("https://api.gawk.ioio.fi:4433/publish?camera=a0b1c2&{id}")
        );
        assert!(camera_publish_url("https://localhost:4433", "").is_err());
        assert!(camera_publish_url("http://localhost:4433", "aa").is_err());
    }

    #[test]
    fn client_os_matches_the_build_target() {
        let want = if cfg!(target_os = "windows") {
            "windows"
        } else if cfg!(target_os = "macos") {
            "macos"
        } else if cfg!(target_os = "ios") {
            "ios"
        } else if cfg!(target_os = "android") {
            "android"
        } else {
            "linux"
        };
        assert_eq!(CLIENT_OS, want);
    }
}
