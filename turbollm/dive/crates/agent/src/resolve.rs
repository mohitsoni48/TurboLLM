//! From one step's words to one action, by the cheapest tier that can.

use crate::decider::{MAX_OPTIONS, MAX_SKIM, PromptStyle, answer, build_request_with, skim};
use crate::direct::{self, Command, Match, find};
use crate::known;
use dive_core::{
    Action, DiveError, Phase, Redacted, Result, StepTimer, TargetRef, Tier, UiElement,
    WindowSnapshot,
};
use dive_perception::shortlist::{ranked, worth_asking};
use dive_runtime::{ChoiceOption, ChoiceRequest, ModelRuntime};

/// The first answer's lead plus the model's own "yes, that would do it" must
/// reach this, or the user is asked. Set on the practice half of the decision
/// set only; `docs/asking.md` has the figures.
pub const SURE: f32 = 0.8;
/// The most controls of one window the model is asked about.
pub const MAX_CONTROLS: usize = 5 * MAX_SKIM;
/// How many of each group go on to the final choice.
const KEPT: usize = 2;
/// How many controls a question offers.
const OFFERED: usize = 3;
/// The least share of the score that makes a control worth offering.
const WORTH_OFFERING: f32 = 0.02;

const NONE_FITS: &str = "None of the controls I see here seems to do that.";

#[derive(Debug, Clone, PartialEq)]
pub enum Resolved {
    /// `sure` is set when a model chose.
    Act {
        action: Action,
        tier: Tier,
        sure: Option<f32>,
    },
    /// Not clear which one is meant. Best guess first.
    Unsure {
        question: String,
        candidates: Vec<u32>,
        tier: Tier,
        sure: Option<f32>,
    },
    /// Nothing to do: it is already so.
    Already { said: String, tier: Tier },
    /// It cannot be done, and why.
    Cannot { said: String, tier: Tier },
}

fn target(id: u32) -> TargetRef {
    TargetRef::Element { id }
}

fn click(id: u32) -> Action {
    Action::click(target(id))
}

/// Tier 0. `None`: not a simple command, or nothing here has that name.
pub fn direct(window: &WindowSnapshot, request: &str) -> Option<Resolved> {
    direct_step(window, request, direct::parse(request).as_ref())
}

/// Tiers 0 and 1. `runtime` is `None` when no model is installed: then only direct commands work.
pub async fn resolve(
    window: &WindowSnapshot,
    request: &str,
    runtime: Option<&dyn ModelRuntime>,
    timer: &mut StepTimer,
) -> Result<Resolved> {
    timer.enter(Phase::Shortlist);
    if let Some(r) = direct(window, request) {
        return Ok(r);
    }
    match runtime {
        Some(rt) => by_model(window, request, direct::parse(request).as_ref(), rt, timer).await,
        None => Ok(Resolved::Cannot {
            said: "Without a model I only understand simple commands that use a control\u{2019}s own name, such as \u{201c}click Save\u{201d}. Nothing here has a name like that.".into(),
            tier: Tier::Direct,
        }),
    }
}

