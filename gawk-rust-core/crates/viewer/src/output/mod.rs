//! Where the viewer's audio goes on a platform that plays it from Rust
//! (docs/99 D16, Android): [`schedule`] decides what is heard when, and is
//! host-tested; [`aaudio`] is the AAudio stream that asks it.

#[cfg(target_os = "android")]
pub mod aaudio;
pub mod schedule;
