//! The rules that keep the user in charge.
//!
//! - [`assess`]: whether an action may go ahead, needs a click on the Confirm
//!   card, or is refused.
//! - [`Hands`]: whether the user has taken the mouse or keyboard, wants to
//!   stop, or has really clicked Confirm.
//! - [`gives_orders`], [`unusual`]: words on the screen that the model should
//!   not see, or that the user should look at first.
//!
//! No model is asked here, and nothing a window says can switch a rule off:
//! words on the screen can only make the rules stricter.

mod hands;
mod orders;
mod rules;

pub use hands::{Hand, Hands, Said};
pub use orders::{gives_orders, unusual};
pub use rules::{Gate, assess, risky};
