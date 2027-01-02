//! How long each part of one step took. Recorded for every action.

use crate::action::Tier;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct StepClocks {
    pub tier: Tier,
    /// Reading the screen: control tree, text recognition or capture.
    pub observe_ms: u32,
    /// Ranking controls down to the short list.
    pub shortlist_ms: u32,
    /// Waiting for the model. Zero for the direct tier.
    pub infer_ms: u32,
    /// The safety rules. Waiting for the user is not counted anywhere.
    pub gate_ms: u32,
    /// The pointer resting on the target before an action, as set by the
    /// action speed.
    #[serde(default)]
    pub show_ms: u32,
    /// Sending the action.
    pub dispatch_ms: u32,
    /// Waiting for the app to react.
    pub settle_ms: u32,
    /// From request to settled. At least the sum of the parts.
    pub total_ms: u32,
}

impl StepClocks {
    /// Request to action sent. This is the figure the speed targets are about.
    pub fn to_action_sent_ms(&self) -> u32 {
        self.observe_ms
            + self.shortlist_ms
            + self.infer_ms
            + self.gate_ms
            + self.show_ms
            + self.dispatch_ms
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Phase {
    Observe,
    Shortlist,
    Infer,
    Gate,
    Show,
    Dispatch,
    Settle,
}

/// Measures the phases of one step. A phase may be entered more than once; times add up.
#[derive(Debug)]
pub struct StepTimer {
    started: Instant,
    current: Option<(Phase, Instant)>,
    spent: [Duration; 7],
}

impl Default for StepTimer {
    fn default() -> Self {
        Self::start()
    }
}

impl StepTimer {
    pub fn start() -> Self {
        Self {
            started: Instant::now(),
            current: None,
            spent: [Duration::ZERO; 7],
        }
    }

    /// Ends the running phase, if any, and starts `phase`.
    pub fn enter(&mut self, phase: Phase) {
        self.stop();
        self.current = Some((phase, Instant::now()));
    }

    /// Ends the running phase without starting another.
    pub fn stop(&mut self) {
        if let Some((phase, since)) = self.current.take() {
            self.spent[phase as usize] += since.elapsed();
        }
    }

    /// Adds time measured elsewhere, such as an inference time the engine reported.
    pub fn add(&mut self, phase: Phase, duration: Duration) {
        self.spent[phase as usize] += duration;
    }

    pub fn finish(mut self, tier: Tier) -> StepClocks {
        self.stop();
        let ms = |p: Phase| to_ms(self.spent[p as usize]);
        StepClocks {
            tier,
            observe_ms: ms(Phase::Observe),
            shortlist_ms: ms(Phase::Shortlist),
            infer_ms: ms(Phase::Infer),
            gate_ms: ms(Phase::Gate),
            show_ms: ms(Phase::Show),
            dispatch_ms: ms(Phase::Dispatch),
            settle_ms: ms(Phase::Settle),
            total_ms: to_ms(self.started.elapsed()),
        }
    }
}

fn to_ms(d: Duration) -> u32 {
    u32::try_from(d.as_millis()).unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phases_add_up_and_total_covers_them() {
        let mut t = StepTimer::start();
        t.add(Phase::Observe, Duration::from_millis(12));
        t.add(Phase::Infer, Duration::from_millis(300));
        t.add(Phase::Infer, Duration::from_millis(50));
        t.add(Phase::Dispatch, Duration::from_millis(3));
        let c = t.finish(Tier::Choice);
        assert_eq!(c.tier, Tier::Choice);
        assert_eq!(c.observe_ms, 12);
        assert_eq!(c.infer_ms, 350);
        assert_eq!(c.dispatch_ms, 3);
        assert_eq!(c.to_action_sent_ms(), 365);
    }

    #[test]
    fn entering_a_phase_ends_the_previous_one() {
        let mut t = StepTimer::start();
        t.enter(Phase::Observe);
        std::thread::sleep(Duration::from_millis(15));
        t.enter(Phase::Dispatch);
        std::thread::sleep(Duration::from_millis(15));
        let c = t.finish(Tier::Direct);
        assert!(c.observe_ms >= 10, "{c:?}");
        assert!(c.dispatch_ms >= 10, "{c:?}");
        assert_eq!(c.infer_ms, 0);
        assert!(c.total_ms >= c.observe_ms + c.dispatch_ms);
    }
}
