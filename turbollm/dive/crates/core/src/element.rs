//! One control as the assistant sees it, whichever source it came from.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Button,
    CheckBox,
    RadioButton,
    /// An on/off switch. Windows reports most of these as buttons with the Toggle pattern.
    Switch,
    Edit,
    ComboBox,
    List,
    ListItem,
    Menu,
    MenuItem,
    Tab,
    TabItem,
    Link,
    Slider,
    Tree,
    TreeItem,
    Text,
    Image,
    Window,
    Pane,
    Group,
    Document,
    ToolBar,
    Other,
}

impl Role {
    /// The word used for this role in a model prompt.
    pub fn prompt_word(self) -> &'static str {
        match self {
            Role::Button => "button",
            Role::CheckBox => "checkbox",
            Role::RadioButton => "radio button",
            Role::Switch => "switch",
            Role::Edit => "text box",
            Role::ComboBox => "drop-down",
            Role::List => "list",
            Role::ListItem => "list item",
            Role::Menu => "menu",
            Role::MenuItem => "menu item",
            Role::Tab => "tab bar",
            Role::TabItem => "tab",
            Role::Link => "link",
            Role::Slider => "slider",
            Role::Tree => "tree",
            Role::TreeItem => "tree item",
            Role::Text => "text",
            Role::Image => "image",
            Role::Window => "window",
            Role::Pane => "pane",
            Role::Group => "group",
            Role::Document => "document",
            Role::ToolBar => "toolbar",
            Role::Other => "control",
        }
    }

    /// Roles a user can act on directly. Containers and static text are not.
    pub fn is_actionable(self) -> bool {
        matches!(
            self,
            Role::Button
                | Role::CheckBox
                | Role::RadioButton
                | Role::Switch
                | Role::Edit
                | Role::ComboBox
                | Role::ListItem
                | Role::MenuItem
                | Role::TabItem
                | Role::Link
                | Role::Slider
                | Role::TreeItem
        )
    }
}

/// Physical pixels on the virtual screen. `x`, `y` is the top-left corner.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub fn is_empty(&self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    pub fn center(&self) -> (i32, i32) {
        (self.x + self.w / 2, self.y + self.h / 2)
    }

    pub fn contains(&self, px: i32, py: i32) -> bool {
        px >= self.x && py >= self.y && px < self.x + self.w && py < self.y + self.h
    }
}

/// Which UI Automation patterns a control supports. A small hand-rolled bit set.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(transparent)]
pub struct PatternFlags(pub u16);

impl PatternFlags {
    pub const NONE: PatternFlags = PatternFlags(0);
    pub const INVOKE: PatternFlags = PatternFlags(1 << 0);
    pub const VALUE: PatternFlags = PatternFlags(1 << 1);
    pub const TOGGLE: PatternFlags = PatternFlags(1 << 2);
    pub const EXPAND_COLLAPSE: PatternFlags = PatternFlags(1 << 3);
    pub const SELECTION_ITEM: PatternFlags = PatternFlags(1 << 4);
    pub const SCROLL: PatternFlags = PatternFlags(1 << 5);
    pub const SCROLL_ITEM: PatternFlags = PatternFlags(1 << 6);
    pub const RANGE_VALUE: PatternFlags = PatternFlags(1 << 7);
    pub const LEGACY_ACCESSIBLE: PatternFlags = PatternFlags(1 << 8);
    /// Not a control at all: something found in the picture of the window.
    /// There is nothing to be told, only a place to click.
    pub const SEEN: PatternFlags = PatternFlags(1 << 9);

    pub const fn contains(self, other: PatternFlags) -> bool {
        self.0 & other.0 == other.0
    }

    pub const fn union(self, other: PatternFlags) -> PatternFlags {
        PatternFlags(self.0 | other.0)
    }

    pub const fn is_empty(self) -> bool {
        self.0 == 0
    }
}

impl std::ops::BitOr for PatternFlags {
    type Output = PatternFlags;
    fn bitor(self, rhs: PatternFlags) -> PatternFlags {
        self.union(rhs)
    }
}

impl std::ops::BitOrAssign for PatternFlags {
    fn bitor_assign(&mut self, rhs: PatternFlags) {
        self.0 |= rhs.0;
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UiElement {
    /// Stable only within one observation.
    pub id: u32,
    pub role: Role,
    pub name: String,
    /// Never filled for password fields.
    pub value: Option<String>,
    pub bounds: Rect,
    pub enabled: bool,
    pub is_password: bool,
    pub patterns: PatternFlags,
}

impl UiElement {
    /// Known only from the picture of the window.
    pub fn is_seen(&self) -> bool {
        self.patterns.contains(PatternFlags::SEEN)
    }

    /// Whether a user could mean this one: something to act on, or something
    /// they see and name.
    pub fn can_be_meant(&self) -> bool {
        self.role.is_actionable() || self.is_seen()
    }

    /// A browser's own field for addresses, which is not the page's search.
    pub fn is_address_bar(&self) -> bool {
        let n = self.name.trim().to_lowercase();
        matches!(self.role, Role::Edit | Role::ComboBox)
            && (matches!(
                n.as_str(),
                "address and search bar" | "address bar" | "search or enter address"
            ) || n.starts_with("search with ") && n.ends_with("enter address"))
    }
}

/// What the agent can see of one window at one moment: its title and the
/// controls it could act on. Element ids are valid for this snapshot only.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct WindowSnapshot {
    pub title: String,
    pub elements: Vec<UiElement>,
}

impl WindowSnapshot {
    pub fn element(&self, id: u32) -> Option<&UiElement> {
        self.elements.iter().find(|e| e.id == id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rect_geometry() {
        let r = Rect::new(10, 20, 100, 40);
        assert_eq!(r.center(), (60, 40));
        assert!(r.contains(10, 20));
        assert!(r.contains(109, 59));
        assert!(!r.contains(110, 59));
        assert!(!r.contains(9, 20));
        assert!(Rect::new(0, 0, 0, 5).is_empty());
    }

    #[test]
    fn pattern_flags_combine() {
        let p = PatternFlags::INVOKE | PatternFlags::TOGGLE;
        assert!(p.contains(PatternFlags::INVOKE));
        assert!(p.contains(PatternFlags::TOGGLE));
        assert!(!p.contains(PatternFlags::VALUE));
        assert!(PatternFlags::NONE.is_empty());
        assert_eq!(serde_json::to_string(&p).unwrap(), "5");
    }

    #[test]
    fn containers_are_not_actionable() {
        assert!(Role::Button.is_actionable());
        assert!(Role::Switch.is_actionable());
        assert!(!Role::Window.is_actionable());
        assert!(!Role::Text.is_actionable());
        assert!(!Role::List.is_actionable());
    }
}
