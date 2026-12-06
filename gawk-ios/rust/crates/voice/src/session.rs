//! One bridge session (docs/80 D7, D20): `CONNECT /voice` on the URL the
//! room's VoiceTicket names, the VoiceHello first on the one bidirectional
//! stream, VoiceState records back, VoiceControl records out, VoiceFrame
//! datagrams both ways, and the bridge's SessionClosing on a uni stream
//! just before it closes (the in-band close code, docs/80 §11.3).

use gawk_engine::relay::{BoxFuture, ServerStream, SessionClose, StartError};
use gawk_engine::transport::{self, CertHash, WtVoiceConn};
use gawk_wire as wire;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use tokio::sync::mpsc;

/// The bridge session's seam: the production side is wtransport
/// ([`WtVoiceDialer`]); tests script it.
pub trait VoiceConn: Send + Sync + 'static {
    fn write(&self, record: &[u8]) -> BoxFuture<'_, Result<(), String>>;
    fn read(&self, n: usize) -> BoxFuture<'_, Result<Vec<u8>, String>>;
    fn send_datagram(&self, dgram: &[u8]) -> Result<(), String>;
    fn receive_datagram(&self) -> BoxFuture<'_, Result<Vec<u8>, String>>;
    fn accept_uni(&self) -> BoxFuture<'_, Result<Box<dyn ServerStream>, String>>;
    fn closed(&self) -> BoxFuture<'_, SessionClose>;
    fn close(&self);
}

pub trait VoiceDialer: Send + Sync + 'static {
    fn dial(&self, url: &str) -> BoxFuture<'_, Result<Arc<dyn VoiceConn>, StartError>>;
}

impl VoiceConn for WtVoiceConn {
    fn write(&self, record: &[u8]) -> BoxFuture<'_, Result<(), String>> {
        WtVoiceConn::write(self, record)
    }
    fn read(&self, n: usize) -> BoxFuture<'_, Result<Vec<u8>, String>> {
        WtVoiceConn::read(self, n)
    }
    fn send_datagram(&self, dgram: &[u8]) -> Result<(), String> {
        WtVoiceConn::send_datagram(self, dgram)
    }
    fn receive_datagram(&self) -> BoxFuture<'_, Result<Vec<u8>, String>> {
        WtVoiceConn::receive_datagram(self)
    }
    fn accept_uni(&self) -> BoxFuture<'_, Result<Box<dyn ServerStream>, String>> {
        WtVoiceConn::accept_uni(self)
    }
    fn closed(&self) -> BoxFuture<'_, SessionClose> {
        WtVoiceConn::closed(self)
    }
    fn close(&self) {
        WtVoiceConn::close(self)
    }
}

/// The production dialer: the app's origin (`gawk://ios`, docs/97 D16) and
/// the room's trust (insecure for a dev relay, or its certificate pins).
pub struct WtVoiceDialer {
    pub origin: String,
    pub insecure: bool,
    pub pins: Vec<CertHash>,
}

impl VoiceDialer for WtVoiceDialer {
    fn dial(&self, url: &str) -> BoxFuture<'_, Result<Arc<dyn VoiceConn>, StartError>> {
        let url = url.to_owned();
        Box::pin(async move {
            let c =
                transport::dial_voice_pinned(&url, &self.origin, self.insecure, &self.pins).await?;
            Ok(Arc::new(c) as Arc<dyn VoiceConn>)
        })
    }
}

fn frame(msg: &[u8]) -> Option<Vec<u8>> {
    let mut rec = Vec::with_capacity(msg.len() + wire::ROOM_RECORD_HEADER_SIZE);
    wire::append_room_record(&mut rec, msg).ok()?;
    Some(rec)
}

/// The VoiceHello record (docs/80 D7): the ticket and the hello flags.
pub fn hello_record(flags: u8, ticket: &[u8]) -> Option<Vec<u8>> {
    let mut msg = Vec::new();
    wire::append_voice_hello(
        &mut msg,
        &wire::VoiceHello {
            protocol: wire::VOICE_PROTOCOL_VERSION,
            flags,
            ticket,
        },
    )
    .ok()?;
    frame(&msg)
}

/// A VoiceControl record (self mute, self deaf).
pub fn control_record(flags: u8) -> Option<Vec<u8>> {
    let mut msg = Vec::new();
    wire::append_voice_control(&mut msg, flags).ok()?;
    frame(&msg)
}

async fn read_record(conn: &dyn VoiceConn) -> Result<Vec<u8>, String> {
    let hdr = conn.read(wire::ROOM_RECORD_HEADER_SIZE).await?;
    let n = wire::parse_room_record_length(&hdr).map_err(|e| e.to_string())?;
    conn.read(n).await
}

/// A VoiceState, owned.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BridgeState {
    pub flags: u8,
    pub session: u32,
    pub name: String,
}

/// What a session reports while it runs. Called from the session's tasks.
pub trait SessionSink: Send + Sync + 'static {
    fn state(&self, s: BridgeState);
    fn frame(&self, header: wire::VoiceFrameHeader, payload: &[u8]);
}

/// Serves one bridge session until it ends and returns its close code:
/// the WebTransport code when there is one, else the bridge's in-band
/// SessionClosing, else `None` (an abrupt death). The hello must already
/// be written.
pub async fn serve(conn: Arc<dyn VoiceConn>, sink: Arc<dyn SessionSink>) -> Option<u32> {
    let in_band = Arc::new(AtomicU32::new(0));
    let (rec_tx, mut rec_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let reader = {
        let conn = conn.clone();
        tokio::spawn(async move {
            while let Ok(rec) = read_record(conn.as_ref()).await {
                if rec_tx.send(rec).is_err() {
                    return;
                }
            }
        })
    };
    let datagrams = {
        let (conn, sink) = (conn.clone(), sink.clone());
        tokio::spawn(async move {
            while let Ok(d) = conn.receive_datagram().await {
                if let Ok((h, p)) = wire::parse_voice_frame(&d) {
                    sink.frame(h, p);
                }
            }
        })
    };
    let closing = {
        let (conn, in_band) = (conn.clone(), in_band.clone());
        tokio::spawn(async move {
            while let Ok(mut s) = conn.accept_uni().await {
                if let Ok(msg) = s.read_to_end(64).await
                    && let Ok(code) = wire::parse_session_closing(&msg)
                {
                    in_band.store(code, Ordering::SeqCst);
                }
            }
        })
    };
    let closed = conn.closed();
    tokio::pin!(closed);
    let cause = loop {
        tokio::select! {
            rec = rec_rx.recv() => match rec {
                Some(rec) => {
                    if let Ok(s) = wire::parse_voice_state(&rec) {
                        sink.state(BridgeState { flags: s.flags, session: s.session, name: s.name.to_owned() });
                    }
                }
                None => break (&mut closed).await,
            },
            c = &mut closed => break c,
        }
    };
    // Give the closing stream a moment to land when the transport said
    // nothing useful (it is sent ~250 ms before the close).
    if !matches!(cause, SessionClose::Code(c) if c != 0) && in_band.load(Ordering::SeqCst) == 0 {
        let _ = tokio::time::timeout(std::time::Duration::from_millis(300), async {
            while in_band.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        })
        .await;
    }
    reader.abort();
    datagrams.abort();
    closing.abort();
    match cause {
        SessionClose::Code(c) if c != 0 => Some(c),
        _ => match in_band.load(Ordering::SeqCst) {
            0 => None,
            c => Some(c),
        },
    }
}
