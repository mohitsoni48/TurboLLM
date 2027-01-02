//! Looks, decides, points or acts, and checks what happened, step by step.

use crate::direct::{self, Command};
use crate::grounder::{ByModel, Grounder, put_in, shrink};
use crate::known::{self, is_window_button};
use crate::resolve::{self, Resolved, action_on, resolve};
use crate::{paint, question, sites};
use async_trait::async_trait;
use dive_core::{
    Action, Direction, DiveError, Mode, Permit, Phase, Picture, Rect, Result, Role, StepClocks,
    StepTimer, TargetRef, Tier, UiElement, WindowSnapshot,
};
use dive_perception::change::{changed_at, share_changed, still_there};
use dive_perception::ocr::{TextSeen, add_text};
use dive_runtime::{ImageData, ModelRuntime};
use dive_safety::{Gate, assess, gives_orders, unusual};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;
use tokio::time::{Instant, sleep};

/// A request longer than this is stopped.
pub const STEP_LIMIT: usize = 10;
/// How long an action may take to show in the window.
const REACTS_WITHIN: Duration = Duration::from_millis(1500);
/// How long "Show me" waits for the user to do one step before the next.
const USER_WITHIN: Duration = Duration::from_secs(120);

/// How long a program or page that has just opened may take to show what is in it.
const FILLS_WITHIN: Duration = Duration::from_secs(4);
/// How long the results of a search may take to load.
const LOADS_WITHIN: Duration = Duration::from_secs(8);
/// How long the bar may take to move aside.
const MAKES_WAY: Duration = Duration::from_millis(400);

/// With fewer named controls than this, a window does not say what is in it.
const POOR_BELOW: usize = 4;
/// The most pixels of the window the model sees for a question. The text in
/// it is given in words as well, so this only has to show the rest.
const ANSWER_PIXELS: f64 = 800.0 * 800.0;

/// One window, as the agent sees and uses it.
#[async_trait]
pub trait Screen: Send + Sync {
    async fn observe(&self) -> Result<WindowSnapshot>;
    /// Carries out one action. `window` is what it was decided on. Asks
    /// `permit` right before anything is sent, and sends nothing without it.
    async fn act(&self, action: &Action, window: &WindowSnapshot, permit: &Permit) -> Result<()>;
    /// Whether what is typed now goes into this field. The window comes to
    /// the front for it. Where nobody can say, it does not.
    async fn keyboard_in(&self, _: &UiElement) -> bool {
        false
    }
    /// Why nothing can be done here at all, such as a program that runs as
    /// administrator. Asked before the window is read and before each action. `leaving`: the action
    /// only opens or goes to another window, so this one does not matter.
    async fn barrier(&self, _leaving: bool) -> Option<String> {
        None
    }
    /// Whether [`picture`](Self::picture) can work here.
    fn has_picture(&self) -> bool {
        false
    }
    /// What the window looks like now. Kept in memory only.
    async fn picture(&self) -> Result<Picture> {
        Err(DiveError::Unsupported(
            "this window cannot be looked at".into(),
        ))
    }
    /// The text in a picture of it.
    async fn read_text(&self, _: &Arc<Picture>) -> Result<Vec<TextSeen>> {
        Ok(Vec::new())
    }
    /// Whether this action may be carried out here at all. Where it may not,
    /// it is only shown, whatever the mode.
    fn may(&self, _: &Action) -> bool {
        true
    }
    /// The titles of the windows one can switch to.
    async fn open_windows(&self) -> Vec<String> {
        Vec::new()
    }
    /// Returns when something may have changed, or after `within`. May
    /// return early for no reason; the caller looks for itself.
    async fn stirs(&self, within: Duration) {
        sleep(within.min(Duration::from_millis(50))).await;
    }
}

/// What the Confirm card says.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Confirm {
    /// The action in plain words: "Click “Delete”."
    pub what: String,
    /// The window it would happen in.
    pub window: String,
    pub reason: String,
    /// The control, so that the card does not cover it.
    pub at: Option<Rect>,
}

/// The person at the computer.
#[async_trait]
pub trait User: Send + Sync {
    /// Whether their hands on the mouse or keyboard mean "pause" from now on.
    /// Off while they are the ones who must act. Turning it off ends a pause.
    fn mind(&self, on: bool);
    /// True from the moment they take over until they say "continue".
    fn has_taken_over(&self) -> watch::Receiver<bool>;
    /// Shows the Confirm card. True only after their own click on it.
    async fn confirm(&self, ask: &Confirm) -> Result<bool>;
}

/// How long the pointer rests on a control before an action.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Pace {
    Deliberate,
    #[default]
    Balanced,
    Fast,
}

impl Pace {
    pub fn rest(self) -> Duration {
        Duration::from_millis(match self {
            Pace::Deliberate => 1200,
            Pace::Balanced => 400,
            Pace::Fast => 0,
        })
    }
}

/// A place on the screen with a few words.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Mark {
    pub bounds: Rect,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "agent", rename_all = "snake_case")]
pub enum AgentEvent {
    /// The model is being asked, which takes a moment.
    Thinking,
    /// No control fits, so the model looks at the picture, which is slower.
    Looking,
    /// A question about the window is being answered.
    Reading,
    /// What is being done now and may take a while: "Opening calculator…"
    Doing {
        what: String,
    },
    /// The answer as far as it has come.
    Saying {
        text: String,
    },
    /// Draw these. `acting`: the action follows by itself.
    Show {
        marks: Vec<Mark>,
        acting: bool,
    },
    /// Take all marks away.
    Clear,
    Step {
        record: StepRecord,
    },
}

/// One finished step, for the history. Never holds typed text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StepRecord {
    pub mode: Mode,
    /// "click", "type" and so on.
    pub action: String,
    /// The control's name, when there is one.
    pub target: Option<String>,
    pub window: String,
    /// What came of it, in plain words.
    pub result: String,
    /// How sure the model was, when one was asked. See `resolve::SURE`.
    #[serde(default)]
    pub sure: Option<f32>,
    pub clocks: StepClocks,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Question {
    pub text: String,
    pub options: Vec<String>,
}

/// The window's picture and the text in it.
#[derive(Clone, PartialEq)]
struct Look {
    picture: Arc<Picture>,
    texts: Vec<TextSeen>,
}

impl std::fmt::Debug for Look {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?} with {} texts", self.picture, self.texts.len())
    }
}

/// What is needed to go on once the user has chosen.
#[derive(Debug, Clone, PartialEq)]
pub struct Pending {
    candidates: Vec<UiElement>,
    /// The last option is to look at the picture.
    by_sight: bool,
    look: Option<Look>,
    step: String,
    rest: Vec<String>,
    tier: Tier,
}

/// A step the user was shown, and the window as it was then.
#[derive(Debug, Clone, PartialEq)]
pub struct Shown {
    how: String,
    on: Option<UiElement>,
    before: WindowSnapshot,
    /// Set when it is only known from the picture.
    look: Option<Arc<Picture>>,
}

/// The user's answer to a question.
enum Chosen {
    This(UiElement, Tier, Option<Look>),
    BySight,
    /// Not the user's: part of something larger, such as a drawing.
    Do(Action),
}

const BY_SIGHT: &str = "None of these. Look at the picture of the window";

#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// Everything asked for was done.
    Done(String),
    /// What the user asked to know.
    Answered(String),
    /// The control is marked on the screen for the user. See [`Agent::follow`].
    Pointed(String, Shown),
    /// Nothing was done, and why.
    Cannot(String),
    Ask(Question, Pending),
}

impl Outcome {
    pub fn said(&self) -> &str {
        match self {
            Outcome::Done(s)
            | Outcome::Answered(s)
            | Outcome::Pointed(s, _)
            | Outcome::Cannot(s) => s,
            Outcome::Ask(q, _) => &q.text,
        }
    }
}

/// The search field that was typed into last. "Press Enter" then only starts
/// that search, whatever else the page says.
#[derive(Debug, Clone)]
pub struct Searching {
    window: String,
    field: UiElement,
    /// The risky buttons there were. A new one may be a question.
    risky: Vec<String>,
    at: Instant,
}

/// Kept from one request to the next.
pub type LastSearch = Arc<std::sync::Mutex<Option<Searching>>>;

const SEARCH_WITHIN: Duration = Duration::from_secs(180);

pub struct Agent<'a> {
    pub screen: &'a dyn Screen,
    pub user: &'a dyn User,
    pub runtime: Option<&'a dyn ModelRuntime>,
    pub mode: Mode,
    pub pace: Pace,
    pub tell: &'a (dyn Fn(AgentEvent) + Send + Sync),
    pub searching: LastSearch,
}

