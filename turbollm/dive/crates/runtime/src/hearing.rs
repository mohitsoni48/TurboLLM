//! Turning speech into text, by TurboLLM's own speech-to-text service.

use crate::TurboLlm;
use crate::http::error_message;
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;

/// TurboLLM answers this from memory.
const READY_WITHIN: Duration = Duration::from_secs(3);
/// The first request also loads the voice model.
const WORDS_WITHIN: Duration = Duration::from_secs(90);

#[derive(Deserialize)]
struct Status {
    stt: Stt,
}
#[derive(Deserialize)]
struct Stt {
    available: bool,
}
#[derive(Deserialize)]
struct Words {
    text: String,
}

impl TurboLlm {
    /// Whether speech can be turned into text: its program and a voice model
    /// are both installed.
    pub async fn hears(&self) -> bool {
        let asked = self
            .client
            .get(format!("{}/api/v1/voice", self.base()))
            .timeout(READY_WITHIN);
        let Ok(answer) = asked.send().await else {
            return false;
        };
        answer.json::<Status>().await.is_ok_and(|s| s.stt.available)
    }

    /// Loads the voice model while the person is still speaking.
    pub async fn get_ready_to_hear(&self) {
        let _ = self
            .client
            .post(format!("{}/api/v1/voice/warm", self.base()))
            .timeout(READY_WITHIN)
            .json(&json!({"purpose": "dictation"}))
            .send()
            .await;
    }

    /// What is said in this WAV file; empty when there are no words in it.
    /// The error is a plain sentence.
    pub async fn words(&self, wav: Vec<u8>) -> Result<String, String> {
        let part = reqwest::multipart::Part::bytes(wav)
            .file_name("request.wav")
            .mime_str("audio/wav")
            .map_err(|e| e.to_string())?;
        let answer = self
            .client
            .post(format!("{}/api/v1/voice/transcribe", self.base()))
            .timeout(WORDS_WITHIN)
            .multipart(reqwest::multipart::Form::new().part("file", part))
            .send()
            .await
            .map_err(|_| "TurboLLM did not answer. Try again, or type it.".to_string())?;
        let ok = answer.status().is_success();
        let body = answer.text().await.unwrap_or_default();
        if !ok {
            return Err(serde_json::from_str::<Value>(&body).map_or_else(
                |_| "TurboLLM could not write that down.".into(),
                |_| error_message(&body),
            ));
        }
        serde_json::from_str::<Words>(&body)
            .map(|w| w.text.trim().to_string())
            .map_err(|_| "TurboLLM could not write that down.".into())
    }
}
