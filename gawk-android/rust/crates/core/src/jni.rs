//! The one hand-written JNI entry (docs/99 D8), for what UniFFI can't
//! carry: surfaces in both directions, and the app `Context` that
//! `rustls-platform-verifier` must be initialised with before the first
//! dial (D13). Nothing else crosses it.
//!
//! Kotlin's side is `fi.ioio.gawk.core.NativeBridge`:
//!
//! - `init(context)`: the verifier's init. Idempotent.
//! - `inputSurface(broadcasterId)`: the broadcaster's persistent input
//!   surface as a `Surface`, for the VirtualDisplay or the synthetic source
//!   (D9).
//! - `attachSurface(viewerId, surface)` / `detachSurface(viewerId)`: a
//!   player's `Surface`, handed to that viewer's decoder (D15, D16).

use jni::EnvUnowned;
use jni::errors::ThrowRuntimeExAndDefault;
use jni::objects::{JClass, JObject};
use jni::sys::{jlong, jobject};

/// Rust's `log` to logcat, tag `gawk`, once, and panics with it: a panic
/// on a runtime's task otherwise ends that task without a word.
pub(crate) fn init_logging() {
    android_logger::init_once(
        android_logger::Config::default()
            .with_max_level(log::LevelFilter::Info)
            .with_tag("gawk"),
    );
    static HOOK: std::sync::Once = std::sync::Once::new();
    HOOK.call_once(|| {
        let default = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            log::error!("panic: {info}");
            default(info);
        }));
    });
}

/// `NativeBridge.init(context)`.
#[unsafe(no_mangle)]
pub extern "system" fn Java_fi_ioio_gawk_core_NativeBridge_init<'local>(
    mut env: EnvUnowned<'local>,
    _class: JClass<'local>,
    context: JObject<'local>,
) {
    init_logging();
    env.with_env(|env| rustls_platform_verifier::android::init_with_env(env, context))
        .resolve::<ThrowRuntimeExAndDefault>();
}

/// `NativeBridge.inputSurface(broadcasterId)`: a new `Surface` over the
/// broadcaster's persistent input surface, or null when there is none.
#[unsafe(no_mangle)]
pub extern "system" fn Java_fi_ioio_gawk_core_NativeBridge_inputSurface<'local>(
    env: EnvUnowned<'local>,
    _class: JClass<'local>,
    broadcaster_id: jlong,
) -> jobject {
    let Some(window) = crate::broadcast::input_surface(broadcaster_id as u64) else {
        return std::ptr::null_mut();
    };
    // SAFETY: a valid JNIEnv for this native call and a live window; the
    // returned local reference is the caller's.
    unsafe { ndk_sys::ANativeWindow_toSurface(env.as_raw().cast(), window.as_ptr()).cast() }
}

/// `NativeBridge.attachSurface(viewerId, surface)`.
#[unsafe(no_mangle)]
pub extern "system" fn Java_fi_ioio_gawk_core_NativeBridge_attachSurface<'local>(
    env: EnvUnowned<'local>,
    _class: JClass<'local>,
    viewer_id: jlong,
    surface: JObject<'local>,
) {
    // SAFETY: a valid JNIEnv and a `android.view.Surface` reference for this
    // call; `ANativeWindow_fromSurface` returns a window with a reference
    // the `Window` now owns.
    let window = unsafe {
        let ptr = ndk_sys::ANativeWindow_fromSurface(env.as_raw().cast(), surface.as_raw().cast());
        gawk_encode::mediacodec::Window::from_owned(ptr)
    };
    if let Some(w) = window {
        gawk_client::android::attach_surface(viewer_id as u64, w);
    }
}

/// `NativeBridge.detachSurface(viewerId)`.
#[unsafe(no_mangle)]
pub extern "system" fn Java_fi_ioio_gawk_core_NativeBridge_detachSurface<'local>(
    _env: EnvUnowned<'local>,
    _class: JClass<'local>,
    viewer_id: jlong,
) {
    gawk_client::android::detach_surface(viewer_id as u64);
}