/// Completes when the user stops the task or gives a new one.
async fn stopped(stop: &mut watch::Receiver<bool>) {
    // A sender that is gone cannot stop anything any more.
    if stop.wait_for(|s| *s).await.is_err() {
        std::future::pending::<()>().await;
    }
}

enum Next {
    /// What to tell the user.
    Went(String),
    /// A search was opened for something that is to be played.
    Searched(String),
    /// The user does it.
    Shown(Shown),
    End(Outcome),
}

impl Agent<'_> {
    /// Carries out a request. `stop` ends it at once: once it is true nothing
    /// more is sent to the window.
    pub async fn run(&self, request: &str, stop: watch::Receiver<bool>) -> Result<Outcome> {
        let permit = self.permit(&stop);
        let steps = if question::is_question(request) {
            vec![request.trim().to_string()]
        } else {
            direct::steps(request)
        };
        self.unless_stopped(stop, self.go(steps, None, &permit))
            .await
    }

    /// Goes on after a question, with the option the user chose.
    pub async fn choose(
        &self,
        pending: Pending,
        option: usize,
        stop: watch::Receiver<bool>,
    ) -> Result<Outcome> {
        let chosen = match pending.candidates.get(option) {
            Some(e) => Chosen::This(e.clone(), pending.tier, pending.look),
            None if pending.by_sight && option == pending.candidates.len() => Chosen::BySight,
            None => return Err(DiveError::InvalidRequest("there is no such option".into())),
        };
        let steps = std::iter::once(pending.step).chain(pending.rest).collect();
        let permit = self.permit(&stop);
        self.unless_stopped(stop, self.go(steps, Some(chosen), &permit))
            .await
    }

    /// Good until the task is stopped, and not while the user has taken over.
    fn permit(&self, stop: &watch::Receiver<bool>) -> Permit {
        let (stop, away) = (stop.clone(), self.user.has_taken_over());
        Permit::new(move || !*stop.borrow() && !*away.borrow())
    }

    /// After [`Outcome::Pointed`]: keeps the mark on the control until the
    /// user has done the step or two minutes have passed, then takes it away.
    pub async fn follow(&self, shown: &Shown, mut stop: watch::Receiver<bool>) {
        tokio::select! {
            biased;
            () = stopped(&mut stop) => {}
            _ = self.user_does(shown) => {}
        }
        (self.tell)(AgentEvent::Clear);
    }

    /// Whether the user did what was shown.
    async fn user_does(&self, shown: &Shown) -> Result<bool> {
        let until = Instant::now() + USER_WITHIN;
        let mut at = shown.on.as_ref().map(|e| e.bounds);
        // A window that plays a film changes all the time by itself.
        let mut moves_by_itself = None;
        while Instant::now() < until {
            self.screen.stirs(Duration::from_millis(250)).await;
            let now = match self.screen.observe().await {
                Err(DiveError::WindowGone) => return Ok(true),
                now => now?,
            };
            if !looks_the_same(&now, &shown.before) {
                return Ok(true);
            }
            if let (Some(before), Some(e)) = (&shown.look, &shown.on) {
                let picture = self.screen.picture().await?;
                let much = share_changed(before, &picture) > 0.01;
                if changed_at(before, &picture, e.bounds)
                    || much && !*moves_by_itself.get_or_insert(much)
                {
                    return Ok(true);
                }
                continue;
            }
            // The window was moved or scrolled: the mark goes along.
            let Some(e) = shown
                .on
                .as_ref()
                .and_then(|e| same_control(&now, e))
                .and_then(|id| now.element(id))
            else {
                continue;
            };
            if at != Some(e.bounds) {
                at = Some(e.bounds);
                (self.tell)(AgentEvent::Show {
                    marks: vec![Mark {
                        bounds: e.bounds,
                        label: shown.how.clone(),
                    }],
                    acting: false,
                });
            }
        }
        Ok(false)
    }

    async fn unless_stopped(
        &self,
        mut stop: watch::Receiver<bool>,
        work: impl Future<Output = Result<Outcome>>,
    ) -> Result<Outcome> {
        let end = tokio::select! {
            biased;
            () = stopped(&mut stop) => Err(DiveError::Stopped),
            r = work => r,
        };
        self.user.mind(false);
        if !matches!(end, Ok(Outcome::Pointed(..) | Outcome::Ask(..))) {
            (self.tell)(AgentEvent::Clear);
        }
        end
    }

    async fn go(
        &self,
        steps: Vec<String>,
        mut chosen: Option<Chosen>,
        permit: &Permit,
    ) -> Result<Outcome> {
        let count = steps.len();
        if count == 0 {
            return Ok(Outcome::Cannot("Tell me what should happen.".into()));
        }
        if count > STEP_LIMIT {
            return Ok(Outcome::Cannot(format!(
                "That is {count} steps. I do at most {STEP_LIMIT} at a time."
            )));
        }
        let mut said = Vec::new();
        let mut last = None;
        let mut opened = false;
        for (i, step) in steps.iter().enumerate() {
            last = None;
            if std::mem::take(&mut opened) {
                self.fills(step).await;
            }
            let done = match chosen.take() {
                None => match self.at_once(step, permit).await {
                    Ok(None) => self.step(step, None, permit).await,
                    Ok(Some(done)) => Ok(done),
                    Err(e) => Err(e),
                },
                chosen => self.step(step, chosen, permit).await,
            };
            opened = matches!(
                direct::parse(step),
                Some(Command::Open { .. } | Command::SwitchTo { .. } | Command::Search { .. })
            );
            let done = match done {
                // The window went away under the request.
                Err(DiveError::WindowGone) => {
                    Next::End(Outcome::Cannot(DiveError::WindowGone.to_string()))
                }
                done => done?,
            };
            match done {
                Next::Went(what) => said.push(what),
                Next::Searched(what) => {
                    said.push(what);
                    if let Some(played) = self.play_first(step, permit).await? {
                        said.push(played);
                    }
                }
                Next::Shown(shown) => {
                    // The next step is shown when the user has done this one.
                    if i + 1 < count && !self.user_does(&shown).await? {
                        return Ok(Outcome::Cannot(format!(
                            "I stopped waiting for step {} of {count}.",
                            i + 1
                        )));
                    }
                    last = Some(shown);
                }
                Next::End(Outcome::Ask(q, mut p)) => {
                    p.rest = steps[i + 1..].to_vec();
                    return Ok(Outcome::Ask(q, p));
                }
                Next::End(Outcome::Cannot(why)) if count > 1 && i > 0 => {
                    return Ok(Outcome::Cannot(format!(
                        "I stopped at step {} of {count}: {why}",
                        i + 1
                    )));
                }
                Next::End(o) => return Ok(o),
            }
        }
        Ok(match last {
            // Only this last step is still to do.
            Some(shown) => Outcome::Pointed(shown.how.clone(), shown),
            None => Outcome::Done(said.join(" ")),
        })
    }

    /// Waits until a window that was just opened shows its controls and, for
    /// typing, the field that was named.
    async fn fills(&self, step: &str) {
        let until = Instant::now() + FILLS_WITHIN;
        while Instant::now() < until && self.screen.barrier(false).await.is_none() {
            let Ok(w) = self.screen.observe().await else {
                return;
            };
            if named_controls(&w) >= POOR_BELOW && !waits_for_field(&w, step) {
                return;
            }
            self.screen.stirs(Duration::from_millis(250)).await;
        }
    }

    /// What is known without looking for a control: sums, and drawing or
    /// writing in Paint. `None`: it is none of these.
    async fn at_once(&self, step: &str, permit: &Permit) -> Result<Option<Next>> {
        let sum = crate::sums::read(step);
        let maybe_paint = matches!(direct::parse(step), Some(Command::Type { .. }))
            || direct::mentions(
                step,
                &[
                    "draw", "drawing", "sketch", "doodle", "paint", "write", "picture", "text",
                    "words", "letters",
                ],
            );
        if sum.is_none() && !maybe_paint {
            return Ok(None);
        }
        let window = match self.screen.barrier(false).await {
            None => self.screen.observe().await?,
            Some(_) => WindowSnapshot::default(),
        };
        if let Some(sum) = sum {
            if let Some(clicks) = known::sum(&window, &sum) {
                return self.work_out(&clicks, permit).await.map(Some);
            }
            // The Calculator itself would get this one wrong, or is not there.
            return Ok(sum
                .answer()
                .filter(|_| sum.asked || known::is_calculator(&window))
                .map(|a| {
                    self.record(
                        &window,
                        "answer",
                        None,
                        "answered".into(),
                        None,
                        StepTimer::start().finish(Tier::Direct),
                    );
                    Next::Went(a)
                }));
        }
        if let Some(what) = paint::to_draw(&window, step) {
            return self.draw(&window, what, permit).await.map(Some);
        }
        // "Type 200 into Zoom" is about that field and not about the picture.
        if let Some(Command::Type {
            into: Some(field), ..
        }) = direct::parse(step)
            && direct::find(&window, &field, direct::takes_text) != direct::Match::None
        {
            return Ok(None);
        }
        if let Some(text) = paint::to_write(&window, step) {
            return self.write_on_picture(&window, text, permit).await.map(Some);
        }
        if paint::wants_text_tool(&window, step)
            && matches!(direct::parse(step), None | Some(Command::Type { .. }))
        {
            return self.step("click \"Text\"", None, permit).await.map(Some);
        }
        Ok(None)
    }

    /// Chooses a tool of Paint, unless it is the chosen one: another click
    /// might let go of it.
    async fn take_tool(
        &self,
        window: &WindowSnapshot,
        name: &str,
        permit: &Permit,
    ) -> Result<Option<Next>> {
        let chosen = |v: Option<&str>| matches!(v, Some("on" | "selected"));
        if window
            .elements
            .iter()
            .any(|e| e.name.trim() == name && chosen(e.value.as_deref()))
        {
            return Ok(None);
        }
        Ok(
            match self
                .step(&format!("click \"{name}\""), None, permit)
                .await?
            {
                Next::Went(_) | Next::Searched(_) => None,
                other => Some(other),
            },
        )
    }

    async fn draw(&self, window: &WindowSnapshot, what: &str, permit: &Permit) -> Result<Next> {
        const NO_ROOM: &str =
            "I do not see enough of the picture to draw on. Make the Paint window bigger.";
        let mut timer = StepTimer::start();
        let cannot = |why: &str, timer: StepTimer, tier| {
            Ok(self.gives_up(window, why.into(), timer.finish(tier)))
        };
        if !paint::is_paint(window) {
            return cannot(paint::ONLY_IN_PAINT, timer, Tier::Direct);
        }
        if self.mode == Mode::ShowMe {
            return cannot(
                "I can draw that only in \u{201c}Do it\u{201d}. In \u{201c}Show me\u{201d} I move nothing.",
                timer,
                Tier::Direct,
            );
        }
        let Some(rt) = self.runtime else {
            return cannot(
                "I need a model to draw. Without one I only carry out simple commands.",
                timer,
                Tier::Direct,
            );
        };
        if paint::canvas(window).is_none() {
            return cannot(NO_ROOM, timer, Tier::Direct);
        }
        let tell = |parts: usize| {
            let so_far = match parts {
                0 => String::new(),
                1 => " 1 part so far.".into(),
                n => format!(" {n} parts so far."),
            };
            (self.tell)(AgentEvent::Doing {
                what: format!("Working out how to draw {what}\u{2026}{so_far}"),
            });
        };
        tell(0);
        timer.enter(Phase::Infer);
        let Some(drawing) = paint::work_out(rt, what, tell).await? else {
            return cannot(
                "The model did not come up with a drawing. Say it another way, or use a larger model.",
                timer,
                Tier::Choice,
            );
        };
        // That took a while, and the window may have changed since.
        let now = match self.screen.barrier(false).await {
            None => self.screen.observe().await?,
            Some(_) => WindowSnapshot::default(),
        };
        if !paint::is_paint(&now) {
            return cannot(
                "Paint is no longer in front, so I drew nothing.",
                timer,
                Tier::Choice,
            );
        }
        let Some(canvas) = paint::canvas(&now) else {
            return cannot(NO_ROOM, timer, Tier::Choice);
        };
        let lines = crate::svg::lines(&drawing, canvas);
        let several = lines.len() > 1;
        let mut has_pencil = false;
        for (colour, strokes) in paint::by_colour(&now, lines) {
            // The colour first: another tool may be the one that uses it.
            for tool in colour
                .as_deref()
                .into_iter()
                .chain((!has_pencil).then_some("Pencil"))
            {
                if let Some(end) = self.take_tool(&now, tool, permit).await? {
                    return Ok(end);
                }
            }
            has_pencil = true;
            match self
                .step("", Some(Chosen::Do(Action::Draw { strokes })), permit)
                .await?
            {
                Next::Went(_) => {}
                other => return Ok(other),
            }
        }
        // Every line is a step of its own for Paint's "Undo".
        let back = if several {
            "takes back one line at a time"
        } else {
            "takes it back"
        };
        let hint = if rt.draws_badly() {
            format!(" {}", paint::TOO_SMALL)
        } else {
            String::new()
        };
        Ok(Next::Went(format!(
            "I drew {what}. \u{201c}press ctrl+z\u{201d} {back}.{hint}"
        )))
    }

    /// Text tool, a click where the words go, and the words.
    async fn write_on_picture(
        &self,
        window: &WindowSnapshot,
        text: &str,
        permit: &Permit,
    ) -> Result<Next> {
        let clocks = || StepTimer::start().finish(Tier::Direct);
        if self.mode == Mode::ShowMe {
            return self.step("click \"Text\"", None, permit).await;
        }
        let Some(canvas) = paint::canvas(window) else {
            return Ok(self.gives_up(
                window,
                "I do not see enough of the picture to write on. Make the Paint window bigger."
                    .into(),
                clocks(),
            ));
        };
        if let Some(end) = self.take_tool(window, "Text", permit).await? {
            return Ok(end);
        }
        let place = TargetRef::Point {
            x: canvas.x + canvas.w / 10,
            y: canvas.y + canvas.h / 3,
        };
        for action in [
            Action::click(place),
            Action::Type {
                text: dive_core::Redacted::new(text.into()),
                target: None,
            },
        ] {
            match self.step("", Some(Chosen::Do(action)), permit).await? {
                Next::Went(_) => {}
                other => return Ok(other),
            }
        }
        Ok(Next::Went("I wrote it on the picture.".into()))
    }

    /// After a search for something to play: its first video, once the page is
    /// there. The page may stay away, and then the search is all.
    async fn play_first(&self, step: &str, permit: &Permit) -> Result<Option<String>> {
        let Some(Command::Search {
            page: Action::OpenSite { url, .. },
        }) = self.as_search(step)
        else {
            return Ok(None);
        };
        let until = Instant::now() + LOADS_WITHIN;
        while Instant::now() < until {
            let there = match self.screen.barrier(false).await {
                None => self.screen.observe().await?,
                Some(_) => return Ok(None),
            };
            // The page from before may still be in the window.
            if sites::here(&there) == Some("YouTube")
                && sites::shows(&there, &url)
                && !crate::videos::videos(&there).is_empty()
            {
                return Ok(
                    match self.step("play the first video", None, permit).await? {
                        Next::Went(what) | Next::Searched(what) => Some(what),
                        Next::End(o) => Some(o.said().into()),
                        Next::Shown(shown) => Some(shown.how),
                    },
                );
            }
            self.screen.stirs(Duration::from_millis(250)).await;
        }
        Ok(None)
    }

    /// The search a step asks for, by itself or in the page that is open.
    fn as_search(&self, step: &str) -> Option<Command> {
        match direct::parse(step) {
            Some(c @ Command::Search { .. }) => Some(c),
            _ => sites::search_on("YouTube", sites::asked_for(step, false)?)
                .map(|page| Command::Search { page }),
        }
    }

    /// Enters a sum in the Calculator and reads what it shows.
    async fn work_out(&self, clicks: &[String], permit: &Permit) -> Result<Next> {
        for (i, click) in clicks.iter().enumerate() {
            match self.step(click, None, permit).await? {
                Next::Went(_) | Next::Searched(_) => {}
                Next::Shown(shown) => {
                    if i + 1 == clicks.len() {
                        return Ok(Next::Shown(shown));
                    }
                    if !self.user_does(&shown).await? {
                        return Ok(Next::End(Outcome::Cannot(
                            "I stopped waiting for the next button of the sum.".into(),
                        )));
                    }
                }
                Next::End(o) => return Ok(Next::End(o)),
            }
        }
        let shows = self
            .screen
            .observe()
            .await
            .ok()
            .and_then(|w| known::shown_result(&w));
        Ok(Next::Went(shows.map_or_else(
            || "I entered the sum.".into(),
            |n| format!("The calculator shows {n}."),
        )))
    }

    async fn step(&self, step: &str, mut chosen: Option<Chosen>, permit: &Permit) -> Result<Next> {
        let mut timer = StepTimer::start();
        if self.mode == Mode::DoIt && !*self.user.has_taken_over().borrow() {
            self.user.mind(true);
        }
        timer.enter(Phase::Observe);
        // From a window that is out of reach one may still go elsewhere.
        let goes = matches!(
            direct::parse(step),
            Some(Command::Open { .. } | Command::SwitchTo { .. } | Command::Search { .. })
        );
        let mut window = match self.screen.barrier(false).await {
            None => self.screen.observe().await?,
            Some(_) if goes => WindowSnapshot::default(),
            Some(why) => {
                return Ok(self.gives_up(
                    &WindowSnapshot::default(),
                    why,
                    timer.finish(Tier::Direct),
                ));
            }
        };
        if chosen.is_none() && question::is_question(step) {
            // "Which programs start with my PC" is answered by a page.
            match known::settings_page_for_question(&window, step) {
                Some(name) => chosen = Some(Chosen::Do(self.to_page(&window, step, name))),
                None => return self.answer(step, &window, timer).await,
            }
        }
        if chosen.is_none() && waits_for_field(&window, step) {
            // The page may still be loading.
            self.fills(step).await;
            window = self.screen.observe().await?;
        }
        // As the window says it is, without what the picture adds.
        let bare = window.clone();
        let mut look = None;
        let resolved = match chosen {
            Some(Chosen::This(e, tier, seen)) => {
                look = seen;
                match self.find_again(&mut window, &mut look, &e).await? {
                    Some(id) => Resolved::Act {
                        action: action_on(direct::parse(step).as_ref(), id),
                        tier,
                        sure: None,
                    },
                    None => Resolved::Cannot {
                        said: no_longer_there(Some(e.name.trim())),
                        tier,
                    },
                }
            }
            Some(Chosen::Do(action)) => Resolved::Act {
                action,
                tier: Tier::Direct,
                sure: None,
            },
            Some(Chosen::BySight) => {
                self.by_sight(&mut window, &mut look, step, &mut timer)
                    .await?
            }
            None => {
                self.decide(&mut window, &mut look, step, &mut timer)
                    .await?
            }
        };
        let (action, tier, sure) = match resolved {
            Resolved::Act {
                action: Action::SwitchWindow { title },
                tier,
                ..
            } if !self.is_open(&title).await => {
                let said = "I see no control and no open window with that name.".to_string();
                self.record(
                    &window,
                    "none",
                    None,
                    said.clone(),
                    None,
                    timer.finish(tier),
                );
                return Ok(Next::End(Outcome::Cannot(said)));
            }
            Resolved::Act { action, tier, sure } => (action, tier, sure),
            Resolved::Already { said, tier } => {
                self.record(
                    &window,
                    "none",
                    None,
                    said.clone(),
                    None,
                    timer.finish(tier),
                );
                return Ok(Next::Went(said));
            }
            Resolved::Cannot { said, tier } => {
                self.record(
                    &window,
                    "none",
                    None,
                    said.clone(),
                    None,
                    timer.finish(tier),
                );
                return Ok(Next::End(Outcome::Cannot(said)));
            }
            Resolved::Unsure {
                question,
                candidates,
                tier,
                sure,
            } => {
                let candidates: Vec<UiElement> = candidates
                    .iter()
                    .filter_map(|id| window.element(*id))
                    .cloned()
                    .collect();
                let mut options = labels(&candidates);
                let marks = candidates
                    .iter()
                    .zip(&options)
                    .enumerate()
                    .map(|(i, (e, l))| Mark {
                        bounds: e.bounds,
                        label: format!("{}. {l}", i + 1),
                    })
                    .collect();
                (self.tell)(AgentEvent::Show {
                    marks,
                    acting: false,
                });
                self.record(
                    &window,
                    "ask_user",
                    None,
                    "asked which one".into(),
                    sure,
                    timer.finish(tier),
                );
                let by_sight = tier == Tier::Choice && self.can_look();
                if by_sight {
                    options.push(BY_SIGHT.into());
                }
                return Ok(Next::End(Outcome::Ask(
                    Question {
                        text: question,
                        options,
                    },
                    Pending {
                        candidates,
                        by_sight,
                        look,
                        step: step.to_string(),
                        rest: Vec::new(),
                        tier,
                    },
                )));
            }
        };
        let on = target_of(&action).and_then(|id| window.element(id));
        let name = on.map(|e| e.name.trim().to_string());
        let how = instruction(&action, name.as_deref());
        let acting = self.mode == Mode::DoIt && self.screen.may(&by_place(&action, &window));
        let region = on.map(|e| e.bounds).or_else(|| region_of(&action));
        if let Some(bounds) = region {
            (self.tell)(AgentEvent::Show {
                marks: vec![Mark {
                    bounds,
                    label: how.clone(),
                }],
                acting,
            });
        } else if acting && leaves(&action) {
            (self.tell)(AgentEvent::Doing {
                what: format!(
                    "{}\u{2026}",
                    report(&action, None)
                        .trim_end_matches('.')
                        .replacen("Opened", "Opening", 1)
                        .replacen("Switched", "Switching", 1)
                ),
            });
        }
        if !acting {
            self.user.mind(false);
            self.record_as(
                Mode::ShowMe,
                &window,
                action.kind(),
                name,
                "shown".into(),
                sure,
                timer.finish(tier),
            );
            let look = look
                .filter(|_| on.is_some_and(UiElement::is_seen))
                .map(|l| l.picture);
            return Ok(Next::Shown(Shown {
                how,
                on: on.cloned(),
                before: bare,
                look,
            }));
        }
        // From here on the window may have changed since the decision: what
        // is used is always the control as it is now.
        let mut now = Now {
            action: action.clone(),
            window: window.clone(),
            bare,
        };
        let mut confirmed_in: Option<String> = None;
        let mut rested = false;
        loop {
            timer.enter(Phase::Gate);
            if confirmed_in.as_ref() != Some(&now.window.title) {
                let gate = match assess(&now.action, &now.window, step, self.mode) {
                    // What the user named themselves needs no second look.
                    // A video's title may be as long as it likes.
                    Gate::Allow if tier != Tier::Direct => on
                        .filter(|e| {
                            !(crate::videos::is_video(e)
                                && sites::here(&now.window) == Some("YouTube"))
                        })
                        .and_then(unusual)
                        .map_or(Gate::Allow, |reason| Gate::Confirm { reason }),
                    Gate::Confirm { .. } if self.starts_search(&now.action, &now.window).await => {
                        Gate::Allow
                    }
                    // It only starts to play, whatever its title says.
                    Gate::Confirm { .. }
                        if matches!(now.action, Action::Click { .. })
                            && sites::here(&now.window) == Some("YouTube")
                            && target_of(&now.action)
                                .and_then(|id| now.window.element(id))
                                .is_some_and(crate::videos::is_video) =>
                    {
                        Gate::Allow
                    }
                    gate => gate,
                };
                match gate {
                    Gate::Allow => {}
                    Gate::Refuse { reason } => {
                        return Ok(self.gives_up(&now.window, reason, timer.finish(tier)));
                    }
                    Gate::Confirm { reason } => {
                        // The user's own time counts for nothing.
                        timer.stop();
                        self.user.mind(false);
                        let target = target_of(&now.action).and_then(|id| now.window.element(id));
                        let at = target.map(|e| e.bounds);
                        let row = target.and_then(|e| row_shown(&now.window, e));
                        let yes = self
                            .user
                            .confirm(&Confirm {
                                what: in_row(question(&now.action, name.as_deref(), &how), row),
                                window: now.window.title.clone(),
                                reason,
                                at,
                            })
                            .await?;
                        self.user.mind(true);
                        if !yes {
                            self.record(
                                &window,
                                action.kind(),
                                name,
                                "not confirmed, so not done".into(),
                                sure,
                                timer.finish(tier),
                            );
                            return Ok(Next::End(Outcome::Cannot("I did not do it.".into())));
                        }
                        confirmed_in = Some(now.window.title.clone());
                        rested = true;
                        timer.enter(Phase::Observe);
                        let before = About::of(&now);
                        if !self.look_again(&mut now, &mut look, on, &how).await? {
                            return Ok(self.gives_up(
                                &window,
                                no_longer_there(name.as_deref()),
                                timer.finish(tier),
                            ));
                        }
                        // The yes was for what stood there then.
                        if !About::of(&now).is_still(&before) {
                            confirmed_in = None;
                        }
                        continue;
                    }
                }
            }
            timer.enter(Phase::Show);
            if region.is_some() && !std::mem::replace(&mut rested, true) {
                // The bar moves off a place that is only known by its place.
                sleep(if on.is_some() {
                    self.pace.rest()
                } else {
                    self.pace.rest().max(MAKES_WAY)
                })
                .await;
            }
            timer.stop();
            let mut away = self.user.has_taken_over();
            if *away.borrow() {
                // Until they say "continue". A sender that is gone never will.
                if away.wait_for(|a| !*a).await.is_err() {
                    return Err(DiveError::Stopped);
                }
                timer.enter(Phase::Observe);
                let before = About::of(&now);
                if !self.look_again(&mut now, &mut look, on, &how).await? {
                    return Ok(self.gives_up(
                        &window,
                        no_longer_there(name.as_deref()),
                        timer.finish(tier),
                    ));
                }
                if !About::of(&now).is_still(&before) {
                    confirmed_in = None;
                }
                continue;
            }
            timer.enter(Phase::Dispatch);
            if let Some(why) = self.screen.barrier(leaves(&action)).await {
                return Ok(self.gives_up(&window, why, timer.finish(tier)));
            }
            // A place in the picture has nothing to be asked whether it is
            // still what it was, so the picture is compared.
            if let (Some(l), Some(e)) = (&mut look, on.filter(|e| e.is_seen())) {
                let picture = Arc::new(self.screen.picture().await?);
                if !still_there(&l.picture, &picture, e.bounds) {
                    return Ok(self.gives_up(
                        &window,
                        no_longer_there(name.as_deref()),
                        timer.finish(tier),
                    ));
                }
                l.picture = picture;
            }
            match self
                .screen
                .act(&by_place(&now.action, &now.window), &now.window, permit)
                .await
            {
                // Stopped or taken over at the last moment; nothing was sent.
                Err(DiveError::Held) => tokio::task::yield_now().await,
                done => {
                    done?;
                    break;
                }
            }
        }
        let window = now.window;
        let on = target_of(&now.action).and_then(|id| window.element(id));
        timer.enter(Phase::Settle);
        let after = match self.screen.barrier(false).await {
            // It is there, but not to be read.
            Some(_) if leaves(&action) => Some(WindowSnapshot::default()),
            _ => match self
                .change(
                    &now.bare,
                    look.filter(|_| on.is_some_and(UiElement::is_seen))
                        .map(|l| l.picture),
                    REACTS_WITHIN,
                )
                .await
            {
                // It was opened, even if it cannot be read yet.
                Err(e) if leaves(&action) && !matches!(e, DiveError::Stopped) => {
                    Some(WindowSnapshot::default())
                }
                after => after?,
            },
        };
        self.remember_search(&now.action, on, after.as_ref().unwrap_or(&now.bare));
        let mut said = report(&action, name.as_deref());
        // A switch must end up the way it was asked for.
        let stuck = match (direct::parse(step), on) {
            (Some(Command::Set { on: wanted, .. }), Some(e)) => {
                after
                    .as_ref()
                    .and_then(|w| same_control(w, e).and_then(|id| w.element(id)))
                    .or(Some(e))
                    .and_then(direct::is_on)
                    == Some(!wanted)
            }
            _ => false,
        };
        if stuck {
            said = format!("{said} It did not change.");
        } else if after.is_none() {
            said = format!("{said} I saw nothing change.");
            // It may have brought up a Windows security prompt.
            if let Some(why) = self.screen.barrier(false).await {
                said = format!("{said} {why}");
            }
        }
        self.record(
            &window,
            action.kind(),
            name,
            if stuck || after.is_none() {
                "sent, but nothing changed"
            } else {
                "done"
            }
            .into(),
            sure,
            timer.finish(tier),
        );
        if stuck {
            return Ok(Next::End(Outcome::Cannot(said)));
        }
        Ok(
            if matches!(&action, Action::OpenSite { name, .. } if name == "YouTube search")
                && sites::plays(step)
            {
                Next::Searched(said)
            } else {
                Next::Went(said)
            },
        )
    }

    /// Whether this is the Enter that starts the search just typed.
    async fn starts_search(&self, action: &Action, window: &WindowSnapshot) -> bool {
        match self.search_field(action, window) {
            // The user or the page may have moved on to a chat box since.
            Some(field) => self.screen.keyboard_in(&field).await,
            None => false,
        }
    }

    /// The field of the search that this Enter would start.
    fn search_field(&self, action: &Action, window: &WindowSnapshot) -> Option<UiElement> {
        let last = self.searching.lock().unwrap_or_else(|e| e.into_inner());
        let enter = matches!(action, Action::Key { combo } if *combo == dive_core::KeyCombo::plain(dive_core::Key::Enter));
        let l = last.as_ref().filter(|l| {
            enter
                && l.at.elapsed() < SEARCH_WITHIN
                && l.window == window.title
                && !window.elements.iter().any(|e| e.is_password && e.enabled)
                && dive_safety::risky(window)
                    .iter()
                    .all(|r| l.risky.contains(r))
        })?;
        same_control(window, &l.field)
            .and_then(|id| window.element(id))
            .cloned()
    }

    fn remember_search(&self, action: &Action, on: Option<&UiElement>, window: &WindowSnapshot) {
        let searches = |e: &&UiElement| {
            !e.is_password
                && (e.is_address_bar() || direct::mentions(&e.name, &["search", "find", "filter"]))
        };
        let field = on
            .filter(|_| matches!(action, Action::Type { .. }))
            .filter(searches);
        *self.searching.lock().unwrap_or_else(|e| e.into_inner()) = field.map(|e| Searching {
            window: window.title.clone(),
            field: e.clone(),
            risky: dive_safety::risky(window),
            at: Instant::now(),
        });
    }

    /// Nothing was sent, and why.
    fn gives_up(&self, window: &WindowSnapshot, why: String, clocks: StepClocks) -> Next {
        self.record(window, "none", None, why.clone(), None, clocks);
        Next::End(Outcome::Cannot(why))
    }

    /// Reads the window again and finds the control in it. False when it is gone.
    async fn look_again(
        &self,
        now: &mut Now,
        look: &mut Option<Look>,
        on: Option<&UiElement>,
        how: &str,
    ) -> Result<bool> {
        let row = target_of(&now.action)
            .and_then(|id| now.window.element(id))
            .map(|e| row_of(&now.window, e))
            .filter(|row| !row.is_empty());
        if self.screen.barrier(false).await.is_none() {
            now.window = self.screen.observe().await?;
            now.bare = now.window.clone();
        }
        let Some(e) = on else { return Ok(true) };
        let Some(mut id) = self.find_again(&mut now.window, look, e).await? else {
            return Ok(false);
        };
        // Of several with this name, the one whose row says the same.
        if let Some(row) = row {
            let mut same = twins(&now.window, e).filter(|t| row_of(&now.window, t) == row);
            if let (Some(t), None) = (same.next(), same.next()) {
                id = t.id;
            }
        }
        if let Action::Click { target, .. }
        | Action::Type {
            target: Some(target),
            ..
        } = &mut now.action
        {
            *target = TargetRef::Element { id };
        }
        if let Some(e) = now.window.element(id) {
            (self.tell)(AgentEvent::Show {
                marks: vec![Mark {
                    bounds: e.bounds,
                    label: how.into(),
                }],
                acting: true,
            });
        }
        Ok(true)
    }

    /// The same control, text or place in a later look at the window.
    async fn find_again(
        &self,
        window: &mut WindowSnapshot,
        look: &mut Option<Look>,
        e: &UiElement,
    ) -> Result<Option<u32>> {
        if !e.is_seen() {
            return Ok(same_control(window, e));
        }
        let (Some(before), Some(now)) = (look.take(), self.look().await) else {
            return Ok(None);
        };
        let there = still_there(&before.picture, &now.picture, e.bounds);
        // The text around it counts for safety, so it is put in as well.
        add_text(window, &now.texts);
        *look = Some(now);
        if !there {
            return Ok(None);
        }
        Ok(Some(same_control(window, e).unwrap_or_else(|| {
            let id = window.elements.iter().map(|e| e.id + 1).max().unwrap_or(0);
            window.elements.push(UiElement { id, ..e.clone() });
            id
        })))
    }

    async fn look(&self) -> Option<Look> {
        let picture = Arc::new(self.screen.picture().await.ok()?);
        let texts = self.screen.read_text(&picture).await.unwrap_or_default();
        Some(Look { picture, texts })
    }

    fn can_look(&self) -> bool {
        self.screen.has_picture() && self.runtime.is_some_and(ModelRuntime::can_see)
    }

    /// The cheapest way that settles it: the names of the controls, the text
    /// in the picture, the model's choice among the controls, and last the
    /// picture itself.
    async fn decide(
        &self,
        window: &mut WindowSnapshot,
        look: &mut Option<Look>,
        step: &str,
        timer: &mut StepTimer,
    ) -> Result<Resolved> {
        timer.enter(Phase::Shortlist);
        if let Some(r) = resolve::direct(window, step) {
            return Ok(r);
        }
        if let Some(action) = self.on_site(window, step).await? {
            return Ok(Resolved::Act {
                action,
                tier: Tier::Direct,
                sure: None,
            });
        }
        if let Some(action) = self.settings_page(window, step) {
            return Ok(Resolved::Act {
                action,
                tier: Tier::Direct,
                sure: None,
            });
        }
        let poor = named_controls(window) < POOR_BELOW;
        if self.screen.has_picture() && (poor || direct::thing(step).is_some()) {
            timer.enter(Phase::Observe);
            *look = self.look().await;
            timer.enter(Phase::Shortlist);
            if let Some(l) = look {
                let mut with_text = window.clone();
                add_text(&mut with_text, &l.texts);
                let named = resolve::direct(&with_text, step);
                // A model that cannot see still gets the text to choose from.
                if named.is_some() || poor {
                    *window = with_text;
                }
                if let Some(r) = named {
                    return Ok(r);
                }
            }
        }
        if poor && self.can_look() {
            return self.by_sight(window, look, step, timer).await;
        }
        if self.runtime.is_some() {
            (self.tell)(AgentEvent::Thinking);
        }
        match resolve(window, step, self.runtime, timer).await? {
            Resolved::Cannot { .. } if self.can_look() => {
                self.by_sight(window, look, step, timer).await
            }
            r => Ok(r),
        }
    }

    /// A video on the page or a search on the site the browser shows.
    async fn on_site(&self, window: &mut WindowSnapshot, step: &str) -> Result<Option<Action>> {
        let Some(site) = sites::here(window) else {
            return Ok(None);
        };
        if let Some(wanted) = crate::videos::wanted(step).filter(|_| site == "YouTube") {
            let until = Instant::now() + FILLS_WITHIN;
            // Which is the first is only known when the page is there.
            while crate::videos::videos(window).is_empty() && Instant::now() < until {
                self.screen.stirs(Duration::from_millis(250)).await;
                *window = self.screen.observe().await?;
            }
            if let Some(id) = wanted.find(window) {
                return Ok(Some(action_on(None, id)));
            }
        }
        Ok(sites::asked_for(step, false).and_then(|words| sites::search_on(site, words)))
    }

    /// The page of Windows Settings the step is about: opened, or pointed to
    /// when the user does it themselves.
    fn settings_page(&self, window: &WindowSnapshot, step: &str) -> Option<Action> {
        // These name what they want, and it is not here.
        if matches!(
            direct::parse(step),
            Some(
                Command::Click { .. }
                    | Command::Press { .. }
                    | Command::Type { .. }
                    | Command::Scroll { .. }
                    | Command::SwitchTo { .. }
                    | Command::Search { .. }
            )
        ) {
            return None;
        }
        Some(self.to_page(window, step, known::settings_page(window, step)?))
    }

    fn to_page(&self, window: &WindowSnapshot, step: &str, name: &str) -> Action {
        if self.mode == Mode::ShowMe
            && let Some(id) = known::way_to_page(window, step)
        {
            return action_on(None, id);
        }
        Action::OpenApp { name: name.into() }
    }

    /// Tier 2: the model looks at the picture of the window.
    async fn by_sight(
        &self,
        window: &mut WindowSnapshot,
        look: &mut Option<Look>,
        step: &str,
        timer: &mut StepTimer,
    ) -> Result<Resolved> {
        let tier = Tier::Vision;
        let cannot = |said: &str| {
            Ok(Resolved::Cannot {
                said: said.into(),
                tier,
            })
        };
        (self.tell)(AgentEvent::Looking);
        timer.enter(Phase::Observe);
        if look.is_none() {
            *look = self.look().await;
        }
        let (Some(l), Some(rt)) = (&look, self.runtime) else {
            return cannot("I could not take a picture of this window.");
        };
        timer.enter(Phase::Infer);
        let thing = direct::thing(step);
        let place = ByModel(rt)
            .find(&l.picture, &what_to_look_for(step))
            .await?;
        timer.enter(Phase::Shortlist);
        let Some(place) = place else {
            return cannot(
                "I looked at the picture of the window too, and I do not see that there.",
            );
        };
        add_text(window, &l.texts);
        let words = thing.unwrap_or_else(|| "the marked place".into());
        let id = put_in(
            window,
            &l.texts,
            place,
            l.picture.at,
            words.strip_prefix("the ").unwrap_or(&words),
        );
        if window.element(id).is_some_and(|e| gives_orders(&e.name)) {
            return cannot(
                "What I found there is text that tries to give me orders, so I leave it alone.",
            );
        }
        Ok(Resolved::Act {
            action: action_on(direct::parse(step).as_ref(), id),
            tier,
            sure: None,
        })
    }

    /// Answers a question about the window. Nothing is done to it.
    async fn answer(
        &self,
        asked: &str,
        window: &WindowSnapshot,
        mut timer: StepTimer,
    ) -> Result<Next> {
        let Some(rt) = self.runtime else {
            return Ok(self.gives_up(
                window,
                "I need a model to answer questions. Without one I only carry out simple commands."
                    .into(),
                timer.finish(Tier::Direct),
            ));
        };
        (self.tell)(AgentEvent::Reading);
        let look = if self.screen.has_picture() {
            self.look().await
        } else {
            None
        };
        let mut request = question::request(window, look.as_ref().map_or(&[], |l| &l.texts), asked);
        let mut tier = Tier::Choice;
        if let Some(l) = look.filter(|_| rt.can_see()) {
            let small = shrink(&l.picture, ANSWER_PIXELS);
            request.image = Some(ImageData::png(
                dive_runtime::image::encode_rgb(&small.rgb, small.width, small.height)?,
                small.width,
                small.height,
            ));
            tier = Tier::Vision;
        }
        timer.enter(Phase::Infer);
        let (to, mut from) = tokio::sync::mpsc::unbounded_channel::<String>();
        let mut text = String::new();
        let (done, ()) = tokio::join!(rt.generate(request, to), async {
            while let Some(more) = from.recv().await {
                text.push_str(&more);
                (self.tell)(AgentEvent::Saying {
                    text: text.trim().into(),
                });
            }
        });
        done?;
        let text = text.trim().to_string();
        if text.is_empty() {
            return Ok(self.gives_up(
                window,
                "The model gave no answer. Try to ask it in another way.".into(),
                timer.finish(tier),
            ));
        }
        // What was asked and answered may be private, so neither is kept.
        self.record(
            window,
            "answer",
            None,
            "answered".into(),
            None,
            timer.finish(tier),
        );
        Ok(Next::End(Outcome::Answered(text)))
    }

    async fn is_open(&self, title: &str) -> bool {
        let wanted = title.to_lowercase();
        self.screen
            .open_windows()
            .await
            .iter()
            .any(|w| w.to_lowercase().contains(&wanted))
    }

    /// Waits until the window differs from `before` and has come to rest.
    /// `picture`: compared too, when what was clicked is only known from it.
    async fn change(
        &self,
        before: &WindowSnapshot,
        picture: Option<Arc<Picture>>,
        within: Duration,
    ) -> Result<Option<WindowSnapshot>> {
        let until = Instant::now() + within;
        loop {
            let now = match self.screen.observe().await {
                // "Close" does just that.
                Err(DiveError::WindowGone) => return Ok(Some(WindowSnapshot::default())),
                now => now?,
            };
            if let Some(before) = &picture {
                let mut last = self.screen.picture().await?;
                if share_changed(before, &last) > 0.0 {
                    for _ in 0..8 {
                        self.screen.stirs(Duration::from_millis(50)).await;
                        let next = self.screen.picture().await?;
                        if share_changed(&last, &next) == 0.0 {
                            break;
                        }
                        last = next;
                    }
                    return Ok(Some(self.screen.observe().await?));
                }
            }
            if !looks_the_same(&now, before) {
                let mut last = now;
                for _ in 0..8 {
                    self.screen.stirs(Duration::from_millis(50)).await;
                    let next = match self.screen.observe().await {
                        Err(DiveError::WindowGone) => return Ok(Some(WindowSnapshot::default())),
                        next => next?,
                    };
                    if looks_the_same(&next, &last) {
                        break;
                    }
                    last = next;
                }
                return Ok(Some(last));
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(None);
            }
            self.screen.stirs(left).await;
        }
    }

    fn record(
        &self,
        window: &WindowSnapshot,
        action: &str,
        target: Option<String>,
        result: String,
        sure: Option<f32>,
        clocks: StepClocks,
    ) {
        self.record_as(self.mode, window, action, target, result, sure, clocks);
    }

    #[allow(clippy::too_many_arguments)]
    fn record_as(
        &self,
        mode: Mode,
        window: &WindowSnapshot,
        action: &str,
        target: Option<String>,
        result: String,
        sure: Option<f32>,
        clocks: StepClocks,
    ) {
        (self.tell)(AgentEvent::Step {
            record: StepRecord {
                mode,
                action: action.into(),
                target,
                window: place_name(window),
                result,
                sure,
                clocks,
            },
        });
    }
}

