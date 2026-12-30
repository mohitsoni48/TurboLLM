//! Reads every visible control of a window in one request.
//!
//! Asking UI Automation about controls one property at a time costs a trip
//! into the other program for each. Here all properties of all controls are
//! named up front and come back together.

use crate::control::{RawControl, element};
use dive_core::{DiveError, Rect, Result, UiElement, WindowSnapshot};
use std::sync::Arc;
use std::time::Duration;
use uiautomation::UIAutomation;
use uiautomation::controls::ControlType;
use uiautomation::core::{UICacheRequest, UICondition, UIElement};
use uiautomation::events::*;
use uiautomation::patterns::UIValuePattern;
use uiautomation::types::{ElementMode, Handle, TreeScope, UIProperty};
use uiautomation::variants::Variant;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::IsWindow;

const PROPERTIES: &[UIProperty] = &[
    UIProperty::Name,
    UIProperty::ControlType,
    UIProperty::BoundingRectangle,
    UIProperty::IsEnabled,
    UIProperty::IsPassword,
    UIProperty::IsInvokePatternAvailable,
    UIProperty::IsExpandCollapsePatternAvailable,
    UIProperty::IsTogglePatternAvailable,
    UIProperty::IsSelectionItemPatternAvailable,
    UIProperty::IsValuePatternAvailable,
    UIProperty::ToggleToggleState,
    UIProperty::SelectionItemIsSelected,
    UIProperty::ValueValue,
];

fn failed(what: &str) -> impl Fn(uiautomation::Error) -> DiveError + '_ {
    move |e| DiveError::other(format!("{what}: {e}"))
}

/// More controls than this are not looked at.
const MAX_CONTROLS: usize = 3000;

const READ_TRIES: u32 = 6;
const READ_AGAIN: Duration = Duration::from_millis(200);

/// A program that is just starting, busy or closing now and then answers with
/// an error, so it is asked a few times. That its window is gone is known.
fn patiently<T>(window: isize, ask: impl Fn() -> Result<T>) -> Result<T> {
    for again in 0..READ_TRIES {
        if again > 0 {
            std::thread::sleep(READ_AGAIN);
        }
        // SAFETY: takes a handle, also one that is no longer good.
        if !unsafe { IsWindow(Some(HWND(window as *mut _))) }.as_bool() {
            return Err(DiveError::WindowGone);
        }
        if let Ok(found) = ask() {
            return Ok(found);
        }
    }
    Err(DiveError::other(
        "Windows could not read that window just now. Please try again.",
    ))
}

/// Belongs to the thread that made it.
pub struct WindowReader {
    automation: UIAutomation,
    request: UICacheRequest,
    /// The same, with a live link to each control for acting on it.
    live: UICacheRequest,
    visible: UICondition,
}

impl WindowReader {
    pub fn new() -> Result<WindowReader> {
        let err = failed("setting up UI Automation");
        let automation = UIAutomation::new().map_err(&err)?;
        let new_request = |mode| -> Result<UICacheRequest> {
            let request = automation.create_cache_request().map_err(&err)?;
            for p in PROPERTIES {
                request.add_property(*p).map_err(&err)?;
            }
            request.set_element_mode(mode).map_err(&err)?;
            Ok(request)
        };
        // Reading wants only the listed properties, no live link to each control.
        let (request, live) = (
            new_request(ElementMode::None)?,
            new_request(ElementMode::Full)?,
        );
        let on_screen = automation
            .create_property_condition(UIProperty::IsOffscreen, Variant::from(false), None)
            .map_err(&err)?;
        let visible = automation
            .create_and_condition(
                automation.get_control_view_condition().map_err(&err)?,
                on_screen,
            )
            .map_err(&err)?;
        Ok(WindowReader {
            automation,
            request,
            live,
            visible,
        })
    }

    /// `window` is the window's handle as a number.
    pub fn read(&self, window: isize) -> Result<WindowSnapshot> {
        patiently(window, || self.read_once(window))
    }

    fn read_once(&self, window: isize) -> Result<WindowSnapshot> {
        let err = failed("reading the window's controls");
        let root = self
            .automation
            .element_from_handle(Handle::from(window))
            .map_err(&err)?;
        let title = root.get_name().unwrap_or_default();
        let found = root
            .find_all_build_cache(TreeScope::Descendants, &self.visible, &self.request)
            .map_err(&err)?;
        let mut elements = Vec::with_capacity(found.len());
        for e in found.iter().take(MAX_CONTROLS) {
            // A control that vanished while being read is skipped.
            if let Some(e) = raw(e).and_then(|r| element(r, elements.len() as u32)) {
                elements.push(e);
            }
        }
        Ok(WindowSnapshot { title, elements })
    }

    /// The live control that `wanted` described when the window was read: the
    /// same kind and name, and the nearest of those.
    pub fn find_live(&self, window: isize, wanted: &UiElement) -> Result<UIElement> {
        // Gone from the window is an answer. That Windows could not say is none.
        patiently(window, || self.find_once(window, wanted))?.ok_or_else(|| {
            DiveError::other(format!(
                "\u{201c}{}\u{201d} is no longer there.",
                wanted.name.trim()
            ))
        })
    }

    fn find_once(&self, window: isize, wanted: &UiElement) -> Result<Option<UIElement>> {
        let err = failed("finding the control again");
        let root = self
            .automation
            .element_from_handle(Handle::from(window))
            .map_err(&err)?;
        let found = root
            .find_all_build_cache(TreeScope::Descendants, &self.visible, &self.live)
            .map_err(&err)?;
        let (x, y) = wanted.bounds.center();
        Ok(found
            .into_iter()
            .take(MAX_CONTROLS)
            .filter_map(|e| {
                let now = element(raw(&e)?, 0)?;
                let (a, b) = now.bounds.center();
                (now.role == wanted.role && now.name == wanted.name && now.enabled)
                    .then(|| (i64::from(a - x).pow(2) + i64::from(b - y).pow(2), e))
            })
            .min_by_key(|(far, _)| *far)
            .map(|(_, e)| e))
    }

