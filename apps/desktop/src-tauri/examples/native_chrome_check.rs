//! macOS native regression: no sidecar, pet, product data or model calls.
//! cargo run --locked --example native_chrome_check [-- --baseline] [-- --fullscreen]
#[cfg(target_os = "macos")]
#[path = "../src/window_chrome.rs"]
mod window_chrome;

#[cfg(target_os = "macos")]
fn main() {
    use objc2_app_kit::{NSWindow, NSWindowButton};
    use objc2_foundation::NSString;
    use std::{sync::{mpsc, Arc, atomic::{AtomicI32, Ordering}}, thread, time::Duration};
    use tauri::{Manager, RunEvent};

    let baseline = std::env::args().any(|arg| arg == "--baseline");
    let fullscreen = std::env::args().any(|arg| arg == "--fullscreen");
    let result = Arc::new(AtomicI32::new(2));
    let run_result = result.clone();
    let mut context = tauri::generate_context!();
    let mut config = context.config().app.windows[0].clone();
    context.config_mut().app.windows.clear();
    context.config_mut().identifier = "com.ctyun.yunbao.chrome-check".into();
    config.label = "chrome-check".into();
    config.title = "Yunbao native chrome check".into();
    config.width = 720.0;
    config.height = 240.0;
    config.url = tauri::WebviewUrl::External("about:blank".parse().unwrap());
    tauri::Builder::default()
        .on_window_event(move |window, event| {
            if !baseline {
                window_chrome::handle_window_event(window, event);
            }
        })
        .setup(move |app| {
            tauri::WebviewWindowBuilder::from_config(app, &config)?
                .initialization_script("document.addEventListener('DOMContentLoaded', () => { document.body.innerHTML='<style>body{margin:0}header{height:47px;border-bottom:1px solid gray;display:flex;align-items:center;padding-left:108px;font:14px sans-serif}</style><header>48px chrome alignment check</header>'; });")
                .build()?;
            Ok(())
        })
        .build(context)
        .expect("build isolated native diagnostic")
        .run(move |app, event| {
            if let RunEvent::Ready = event {
                let handle = app.clone();
                let run_result = run_result.clone();
                thread::spawn(move || {
                    let mut passed = true;
                    let stages = if fullscreen {
                        vec!["initial", "maximized", "fullscreen", "restored", "unmaximized", "native-reset"]
                    } else {
                        vec!["initial", "native-reset"]
                    };
                    for stage in stages {
                        thread::sleep(Duration::from_secs(2));
                        let (send, receive) = mpsc::channel();
                        let step_handle = handle.clone();
                        handle.run_on_main_thread(move || {
                            let window = step_handle.get_webview_window("chrome-check").unwrap();
                            let native = unsafe { &*(window.ns_window().unwrap() as *const NSWindow) };
                            if stage == "native-reset" {
                                // Deterministically reproduce AppKit's default-position reset.
                                // Fullscreen transitions alone are OS/session dependent.
                                native.setTitle(&NSString::from_str("Native reset regression"));
                                if !baseline {
                                    window_chrome::handle_window_event(
                                        &window.as_ref().window(),
                                        &tauri::WindowEvent::Resized(window.inner_size().unwrap()),
                                    );
                                }
                            }
                            let mut aligned = true;
                            if stage != "fullscreen" {
                                for kind in [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton] {
                                    let button = native.standardWindowButton(kind).unwrap();
                                    let frame = button.window().unwrap().convertRectToScreen(button.convertRect_toView(button.bounds(), None));
                                    let center = native.frame().origin.y + native.frame().size.height - frame.origin.y - frame.size.height / 2.0;
                                    println!("{stage}: button={kind:?} center={center:.2} left={:.2} fullscreen={}", frame.origin.x - native.frame().origin.x, window.is_fullscreen().unwrap());
                                    aligned &= (center - 24.0).abs() <= 0.5;
                                }
                            }
                            match stage {
                                "initial" if fullscreen => window.maximize().unwrap(),
                                "maximized" => window.set_fullscreen(true).unwrap(),
                                "fullscreen" => window.set_fullscreen(false).unwrap(),
                                "restored" => window.unmaximize().unwrap(),
                                _ => {}
                            }
                            send.send(aligned).unwrap();
                        }).unwrap();
                        passed &= receive.recv_timeout(Duration::from_secs(10)).unwrap();
                    }
                    println!("native chrome check: {}", if passed { "PASS" } else { "FAIL" });
                    run_result.store(if passed { 0 } else { 1 }, Ordering::SeqCst);
                    // AppKit may terminate a bare test executable with status 0.
                    // Preserve the regression result for CI / terminal callers.
                    std::process::exit(if passed { 0 } else { 1 });
                });
            }
        });
    std::process::exit(result.load(Ordering::SeqCst));
}

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("native_chrome_check requires macOS");
    std::process::exit(2);
}