/// An action together with the look at the window its control number is from.
struct Now {
    action: Action,
    window: WindowSnapshot,
    /// The same without what the picture added.
    bare: WindowSnapshot,
}

/// What is only known from the picture is clicked as a place on the screen.
fn by_place(action: &Action, window: &WindowSnapshot) -> Action {
    let mut action = action.clone();
    if let Action::Click { target, .. }
    | Action::Type {
        target: Some(target),
        ..
    } = &mut action
        && let TargetRef::Element { id } = target
        && let Some(e) = window.element(*id).filter(|e| e.is_seen())
    {
        let (x, y) = e.bounds.center();
        *target = TargetRef::Point { x, y };
    }
    action
}

/// How the thing is described to the model that looks at the picture.
pub fn what_to_look_for(step: &str) -> String {
    direct::thing(step).unwrap_or_else(|| format!("what to click for \"{step}\""))
}

/// How many controls say what is in the window. Every window has its own
/// buttons, so those do not count.
fn named_controls(window: &WindowSnapshot) -> usize {
    window
        .elements
        .iter()
        .filter(|e| {
            e.role.is_actionable() && !e.name.trim().is_empty() && !is_window_button(&e.name)
        })
        .count()
}

/// Whether text is to go into a field of a page in a browser that is not
/// there yet.
fn waits_for_field(window: &WindowSnapshot, step: &str) -> bool {
    matches!(
        direct::parse(step),
        Some(Command::Type { into: Some(_), .. })
    ) && window.elements.iter().any(UiElement::is_address_bar)
        && resolve::direct(window, step).is_none()
}

