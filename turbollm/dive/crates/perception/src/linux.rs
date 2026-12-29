//! Reads windows through the Linux accessibility bus. For testing only: the
//! app is for Windows, and this does what `reader` does there.

use crate::desktop::TopWindow;
use dive_core::{
    DiveError, PatternFlags, Permit, Picture, Rect, Result, Role, UiElement, WindowSnapshot,
};
use std::sync::Arc;
use x11rb::connection::Connection as _;
use x11rb::protocol::xproto::{AtomEnum, ConnectionExt as _};
use zbus::blocking::{Connection, Proxy, connection::Builder};
use zbus::zvariant::OwnedObjectPath;

const MAX_CONTROLS: usize = 600;

fn failed<E: std::fmt::Display>(e: E) -> DiveError {
    DiveError::other(format!("reading the window's controls: {e}"))
}

/// Visible top-level windows with a title, the front one first.
pub fn front_to_back() -> Vec<TopWindow> {
    list().unwrap_or_default()
}

/// The stacking order is enough here.
pub fn follow_use() {}
pub fn last_used() -> Option<isize> {
    None
}

fn list() -> Option<Vec<TopWindow>> {
    let (x, screen) = x11rb::connect(None).ok()?;
    let root = x.setup().roots.get(screen)?.root;
    let atom = |name: &str| {
        Some(
            x.intern_atom(false, name.as_bytes())
                .ok()?
                .reply()
                .ok()?
                .atom,
        )
    };
    let (stacking, name, pid, utf8) = (
        atom("_NET_CLIENT_LIST_STACKING")?,
        atom("_NET_WM_NAME")?,
        atom("_NET_WM_PID")?,
        atom("UTF8_STRING")?,
    );
    let windows = x
        .get_property(false, root, stacking, AtomEnum::WINDOW, 0, 1024)
        .ok()?
        .reply()
        .ok()?;
    let all = windows
        .value32()?
        .collect::<Vec<u32>>()
        .into_iter()
        .rev()
        .filter_map(|w| {
            let title = x
                .get_property(false, w, name, utf8, 0, 1024)
                .ok()?
                .reply()
                .ok()?;
            let title = String::from_utf8_lossy(&title.value).into_owned();
            let pid = x
                .get_property(false, w, pid, AtomEnum::CARDINAL, 0, 1)
                .ok()?
                .reply()
                .ok()?
                .value32()?
                .next()?;
            let seen = x.get_window_attributes(w).ok()?.reply().ok()?.map_state
                == x11rb::protocol::xproto::MapState::VIEWABLE;
            (seen && !title.is_empty()).then_some(TopWindow {
                handle: w as isize,
                title,
                pid,
                on_top: false,
            })
        });
    Some(all.collect())
}

/// Stands in for the check on Windows: a program of another user is out of
/// reach here as one that runs as administrator is there.
pub fn barrier(window: Option<isize>) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let window = window?;
    let pid = front_to_back()
        .into_iter()
        .find(|w| w.handle == window)?
        .pid;
    let owner = |who: &str| {
        std::fs::metadata(format!("/proc/{who}"))
            .map(|m| m.uid())
            .ok()
    };
    (owner(&pid.to_string())? != owner("self")?).then(|| crate::desktop::ADMINISTRATOR.into())
}

/// A picture of the window, as `capture` takes it on Windows.
pub fn capture(window: isize) -> Result<Picture> {
    use x11rb::protocol::xproto::ImageFormat;
    let failed = |e: String| DiveError::Unsupported(format!("no picture of that window: {e}"));
    let (x, screen) = x11rb::connect(None).map_err(|e| failed(e.to_string()))?;
    let (root, w) = (x.setup().roots[screen].root, window as u32);
    let size = x
        .get_geometry(w)
        .map_err(|e| failed(e.to_string()))?
        .reply()
        .map_err(|e| failed(e.to_string()))?;
    let place = x
        .translate_coordinates(w, root, 0, 0)
        .map_err(|e| failed(e.to_string()))?
        .reply()
        .map_err(|e| failed(e.to_string()))?;
    let data = x
        .get_image(ImageFormat::Z_PIXMAP, w, 0, 0, size.width, size.height, !0)
        .map_err(|e| failed(e.to_string()))?
        .reply()
        .map_err(|e| failed(e.to_string()))?
        .data;
    let at = Rect::new(
        place.dst_x.into(),
        place.dst_y.into(),
        size.width.into(),
        size.height.into(),
    );
    Picture::from_bgrx(&data, size.width.into(), size.height.into(), at)
        .ok_or_else(|| failed("it was not whole".into()))
}

