//! Requests from the bar to the window and back, with a made-up window and a
//! scripted model.

use async_trait::async_trait;
use dive_agent::{AgentEvent, Pace, Screen};
use dive_app::requests::End;
use dive_app::requests::Tell;
use dive_app::{App, Event, Models, Parts, Windows};
use dive_core::{
    Action, DiveError, Mode, PatternFlags, Permit, Rect, Result, Role, TargetRef, UiElement,
    WindowSnapshot,
};
use dive_runtime::{FakeReply, FakeRuntime, ModelRuntime};
use dive_safety::Hand;
use std::sync::{Arc, Mutex};
use std::time::Duration;

struct Desk {
    window: Mutex<WindowSnapshot>,
    acts: Mutex<Vec<String>>,
    allowed: bool,
}

#[async_trait]
impl Screen for Desk {
    async fn observe(&self) -> Result<WindowSnapshot> {
        Ok(self.window.lock().unwrap().clone())
    }
    async fn act(&self, action: &Action, _: &WindowSnapshot, permit: &Permit) -> Result<()> {
        permit.check()?;
        assert!(self.allowed);
        let mut w = self.window.lock().unwrap();
        w.title.push('*');
        self.acts.lock().unwrap().push(match action {
            Action::Click {
                target: TargetRef::Element { id },
                ..
            } => format!("click {id}"),
            other => other.kind().into(),
        });
        Ok(())
    }
    fn may(&self, _: &Action) -> bool {
        self.allowed
    }
}

struct Model(Option<Arc<dyn ModelRuntime>>);

#[async_trait]
impl Models for Model {
    async fn loaded(&self) -> Option<Arc<dyn ModelRuntime>> {
        self.0.clone()
    }
}

/// The hands are given to the test, or cannot be watched at all.
struct Front(Arc<Desk>, Option<Arc<Mutex<Option<Tell>>>>);

struct Unhook(Arc<Mutex<Option<Tell>>>);

impl Drop for Unhook {
    fn drop(&mut self) {
        self.0.lock().unwrap().take();
    }
}

#[async_trait]
impl Windows for Front {
    async fn front(&self) -> Result<Arc<dyn Screen>> {
        Ok(self.0.clone())
    }
    fn watch_hands(&self, tell: Tell) -> Result<Box<dyn Send>> {
        let to = self.1.clone().ok_or_else(|| DiveError::other("no hooks"))?;
        *to.lock().unwrap() = Some(tell);
        Ok(Box::new(Unhook(to)))
    }
}

struct Bench {
    app: Arc<App>,
    desk: Arc<Desk>,
    events: Arc<Mutex<Vec<Event>>>,
    hands: Arc<Mutex<Option<Tell>>>,
    dir: std::path::PathBuf,
}

impl Drop for Bench {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Bench {
    fn new(name: &str, allowed: bool, mode: Mode, engine: Option<FakeRuntime>) -> Bench {
        Bench::with(name, allowed, mode, engine, true)
    }

    fn with(
        name: &str,
        allowed: bool,
        mode: Mode,
        engine: Option<FakeRuntime>,
        hooks: bool,
    ) -> Bench {
        let hands: Arc<Mutex<Option<Tell>>> = Arc::default();
        let dir =
            std::env::temp_dir().join(format!("dive-app-requests-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let el = |id: u32, role, name: &str| UiElement {
            id,
            role,
            name: name.into(),
            value: None,
            bounds: Rect::new(10, 40 * id as i32, 100, 30),
            enabled: true,
            is_password: false,
            patterns: PatternFlags::INVOKE,
        };
        let elements = vec![
            el(0, Role::Button, "Save"),
            el(1, Role::Button, "Copy"),
            el(2, Role::Button, "Copy"),
            el(3, Role::Edit, "Name"),
            el(4, Role::Button, "Delete all"),
        ];
        let desk = Arc::new(Desk {
            window: Mutex::new(WindowSnapshot {
                title: "Desk".into(),
                elements,
            }),
            acts: Mutex::default(),
            allowed,
        });
        let events: Arc<Mutex<Vec<Event>>> = Arc::default();
        let log = events.clone();
        let model = engine.map(|rt| Arc::new(rt) as Arc<dyn ModelRuntime>);
        let parts = Parts {
            data_dir: dir.clone(),
            models: Box::new(Model(model)),
            windows: Box::new(Front(desk.clone(), hooks.then(|| hands.clone()))),
        };
        let app = Arc::new(App::new(parts, move |e| log.lock().unwrap().push(e)).unwrap());
        app.change_settings(|s| {
            s.mode = mode;
            s.pace = Pace::Fast;
        })
        .unwrap();
        Bench {
            app,
            desk,
            events,
            hands,
            dir,
        }
    }

    fn answers(&self) -> Vec<(String, End)> {
        self.events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|e| {
                if let Event::Answer { said, end, .. } = e {
                    Some((said.clone(), *end))
                } else {
                    None
                }
            })
            .collect()
    }

