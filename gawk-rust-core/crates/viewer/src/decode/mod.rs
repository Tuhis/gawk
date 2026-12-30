//! The viewer's decode layer (docs/67 D15, D16, OD12): what turns a
//! reassembled frame or an audio packet into something AVFoundation can
//! present. Pure, synchronous and host-tested; the session that feeds it and
//! the Swift that enqueues its output live elsewhere.
//!
//! - [`opus`]: `AudioFrame` packets to interleaved `f32` PCM through libopus
//!   (D16), configured by `AudioConfig` as the SPA's `AudioDecoder` is.
//! - [`vpx`]: VP8 and VP9 to I420 planes through a bundled libvpx (OD12),
//!   which Swift copies into `CVPixelBuffer`s.
//! - [`mediacodec`] (Android only, docs/99 D15): every codec decoded by
//!   MediaCodec straight to the player's `Surface`.
//! - [`h264`]: no decode at all. H.264 is enqueued compressed to an
//!   `AVSampleBufferDisplayLayer` (D15), so this is the bitstream plumbing
//!   that needs: parameter sets for a `CMVideoFormatDescription` and access
//!   units in length-prefixed form, whichever shape the broadcaster sent.
//!
//! **A `DecoderConfig` change resets the decoder** (D13; D9's rotations
//! arrive that way): the caller drops the decoder it has and builds one from
//! the new config, and each decoder here is cheap to rebuild.

pub mod h264;
#[cfg(target_os = "android")]
pub mod mediacodec;
pub mod opus;
#[cfg(feature = "vpx")]
pub mod vpx;

/// The MIME type Android's MediaCodec knows a WebCodecs codec string by
/// (docs/99 D15): every codec the native viewer plays.
pub fn media_codec_mime(codec: &str) -> Option<&'static str> {
    if codec.starts_with("avc1") || codec.starts_with("avc3") {
        Some("video/avc")
    } else if codec.starts_with("vp09.") {
        Some("video/x-vnd.on2.vp9")
    } else if codec == "vp8" {
        Some("video/x-vnd.on2.vp8")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn codec_strings_map_to_media_codec_mime_types() {
        use super::media_codec_mime as mime;
        assert_eq!(mime("avc1.42E01F"), Some("video/avc"));
        assert_eq!(mime("avc3.640028"), Some("video/avc"));
        assert_eq!(mime("vp09.00.10.08"), Some("video/x-vnd.on2.vp9"));
        assert_eq!(mime("vp8"), Some("video/x-vnd.on2.vp8"));
        assert_eq!(mime("av01.0.04M.08"), None);
        assert_eq!(mime("vp9"), None);
    }
}
