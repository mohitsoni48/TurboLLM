//! Turbo Dive's own settings, in `app.json` in its data folder.

use dive_agent::Pace;
use dive_core::{DiveError, Mode, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;

pub const DEFAULT_SHORTCUT: &str = "Ctrl+Shift+Space";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub shortcut: String,
    /// Only show where to click, or do it.
    pub mode: Mode,
    /// The user has read once what "Do it" means and turned it on.
    pub do_it_agreed: bool,
    pub pace: Pace,
    /// Where the user has put the bar, and how large they made it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bar_at: Option<(i32, i32)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bar_size: Option<(f64, f64)>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            shortcut: DEFAULT_SHORTCUT.into(),
            mode: Mode::ShowMe,
            do_it_agreed: false,
            pace: Pace::Balanced,
            bar_at: None,
            bar_size: None,
        }
    }
}

/// Writes a file whole or not at all.
pub(crate) fn write_json(path: &Path, value: &impl Serialize) -> Result<()> {
    // Written beside and renamed, so a crash cannot leave half a file.
    let temp = path.with_extension("json.new");
    std::fs::write(&temp, serde_json::to_string_pretty(value)?)
        .map_err(|e| DiveError::io(format!("writing {}", temp.display()), e))?;
    std::fs::rename(&temp, path)
        .map_err(|e| DiveError::io(format!("writing {}", path.display()), e))
}

impl Settings {
    pub fn load(data_dir: &Path) -> Result<Settings> {
        let path = data_dir.join("app.json");
        let mut settings = match std::fs::read_to_string(&path) {
            // A damaged file must not keep the bar from opening. It is set
            // aside, and the first settings count again.
            Ok(text) => Ok(serde_json::from_str(&text).unwrap_or_else(|_| {
                let _ = std::fs::rename(&path, path.with_extension("json.damaged"));
                Settings::default()
            })),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                Ok::<_, DiveError>(Settings::default())
            }
            Err(e) => Err(DiveError::io(format!("reading {}", path.display()), e)),
        }?;
        // Whatever the file says, nothing acts without the agreement.
        if !settings.do_it_agreed {
            settings.mode = Mode::ShowMe;
        }
        Ok(settings)
    }

    pub fn save(&self, data_dir: &Path) -> Result<()> {
        write_json(&data_dir.join("app.json"), self)
    }
}
