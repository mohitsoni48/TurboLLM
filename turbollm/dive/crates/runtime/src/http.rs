//! Plain HTTP to TurboLLM on this computer, and nothing else.

use dive_core::{DiveError, Result};
use serde_json::Value;
use std::time::Duration;

/// A client that cannot be pointed away from this PC by the environment:
/// no proxy, no redirects.
pub(crate) fn local_client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| DiveError::other(format!("could not create the HTTP client: {e}")))
}

/// Refuses any address that is not this computer: what is on the screen must
/// not leave it.
pub(crate) fn ensure_loopback(base_url: &str) -> Result<()> {
    let url = reqwest::Url::parse(base_url)
        .map_err(|e| DiveError::InvalidRequest(format!("bad address {base_url:?}: {e}")))?;
    if url.scheme() != "http" {
        return Err(DiveError::InvalidRequest(format!(
            "address {base_url:?} must use http on this PC"
        )));
    }
    let is_local = match url.host_str() {
        Some(host) => {
            let bare = host.trim_start_matches('[').trim_end_matches(']');
            match bare.parse::<std::net::IpAddr>() {
                Ok(ip) => ip.is_loopback(),
                Err(_) => host.eq_ignore_ascii_case("localhost"),
            }
        }
        None => false,
    };
    if !is_local {
        return Err(DiveError::InvalidRequest(format!(
            "address {base_url:?} is not on this PC; only 127.0.0.1, localhost and [::1] are allowed"
        )));
    }
    Ok(())
}

/// Both usual shapes, `{"error": {"message": ..}}` and `{"error": ".."}`.
pub(crate) fn error_message(body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(body) {
        if let Some(m) = v.pointer("/error/message").and_then(Value::as_str) {
            return m.to_string();
        }
        if let Some(m) = v.get("error").and_then(Value::as_str) {
            return m.to_string();
        }
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        "no details".to_string()
    } else {
        trimmed.chars().take(300).collect()
    }
}

/// Splits a byte stream into lines. Network chunks do not respect line ends,
/// and a multi-byte character can straddle two chunks, so bytes are buffered
/// and only complete lines are decoded.
#[derive(Default)]
pub(crate) struct LineBuffer {
    buf: Vec<u8>,
}

impl LineBuffer {
    /// Adds a chunk and returns the complete lines it finished, without line ends.
    pub(crate) fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(chunk);
        let mut lines = Vec::new();
        while let Some(nl) = self.buf.iter().position(|&b| b == b'\n') {
            let mut line: Vec<u8> = self.buf.drain(..=nl).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            lines.push(String::from_utf8_lossy(&line).into_owned());
        }
        lines
    }

    /// Whatever is left when the stream ends without a final line end.
    pub(crate) fn finish(&mut self) -> Option<String> {
        if self.buf.is_empty() {
            return None;
        }
        let rest = std::mem::take(&mut self.buf);
        Some(String::from_utf8_lossy(&rest).into_owned())
    }
}

pub(crate) fn as_u32(v: Option<&Value>) -> Option<u32> {
    let v = v?;
    if let Some(n) = v.as_u64() {
        return u32::try_from(n).ok();
    }
    v.as_f64()
        .filter(|f| f.is_finite() && *f >= 0.0)
        .map(|f| f.round().min(u32::MAX as f64) as u32)
}

pub(crate) fn elapsed_ms(since: std::time::Instant) -> u32 {
    u32::try_from(since.elapsed().as_millis()).unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_this_pc_is_an_acceptable_engine_address() {
        for ok in [
            "http://127.0.0.1:11434",
            "http://localhost:8080",
            "http://[::1]:9000",
            "http://127.0.0.5:1",
        ] {
            assert!(ensure_loopback(ok).is_ok(), "{ok}");
        }
        for bad in [
            "http://192.168.1.10:11434",
            "http://example.com",
            "https://127.0.0.1:11434",
            "http://localhost.example.com:80",
            "http://0.0.0.0:11434",
            "ftp://127.0.0.1",
            "not a url",
        ] {
            assert!(ensure_loopback(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn error_messages_come_from_either_engine_shape() {
        assert_eq!(
            error_message(
                r#"{"error":{"message":"Invalid API Key","type":"authentication_error","code":401}}"#
            ),
            "Invalid API Key"
        );
        assert_eq!(
            error_message(r#"{"error":"model 'x' not found"}"#),
            "model 'x' not found"
        );
        assert_eq!(error_message("  plain text  "), "plain text");
        assert_eq!(error_message(""), "no details");
    }

    #[test]
    fn lines_survive_arbitrary_chunking() {
        let mut lb = LineBuffer::default();
        assert!(lb.push(b"data: {\"a\"").is_empty());
        assert_eq!(
            lb.push(b":1}\r\n\r\ndata: x"),
            vec!["data: {\"a\":1}".to_string(), String::new()]
        );
        assert_eq!(lb.push(b"\n"), vec!["data: x".to_string()]);
        assert_eq!(lb.finish(), None);
    }

    #[test]
    fn a_character_split_across_chunks_is_decoded_whole() {
        let text = "héllo wörld\n".as_bytes();
        let mut lb = LineBuffer::default();
        let mut out = Vec::new();
        for b in text {
            out.extend(lb.push(&[*b]));
        }
        assert_eq!(out, vec!["héllo wörld".to_string()]);
    }

    #[test]
    fn a_last_line_without_a_line_end_is_not_lost() {
        let mut lb = LineBuffer::default();
        assert!(lb.push(b"tail").is_empty());
        assert_eq!(lb.finish().as_deref(), Some("tail"));
    }

    #[test]
    fn numbers_arrive_as_integers_or_floats() {
        assert_eq!(as_u32(Some(&serde_json::json!(42))), Some(42));
        assert_eq!(as_u32(Some(&serde_json::json!(557.019))), Some(557));
        assert_eq!(as_u32(Some(&serde_json::json!(-1))), None);
        assert_eq!(as_u32(Some(&serde_json::json!("x"))), None);
        assert_eq!(as_u32(None), None);
    }
}