    /// The user, or software when `made_up`, does this. Nobody listens
    /// while no task runs.
    fn hand(&self, hand: Hand, made_up: bool) {
        let tell = self.hands.lock().unwrap().clone();
        if let Some(tell) = tell {
            tell(hand, made_up);
        }
    }

    fn click_at(&self, x: i32, y: i32, made_up: bool) {
        self.hand(Hand::Left { down: true, x, y }, made_up);
        self.hand(Hand::Left { down: false, x, y }, made_up);
    }

    fn has(&self, e: &Event) -> bool {
        self.events.lock().unwrap().contains(e)
    }

    fn acts(&self) -> Vec<String> {
        self.desk.acts.lock().unwrap().clone()
    }

    fn last_two(&self) -> Vec<Event> {
        let all = self.events.lock().unwrap();
        all[all.len() - 2..].to_vec()
    }

    async fn until(&self, what: impl Fn(&Bench) -> bool) {
        for _ in 0..500 {
            if what(self) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("waited in vain; events: {:#?}", self.events.lock().unwrap());
    }
}

#[tokio::test]
async fn a_simple_command_works_without_a_model_and_enters_the_history() {
    let b = Bench::new("direct", true, Mode::DoIt, None);
    b.app.request("click save").await;
    assert_eq!(b.acts(), ["click 0"]);
    assert_eq!(
        b.answers(),
        [("Clicked \u{201c}Save\u{201d}.".into(), End::Done)]
    );
    assert_eq!(b.last_two()[1], Event::Working { on: false });
    b.app.request("tidy everything up").await;
    assert_eq!(b.answers()[1].1, End::Cannot);
    let h = b.app.history();
    assert_eq!(
        (
            h.len(),
            h[1].step.action.as_str(),
            h[1].step.target.as_deref()
        ),
        (2, "click", Some("Save"))
    );
    assert!(h[0].at > 1_700_000_000);
}

#[tokio::test]
async fn typed_text_is_in_neither_the_history_nor_the_events() {
    let b = Bench::new("private", true, Mode::DoIt, None);
    b.app.request("type hunter2 in the name field").await;
    assert_eq!(b.acts(), ["type"]);
    let file = std::fs::read_to_string(b.dir.join("history.json")).unwrap();
    assert!(file.contains("Name") && !file.contains("hunter2"), "{file}");
    assert!(!format!("{:?}", b.events.lock().unwrap()).contains("hunter2"));
    b.app.clear_history().unwrap();
    assert!(b.app.history().is_empty() && !b.dir.join("history.json").exists());
}

#[tokio::test]
async fn show_me_marks_until_the_user_has_clicked() {
    let b = Bench::new("show", true, Mode::ShowMe, None);
    let (app, user) = (b.app.clone(), async {
        b.until(|b| b.answers().len() == 1).await;
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert!(
            !b.events.lock().unwrap().contains(&Event::Agent {
                agent: AgentEvent::Clear
            }),
            "the mark stays"
        );
        b.desk.window.lock().unwrap().title.push('!');
    });
    tokio::join!(app.request("click save"), user);
    assert!(b.acts().is_empty());
    assert_eq!(
        b.answers(),
        [("Click \u{201c}Save\u{201d}.".into(), End::Shown)]
    );
    assert_eq!(
        b.last_two(),
        [
            Event::Agent {
                agent: AgentEvent::Clear
            },
            Event::Working { on: false }
        ]
    );
}

#[tokio::test]
async fn do_it_only_shows_where_acting_is_not_allowed() {
    let b = Bench::new("museum", false, Mode::DoIt, None);
    let (app, stop) = (b.app.clone(), async {
        b.until(|b| b.answers().len() == 1).await;
        b.app.stop();
    });
    tokio::join!(app.request("click save"), stop);
    let (said, end) = &b.answers()[0];
    assert_eq!(*end, End::Shown);
    assert!(said.contains("cannot do myself here"), "{said}");
}

#[tokio::test]
async fn a_new_request_replaces_the_one_that_is_running() {
    let b = Bench::new(
        "replace",
        true,
        Mode::DoIt,
        Some(
            FakeRuntime::new()
                .with_rule(|_| FakeReply::sure(0))
                .with_latency(Duration::from_secs(30)),
        ),
    );
    let first = tokio::spawn({
        let app = b.app.clone();
        async move { app.request("make it safe for the future").await }
    });
    b.until(|b| {
        b.events.lock().unwrap().contains(&Event::Agent {
            agent: AgentEvent::Thinking,
        })
    })
    .await;
    b.app.request("click save").await;
    first.await.unwrap();
    assert_eq!(b.acts(), ["click 0"], "only the new one did something");
    assert_eq!(
        b.answers().len(),
        1,
        "the old one says nothing any more: {:?}",
        b.answers()
    );
}

#[tokio::test]
async fn stop_ends_a_request_and_says_so() {
    let b = Bench::new(
        "stop",
        true,
        Mode::DoIt,
        Some(
            FakeRuntime::new()
                .with_rule(|_| FakeReply::sure(0))
                .with_latency(Duration::from_secs(30)),
        ),
    );
    let (app, stop) = (b.app.clone(), async {
        b.until(|b| {
            b.events.lock().unwrap().contains(&Event::Agent {
                agent: AgentEvent::Thinking,
            })
        })
        .await;
        b.app.stop();
    });
    tokio::join!(app.request("make it safe for the future"), stop);
    assert_eq!(b.answers(), [("Stopped.".into(), End::Stopped)]);
    assert!(b.acts().is_empty());
}

#[tokio::test]
async fn a_question_is_answered_by_number_and_dropped_by_a_new_request() {
    let b = Bench::new("ask", true, Mode::DoIt, None);
    b.app.request("click copy").await;
    assert_eq!(b.answers()[0].1, End::Ask);
    assert!(b.acts().is_empty(), "nothing happens before the answer");
    b.app.request("2").await;
    assert_eq!(b.acts(), ["click 2"]);
    b.app.request("click copy").await;
    b.app.request("click save").await;
    assert_eq!(b.acts(), ["click 2", "click 0"]);
    b.app.choose(0).await;
    assert_eq!(
        b.answers().last().unwrap().1,
        End::Failed,
        "that question is gone"
    );
    // Stop drops an open question and its marks.
    b.app.request("click copy").await;
    b.app.stop();
    assert_eq!(
        b.events.lock().unwrap().last(),
        Some(&Event::Agent {
            agent: AgentEvent::Clear
        })
    );
}

#[tokio::test]
async fn the_model_is_used_when_no_name_fits_and_its_trouble_is_told() {
    let rt = FakeRuntime::new();
    rt.push_choice(FakeReply::PickLabel {
        label: "A".into(),
        confidence: 0.98,
    });
    rt.push_choice(FakeReply::Break("the engine fell over".into()));
    rt.push_choice(FakeReply::Fail("None".into()));
    let b = Bench::new("model", true, Mode::DoIt, Some(rt));
    b.app.request("keep what I wrote").await;
    assert_eq!(b.acts(), ["click 0"]);
    b.app.request("keep what I wrote").await;
    let (said, end) = b.answers().pop().unwrap();
    assert!(end == End::Failed && said.contains("fell over"), "{said}");
    // Naming none of the controls is an answer, not trouble.
    b.app.request("keep what I wrote").await;
    let (said, _) = b.answers().pop().unwrap();
    assert_eq!(said, "None of the controls I see here seems to do that.");
    assert_eq!(b.acts().len(), 1);
}

const CARD: Rect = Rect {
    x: 500,
    y: 400,
    w: 90,
    h: 34,
};

async fn while_running(b: &Bench, request: &str, during: impl Future<Output = ()>) {
    let app = b.app.clone();
    tokio::join!(app.request(request), during);
}

fn card_is_up(b: &Bench) -> bool {
    b.events
        .lock()
        .unwrap()
        .iter()
        .any(|e| matches!(e, Event::Confirm { .. }))
}

#[tokio::test]
async fn only_a_real_click_on_the_card_confirms() {
    let b = Bench::new("confirm", true, Mode::DoIt, None);
    while_running(&b, "click delete all", async {
        b.until(card_is_up).await;
        b.click_at(520, 410, false);
        assert!(
            !b.app.answer_card(true, Some(CARD)),
            "too soon: that click was meant for something else"
        );
        tokio::time::sleep(Duration::from_millis(600)).await;
        assert!(!b.app.answer_card(true, Some(CARD)), "nobody clicked");
        b.click_at(520, 410, true);
        assert!(!b.app.answer_card(true, Some(CARD)), "software clicked");
        b.click_at(10, 10, false);
        assert!(!b.app.answer_card(true, Some(CARD)), "clicked elsewhere");
        assert!(b.acts().is_empty());
        b.click_at(520, 410, false);
        assert!(b.app.answer_card(true, Some(CARD)));
    })
    .await;
    assert_eq!(b.acts(), ["click 4"]);
    assert!(b.has(&Event::ConfirmGone));
    assert!(
        !b.app.answer_card(true, Some(CARD)),
        "there is no card any more"
    );
}

#[tokio::test]
async fn no_and_stop_both_take_the_card_away() {
    let b = Bench::new("decline", true, Mode::DoIt, None);
    while_running(&b, "click delete all", async {
        b.until(card_is_up).await;
        assert!(b.app.answer_card(false, None), "no needs no proof");
    })
    .await;
    assert_eq!(b.answers(), [("I did not do it.".into(), End::Cannot)]);
    b.events.lock().unwrap().clear();
    while_running(&b, "click delete all", async {
        b.until(card_is_up).await;
        b.app.stop();
    })
    .await;
    assert_eq!(b.answers(), [("Stopped.".into(), End::Stopped)]);
    assert!(b.has(&Event::ConfirmGone) && b.acts().is_empty());
}

#[tokio::test]
async fn a_moved_mouse_pauses_and_continue_goes_on() {
    let b = Bench::new("pause", true, Mode::DoIt, None);
    b.app
        .change_settings(|s| s.pace = Pace::Deliberate)
        .unwrap();
    while_running(&b, "click save", async {
        b.until(|b| b.hands.lock().unwrap().is_some()).await;
        tokio::time::sleep(Duration::from_millis(600)).await;
        for x in [100, 160, 220] {
            b.hand(Hand::Moved { x, y: 100 }, true);
        }
        assert!(
            !b.has(&Event::Paused {
                on: true,
                mouse: true
            }),
            "the app's own pointer does not count"
        );
        for x in [100, 160] {
            b.hand(Hand::Moved { x, y: 100 }, false);
        }
        assert!(b.has(&Event::Paused {
            on: true,
            mouse: true
        }));
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(b.acts().is_empty(), "nothing is done while paused");
        b.app.go_on();
    })
    .await;
    assert_eq!(b.acts(), ["click 0"]);
    assert!(
        b.hands.lock().unwrap().is_none(),
        "nobody watches the mouse once the task is over"
    );
}

#[tokio::test]
async fn escape_twice_stops_in_both_modes() {
    for mode in [Mode::DoIt, Mode::ShowMe] {
        let b = Bench::new("escape", true, mode, None);
        b.app
            .change_settings(|s| s.pace = Pace::Deliberate)
            .unwrap();
        while_running(&b, "click save, then click delete all", async {
            b.until(|b| b.hands.lock().unwrap().is_some()).await;
            for down in [true, false, true] {
                b.hand(Hand::Escape { down }, false);
            }
        })
        .await;
        assert_eq!(b.answers(), [("Stopped.".into(), End::Stopped)], "{mode:?}");
        assert!(b.acts().is_empty());
    }
}

#[tokio::test]
async fn without_a_way_to_take_over_nothing_is_done() {
    let b = Bench::with("blind", true, Mode::DoIt, None, false);
    while_running(&b, "click save", async {
        b.until(|b| b.answers().len() == 1).await;
        b.app.stop();
    })
    .await;
    assert!(
        b.answers()[0].0.contains("so I only show it") && b.acts().is_empty(),
        "{:?}",
        b.answers()
    );
}

#[tokio::test]
async fn do_it_needs_the_users_agreement_once() {
    let b = Bench::new("agree", true, Mode::ShowMe, None);
    assert!(!b.app.set_mode(Mode::DoIt).unwrap());
    assert_eq!(b.app.settings().mode, Mode::ShowMe);
    b.app.agree_to_do_it().unwrap();
    assert_eq!(b.app.settings().mode, Mode::DoIt);
    assert!(
        b.app.set_mode(Mode::ShowMe).unwrap() && b.app.set_mode(Mode::DoIt).unwrap(),
        "asked only once"
    );
    // A settings file from before, or changed by hand, does not count as agreement.
    std::fs::write(b.dir.join("app.json"), r#"{"mode":"do_it"}"#).unwrap();
    assert_eq!(dive_app::Settings::load(&b.dir).unwrap().mode, Mode::ShowMe);
}

#[test]
fn do_it_waits_for_the_agreement_whatever_the_file_says() {
    let b = Bench::new("agreement", true, Mode::ShowMe, None);
    assert!(!b.app.set_mode(Mode::DoIt).unwrap());
    assert_eq!(b.app.settings().mode, Mode::ShowMe);
    std::fs::write(b.dir.join("app.json"), r#"{"mode": "do_it"}"#).unwrap();
    assert_eq!(dive_app::Settings::load(&b.dir).unwrap().mode, Mode::ShowMe);
    b.app.agree_to_do_it().unwrap();
    assert_eq!(dive_app::Settings::load(&b.dir).unwrap().mode, Mode::DoIt);
    assert!(b.app.set_mode(Mode::ShowMe).unwrap() && b.app.set_mode(Mode::DoIt).unwrap());
    // A damaged file is set aside.
    std::fs::write(b.dir.join("app.json"), "{").unwrap();
    assert_eq!(
        dive_app::Settings::load(&b.dir).unwrap(),
        dive_app::Settings::default()
    );
    assert!(b.dir.join("app.json.damaged").exists());
}
