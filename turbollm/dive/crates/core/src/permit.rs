//! Asked for right before anything is sent to a window.

use crate::{DiveError, Result};
use std::sync::Arc;

/// Finding a control again can take a moment, and the user may stop or take
/// over in it. Whatever sends input asks this last.
#[derive(Clone)]
pub struct Permit(Arc<dyn Fn() -> bool + Send + Sync>);

impl Permit {
    pub fn new(may_go: impl Fn() -> bool + Send + Sync + 'static) -> Permit {
        Permit(Arc::new(may_go))
    }

    /// For tests and tools that have the computer to themselves.
    pub fn always() -> Permit {
        Permit::new(|| true)
    }

    pub fn check(&self) -> Result<()> {
        if (self.0)() {
            Ok(())
        } else {
            Err(DiveError::Held)
        }
    }
}
