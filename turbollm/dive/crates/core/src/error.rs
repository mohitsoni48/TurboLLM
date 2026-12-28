//! One error type for the whole app, so every layer can say plainly what went wrong.

use std::path::PathBuf;

pub type Result<T> = std::result::Result<T, DiveError>;

#[derive(Debug, thiserror::Error)]
pub enum DiveError {
    #[error("the model's reply could not be understood: {0}")]
    BadReply(String),

    #[error("the model cannot do this: {0}")]
    MissingFeature(String),

    #[error("file not found: {0}")]
    FileMissing(PathBuf),

    #[error("invalid request: {0}")]
    InvalidRequest(String),

    #[error("the task was stopped")]
    Stopped,

    #[error("That window was closed.")]
    WindowGone,

    /// Nothing was sent, because the user has taken over or stopped the task.
    #[error("held back: the user has taken over")]
    Held,

    #[error("timed out after {seconds} s: {what}")]
    Timeout { what: String, seconds: u64 },

    #[error("not supported on this system: {0}")]
    Unsupported(String),

    #[error("{context}: {source}")]
    Io {
        context: String,
        #[source]
        source: std::io::Error,
    },

    #[error("{0}")]
    Other(String),
}

impl DiveError {
    pub fn io(context: impl Into<String>, source: std::io::Error) -> Self {
        DiveError::Io {
            context: context.into(),
            source,
        }
    }

    pub fn other(message: impl Into<String>) -> Self {
        DiveError::Other(message.into())
    }
}

impl From<serde_json::Error> for DiveError {
    fn from(e: serde_json::Error) -> Self {
        DiveError::BadReply(e.to_string())
    }
}
