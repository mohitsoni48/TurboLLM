//! For a real Windows PC: reads Notepad, types into it, opens its menu, and
//! leaves without saving. Moves the mouse and types, so nobody else may.
#![cfg(windows)]

use dive_core::{Action, Permit, Redacted, Role, TargetRef, WindowSnapshot};
use dive_input::dispatch;
use dive_perception::desktop::WindowReader;
use dive_perception::windows_list;
use std::time::{Duration, Instant};

fn until(
    reader: &WindowReader,
    window: isize,
    what: &str,
    test: impl Fn(&WindowSnapshot) -> bool,
) -> WindowSnapshot {
    let end = Instant::now() + Duration::from_secs(5);
    loop {
        let w = reader.read(window).unwrap();
        if test(&w) {
            return w;
        }
        assert!(Instant::now() < end, "waited in vain for {what}: {w:#?}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[test]
#[ignore = "takes over the mouse and keyboard"]
fn notepad_takes_text_and_clicks() {
    let opened = windows_list::open(
        "notepad.exe",
        &[],
        &["notepad.exe"],
        Duration::from_secs(20),
    )
    .unwrap();
    assert!(
        opened.is_new,
        "close Notepad first; this test only types into a window of its own"
    );
    let reader = WindowReader::new().unwrap();
    let text_field = |w: &WindowSnapshot| {
        w.elements
            .iter()
            .find(|e| matches!(e.role, Role::Edit | Role::Document))
            .map(|e| e.id)
    };
    let w = until(&reader, opened.window, "a text field", |w| {
        text_field(w).is_some()
    });
    let field = TargetRef::Element {
        id: text_field(&w).unwrap(),
    };
    let begun = Instant::now();
    dispatch(
        &reader,
        opened.window,
        &Action::Type {
            text: Redacted::new("Grüße from the test".into()),
            target: Some(field),
        },
        &w,
        &Permit::always(),
    )
    .unwrap();
    println!("typed in {} ms", begun.elapsed().as_millis());
    let w = until(&reader, opened.window, "the text", |w| {
        w.elements.iter().any(|e| {
            e.value
                .as_deref()
                .is_some_and(|v| v.contains("Grüße from the test"))
        })
    });
    let file = w
        .elements
        .iter()
        .find(|e| e.role == Role::MenuItem && e.name == "File")
        .expect("a File menu")
        .id;
    let begun = Instant::now();
    dispatch(
        &reader,
        opened.window,
        &Action::click(TargetRef::Element { id: file }),
        &w,
        &Permit::always(),
    )
    .unwrap();
    println!("menu opened in {} ms", begun.elapsed().as_millis());
    until(&reader, opened.window, "the File menu's entries", |now| {
        now.elements.len() > w.elements.len()
    });
    dispatch(
        &reader,
        opened.window,
        &Action::Key {
            combo: "Escape".parse().unwrap(),
        },
        &w,
        &Permit::always(),
    )
    .unwrap();
    // Empty again, so that closing asks nothing.
    dispatch(
        &reader,
        opened.window,
        &Action::Key {
            combo: "Ctrl+A".parse().unwrap(),
        },
        &w,
        &Permit::always(),
    )
    .unwrap();
    dispatch(
        &reader,
        opened.window,
        &Action::Key {
            combo: "Delete".parse().unwrap(),
        },
        &w,
        &Permit::always(),
    )
    .unwrap();
    std::thread::sleep(Duration::from_millis(300));
    windows_list::close(opened.window);
}
