//! Requests typed in the bar: carried out one at a time, stopped at once when
//! a new one comes, and written down in the history without what was typed.

use crate::live::Live;
use crate::settings::write_json;
use crate::{App, Event, Listener, lock};
use async_trait::async_trait;
use dive_agent::{Agent, AgentEvent, Outcome, Pending, Screen, StepRecord};
use dive_core::{DiveError, Mode, Rect, Result};
use dive_safety::Hand;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::watch;

/// How many steps the history keeps.
pub const HISTORY: usize = 200;
const FILE: &str = "history.json";

/// The windows on the user's screen. The shell supplies this.
#[async_trait]
pub trait Windows: Send + Sync {
    /// The window the user was working in before the bar came.
    async fn front(&self) -> Result<Arc<dyn Screen>>;
    /// Passes on what the user's mouse and keyboard do, with whether software
    /// made it up, until the returned value is dropped.
    fn watch_hands(&self, tell: Tell) -> Result<Box<dyn Send>>;
}

/// Told every event of the mouse and keyboard.
pub type Tell = Arc<dyn Fn(Hand, bool) + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum End {
    Done,
    /// It says what the user asked to know.
    Answered,
    /// The user does the marked step.
    Shown,
    Ask,
    Cannot,
    Failed,
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HistoryEntry {
    /// Seconds since 1970, UTC.
    pub at: u64,
    pub step: StepRecord,
}

struct Open {
    pending: Pending,
    options: usize,
    screen: Arc<dyn Screen>,
}

pub struct Requests {
    windows: Box<dyn Windows>,
    live: Arc<Live>,
    /// Held by the running request.
    turn: tokio::sync::Mutex<()>,
    /// All that is left to do is up to the user: a mark is being shown.
    shown: AtomicBool,
    question: Mutex<Option<Open>>,
    history: Mutex<Vec<HistoryEntry>>,
    searching: dive_agent::agent::LastSearch,
}

impl Requests {
    pub(crate) fn load(
        windows: Box<dyn Windows>,
        history: Vec<HistoryEntry>,
        listener: Listener,
    ) -> Requests {
        Requests {
            windows,
            live: Arc::new(Live::new(listener)),
            turn: tokio::sync::Mutex::default(),
            shown: AtomicBool::new(false),
            question: Mutex::default(),
            history: Mutex::new(history),
            searching: Default::default(),
        }
    }
}

/// An unreadable history is not worth keeping the bar from opening.
pub(crate) fn load_history(data_dir: &Path) -> Vec<HistoryEntry> {
    std::fs::read_to_string(data_dir.join(FILE))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

enum What {
    Request(String),
    Option(usize),
}

impl App {
    /// Carries out what was typed. A request that is still running is stopped
    /// first. Everything there is to say goes out as events; returns when
    /// the request has ended and its marks are gone.
    pub async fn request(&self, text: &str) {
        // "2" answers a question with two or more options.
        let answer = text
            .trim()
            .trim_end_matches('.')
            .parse::<usize>()
            .ok()
            .filter(|n| {
                lock(&self.requests.question)
                    .as_ref()
                    .is_some_and(|q| (1..=q.options).contains(n))
            });
        self.carry_out(answer.map_or_else(|| What::Request(text.into()), |n| What::Option(n - 1)))
            .await;
    }

    /// Answers the open question.
    pub async fn choose(&self, option: usize) {
        self.carry_out(What::Option(option)).await;
    }

    /// Stops the running request, or drops the open question. Returns whether
    /// there was one.
    pub fn stop(&self) -> bool {
        let running = self.is_running();
        self.requests.live.stop_task();
        if lock(&self.requests.question).take().is_some() {
            (self.listener)(Event::Agent {
                agent: AgentEvent::Clear,
            });
            return true;
        }
        running
    }

    fn is_running(&self) -> bool {
        self.requests.turn.try_lock().is_err()
    }

    /// Whether a request is being carried out, not counting a mark that waits
    /// for the user's own click.
    pub fn is_working(&self) -> bool {
        self.is_running() && !self.requests.shown.load(Ordering::SeqCst)
    }

    /// After a pause: the user hands the mouse and keyboard back.
    pub fn go_on(&self) {
        self.requests.live.go_on();
    }

    pub fn is_paused(&self) -> bool {
        self.requests.live.is_paused()
    }

    /// The Confirm card's answer. `button` is where its Confirm button is on
    /// the screen: "yes" counts only right after a real click there. Returns
    /// whether the answer was taken.
    pub fn answer_card(&self, yes: bool, button: Option<Rect>) -> bool {
        self.requests.live.answer_card(yes, button)
    }

    async fn carry_out(&self, what: What) {
        let stop = watch::Sender::new(false);
        let stopped = stop.subscribe();
        // Taking the old one's place stops it. It lets go of its turn at its
        // next wait, and only then does this one touch anything.
        if let Some(old) = lock(&self.requests.live.stop).replace(stop.clone()) {
            old.send_replace(true);
        }
        let _turn = self.requests.turn.lock().await;
        if *stopped.borrow() {
            return;
        }
        self.requests.shown.store(false, Ordering::SeqCst);
        let question = lock(&self.requests.question).take();
        (self.listener)(Event::Working { on: true });
        let end = self.work(what, question, &stopped).await;
        // A newer request speaks for itself.
        let mine = lock(&self.requests.live.stop)
            .as_ref()
            .is_some_and(|s| s.same_channel(&stop));
        if mine {
            if let Err(e) = end {
                (self.listener)(Event::Agent {
                    agent: AgentEvent::Clear,
                });
                let (said, end) = if matches!(e, DiveError::Stopped) {
                    ("Stopped.".into(), End::Stopped)
                } else {
                    (e.to_string(), End::Failed)
                };
                self.answer(said, vec![], end);
            }
            (self.listener)(Event::Working { on: false });
        }
    }

    async fn work(
        &self,
        what: What,
        question: Option<Open>,
        stop: &watch::Receiver<bool>,
    ) -> Result<()> {
        let settings = self.settings();
        let tell = |e: AgentEvent| {
            if let AgentEvent::Step { record } = &e {
                self.remember(record.clone());
            }
            (self.listener)(Event::Agent { agent: e });
        };
        let model = self.models.loaded().await;
        let runtime = model.as_deref();
        let (screen, chosen) = match (&what, question) {
            (What::Request(_), _) => (self.requests.windows.front().await?, None),
            (What::Option(_), Some(q)) => (q.screen, Some(q.pending)),
            (What::Option(_), None) => {
                return Err(DiveError::InvalidRequest(
                    "that question is no longer open".into(),
                ));
            }
        };
        // Only while a task runs, and gone with it.
        let live = self.requests.live.clone();
        let hands = self
            .requests
            .windows
            .watch_hands(Arc::new(move |hand, made_up| live.feel(hand, made_up)));
        // Without them the user could not take over, so nothing is done then.
        let blind = hands.is_err() && settings.mode == Mode::DoIt;
        let mode = if blind { Mode::ShowMe } else { settings.mode };
        let agent = Agent {
            screen: &*screen,
            user: &*self.requests.live,
            runtime,
            mode,
            pace: settings.pace,
            tell: &tell,
            searching: self.requests.searching.clone(),
        };
        let outcome = match (what, chosen) {
            (What::Option(n), Some(pending)) => agent.choose(pending, n, stop.clone()).await?,
            (What::Request(text), _) => agent.run(&text, stop.clone()).await?,
            (What::Option(_), None) => return Ok(()),
        };
        match outcome {
            Outcome::Done(said) => self.answer(said, vec![], End::Done),
            Outcome::Answered(said) => self.answer(said, vec![], End::Answered),
            Outcome::Cannot(said) => self.answer(said, vec![], End::Cannot),
            Outcome::Ask(q, pending) => {
                *lock(&self.requests.question) = Some(Open {
                    pending,
                    options: q.options.len(),
                    screen: screen.clone(),
                });
                self.answer(q.text, q.options, End::Ask);
            }
            Outcome::Pointed(said, shown) => {
                let said = match () {
                    () if blind => format!(
                        "{said} I cannot tell when you use the mouse or keyboard, so I only show it."
                    ),
                    () if mode == Mode::DoIt => format!("{said} This one I cannot do myself here."),
                    () => said,
                };
                self.requests.shown.store(true, Ordering::SeqCst);
                self.answer(said, vec![], End::Shown);
                agent.follow(&shown, stop.clone()).await;
            }
        }
        Ok(())
    }

    fn answer(&self, said: String, options: Vec<String>, end: End) {
        (self.listener)(Event::Answer { said, options, end });
    }

    fn remember(&self, step: StepRecord) {
        let at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let mut all = lock(&self.requests.history);
        all.push(HistoryEntry { at, step });
        let extra = all.len().saturating_sub(HISTORY);
        all.drain(..extra);
        // The history is a help, not a duty: a full disk must not stop work.
        let _ = write_json(&self.data_dir.join(FILE), &*all);
    }

    /// The last steps, the newest first.
    pub fn history(&self) -> Vec<HistoryEntry> {
        lock(&self.requests.history).iter().rev().cloned().collect()
    }

    pub fn clear_history(&self) -> Result<()> {
        let mut all = lock(&self.requests.history);
        all.clear();
        match std::fs::remove_file(self.data_dir.join(FILE)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                Err(DiveError::io("deleting the history", e))
            }
            _ => Ok(()),
        }
    }
}