    /// Whether the keyboard is in this text field.
    pub fn keyboard_in(&self, field: &UiElement) -> bool {
        let Some(e) = self.focused() else {
            return false;
        };
        let takes_text = matches!(
            e.get_control_type(),
            Ok(ControlType::Edit | ControlType::ComboBox)
        );
        takes_text
            && e.get_bounding_rectangle().is_ok_and(|r| {
                field.bounds.contains(
                    (r.get_left() + r.get_right()) / 2,
                    (r.get_top() + r.get_bottom()) / 2,
                )
            })
    }

    /// What has the keyboard, in another program.
    fn focused(&self) -> Option<UIElement> {
        // The window that has just come to the front may need a moment.
        (0..10).find_map(|i| {
            if i > 0 {
                std::thread::sleep(Duration::from_millis(30));
            }
            self.automation
                .get_focused_element()
                .ok()
                .filter(|e| e.get_process_id().is_ok_and(|p| p != std::process::id()))
        })
    }

    /// Whether what is typed now would go into a text. Where Windows cannot
    /// say, it is taken for granted: some editors draw everything themselves.
    pub fn keyboard_takes_text(&self) -> bool {
        let Some(e) = self.focused() else { return true };
        let read_only = || {
            e.get_pattern::<UIValuePattern>()
                .and_then(|p| p.is_readonly())
                .unwrap_or(false)
        };
        match e.get_control_type() {
            Ok(ControlType::Edit | ControlType::ComboBox | ControlType::Spinner) => true,
            // A page in a browser is one that can only be read.
            Ok(ControlType::Document) => !read_only(),
            Ok(
                ControlType::Button
                | ControlType::SplitButton
                | ControlType::CheckBox
                | ControlType::RadioButton
                | ControlType::Hyperlink
                | ControlType::Image
                | ControlType::Slider
                | ControlType::Tab
                | ControlType::TabItem
                | ControlType::MenuItem
                | ControlType::ToolBar,
            ) => false,
            _ => true,
        }
    }

    pub fn unwatch(&self) {
        let _ = self.automation.remove_all_event_handlers();
    }

    /// Calls `stirred` whenever a control of this window appears, goes or
    /// changes, until the next call. Runs on a thread of UI Automation's.
    pub fn watch(&self, window: isize, stirred: Arc<dyn Fn() + Send + Sync>) -> Result<()> {
        let err = failed("watching the window");
        self.unwatch();
        let root = self
            .automation
            .element_from_handle(Handle::from(window))
            .map_err(&err)?;
        let tell = stirred.clone();
        let changed: Box<CustomPropertyChangedEventHandlerFn> = Box::new(move |_, _, _| {
            tell();
            Ok(())
        });
        const WATCHED: &[UIProperty] = &[
            UIProperty::Name,
            UIProperty::IsEnabled,
            UIProperty::ToggleToggleState,
            UIProperty::SelectionItemIsSelected,
            UIProperty::ValueValue,
            UIProperty::ExpandCollapseExpandCollapseState,
        ];
        self.automation
            .add_property_changed_event_handler(
                &root,
                TreeScope::Subtree,
                None,
                &UIPropertyChangedEventHandler::from(changed),
                WATCHED,
            )
            .map_err(&err)?;
        let restructured: Box<CustomStructureChangedEventHandlerFn> = Box::new(move |_, _, _| {
            stirred();
            Ok(())
        });
        self.automation
            .add_structure_changed_event_handler(
                &root,
                TreeScope::Subtree,
                None,
                &UIStructureChangeEventHandler::from(restructured),
            )
            .map_err(&err)
    }
}

fn raw(e: &UIElement) -> Option<RawControl> {
    let r = e.get_cached_bounding_rectangle().ok()?;
    let has = |p| {
        e.get_cached_property_value(p)
            .ok()
            .and_then(|v| TryInto::<bool>::try_into(v).ok())
            .unwrap_or(false)
    };
    let is_password = e.is_cached_password().unwrap_or(false);
    let toggle = has(UIProperty::IsTogglePatternAvailable)
        .then(|| {
            e.get_cached_property_value(UIProperty::ToggleToggleState)
                .ok()
                .and_then(|v| TryInto::<i32>::try_into(v).ok())
        })
        .flatten();
    let value = (has(UIProperty::IsValuePatternAvailable) && !is_password).then(|| {
        e.get_cached_property_value(UIProperty::ValueValue)
            .ok()
            .and_then(|v| TryInto::<String>::try_into(v).ok())
            .unwrap_or_default()
    });
    Some(RawControl {
        control_type: e.get_cached_control_type().ok()? as i32,
        name: e.get_cached_name().unwrap_or_default(),
        bounds: Rect::new(
            r.get_left(),
            r.get_top(),
            r.get_right() - r.get_left(),
            r.get_bottom() - r.get_top(),
        ),
        enabled: e.is_cached_enabled().unwrap_or(false),
        is_password,
        toggle,
        selected: has(UIProperty::IsSelectionItemPatternAvailable)
            .then(|| has(UIProperty::SelectionItemIsSelected)),
        value,
        can_invoke: has(UIProperty::IsInvokePatternAvailable),
        can_expand: has(UIProperty::IsExpandCollapsePatternAvailable),
    })
}