/// Brings an open window to the front.
pub fn bring_to_front(window: isize) -> Result<()> {
    use x11rb::protocol::xproto::{ClientMessageEvent, EventMask};
    let (x, screen) = x11rb::connect(None).map_err(failed)?;
    let root = x.setup().roots[screen].root;
    let active = x
        .intern_atom(false, b"_NET_ACTIVE_WINDOW")
        .map_err(failed)?
        .reply()
        .map_err(failed)?
        .atom;
    let ask = ClientMessageEvent::new(32, window as u32, active, [2u32, 0, 0, 0, 0]);
    x.send_event(
        false,
        root,
        EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY,
        ask,
    )
    .map_err(failed)?;
    // Waits for an answer, so that the server has read the request before the
    // connection closes.
    x.get_input_focus()
        .map_err(failed)?
        .reply()
        .map(drop)
        .map_err(failed)
}

type Node = (String, OwnedObjectPath);

pub struct WindowReader {
    bus: Connection,
}

impl WindowReader {
    pub fn new() -> Result<WindowReader> {
        let session = Connection::session().map_err(failed)?;
        let address: String = Proxy::new(&session, "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus")
            .and_then(|p| p.call("GetAddress", &()))
            .map_err(failed)?;
        Ok(WindowReader {
            bus: Builder::address(address.as_str())
                .and_then(|b| b.build())
                .map_err(failed)?,
        })
    }

