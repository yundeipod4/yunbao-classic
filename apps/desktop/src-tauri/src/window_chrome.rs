//! Let Tao restore its configured native chrome after AppKit window transitions.
//! Tao 0.35.3 reapplies traffic lights in drawRect, but fullscreen exit can reset
//! the buttons without invalidating that view (tauri-apps/tao#1254).
use objc2_app_kit::NSView;
use tauri::{Runtime, Window, WindowEvent};

pub fn handle_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if !matches!(event, WindowEvent::Resized(_) | WindowEvent::Focused(true)) {
        return;
    }
    // Native window events are delivered on the main thread. Keep the inset in
    // the existing Tao configuration; don't introduce a second geometry owner.
    let result = (|| -> tauri::Result<()> {
        if window.is_fullscreen()? {
            return Ok(());
        }
        let raw = window.ns_view()?;
        let view = unsafe { &*(raw as *const NSView) };
        view.setNeedsDisplay(true);
        view.displayIfNeeded();
        Ok(())
    })();
    if let Err(error) = result {
        eprintln!(
            "native titlebar refresh failed for {}: {error}",
            window.label()
        );
    }
}