fn target_of(action: &Action) -> Option<u32> {
    match action {
        Action::Click {
            target: TargetRef::Element { id },
            ..
        }
        | Action::Type {
            target: Some(TargetRef::Element { id }),
            ..
        } => Some(*id),
        _ => None,
    }
}

/// The part of the screen an action is about when no control is.
fn region_of(action: &Action) -> Option<Rect> {
    let points = match action {
        Action::Click {
            target: TargetRef::Point { x, y },
            ..
        } => vec![(*x - 12, *y - 12), (*x + 12, *y + 12)],
        Action::Draw { strokes } => strokes.concat(),
        _ => return None,
    };
    let (left, top) = (
        points.iter().map(|p| p.0).min()?,
        points.iter().map(|p| p.1).min()?,
    );
    Some(Rect::new(
        left,
        top,
        points.iter().map(|p| p.0).max()? - left,
        points.iter().map(|p| p.1).max()? - top,
    ))
}

/// The window for the history. A browser's title says what the user reads and
/// looks for, so of that only the program is kept.
fn place_name(window: &WindowSnapshot) -> String {
    let title = window.title.as_str();
    let kept = if window.elements.iter().any(UiElement::is_address_bar) {
        title.rsplit(" - ").next().unwrap_or(title)
    } else {
        title
    };
    kept.trim().into()
}

