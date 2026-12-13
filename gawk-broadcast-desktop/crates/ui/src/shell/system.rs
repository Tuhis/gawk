//! The desktop around the window: notifications, the clipboard and the
//! browser.

use super::*;

pub(super) fn live_body(id: &str, link: &str) -> String {
    if id.is_empty() {
        "Your screen is being shared.".into()
    } else if link.is_empty() {
        format!("Code {id}")
    } else {
        format!("Code {id} · {link}")
    }
}

pub(super) fn notify(summary: &str, body: &str, critical: bool) {
    (hooks().notify)(summary, body, critical);
}

pub(super) fn copy_text(text: &str) {
    if let Ok(mut cb) = arboard::Clipboard::new() {
        let _ = cb.set_text(text.to_string());
    }
}

pub(super) fn open_in_browser(url: &str) {
    if url.is_empty() {
        return;
    }
    // A test records the page rather than opening a browser.
    #[cfg(test)]
    super::test_support::OPENED.with(|o| o.borrow_mut().push(url.to_owned()));
    // Not `cmd /c start`: cmd reads `&` in a link's query as a command
    // separator (docs/68 §12). url.dll hands the URL to the shell verbatim.
    #[cfg(all(windows, not(test)))]
    let _ = std::process::Command::new("rundll32.exe")
        .args(["url.dll,FileProtocolHandler", url])
        .spawn();
    #[cfg(all(target_os = "macos", not(test)))]
    let _ = std::process::Command::new("open").arg(url).spawn();
    #[cfg(all(unix, not(target_os = "macos"), not(test)))]
    let _ = std::process::Command::new("xdg-open").arg(url).spawn();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_body_composes_like_the_linux_shell() {
        assert_eq!(live_body("", ""), "Your screen is being shared.");
        assert_eq!(live_body("K7XQ2M", ""), "Code K7XQ2M");
        assert_eq!(
            live_body("K7XQ2M", "https://gawk.ioio.fi/#/view/K7XQ2M"),
            "Code K7XQ2M · https://gawk.ioio.fi/#/view/K7XQ2M"
        );
    }
}
