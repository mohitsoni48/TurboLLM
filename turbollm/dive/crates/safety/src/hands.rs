//! What the user's own mouse and keyboard say while a task runs.
//!
//! Gets every event with whether software made it up, and the time. Keeps no
//! keys: only Escape is told apart from the others.

use dive_core::Rect;

/// One event of the mouse or keyboard.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hand {
    Moved {
        x: i32,
        y: i32,
    },
    /// The left button went down or up here.
    Left {
        down: bool,
        x: i32,
        y: i32,
    },
    /// Any other button, or the wheel.
    OtherButton,
    Escape {
        down: bool,
    },
    /// Some other key went down. Which one is not passed on.
    Key,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Said {
    Nothing,
    /// The user took the mouse or keyboard: pause.
    TookOver {
        mouse: bool,
    },
    /// Escape twice: stop.
    Stop,
}

/// Farther than this, in pixels, is a move and not a shaking desk.
const FAR: i32 = 10;
/// A rest this long starts the measuring of a move anew.
const REST_MS: u64 = 1000;
/// The hand is still leaving the mouse after the click that started this.
const LEAVING_MS: u64 = 500;
const TWICE_WITHIN_MS: u64 = 700;
/// How old the click on Confirm may be when the card reports it.
const FRESH_MS: u64 = 1500;
/// A card must have been up this long, so that a click meant for something
/// else does not land on it.
pub(crate) const READ_FIRST_MS: u64 = 500;

/// The Enter that sent the request, or the click on "Continue", may be told a
/// moment after the task has started.
const STARTING_MS: u64 = 150;

#[derive(Debug, Default)]
pub struct Hands {
    /// Since when the user's hands mean "pause".
    minding: Option<u64>,
    from: Option<(i32, i32)>,
    moved_at: u64,
    escape_up: Option<u64>,
    escape_down: bool,
    escapes: u8,
    pressed: Option<(u64, i32, i32)>,
    click: Option<Click>,
}

/// When it was, where the button went down and where it came up.
type Click = (u64, (i32, i32), (i32, i32));

impl Hands {
    /// From now on hands on the mouse or keyboard mean "pause", or not.
    pub fn mind(&mut self, on: bool, now: u64) {
        if on != self.minding.is_some() {
            self.minding = on.then_some(now);
            self.from = None;
        }
    }

    /// `made_up`: sent by software, this app included. Such events count for
    /// nothing: they neither pause, nor stop, nor confirm.
    pub fn feel(&mut self, hand: Hand, made_up: bool, now: u64) -> Said {
        if made_up {
            return Said::Nothing;
        }
        match hand {
            Hand::Escape { down: true } => {
                // A key held down repeats; that is still one press.
                if self.escape_down {
                    return Said::Nothing;
                }
                self.escape_down = true;
                let again = self.escapes == 1
                    && self
                        .escape_up
                        .is_some_and(|t| now.saturating_sub(t) <= TWICE_WITHIN_MS);
                self.escapes = if again { 0 } else { 1 };
                if again {
                    Said::Stop
                } else {
                    self.took_over(false, now)
                }
            }
            Hand::Escape { down: false } => {
                self.escape_down = false;
                self.escape_up = Some(now);
                Said::Nothing
            }
            Hand::Key => {
                self.escapes = 0;
                self.took_over(false, now)
            }
            Hand::Left { down, x, y } => {
                if down {
                    self.pressed = Some((now, x, y));
                    return self.took_over(true, now);
                }
                if let Some((at, a, b)) = self.pressed.take() {
                    self.click = Some((at, (a, b), (x, y)));
                }
                Said::Nothing
            }
            Hand::OtherButton => self.took_over(true, now),
            Hand::Moved { x, y } => {
                let Some(since) = self.minding else {
                    return Said::Nothing;
                };
                if now.saturating_sub(since) < LEAVING_MS {
                    return Said::Nothing;
                }
                if self.from.is_none() || now.saturating_sub(self.moved_at) > REST_MS {
                    self.from = Some((x, y));
                }
                self.moved_at = now;
                let (a, b) = self.from.unwrap_or((x, y));
                if (x - a).abs().max((y - b).abs()) > FAR {
                    self.took_over(true, now)
                } else {
                    Said::Nothing
                }
            }
        }
    }

    fn took_over(&mut self, mouse: bool, now: u64) -> Said {
        if self
            .minding
            .is_none_or(|since| now.saturating_sub(since) < STARTING_MS)
        {
            return Said::Nothing;
        }
        self.minding = None;
        self.from = None;
        Said::TookOver { mouse }
    }