fn no_longer_there(name: Option<&str>) -> String {
    format!(
        "\u{201c}{}\u{201d} is no longer there.",
        name.unwrap_or("That")
    )
}

fn looks_the_same(a: &WindowSnapshot, b: &WindowSnapshot) -> bool {
    let part = |e: &UiElement| (e.role, e.enabled);
    a.title == b.title
        && a.elements.len() == b.elements.len()
        && a.elements
            .iter()
            .zip(&b.elements)
            .all(|(x, y)| part(x) == part(y) && x.name == y.name && x.value == y.value)
}

/// The same control in a later look at the window: same kind and name, and
/// the nearest of them.
fn same_control(window: &WindowSnapshot, e: &UiElement) -> Option<u32> {
    let (x, y) = e.bounds.center();
    let far = |o: &UiElement| {
        let (a, b) = o.bounds.center();
        i64::from(a - x).pow(2) + i64::from(b - y).pow(2)
    };
    window
        .elements
        .iter()
        .filter(|o| o.role == e.role && o.name == e.name && o.enabled)
        .min_by_key(|o| far(o))
        .map(|o| o.id)
}

/// The controls with this kind and name.
fn twins<'a>(window: &'a WindowSnapshot, e: &'a UiElement) -> impl Iterator<Item = &'a UiElement> {
    window
        .elements
        .iter()
        .filter(move |o| o.role == e.role && o.name == e.name && o.enabled)
}

