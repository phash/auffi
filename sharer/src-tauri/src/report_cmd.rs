//! „Problem melden“ for the sharer webview. Its CSP allows only
//! `connect-src 'self' ipc:`, so the shared report dialog talks to the
//! backend's `/api/report/{preview,send}` through these commands
//! (wire contract: docs/protocol.md § POST /api/report/preview and /send).
//! Request and response bodies are never logged: they carry the user's
//! text and the log extract.

use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::Duration;

use serde_json::Value;

const REPORT_TIMEOUT: Duration = Duration::from_secs(20);
// reqwest's timeout spans upload + backend work + response, and send carries
// the screenshot and waits on the backend's own 15 s upstream call.
const SEND_TIMEOUT: Duration = Duration::from_secs(60);
const TAIL_BYTES: u64 = 256 * 1024;
const TAIL_MAX_LINES: usize = 200;
const LINE_MAX_CHARS: usize = 2000;

fn timeout_for(endpoint: &str) -> Duration {
    if endpoint == "send" {
        SEND_TIMEOUT
    } else {
        REPORT_TIMEOUT
    }
}

/// Splits the raw end of the debug log into at most [`TAIL_MAX_LINES`]
/// newest non-empty lines of at most [`LINE_MAX_CHARS`] characters each.
/// A read that started mid-file begins inside a line (possibly inside a
/// UTF-8 sequence), so that fragment is dropped whenever a full line
/// follows it.
pub(crate) fn tail_lines(bytes: &[u8], started_mid_file: bool) -> Vec<String> {
    let text = String::from_utf8_lossy(bytes).replace('\0', "");
    let whole = match text.split_once('\n') {
        Some((_, rest)) if started_mid_file => rest,
        _ => text.as_str(),
    };
    let lines: Vec<&str> = whole
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .filter(|l| !l.is_empty())
        .collect();
    let skip = lines.len().saturating_sub(TAIL_MAX_LINES);
    lines[skip..]
        .iter()
        .map(|l| l.chars().take(LINE_MAX_CHARS).collect())
        .collect()
}

/// Last [`TAIL_BYTES`] of the log at `path`; empty when it cannot be read.
pub(crate) fn read_log_tail(path: &Path) -> Vec<String> {
    let mut opts = std::fs::OpenOptions::new();
    opts.read(true);
    // A symlink planted at the /tmp log path would otherwise put any file
    // of this user into the report preview.
    crate::harden_log_open(&mut opts);
    let Ok(mut file) = opts.open(path) else {
        return Vec::new();
    };
    let Ok(len) = file.metadata().map(|m| m.len()) else {
        return Vec::new();
    };
    let start = len.saturating_sub(TAIL_BYTES);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return Vec::new();
    }
    let mut bytes = Vec::new();
    if file.take(TAIL_BYTES).read_to_end(&mut bytes).is_err() {
        return Vec::new();
    }
    tail_lines(&bytes, start > 0)
}

/// POSTs `body` as JSON and hands back status + JSON body unchanged; a
/// body that is not JSON becomes `Null`, so the dialog maps the status
/// alone. `Err` only when no HTTP answer arrived at all.
async fn forward(http: &reqwest::Client, url: &str, body: &Value) -> Result<(u16, Value), String> {
    let res = http
        .post(url)
        .json(body)
        .send()
        .await
        .map_err(|e| format!("report request failed: {e}"))?;
    let status = res.status().as_u16();
    crate::dbg_log(&format!("[report] backend answered {status}"));
    let data = match res.bytes().await {
        Ok(raw) => serde_json::from_slice(&raw).unwrap_or(Value::Null),
        Err(_) => Value::Null,
    };
    Ok((status, data))
}

async fn post_report(endpoint: &str, body: Value) -> Result<(u16, Value), String> {
    let http = crate::tls_roots::http_client(timeout_for(endpoint))?;
    let url = format!(
        "{}/api/report/{endpoint}",
        crate::unattended_cmd::backend_http_base()?
    );
    forward(&http, &url, &body).await
}

#[tauri::command]
pub async fn report_preview(body: Value) -> Result<(u16, Value), String> {
    post_report("preview", body).await
}

#[tauri::command]
pub async fn report_send(body: Value) -> Result<(u16, Value), String> {
    post_report("send", body).await
}

#[tauri::command]
pub fn report_log_tail() -> Vec<String> {
    read_log_tail(&crate::dbg_log_path())
}