    /// Whether a person has just clicked inside `on`, which has been up since
    /// `up_since`. Each click counts once.
    pub fn clicked(&mut self, on: &Rect, up_since: u64, now: u64) -> bool {
        let inside =
            |(x, y): (i32, i32)| x >= on.x && y >= on.y && x < on.x + on.w && y < on.y + on.h;
        self.click.take().is_some_and(|(at, down, up)| {
            at >= up_since + READ_FIRST_MS
                && now.saturating_sub(at) <= FRESH_MS
                && inside(down)
                && inside(up)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REAL: bool = false;
    const TOOK_MOUSE: Said = Said::TookOver { mouse: true };

    fn minding() -> Hands {
        let mut h = Hands::default();
        h.mind(true, 0);
        h
    }

    #[test]
    fn what_started_the_task_does_not_pause_it() {
        let mut h = minding();
        assert_eq!(h.feel(Hand::Key, REAL, 20), Said::Nothing);
        assert_eq!(
            h.feel(Hand::Key, REAL, 200),
            Said::TookOver { mouse: false }
        );
        assert_eq!(
            minding().feel(
                Hand::Left {
                    down: true,
                    x: 5,
                    y: 5
                },
                REAL,
                20
            ),
            Said::Nothing
        );
    }

    #[test]
    fn a_real_move_pauses_and_the_apps_own_does_not() {
        let mut h = minding();
        assert_eq!(
            h.feel(Hand::Moved { x: 100, y: 100 }, REAL, 600),
            Said::Nothing,
            "where the measuring starts"
        );
        assert_eq!(
            h.feel(Hand::Moved { x: 900, y: 500 }, true, 610),
            Said::Nothing
        );
        assert_eq!(
            h.feel(Hand::Moved { x: 106, y: 103 }, REAL, 620),
            Said::Nothing,
            "a shaking desk"
        );
        assert_eq!(
            h.feel(Hand::Moved { x: 112, y: 103 }, REAL, 640),
            TOOK_MOUSE
        );
        assert_eq!(
            h.feel(Hand::Moved { x: 300, y: 300 }, REAL, 660),
            Said::Nothing,
            "said once"
        );
        // After "Continue" it starts anew, once the hand has left the mouse.
        h.mind(true, 1000);
        assert_eq!(
            h.feel(Hand::Moved { x: 400, y: 400 }, REAL, 1200),
            Said::Nothing
        );
        h.feel(Hand::Moved { x: 410, y: 400 }, REAL, 1600);
        assert_eq!(
            h.feel(Hand::Moved { x: 440, y: 400 }, REAL, 1650),
            TOOK_MOUSE
        );
    }

    #[test]
    fn slow_drift_is_not_a_move() {
        let mut h = minding();
        for i in 0..30 {
            assert_eq!(
                h.feel(
                    Hand::Moved {
                        x: 100 + 2 * i,
                        y: 100
                    },
                    REAL,
                    600 + 1500 * i as u64
                ),
                Said::Nothing
            );
        }
    }

    #[test]
    fn keys_buttons_and_the_wheel_pause_only_while_minding() {
        for hand in [
            Hand::Key,
            Hand::OtherButton,
            Hand::Left {
                down: true,
                x: 1,
                y: 1,
            },
            Hand::Escape { down: true },
        ] {
            assert!(
                matches!(minding().feel(hand, REAL, 200), Said::TookOver { .. }),
                "{hand:?}"
            );
            assert_eq!(minding().feel(hand, true, 5), Said::Nothing);
            assert_eq!(Hands::default().feel(hand, REAL, 5), Said::Nothing);
        }
        assert_eq!(
            minding().feel(Hand::Escape { down: false }, REAL, 5),
            Said::Nothing,
            "the key that started the task is let go"
        );
    }

    #[test]
    fn escape_twice_stops_at_any_time() {
        let press = |h: &mut Hands, at| {
            let s = h.feel(Hand::Escape { down: true }, REAL, at);
            h.feel(Hand::Escape { down: false }, REAL, at + 50);
            s
        };
        let mut h = Hands::default();
        assert_eq!(press(&mut h, 0), Said::Nothing);
        assert_eq!(press(&mut h, 300), Said::Stop);
        let mut h = Hands::default();
        press(&mut h, 0);
        assert_eq!(press(&mut h, 2000), Said::Nothing, "too far apart");
        h.feel(Hand::Key, REAL, 2100);
        assert_eq!(
            press(&mut h, 2200),
            Said::Nothing,
            "another key came between"
        );
        // Held down is once.
        let mut h = Hands::default();
        for t in 0..20 {
            assert_eq!(
                h.feel(Hand::Escape { down: true }, REAL, t * 30),
                Said::Nothing
            );
        }
        // Made up by software: no.
        let mut h = Hands::default();
        press(&mut h, 0);
        assert_eq!(
            h.feel(Hand::Escape { down: true }, true, 100),
            Said::Nothing
        );
    }

    #[test]
    fn only_a_real_fresh_click_on_the_card_confirms() {
        let button = Rect::new(100, 100, 80, 30);
        let click = |h: &mut Hands, made_up, x, at| {
            h.feel(
                Hand::Left {
                    down: true,
                    x,
                    y: 110,
                },
                made_up,
                at,
            );
            h.feel(
                Hand::Left {
                    down: false,
                    x,
                    y: 110,
                },
                made_up,
                at + 80,
            );
        };
        let mut h = Hands::default();
        assert!(!h.clicked(&button, 0, 1000), "nobody clicked");
        click(&mut h, true, 120, 1000);
        assert!(!h.clicked(&button, 0, 1100), "software clicked");
        click(&mut h, REAL, 120, 1000);
        assert!(h.clicked(&button, 0, 1100));
        assert!(!h.clicked(&button, 0, 1100), "one click, one yes");
        click(&mut h, REAL, 300, 2000);
        assert!(!h.clicked(&button, 0, 2100), "somewhere else");
        click(&mut h, REAL, 120, 3000);
        assert!(
            !h.clicked(&button, 2800, 3100),
            "the card had only just come"
        );
        click(&mut h, REAL, 120, 4000);
        assert!(!h.clicked(&button, 0, 9000), "long ago");
        // Pressed elsewhere and let go on the card.
        h.feel(
            Hand::Left {
                down: true,
                x: 300,
                y: 110,
            },
            REAL,
            10_000,
        );
        h.feel(
            Hand::Left {
                down: false,
                x: 120,
                y: 110,
            },
            REAL,
            10_050,
        );
        assert!(!h.clicked(&button, 0, 10_100));
    }
}
