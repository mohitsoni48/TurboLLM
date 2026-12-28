//! The windows of other programs, read on a thread of their own: UI
//! Automation's objects belong to one thread, and a slow program must not
//! hold up the app.

use dive_core::{DiveError, Result, WindowSnapshot};
use std::sync::Arc;
use std::sync::mpsc::{Sender, channel};
use std::time::Duration;
use tokio::sync::{Notify, oneshot};

#[cfg(target_os = "linux")]
pub use crate::linux::{WindowReader, barrier, bring_to_front, capture, front_to_back};
#[cfg(windows)]
pub use crate::{
    capture::capture, reader::WindowReader, rights::barrier, windows_list::front_to_back,
};

pub(crate) const ADMINISTRATOR: &str = "That program runs as administrator. Windows keeps other programs out of it, so this one is yours to do.";
#[cfg(windows)]
pub(crate) const PROMPT: &str = "Windows is asking for your permission or is locked. I never answer that for you; ask me again when it is gone.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TopWindow {
    pub handle: isize,
    pub title: String,
    pub pid: u32,
}

/// A program that takes longer than this to answer is given up on.
const ANSWERS_WITHIN: Duration = Duration::from_secs(15);

type Work = Box<dyn FnOnce(&WindowReader) + Send>;

pub struct Desktop {
    work: Sender<Work>,
    /// The window to watch, or none.
    watched: Sender<Option<isize>>,
    stirred: Arc<Notify>,
}

impl Desktop {
    pub fn start() -> Result<Desktop> {
        let (work, todo) = channel::<Work>();
        let (ready, started) = channel();
        std::thread::Builder::new()
            .name("window-reader".into())
            .spawn(move || match WindowReader::new() {
                Ok(reader) => {
                    let _ = ready.send(Ok(()));
                    while let Ok(job) = todo.recv() {
                        job(&reader);
                    }
                }
                Err(e) => {
                    let _ = ready.send(Err(e));
                }
            })
            .map_err(|e| DiveError::io("starting the window reader", e))?;
        started
            .recv()
            .map_err(|_| DiveError::other("the window reader did not start"))??;
        let stirred = Arc::new(Notify::new());
        let (watched, wanted) = channel::<Option<isize>>();
        let tell = stirred.clone();
        // On a thread of its own: a program that is just starting can keep
        // whoever asks for its events waiting for a long time.
        std::thread::Builder::new()
            .name("window-watcher".into())
            .spawn(move || {
                let Ok(reader) = WindowReader::new() else {
                    return;
                };
                while let Ok(mut window) = wanted.recv() {
                    // Only the last wish counts.
                    while let Ok(newer) = wanted.try_recv() {
                        window = newer;
                    }
                    let stirred = tell.clone();
                    match window {
                        // Without events it still works, by looking again.
                        Some(w) => drop(reader.watch(w, Arc::new(move || stirred.notify_one()))),
                        None => reader.unwatch(),
                    }
                }
            })
            .map_err(|e| DiveError::io("starting the window watcher", e))?;
        Ok(Desktop {
            work,
            watched,
            stirred,
        })
    }

    /// Runs `job` on the reader's thread.
    pub async fn with<T: Send + 'static>(
        &self,
        job: impl FnOnce(&WindowReader) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let (tx, rx) = oneshot::channel();
        let gone = || DiveError::other("the window reader has stopped");
        self.work
            .send(Box::new(move |r| {
                // Nobody waits any more: the task was stopped. Do nothing late.
                if !tx.is_closed() {
                    let _ = tx.send(job(r));
                }
            }))
            .map_err(|_| gone())?;
        tokio::time::timeout(ANSWERS_WITHIN, rx)
            .await
            .map_err(|_| DiveError::Timeout {
                what: "reading the window; the program does not answer".into(),
                seconds: ANSWERS_WITHIN.as_secs(),
            })?
            .map_err(|_| gone())?
    }

    pub async fn read(&self, window: isize) -> Result<WindowSnapshot> {
        self.with(move |r| r.read(window)).await
    }

    /// From now on [`stirs`](Self::stirs) wakes up when this window changes.
    /// Does not wait.
    pub fn watch(&self, window: isize) {
        let _ = self.watched.send(Some(window));
    }

    /// Stops watching. Does not wait.
    pub fn forget(&self) {
        let _ = self.watched.send(None);
    }

    /// Until the watched window changes, but at most a quarter of a second:
    /// not every program reports every change.
    pub async fn stirs(&self, within: Duration) {
        let _ = tokio::time::timeout(
            within.min(Duration::from_millis(250)),
            self.stirred.notified(),
        )
        .await;
    }
}