    fn on(&self, n: &Node, interface: &'static str) -> zbus::Result<Proxy<'static>> {
        Proxy::new(&self.bus, n.0.clone(), n.1.clone(), interface)
    }

    fn children(&self, n: &Node) -> Vec<Node> {
        self.on(n, "org.a11y.atspi.Accessible")
            .and_then(|p| p.call("GetChildren", &()))
            .unwrap_or_default()
    }

    fn name(&self, n: &Node) -> String {
        self.on(n, "org.a11y.atspi.Accessible")
            .and_then(|p| p.get_property("Name"))
            .unwrap_or_default()
    }

    /// The window's title, and where its controls begin if it names any.
    fn frame(&self, window: isize) -> Result<(String, Option<Node>)> {
        let gone = || DiveError::WindowGone;
        let top = front_to_back()
            .into_iter()
            .find(|w| w.handle == window)
            .ok_or_else(gone)?;
        let root: Node = (
            "org.a11y.atspi.Registry".into(),
            OwnedObjectPath::try_from("/org/a11y/atspi/accessible/root").map_err(failed)?,
        );
        let bus = Proxy::new(
            &self.bus,
            "org.freedesktop.DBus",
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus",
        )
        .map_err(failed)?;
        for app in self.children(&root) {
            if bus
                .call::<_, _, u32>("GetConnectionUnixProcessID", &(app.0.as_str(),))
                .ok()
                == Some(top.pid)
                && let Some(frame) = self
                    .children(&app)
                    .into_iter()
                    .find(|f| self.name(f) == top.title)
            {
                return Ok((top.title, Some(frame)));
            }
        }
        // Its picture may still tell.
        Ok((top.title, None))
    }

    pub fn read(&self, window: isize) -> Result<WindowSnapshot> {
        let (title, all) = self.all(window)?;
        Ok(WindowSnapshot {
            title,
            elements: all.into_iter().map(|(e, _)| e).collect(),
        })
    }

    fn all(&self, window: isize) -> Result<(String, Vec<(UiElement, Node)>)> {
        let (title, frame) = self.frame(window)?;
        let mut elements = Vec::new();
        let mut todo = Vec::from_iter(frame);
        while let Some(n) = todo.pop() {
            if elements.len() >= MAX_CONTROLS {
                break;
            }
            if let Some(e) = self.element(&n, elements.len() as u32) {
                elements.push((e, n.clone()));
            }
            // The last one is taken first, so this keeps the reading order.
            todo.extend(self.children(&n).into_iter().rev());
        }
        Ok((title, elements))
    }

    fn find_live(&self, window: isize, wanted: &UiElement) -> Result<Node> {
        let (x, y) = wanted.bounds.center();
        let far = |e: &UiElement| {
            let (a, b) = e.bounds.center();
            i64::from(a - x).pow(2) + i64::from(b - y).pow(2)
        };
        let same = self
            .all(window)?
            .1
            .into_iter()
            .filter(|(e, _)| e.role == wanted.role && e.name == wanted.name && e.enabled);
        same.min_by_key(|(e, _)| far(e))
            .map(|(_, n)| n)
            .ok_or_else(|| {
                DiveError::other(format!(
                    "\u{201c}{}\u{201d} is no longer there",
                    wanted.name.trim()
                ))
            })
    }

    /// Tells a control to do what a click on it does. No pointer is moved.
    pub fn press(&self, window: isize, wanted: &UiElement, permit: &Permit) -> Result<()> {
        let node = self.find_live(window, wanted)?;
        permit.check()?;
        let done: bool = self
            .on(&node, "org.a11y.atspi.Action")
            .and_then(|p| p.call("DoAction", &(0i32,)))
            .map_err(failed)?;
        if done {
            Ok(())
        } else {
            Err(DiveError::other("the control did not accept it"))
        }
    }

    /// Puts text at the end of a field.
    pub fn put_text(
        &self,
        window: isize,
        wanted: &UiElement,
        text: &str,
        permit: &Permit,
    ) -> Result<()> {
        let node = self.find_live(window, wanted)?;
        let end: i32 = self
            .on(&node, "org.a11y.atspi.Text")
            .and_then(|p| p.get_property("CharacterCount"))
            .map_err(failed)?;
        permit.check()?;
        let done: bool = self
            .on(&node, "org.a11y.atspi.EditableText")
            .and_then(|p| p.call("InsertText", &(end, text, text.chars().count() as i32)))
            .map_err(failed)?;
        if done {
            Ok(())
        } else {
            Err(DiveError::other("that field cannot be changed"))
        }
    }

    fn element(&self, n: &Node, id: u32) -> Option<UiElement> {
        let a = self.on(n, "org.a11y.atspi.Accessible").ok()?;
        let kind: String = a.call("GetRoleName", &()).ok()?;
        let bits: Vec<u32> = a.call("GetState", &()).ok()?;
        let has = |bit: u32| {
            bits.get(bit as usize / 32)
                .is_some_and(|w| w & (1 << (bit % 32)) != 0)
        };
        // Numbers of the AT-SPI states: checked 4, selected 23, enabled 8, sensitive 24, showing 25, expandable 9.
        if !has(25) {
            return None;
        }
        let word = |on: bool, yes: &str, no: &str| Some(if on { yes } else { no }.to_string());
        let (role, value, patterns) = match kind.as_str() {
            "push button" | "button" => (Role::Button, None, PatternFlags::INVOKE),
            "toggle button" | "switch" => (
                Role::Switch,
                word(has(4), "on", "off"),
                PatternFlags::TOGGLE,
            ),
            "check box" | "check menu item" => (
                Role::CheckBox,
                word(has(4), "checked", "not checked"),
                PatternFlags::TOGGLE,
            ),
            "radio button" | "radio menu item" => (
                Role::RadioButton,
                word(has(4), "selected", "not selected"),
                PatternFlags::SELECTION_ITEM,
            ),
            "page tab" => (
                Role::TabItem,
                word(has(23), "selected", "not selected"),
                PatternFlags::SELECTION_ITEM,
            ),
            "menu item" | "menu" => (Role::MenuItem, None, PatternFlags::INVOKE),
            "link" => (Role::Link, None, PatternFlags::INVOKE),
            "combo box" => (Role::ComboBox, None, PatternFlags::EXPAND_COLLAPSE),
            "slider" | "spin button" => (Role::Slider, None, PatternFlags::RANGE_VALUE),
            "list item" | "table cell" => (Role::ListItem, None, PatternFlags::SELECTION_ITEM),
            "static" | "label" => (Role::Text, None, PatternFlags::NONE),
            "text" | "entry" | "password text" => (Role::Edit, None, PatternFlags::VALUE),
            _ => return None,
        };
        let is_password = kind == "password text";
        let value = if role == Role::Edit && !is_password {
            self.on(n, "org.a11y.atspi.Text")
                .and_then(|p| p.call::<_, _, String>("GetText", &(0i32, 200i32)))
                .ok()
                .filter(|t| !t.is_empty())
        } else {
            value
        };
        let (x, y, w, h): (i32, i32, i32, i32) = self
            .on(n, "org.a11y.atspi.Component")
            .and_then(|p| p.call("GetExtents", &(0u32,)))
            .ok()?;
        let bounds = Rect::new(x, y, w, h);
        (!bounds.is_empty()).then(|| UiElement {
            id,
            role,
            name: self.name(n),
            value,
            bounds,
            enabled: has(8) && has(24),
            is_password,
            patterns,
        })
    }

    pub fn unwatch(&self) {}

    /// Changes are found by looking again.
    pub fn watch(&self, _: isize, _: Arc<dyn Fn() + Send + Sync>) -> Result<()> {
        Ok(())
    }
}