fn direct_step(
    window: &WindowSnapshot,
    request: &str,
    command: Option<&Command>,
) -> Option<Resolved> {
    let act = |action| {
        Some(Resolved::Act {
            action,
            tier: Tier::Direct,
            sure: None,
        })
    };
    let on = |m: Match, make: &dyn Fn(u32) -> Action| match m {
        Match::Clear(id) => match window.element(id) {
            Some(e) if !e.enabled => Some(Resolved::Cannot {
                said: format!("\u{201c}{}\u{201d} is greyed out right now.", e.name.trim()),
                tier: Tier::Direct,
            }),
            _ => act(make(id)),
        },
        Match::Several(ids) => Some(Resolved::Unsure {
            question: format!(
                "There are {} controls called \u{201c}{}\u{201d}. Which one?",
                ids.len(),
                window.element(ids[0]).map_or("", |e| e.name.trim())
            ),
            candidates: ids,
            tier: Tier::Direct,
            sure: None,
        }),
        Match::None => None,
    };
    let any = |_: &UiElement| true;
    let Some(command) = command else {
        // Just a name, such as "Reply all". Only the exact name counts here.
        let exact = direct::find(window, request, any);
        let id = if let Match::Clear(id) = exact {
            id
        } else {
            return None;
        };
        let same = |s: &str| dive_perception::shortlist::words(s).concat();
        return (same(&window.element(id)?.name) == same(request))
            .then(|| on(exact, &click))
            .flatten();
    };
    match command {
        Command::Click {
            name,
            button,
            count,
        } => {
            let m = match (find(window, name, any), direct::without_kind(name)) {
                (Match::None, Some(short)) => find(window, short, any),
                (m, _) => m,
            };
            on(m, &|id| Action::Click {
                target: target(id),
                button: *button,
                count: *count,
            })
        }
        Command::Press { name, key } => match key {
            Some(k) if direct::is_named_key(k) => act(Action::Key { combo: *k }),
            _ => on(find(window, name, any), &click)
                .or_else(|| key.and_then(|combo| act(Action::Key { combo }))),
        },
        Command::Set { name, on: wanted } => {
            let m = find(window, name, direct::can_be_set);
            if let Match::Clear(id) = m
                && let Some(r) = already(window.element(id)?, *wanted, Tier::Direct)
            {
                return Some(r);
            }
            on(m, &click)
        }
        Command::Type { text, into: None } => act(Action::Type {
            text: Redacted::new(text.clone()),
            target: None,
        }),
        Command::Type {
            text,
            into: Some(field),
        } => {
            let address = window
                .elements
                .iter()
                .find(|e| e.is_address_bar())
                .filter(|_| known::means_address_bar(field));
            let field = address.map_or_else(
                || find(window, field, direct::takes_text),
                |e| Match::Clear(e.id),
            );
            on(field, &|id| Action::Type {
                text: Redacted::new(text.clone()),
                target: Some(target(id)),
            })
        }
        Command::Scroll { direction, amount } => act(Action::Scroll {
            direction: *direction,
            amount: *amount,
        }),
        // "open settings for the printer" is for the model; "open Notepad" is a program.
        // A well-known one is meant even where a menu has the same name.
        Command::Open { name } if looks_like_a_program(name) => {
            act(Action::OpenApp { name: name.clone() })
        }
        Command::Open { name } => {
            on(find(window, name, any), &click).or_else(|| act(crate::sites::site(name)?))
        }
        Command::Search { page } => act(page.clone()),
        Command::SwitchTo { name } => on(find(window, name, any), &click).or_else(|| {
            act(Action::SwitchWindow {
                title: name.clone(),
            })
        }),
    }
}

/// Well-known programs, by the names people use.
pub const PROGRAMS: &[(&str, &str)] = &[
    ("notepad", "notepad.exe"),
    ("calculator", "calc.exe"),
    ("paint", "mspaint.exe"),
    ("file explorer", "explorer.exe"),
    ("explorer", "explorer.exe"),
    ("windows settings", "ms-settings:"),
    ("edge", "msedge.exe"),
    ("microsoft edge", "msedge.exe"),
    ("chrome", "chrome.exe"),
    ("google chrome", "chrome.exe"),
    ("firefox", "firefox.exe"),
    ("word", "winword.exe"),
    ("excel", "excel.exe"),
    ("powerpoint", "powerpnt.exe"),
    ("outlook", "outlook.exe"),
    ("task manager", "taskmgr.exe"),
    ("snipping tool", "snippingtool.exe"),
];

/// The same, with the pages of Windows Settings.
pub fn programs() -> Vec<(&'static str, &'static str)> {
    PROGRAMS
        .iter()
        .copied()
        .chain(known::settings_pages())
        .collect()
}

fn looks_like_a_program(name: &str) -> bool {
    programs().iter().any(|(n, _)| n.eq_ignore_ascii_case(name))
}

/// A program or website that can be opened by this name.
pub(crate) fn is_known(name: &str) -> bool {
    looks_like_a_program(name) || crate::sites::site(name).is_some()
}

/// Set when a switch is already the way the user wants it.
fn already(e: &UiElement, wanted: bool, tier: Tier) -> Option<Resolved> {
    (direct::is_on(e)? == wanted).then(|| Resolved::Already {
        said: format!(
            "\u{201c}{}\u{201d} is already {}.",
            e.name.trim(),
            if wanted { "on" } else { "off" }
        ),
        tier,
    })
}

