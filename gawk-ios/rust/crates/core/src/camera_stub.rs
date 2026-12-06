//! R91: room cameras are published only by the Apple builds (the encoder is
//! VideoToolbox). Elsewhere — the host tests — the camera is unsupported,
//! with the same shape so the room watcher compiles everywhere.

use crate::call::{CameraPhase, CameraStatus};
use gawk_engine::room::{RoomRequest, RoomSummary};
use std::time::Instant;
use tokio::sync::mpsc;

#[derive(Clone, Default)]
pub(crate) struct Slot;
pub(crate) struct Connect;

pub(crate) fn real_connect() -> Connect {
    Connect
}

pub(crate) enum CamMsg {}

#[derive(Debug)]
pub(crate) enum Act {
    #[allow(dead_code)]
    Request(RoomRequest),
    Status(CameraStatus),
}

#[allow(dead_code)]
pub(crate) struct CameraCfg {
    pub relay_url: String,
    pub origin: String,
    pub insecure: bool,
    pub cert_hashes: Vec<gawk_engine::transport::CertHash>,
}

pub(crate) struct CameraCtl {
    pub slot: Slot,
}

impl CameraCtl {
    pub fn new(_cfg: CameraCfg, _connect: Connect, _tx: mpsc::UnboundedSender<CamMsg>) -> Self {
        CameraCtl { slot: Slot }
    }
    pub fn want(&mut self, on: bool, _room: Option<&RoomSummary>, _now: Instant) -> Vec<Act> {
        vec![Act::Status(CameraStatus {
            phase: if on {
                CameraPhase::Failed
            } else {
                CameraPhase::Off
            },
            message: if on {
                "Cameras need the iOS app.".into()
            } else {
                String::new()
            },
        })]
    }
    pub fn on_ticket(&mut self, _n: Vec<u8>, _t: Vec<u8>, _now: Instant) -> Vec<Act> {
        Vec::new()
    }
    pub fn on_rejected(&mut self, _c: u8, _r: u8, _now: Instant) -> Vec<Act> {
        Vec::new()
    }
    pub fn on_room(&mut self, _s: &RoomSummary, _new: bool, _now: Instant) -> Vec<Act> {
        Vec::new()
    }
    pub fn on_msg(&mut self, msg: CamMsg, _now: Instant) -> Vec<Act> {
        match msg {}
    }
    pub fn on_timer(&mut self, _now: Instant) -> Vec<Act> {
        Vec::new()
    }
    pub fn next_deadline(&self) -> Option<Instant> {
        None
    }
}