/// What stands beside a control: the names at its height, without its own.
fn row_of(window: &WindowSnapshot, e: &UiElement) -> Vec<String> {
    let (_, y) = e.bounds.center();
    let mut row: Vec<&UiElement> = window
        .elements
        .iter()
        .filter(|o| {
            // A list or page around it is not beside it.
            o.name != e.name
                && !o.name.trim().is_empty()
                && o.bounds.h <= e.bounds.h.max(1) * 4
                && (o.bounds.y..o.bounds.y + o.bounds.h.max(1)).contains(&y)
        })
        .collect();
    row.sort_by_key(|o| o.bounds.x);
    row.iter()
        .map(|o| without_clock(&o.name))
        .filter(|name| !name.is_empty())
        .collect()
}

/// What an action is about, to tell whether a yes still fits.
#[derive(Debug, PartialEq)]
struct About {
    /// What stands beside the control. Empty when there is none.
    row: Vec<String>,
    /// How many have its name, and how many of those have this row.
    twins: usize,
    alike: usize,
    /// What it can be about without standing beside it: the text nearby, such
    /// as the name of the photo, and what is selected anywhere.
    around: Vec<String>,
}

impl About {
    fn of(now: &Now) -> About {
        let window = &now.window;
        let on = target_of(&now.action).and_then(|id| window.element(id));
        let row = on.map(|e| row_of(window, e)).unwrap_or_default();
        let rows: Vec<_> = on
            .map(|e| twins(window, e).map(|t| row_of(window, t)).collect())
            .unwrap_or_default();
        About {
            twins: rows.len(),
            alike: rows.iter().filter(|r| **r == row).count(),
            around: around(window, on),
            row,
        }
    }