/// Native save dialog for the „als Datei speichern“ fallback. `Ok(false)`
/// when the user cancelled, so the webview never claims a file was saved.
#[tauri::command]
pub async fn report_save_file(
    app: tauri::AppHandle,
    name: String,
    text: String,
) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;

    // Callback API bridged through a oneshot: the blocking variant parks
    // a tokio worker for the whole user-paced dialog.
    let (picked_tx, picked_rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(&name)
        .add_filter("Text", &["txt"])
        .save_file(move |p| {
            let _ = picked_tx.send(p);
        });
    let path = match picked_rx.await {
        Ok(Some(p)) => p
            .into_path()
            .map_err(|e| format!("save path unusable: {e}"))?,
        Ok(None) | Err(_) => return Ok(false),
    };
    tokio::fs::write(&path, text)
        .await
        .map_err(|e| format!("save failed: {e}"))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn tail_reads_only_last_256_kib_of_large_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("auffi-debug.log");
        let mut f = std::fs::File::create(&path).unwrap();
        // ~3 MiB of 1 KiB lines; the shorter head line shifts the 256 KiB
        // window off a line boundary.
        writeln!(f, "HEAD {}", "h".repeat(1000)).unwrap();
        for i in 1..3 * 1024 {
            writeln!(f, "{i:06} {}", "x".repeat(1016)).unwrap();
        }
        drop(f);
        assert!(std::fs::metadata(&path).unwrap().len() > 3 * 1024 * 1024 - 1024);

        let lines = read_log_tail(&path);
        assert!(!lines.is_empty());
        assert!(lines.len() <= 256, "{} lines", lines.len());
        assert!(lines.iter().all(|l| !l.starts_with("HEAD")));
        assert!(lines.last().unwrap().starts_with("003071 "));
        // The window starts mid-line: every kept line is a whole one.
        assert!(lines.iter().all(|l| l.len() == 1023), "partial line kept");
    }

    #[test]
    fn tail_keeps_first_line_when_reading_from_file_start() {
        let lines = tail_lines(b"eins\nzwei\n", false);
        assert_eq!(lines, vec!["eins", "zwei"]);
    }

    #[test]
    fn tail_drops_partial_first_line_when_started_mid_file() {
        let lines = tail_lines(b"ns\nzwei\r\ndrei", true);
        assert_eq!(lines, vec!["zwei", "drei"]);
    }

    #[test]
    fn tail_handles_no_newlines_and_nul_bytes() {
        assert_eq!(tail_lines(b"a\0b\0c", false), vec!["abc"]);
        // Mid-file with no newline at all: the fragment is all there is.
        assert_eq!(tail_lines(b"\0\0frag", true), vec!["frag"]);
        assert!(tail_lines(b"\0\0\n\n", false).is_empty());
        // A cut UTF-8 sequence decodes lossily instead of failing.
        let lines = tail_lines(&[0xC3, b'\n', b'o', b'k'], false);
        assert_eq!(lines, vec!["\u{FFFD}", "ok"]);
    }

    #[test]
    fn tail_caps_200_lines_and_2000_chars() {
        let mut raw = String::new();
        for i in 0..300 {
            raw.push_str(&format!("line {i}\n"));
        }
        raw.push_str(&"ä".repeat(2500));
        raw.push('\n');
        let lines = tail_lines(raw.as_bytes(), false);
        assert_eq!(lines.len(), 200);
        assert_eq!(lines[0], "line 101");
        let long = lines.last().unwrap();
        assert_eq!(long.chars().count(), 2000);
        assert!(long.chars().all(|c| c == 'ä'));
    }

    #[test]
    fn tail_missing_file_is_empty() {
        let dir = tempfile::tempdir().unwrap();
        assert!(read_log_tail(&dir.path().join("nope.log")).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn tail_refuses_a_symlinked_log() {
        let dir = tempfile::tempdir().unwrap();
        let secret = dir.path().join("secret");
        std::fs::write(&secret, "geheim\n").unwrap();
        let link = dir.path().join("auffi-debug.log");
        std::os::unix::fs::symlink(&secret, &link).unwrap();
        assert!(read_log_tail(&link).is_empty());
    }

    #[test]
    fn send_deadline_covers_a_slow_upload_and_the_backend_upstream() {
        // Backend gives the MRD upstream 15 s (REPORT_TIMEOUT_MS); a 5 MiB
        // screenshot is ~6.7 MiB of base64, ~25 s on a 2 Mbit/s uplink.
        assert!(timeout_for("send") >= Duration::from_secs(15 + 30));
        assert_eq!(timeout_for("preview"), Duration::from_secs(20));
    }

    #[tokio::test]
    async fn forward_returns_status_and_json_unchanged() {
        let mut server = mockito::Server::new_async().await;
        let mock = server
            .mock("POST", "/api/report/preview")
            .match_header("content-type", "application/json")
            .match_body(mockito::Matcher::JsonString(r#"{"title":"t"}"#.to_string()))
            .with_status(400)
            .with_header("content-type", "application/json")
            .with_body(r#"{"error":"bad-text"}"#)
            .create_async()
            .await;
        let http = crate::tls_roots::http_client(REPORT_TIMEOUT).unwrap();
        let url = format!("{}/api/report/preview", server.url());
        let got = forward(&http, &url, &serde_json::json!({"title": "t"}))
            .await
            .unwrap();
        assert_eq!(got, (400, serde_json::json!({"error": "bad-text"})));
        mock.assert_async().await;
    }

    #[tokio::test]
    async fn forward_maps_non_json_body_to_null() {
        let mut server = mockito::Server::new_async().await;
        server
            .mock("POST", "/api/report/send")
            .with_status(502)
            .with_body("<html>Bad Gateway</html>")
            .create_async()
            .await;
        let http = crate::tls_roots::http_client(REPORT_TIMEOUT).unwrap();
        let url = format!("{}/api/report/send", server.url());
        let got = forward(&http, &url, &serde_json::json!({})).await.unwrap();
        assert_eq!(got, (502, Value::Null));
    }

    #[tokio::test]
    async fn forward_without_an_answer_is_an_error() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let http = crate::tls_roots::http_client(REPORT_TIMEOUT).unwrap();
        let url = format!("http://127.0.0.1:{port}/api/report/send");
        assert!(forward(&http, &url, &serde_json::json!({})).await.is_err());
    }
}
