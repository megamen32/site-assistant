use super::*;
use axum::body::Bytes;
use ring::rand::{SecureRandom, SystemRandom};
use std::sync::LazyLock;
use std::sync::Mutex;
use std::time::Instant;

pub(super) const MAX_AUDIO: usize = 1024 * 1024;
static SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
static LAST: LazyLock<Mutex<Option<Instant>>> = LazyLock::new(|| Mutex::new(None));

pub(super) fn enabled() -> bool {
    env::var("SITE_ASSISTANT_WHISPER").as_deref() == Ok("1")
}

fn file_kind(content_type: &str, data: &[u8]) -> Option<(&'static str, &'static str)> {
    match content_type.split(';').next()?.trim() {
        "audio/webm" if data.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) => {
            Some(("speech.webm", "audio/webm"))
        }
        "audio/ogg" if data.starts_with(b"OggS") => Some(("speech.ogg", "audio/ogg")),
        "audio/mp4" if data.get(4..8) == Some(b"ftyp") => Some(("speech.m4a", "audio/mp4")),
        "audio/wav" if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WAVE") => {
            Some(("speech.wav", "audio/wav"))
        }
        _ => None,
    }
}

pub(super) async fn transcribe(
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
    audio: Bytes,
) -> Js {
    app.project(&headers, &id).await?;
    if !enabled() {
        return Err(DENIED);
    }
    let kind = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let (name, mime) = file_kind(kind, &audio).ok_or(INVALID)?;
    let _slot = SLOT.try_acquire().map_err(|_| LIMIT)?;
    {
        let mut last = LAST.lock().map_err(|_| INTERNAL)?;
        if last.is_some_and(|t| t.elapsed() < Duration::from_secs(3)) {
            return Err(LIMIT);
        }
        *last = Some(Instant::now());
    }
    let mut random = [0u8; 20];
    SystemRandom::new()
        .fill(&mut random)
        .map_err(|_| INTERNAL)?;
    let boundary: String = random.iter().map(|b| format!("{b:02x}")).collect();
    let mut request = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nwhisper88/whisper-1\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: {mime}\r\n\r\n"
    ).into_bytes();
    request.extend_from_slice(&audio);
    request.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    let token = env::var("SA_OMNIROUTE").map_err(|_| MODEL)?;
    let reply: Value = app
        .http
        .post("https://omniroute.bezrabotnyi.com/v1/audio/transcriptions")
        .timeout(Duration::from_secs(55))
        .bearer_auth(token)
        .header(
            "content-type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(request)
        .send()
        .await
        .map_err(|_| MODEL)?
        .error_for_status()
        .map_err(|_| MODEL)?
        .json()
        .await
        .map_err(|_| MODEL)?;
    let text = reply["text"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or(MODEL)?;
    Ok(Json(
        json!({"text": text.chars().take(1200).collect::<String>()}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_supported_audio_signatures_are_forwarded() {
        assert!(file_kind("audio/webm;codecs=opus", &[0x1a, 0x45, 0xdf, 0xa3]).is_some());
        assert!(file_kind("audio/wav", b"RIFF0000WAVE").is_some());
        assert!(file_kind("audio/wav", b"RIFF0000WEBP").is_none());
        assert!(file_kind("audio/ogg", b"<svg>").is_none());
    }
}