    /// Of several with one name only the row of this one counts: others may
    /// change by themselves. A row that is empty or not the only one of its
    /// kind says nothing, and then everything around must be the same.
    fn is_still(&self, before: &About) -> bool {
        let told_apart = |a: &About| a.twins > 1 && a.alike == 1 && !a.row.is_empty();
        if told_apart(self) && told_apart(before) {
            self.row == before.row
        } else {
            self == before
        }
    }
}

/// The texts nearest to the control, or all without one, and what is selected.
fn around(window: &WindowSnapshot, on: Option<&UiElement>) -> Vec<String> {
    const NEAREST: usize = 16;
    let says = |e: &UiElement| {
        let value = e
            .value
            .as_deref()
            .filter(|_| e.role == Role::Edit)
            .unwrap_or_default();
        without_clock(&format!("{} {value}", e.name))
    };
    let mut texts: Vec<(i64, String)> = window
        .elements
        .iter()
        .filter(|e| {
            matches!(
                e.role,
                Role::Text | Role::Link | Role::Image | Role::Document | Role::Edit
            )
        })
        .map(|e| (on.map_or(0, |on| gap(&on.bounds, &e.bounds)), says(e)))
        .filter(|(_, t)| !t.is_empty())
        .collect();
    if on.is_some() {
        texts.sort_by_key(|(far, _)| *far);
        texts.truncate(NEAREST);
    }
    let selected = window
        .elements
        .iter()
        .filter(|e| e.value.as_deref() == Some("selected"))
        .map(|e| format!("selected {}", without_clock(&e.name)));
    texts.into_iter().map(|(_, t)| t).chain(selected).collect()
}

/// How far two places are apart, squared. Nothing when they touch.
fn gap(a: &Rect, b: &Rect) -> i64 {
    let x = (b.x - (a.x + a.w)).max(a.x - (b.x + b.w)).max(0);
    let y = (b.y - (a.y + a.h)).max(a.y - (b.y + b.h)).max(0);
    i64::from(x).pow(2) + i64::from(y).pow(2)
}

