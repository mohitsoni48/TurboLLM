//! The running task and the person at the computer: pausing, stopping and the
//! Confirm card.

use crate::{Event, lock};
use async_trait::async_trait;
use dive_agent::{Confirm, User};
use dive_core::{Rect, Result};
use dive_safety::{Hand, Hands, Said};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{oneshot, watch};

/// A card nobody answers counts as "no" after this.
const CARD_WAITS: Duration = Duration::from_secs(120);

struct Card {
    since: u64,
    answer: oneshot::Sender<bool>,
}

pub(crate) struct Live {
    pub(crate) listener: Arc<dyn Fn(Event) + Send + Sync>,
    /// Stops the running request.
    pub(crate) stop: Mutex<Option<watch::Sender<bool>>>,
    hands: Mutex<Hands>,
    away: watch::Sender<bool>,
    card: Mutex<Option<Card>>,
    begun: Instant,
}

impl Live {
    pub(crate) fn new(listener: Arc<dyn Fn(Event) + Send + Sync>) -> Live {
        Live {
            listener,
            stop: Mutex::default(),
            hands: Mutex::default(),
            away: watch::Sender::new(false),
            card: Mutex::default(),
            begun: Instant::now(),
        }
    }

    fn now(&self) -> u64 {
        self.begun.elapsed().as_millis() as u64
    }

    /// One event of the user's mouse or keyboard, while a task runs.
    pub(crate) fn feel(&self, hand: Hand, made_up: bool) {
        // Not held while anyone is told.
        let said = lock(&self.hands).feel(hand, made_up, self.now());
        match said {
            Said::Nothing => {}
            Said::TookOver { mouse } => {
                self.away.send_replace(true);
                (self.listener)(Event::Paused { on: true, mouse });
            }
            Said::Stop => self.stop_task(),
        }
    }

    pub(crate) fn stop_task(&self) {
        if let Some(stop) = &*lock(&self.stop) {
            stop.send_replace(true);
        }
    }

    pub(crate) fn is_paused(&self) -> bool {
        *self.away.borrow()
    }

    pub(crate) fn go_on(&self) {
        if self.away.send_replace(false) {
            lock(&self.hands).mind(true, self.now());
            (self.listener)(Event::Paused {
                on: false,
                mouse: false,
            });
        }
    }

    /// `button` is where the card's Confirm button is on the screen. "Yes"
    /// counts only right after a person clicked there. Returns whether the
    /// answer was taken.
    pub(crate) fn answer_card(&self, yes: bool, button: Option<Rect>) -> bool {
        let mut card = lock(&self.card);
        let Some(since) = card.as_ref().map(|c| c.since) else {
            return false;
        };
        if yes && !button.is_some_and(|b| lock(&self.hands).clicked(&b, since, self.now())) {
            return false;
        }
        card.take().is_some_and(|c| c.answer.send(yes).is_ok())
    }
}

/// Takes the card away, however the wait for it ends.
struct Gone<'a>(&'a Live);

impl Drop for Gone<'_> {
    fn drop(&mut self) {
        lock(&self.0.card).take();
        (self.0.listener)(Event::ConfirmGone);
    }
}

#[async_trait]
impl User for Live {
    fn mind(&self, on: bool) {
        lock(&self.hands).mind(on, self.now());
        if !on && self.away.send_replace(false) {
            (self.listener)(Event::Paused {
                on: false,
                mouse: false,
            });
        }
    }

    fn has_taken_over(&self) -> watch::Receiver<bool> {
        self.away.subscribe()
    }

    async fn confirm(&self, ask: &Confirm) -> Result<bool> {
        let (answer, answered) = oneshot::channel();
        *lock(&self.card) = Some(Card {
            since: self.now(),
            answer,
        });
        let _gone = Gone(self);
        (self.listener)(Event::Confirm { ask: ask.clone() });
        Ok(matches!(
            tokio::time::timeout(CARD_WAITS, answered).await,
            Ok(Ok(true))
        ))
    }
}