async fn by_model(
    window: &WindowSnapshot,
    request: &str,
    command: Option<&Command>,
    rt: &dyn ModelRuntime,
    timer: &mut StepTimer,
) -> Result<Resolved> {
    let tier = Tier::Choice;
    let style = PromptStyle::default();
    // Typing needs a field: the model only chooses which one.
    let typing = matches!(command, Some(Command::Type { .. }));
    let mut seen = window.clone();
    seen.elements
        .retain(|e| (!typing || direct::takes_text(e)) && !dive_safety::gives_orders(&e.name));
    // Words for a page's search field do not belong into the address bar.
    let browser = window.elements.iter().any(UiElement::is_address_bar);
    // Nor does it do anything that is said about the page.
    if !known::means_address_bar(request) {
        seen.elements.retain(|e| !e.is_address_bar());
    }
    // "Minimize" is no answer to a request about what is in the window.
    if !known::about_the_window(request) {
        seen.elements.retain(|e| !known::is_window_button(&e.name));
    }
    if dive_safety::gives_orders(&seen.title) {
        seen.title.clear();
    }
    let mut window_part = worth_asking(&seen, request, MAX_CONTROLS);
    if window_part.elements.is_empty() {
        let said = match () {
            () if typing && browser => {
                "I see no field in this page to type into. It may still be loading; try again when it is there."
            }
            () if typing => "I see no field here to type into.",
            () if window.title == known::NO_WINDOW => {
                "No window is open. Open a program first, for example with \u{201c}open calculator\u{201d}."
            }
            () => "I see no controls in this window that I could use.",
        };
        return Ok(Resolved::Cannot {
            said: said.into(),
            tier,
        });
    }
    if window_part.elements.len() > MAX_OPTIONS {
        let mut kept: Vec<u32> = Vec::new();
        for group in window_part.elements.chunks(MAX_SKIM) {
            timer.enter(Phase::Infer);
            let group = WindowSnapshot {
                title: seen.title.clone(),
                elements: group.to_vec(),
            };
            kept.extend(skim(&style, rt, &group, request, KEPT).await?);
        }
        timer.enter(Phase::Shortlist);
        // The best by name alone get a place too.
        for e in ranked(&window_part, request) {
            if kept.len() >= MAX_OPTIONS {
                break;
            }
            if !kept.contains(&e.id)
                && kept.len() < KEPT * window_part.elements.len().div_ceil(MAX_SKIM) + KEPT
            {
                kept.push(e.id);
            }
        }
        window_part.elements.retain(|e| kept.contains(&e.id));
    }
    timer.enter(Phase::Infer);
    let req = build_request_with(&style, &window_part, request)?;
    let d = match answer(&style, rt, &window_part, request, &req).await {
        Ok(d) => d,
        // It named none of the controls, which is an answer too.
        Err(DiveError::BadReply(_)) => {
            return Ok(Resolved::Cannot {
                said: NONE_FITS.into(),
                tier,
            });
        }
        Err(e) => return Err(e),
    };
    let yes = match d.yes {
        Some(y) => y,
        None if d.margin >= SURE => 1.0,
        None => would_do(rt, &style, &window_part, request, &req, d.element_id).await?,
    };
    timer.enter(Phase::Shortlist);
    let (sure, ranked) = (d.margin + yes, d.ranked);
    let id = ranked[0].0;
    if sure < SURE {
        // Those the model gave next to nothing are no help to choose from.
        let candidates: Vec<u32> = ranked
            .iter()
            .take(OFFERED)
            .enumerate()
            .filter(|(i, r)| *i == 0 || r.1 >= WORTH_OFFERING)
            .map(|(_, r)| r.0)
            .collect();
        let question = if candidates.len() == 1 {
            "I am not sure. Do you mean this one?"
        } else {
            "I am not sure which one you mean. Is it one of these?"
        };
        return Ok(Resolved::Unsure {
            question: question.into(),
            candidates,
            tier,
            sure: Some(sure),
        });
    }
    if let (Some(Command::Set { on, .. }), Some(e)) = (command, window.element(id))
        && let Some(r) = already(e, *on, tier)
    {
        return Ok(r);
    }
    Ok(Resolved::Act {
        action: action_on(command, id),
        tier,
        sure: Some(sure),
    })
}

/// What the command does to this control. Without a command form, a click.
pub(crate) fn action_on(command: Option<&Command>, id: u32) -> Action {
    match command {
        Some(Command::Type { text, .. }) => Action::Type {
            text: Redacted::new(text.clone()),
            target: Some(target(id)),
        },
        Some(Command::Click { button, count, .. }) => Action::Click {
            target: target(id),
            button: *button,
            count: *count,
        },
        _ => click(id),
    }
}

/// How strongly the model says that clicking this control does what was asked.
async fn would_do(
    rt: &dyn ModelRuntime,
    style: &PromptStyle,
    group: &WindowSnapshot,
    request: &str,
    req: &ChoiceRequest,
    id: u32,
) -> Result<f32> {
    let (Some(question), Some(e)) = (&style.second_look, group.element(id)) else {
        return Ok(1.0);
    };
    let ask = ChoiceRequest {
        context: req.context.clone(),
        question: crate::decider::yes_or_no(question, e, request),
        options: vec![
            ChoiceOption {
                id: 1,
                label: "yes".into(),
            },
            ChoiceOption {
                id: 0,
                label: "no".into(),
            },
        ],
    };
    match rt.choose(ask).await {
        Ok(r) => Ok(r
            .probs
            .iter()
            .find(|(o, _)| *o == 1)
            .map_or(0.0, |(_, p)| *p)),
        Err(DiveError::BadReply(_)) => Ok(0.0),
        Err(e) => Err(e),
    }
}