/// The words without the parts that change by themselves: a clock, "2 minutes
/// ago", "41 %", "3.2 MB/s", "12 of 300 MB". Other numbers stay, because they
/// may be the name of a photo, and so does a size that stands alone.
fn without_clock(text: &str) -> String {
    const TIMES: &[&str] = &[
        "s", "sec", "second", "m", "min", "minute", "h", "hr", "hour",
    ];
    const SIZES: &[&str] = &[
        "b", "byte", "bytes", "kb", "mb", "gb", "tb", "kib", "mib", "gib", "tib", "bit", "kbit",
        "mbit", "gbit",
    ];
    const SPEEDS: &[&str] = &["bps", "kbps", "mbps", "gbps", "fps"];
    let words: Vec<String> = text
        .split_whitespace()
        .map(|w| {
            w.trim_matches(|c: char| !c.is_alphanumeric() && c != '%' && c != '/')
                .to_lowercase()
        })
        .collect();
    let word = |i: usize| words.get(i).map_or("", String::as_str);
    let is_number = |w: &str| {
        w.starts_with(|c: char| c.is_ascii_digit())
            && w.chars()
                .all(|c| c.is_ascii_digit() || c == '.' || c == ',')
    };
    let is_time =
        |w: &str| TIMES.contains(&w) || w.strip_suffix('s').is_some_and(|w| TIMES.contains(&w));
    let is_speed = |w: &str| {
        SPEEDS.contains(&w)
            || w.strip_suffix("/s")
                .or_else(|| w.strip_suffix("/sec"))
                .is_some_and(|w| SIZES.contains(&w))
    };
    // The unit of the number that begins at a word, in it or after it, and
    // where the next word begins.
    let amount = |i: usize| -> Option<(&str, usize)> {
        let w = word(i);
        let unit = w.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == ',');
        let number = &w[..w.len() - unit.len()];
        if !is_number(number) {
            None
        } else if unit.is_empty() {
            Some((word(i + 1), i + 2))
        } else {
            Some((unit, i + 1))
        }
    };
    // Where the changing part that begins at a word ends.
    let changes = |i: usize| -> Option<usize> {
        let w = word(i);
        // A clock that stands alone, or "0:41 / 3:20" of a player. Beside other
        // words it may tell two appointments apart.
        let is_clock = |w: &str| w.contains(':') && w.split(':').all(is_number);
        if is_clock(w) {
            let played = word(i + 1) == "/" || (i > 0 && word(i - 1) == "/");
            return (words.len() == 1 || played).then_some(i + 1);
        }
        if w.split_once('/')
            .is_some_and(|(at, all)| is_clock(at) && is_clock(all))
        {
            return Some(i + 1);
        }
        // "12/300 MB", but not "3/12", which may be a page.
        if let Some((done, all)) = w.split_once('/')
            && is_number(done)
        {
            let size = all.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == ',');
            let is_all = size.len() < all.len();
            return (is_all && SIZES.contains(&if size.is_empty() { word(i + 1) } else { size }))
                .then_some(i + 1);
        }
        let (unit, next) = amount(i)?;
        if unit == "%" || is_speed(unit) {
            return Some(next);
        }
        let of = |i: usize| matches!(word(i), "of" | "/");
        let is_size = |i: usize| amount(i).is_some_and(|(unit, _)| SIZES.contains(&unit));
        if SIZES.contains(&unit) && of(next) && is_size(next + 1) {
            return Some(next);
        }
        // "12 of 300 MB".
        if is_number(w) && of(i + 1) && is_size(i + 2) {
            return Some(i + 1);
        }
        // "1 min 20 s left".
        let (mut unit, mut end) = (unit, next);
        while is_time(unit) {
            if matches!(word(end), "ago" | "left" | "remaining") {
                return Some(end + 1);
            }
            (unit, end) = amount(end)?;
        }
        None
    };
    let mut kept: Vec<&str> = Vec::new();
    let mut i = 0;
    for (at, word) in text.split_whitespace().enumerate() {
        if at < i {
            continue;
        }
        match changes(at) {
            Some(end) => i = end,
            None => kept.push(word),
        }
    }
    kept.join(" ")
}

/// The words that tell it from others with the same name, for the card.
fn row_shown(window: &WindowSnapshot, e: &UiElement) -> Option<String> {
    if twins(window, e).count() < 2 {
        return None;
    }
    let mut row = row_of(window, e);
    row.dedup();
    let row = row.join(", ");
    let short: String = row.chars().take(60).collect();
    (!row.is_empty()).then(|| {
        if short.len() < row.len() {
            format!("{}\u{2026}", short.trim_end())
        } else {
            short
        }
    })
}

fn in_row(what: String, row: Option<String>) -> String {
    match row {
        Some(row) => format!(
            "{} beside \u{201c}{row}\u{201d}.",
            what.trim_end_matches('.')
        ),
        None => what,
    }
}

/// Names for the options; those that share a name are told apart by place.
fn labels(candidates: &[UiElement]) -> Vec<String> {
    let all: Vec<&str> = candidates.iter().map(|e| e.name.trim()).collect();
    all.iter()
        .enumerate()
        .map(|(i, name)| {
            let same = all.iter().filter(|n| *n == name).count();
            if same > 1 {
                format!(
                    "{name} ({} of {same})",
                    all[..=i].iter().filter(|n| *n == name).count()
                )
            } else {
                name.to_string()
            }
        })
        .collect()
}

fn way(d: Direction) -> &'static str {
    match d {
        Direction::Up => "up",
        Direction::Down => "down",
        Direction::Left => "left",
        Direction::Right => "right",
    }
}

/// Whether the action only opens or goes to another window.
fn leaves(action: &Action) -> bool {
    matches!(
        action,
        Action::OpenApp { .. } | Action::OpenSite { .. } | Action::SwitchWindow { .. }
    )
}

/// What the Confirm card asks about. Typed text is never shown there.
fn question(action: &Action, name: Option<&str>, how: &str) -> String {
    match action {
        Action::Type {
            target: Some(_), ..
        } => format!(
            "Type your text into \u{201c}{}\u{201d}.",
            name.unwrap_or("this")
        ),
        _ => how.into(),
    }
}

/// What the user would do themselves.
fn instruction(action: &Action, name: Option<&str>) -> String {
    let n = name.unwrap_or("this");
    match action {
        Action::Click {
            button: dive_core::MouseButton::Right,
            ..
        } => format!("Right-click \u{201c}{n}\u{201d}."),
        Action::Click { count: 2, .. } => format!("Double-click \u{201c}{n}\u{201d}."),
        Action::Click { .. } => format!("Click \u{201c}{n}\u{201d}."),
        Action::Type {
            target: Some(_), ..
        } => format!("Click \u{201c}{n}\u{201d} and type your text."),
        Action::Type { .. } => "Type your text.".into(),
        Action::Key { combo } => format!("Press {combo}."),
        Action::Scroll { direction, .. } => {
            format!("Scroll {} with the mouse wheel.", way(*direction))
        }
        Action::Draw { .. } => "Draw here.".into(),
        Action::OpenApp { name } => {
            format!("Press the Windows key, type \u{201c}{name}\u{201d} and press Enter.")
        }
        Action::OpenSite { name, .. } => match name.strip_suffix(" search") {
            Some(site) => format!("Open {site} in your browser and search there."),
            None => format!("Open {name} in your browser."),
        },
        Action::SwitchWindow { title } => {
            format!("Hold Alt and press Tab until \u{201c}{title}\u{201d} is chosen.")
        }
        _ => String::new(),
    }
}

/// What the assistant did.
fn report(action: &Action, name: Option<&str>) -> String {
    let n = name.unwrap_or("it");
    match action {
        Action::Click {
            button: dive_core::MouseButton::Right,
            ..
        } => format!("Right-clicked \u{201c}{n}\u{201d}."),
        Action::Click { count: 2, .. } => format!("Double-clicked \u{201c}{n}\u{201d}."),
        Action::Click { .. } => format!("Clicked \u{201c}{n}\u{201d}."),
        Action::Type {
            target: Some(_), ..
        } => format!("Typed into \u{201c}{n}\u{201d}."),
        Action::Type { .. } => "Typed it.".into(),
        Action::Key { combo } => format!("Pressed {combo}."),
        Action::Scroll { direction, .. } => format!("Scrolled {}.", way(*direction)),
        Action::Draw { .. } => "Drew it.".into(),
        Action::OpenApp { name } => format!("Opened {name}."),
        Action::OpenSite { name, .. } => format!("Opened {name} in your browser."),
        Action::SwitchWindow { title } => format!("Switched to {title}."),
        _ => String::new(),
    }
}
