//! Tauri shell — dev: `uv run uvicorn`; release: PyInstaller sidecar (M0-05 / M4-06).

use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(target_os = "macos")]
use tauri::WindowEvent;
use tauri::{AppHandle, Manager, RunEvent};
#[cfg(not(debug_assertions))]
use tauri_plugin_shell::ShellExt;

struct SidecarState(Mutex<Option<Child>>);

struct SidecarAuthState {
    token: String,
}

mod directory_picker;
mod dropped_document;
mod session_export;
#[cfg(target_os = "macos")]
mod window_chrome;

#[tauri::command]
fn clutch_host_os() -> &'static str {
    std::env::consts::OS
}

#[tauri::command]
fn clutch_pick_directory(
    title: Option<String>,
    default_path: Option<String>,
    show_hidden: Option<bool>,
) -> Option<String> {
    directory_picker::pick_directory(
        title.as_deref().unwrap_or("Select folder"),
        default_path.as_deref(),
        show_hidden.unwrap_or(true),
    )
    .map(|path| path.to_string_lossy().into_owned())
}

#[tauri::command]
fn clutch_e2e_sandbox() -> Option<String> {
    std::env::var("CLUTCH_E2E_SANDBOX").ok()
}

#[tauri::command]
fn clutch_sidecar_token(state: tauri::State<SidecarAuthState>) -> String {
    state.token.clone()
}

#[tauri::command]
fn clutch_cpu_arch() -> String {
    std::env::consts::ARCH.to_string()
}

fn validate_open_path(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("empty path".into());
    }
    let target = PathBuf::from(trimmed);
    if !target.is_absolute() {
        return Err("path must be absolute".into());
    }
    if !target.exists() {
        return Err(format!("path does not exist: {trimmed}"));
    }
    target.canonicalize().map_err(|error| error.to_string())
}

/// Open one verified local deliverable with the operating system's default app.
#[tauri::command]
fn clutch_open_path(path: String) -> Result<(), String> {
    let target = validate_open_path(&path)?;

    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(&target)
        .spawn()
        .map_err(|error| error.to_string())?;

    #[cfg(target_os = "windows")]
    std::process::Command::new("cmd")
        .args(["/C", "start", ""])
        .arg(&target)
        .spawn()
        .map_err(|error| error.to_string())?;

    #[cfg(all(unix, not(target_os = "macos")))]
    std::process::Command::new("xdg-open")
        .arg(&target)
        .spawn()
        .map_err(|error| error.to_string())?;

    Ok(())
}

/// Reveal one verified local deliverable in the operating system's file browser.
#[tauri::command]
fn clutch_reveal_path(path: String) -> Result<(), String> {
    let target = validate_open_path(&path)?;

    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg("-R")
        .arg(&target)
        .spawn()
        .map_err(|error| error.to_string())?;

    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer")
        .arg(format!("/select,{}", target.display()))
        .spawn()
        .map_err(|error| error.to_string())?;

    #[cfg(all(unix, not(target_os = "macos")))]
    std::process::Command::new("xdg-open")
        .arg(if target.is_dir() {
            target.as_path()
        } else {
            target.parent().unwrap_or(target.as_path())
        })
        .spawn()
        .map_err(|error| error.to_string())?;

    Ok(())
}

#[cfg(debug_assertions)]
const SIDECAR_PORT: u16 = 8124;
// 8125（≠原版 Clutch 的 8123）：与 Clutch.app 双开时不抢端口（token 错配会导致全部请求 401）
#[cfg(not(debug_assertions))]
const SIDECAR_PORT: u16 = 8125;

#[cfg(not(debug_assertions))]
fn bundle_sidecar_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let macos_dir = exe.parent()?;
    let sidecar = macos_dir.join("orchestrator");
    if sidecar.is_file() {
        Some(sidecar)
    } else {
        None
    }
}

/// Release builds: kill orphaned sidecar processes from a prior crash or incomplete quit.
#[cfg(not(debug_assertions))]
fn kill_stale_bundle_sidecars() {
    let Some(sidecar) = bundle_sidecar_path() else {
        return;
    };

    #[cfg(target_os = "macos")]
    {
        macos_process::signal_executable(&sidecar, "-TERM", None);
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(name) = sidecar.file_name().and_then(|n| n.to_str()) {
            let _ = std::process::Command::new("taskkill")
                .args(["/IM", name, "/F"])
                .status();
        }
    }

    thread::sleep(Duration::from_millis(200));
}

#[cfg(debug_assertions)]
fn kill_stale_bundle_sidecars() {}

#[cfg(target_os = "macos")]
mod macos_process;

fn prepare_sidecar_launch(port: u16) {
    kill_stale_bundle_sidecars();
    free_sidecar_port(port);
    thread::sleep(Duration::from_millis(200));
    free_sidecar_port(port);
}

fn free_sidecar_port(port: u16) {
    #[cfg(all(target_os = "macos", not(debug_assertions)))]
    {
        // A listener can belong to another bundle. Both its executable and its
        // listening PID must match before escalating a stale sidecar to KILL.
        if let Some(sidecar) = bundle_sidecar_path() {
            if let Ok(output) = std::process::Command::new("/usr/sbin/lsof")
                .args(["-nP", "-t", &format!("-iTCP:{port}"), "-sTCP:LISTEN"])
                .output()
            {
                let listeners: Vec<u32> = String::from_utf8_lossy(&output.stdout)
                    .lines()
                    .filter_map(|pid| pid.parse().ok())
                    .collect();
                if !listeners.is_empty() {
                    macos_process::signal_executable(&sidecar, "-KILL", Some(&listeners));
                }
            }
        }
        thread::sleep(Duration::from_millis(400));
    }
    #[cfg(all(target_os = "macos", debug_assertions))]
    {
        // dev：8124 为本机开发专用端口，孤儿 uvicorn（uv run）路径不定，按端口清理
        let script =
            format!("lsof -ti tcp:{port} -sTCP:LISTEN | xargs kill -9 2>/dev/null || true");
        let _ = std::process::Command::new("sh")
            .arg("-c")
            .arg(script)
            .status();
        thread::sleep(Duration::from_millis(400));
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(output) = std::process::Command::new("netstat")
            .args(["-ano", "-p", "tcp"])
            .output()
        {
            let suffix = format!(":{port}");
            for line in String::from_utf8_lossy(&output.stdout).lines() {
                let columns: Vec<_> = line.split_whitespace().collect();
                if columns.len() >= 5
                    && columns[1].ends_with(&suffix)
                    && columns[3].eq_ignore_ascii_case("LISTENING")
                {
                    let _ = std::process::Command::new("taskkill")
                        .args(["/PID", columns[4], "/T", "/F"])
                        .status();
                }
            }
        }
        thread::sleep(Duration::from_millis(400));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Hold the kernel lock until the event loop and its exit cleanup finish.
    #[cfg(all(target_os = "macos", not(debug_assertions)))]
    let Some(_instance) = macos_process::lock_instance(
        &std::env::current_exe().expect("cannot locate the workstation executable"),
    )
    .expect("cannot lock the workstation executable") else {
        return;
    };
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            clutch_pick_directory,
            clutch_host_os,
            clutch_e2e_sandbox,
            clutch_sidecar_token,
            clutch_cpu_arch,
            clutch_open_path,
            clutch_reveal_path,
            dropped_document::clutch_take_dropped_document,
            session_export::clutch_export_session_markdown
        ])
        .manage(dropped_document::Drops::default())
        .on_window_event(dropped_document::record)
        .manage(SidecarState(Mutex::new(None)));

    #[cfg(target_os = "macos")]
    let builder = builder.on_window_event(window_chrome::handle_window_event);

    #[cfg(feature = "e2e-testing")]
    let builder = builder.plugin(tauri_plugin_playwright::init_with_config(
        tauri_plugin_playwright::PluginConfig::new()
            .socket_path("/tmp/clutch-tauri-playwright.sock"),
    ));

    builder
        .setup(|app| {
            prepare_sidecar_launch(SIDECAR_PORT);
            let token = uuid::Uuid::new_v4().to_string();
            app.manage(SidecarAuthState {
                token: token.clone(),
            });
            let child = spawn_sidecar(app.handle(), &token)?;
            *app.state::<SidecarState>().0.lock().unwrap() = Some(child);
            wait_for_sidecar_port(SIDECAR_PORT, Duration::from_secs(60))?;
            // 拉起内嵌云宝桌宠（工作台=产品主体，桌宠是它的一部分）
            spawn_embedded_pet();
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(handle_run_event);
}

#[cfg(target_os = "macos")]
fn should_preserve_main_window(label: &str) -> bool {
    label == "main"
}

fn handle_run_event(app: &AppHandle, event: RunEvent) {
    match event {
        #[cfg(target_os = "macos")]
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::CloseRequested { api, .. },
            ..
        } if should_preserve_main_window(&label) => {
            // Red-light close means “leave the UI while work continues”. Keep
            // the native window alive so a later pet gesture can show it again;
            // destroying the last window leaves a healthy but unusable process.
            api.prevent_close();
            if let Some(window) = app.get_webview_window(&label) {
                let _ = window.hide();
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            // 只响应桌宠真实点击/文件拖放写下的一次性请求。普通后台 Reopen
            // 继续保持静默，避免最小化后的工作台无故抢回前台。
            if take_recent_companion_focus_request() {
                let _ = app.show();
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        }
        RunEvent::ExitRequested { .. } => {
            terminate_sidecar(app);
            kill_embedded_pet();
        }
        RunEvent::Exit => {
            terminate_sidecar(app);
            kill_embedded_pet();
            // 不再按端口清扫：terminate_sidecar 已杀自己的 child；
            // 按端口盲杀会在快速重启时误杀新实例刚起的 sidecar（互杀竞态）。
        }
        _ => {}
    }
}

#[cfg(all(test, target_os = "macos"))]
mod main_window_lifecycle_tests {
    use super::should_preserve_main_window;

    #[test]
    fn main_close_keeps_the_background_window_available_for_reopen() {
        assert!(should_preserve_main_window("main"));
        assert!(!should_preserve_main_window("notes"));
    }
}

#[cfg(test)]
mod open_path_tests {
    use super::validate_open_path;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn validates_only_existing_absolute_paths() {
        let file = std::env::temp_dir().join(format!(
            "yunbao-open-path-{}-{}.txt",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("clock")
                .as_nanos()
        ));
        std::fs::write(&file, b"output").expect("write fixture");

        assert_eq!(
            validate_open_path(file.to_string_lossy().as_ref()),
            Ok(file.canonicalize().expect("canonical fixture"))
        );
        assert!(validate_open_path("relative/output.docx").is_err());
        assert!(
            validate_open_path(file.with_extension("missing").to_string_lossy().as_ref()).is_err()
        );

        std::fs::remove_file(file).expect("remove fixture");
    }
}

#[cfg(target_os = "macos")]
fn workstation_data_dir() -> Option<PathBuf> {
    for key in ["YUNBAO_STORAGE_DIR", "CLUTCH_STORAGE_DIR"] {
        if let Some(directory) = std::env::var_os(key).filter(|v| !v.is_empty()) {
            return Some(PathBuf::from(directory));
        }
    }
    let home = std::env::var_os("HOME")?;
    Some(PathBuf::from(home).join("Library/Application Support/yunbao-workstation"))
}

#[cfg(target_os = "macos")]
fn companion_focus_request_path() -> Option<PathBuf> {
    Some(workstation_data_dir()?.join("companion/workstation-focus-request.json"))
}

#[cfg(target_os = "macos")]
fn is_recent_companion_focus_request(raw: &str, now_seconds: f64) -> bool {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) else {
        return false;
    };
    let reason = value
        .get("reason")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    let timestamp = value
        .get("ts")
        .and_then(serde_json::Value::as_f64)
        .unwrap_or_default();
    matches!(reason, "file_drop" | "user_gesture")
        && timestamp <= now_seconds
        && now_seconds - timestamp <= 15.0
}

#[cfg(target_os = "macos")]
fn take_recent_companion_focus_request() -> bool {
    let Some(path) = companion_focus_request_path() else {
        return false;
    };
    let raw = std::fs::read_to_string(&path).unwrap_or_default();
    // marker 无论合法与否都只消费一次；附件本身使用独立 inbox，不受影响。
    let _ = std::fs::remove_file(path);
    let now_seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs_f64())
        .unwrap_or_default();
    is_recent_companion_focus_request(&raw, now_seconds)
}

#[cfg(all(test, target_os = "macos"))]
mod companion_focus_request_tests {
    use super::is_recent_companion_focus_request;

    #[test]
    fn recent_user_action_can_restore_the_window_but_future_markers_cannot() {
        let tap = r#"{"reason":"user_gesture","ts":100.0}"#;
        assert!(is_recent_companion_focus_request(tap, 100.0));
        assert!(!is_recent_companion_focus_request(tap, 99.0));
    }

    #[test]
    fn accepts_a_recent_file_drop_request() {
        assert!(is_recent_companion_focus_request(
            r#"{"reason":"file_drop","ts":100.0}"#,
            108.0,
        ));
    }

    #[test]
    fn rejects_background_or_stale_requests() {
        assert!(!is_recent_companion_focus_request(
            r#"{"reason":"background_check","ts":100.0}"#,
            101.0,
        ));
        assert!(!is_recent_companion_focus_request(
            r#"{"reason":"file_drop","ts":100.0}"#,
            116.0,
        ));
    }
}

fn terminate_sidecar(app: &AppHandle) {
    let state = app.state::<SidecarState>();
    let mut guard = state.0.lock().unwrap();
    let Some(mut child) = guard.take() else {
        return;
    };
    stop_sidecar_child(&mut child);
}

fn stop_sidecar_child(child: &mut Child) {
    // This unreaped Child owns the PID. Never signal a PID recovered from disk.
    if let Ok(Some(_)) = child.try_wait() {
        return;
    }
    #[cfg(unix)]
    {
        if Command::new("/bin/kill")
            .args(["-TERM", &child.id().to_string()])
            .status()
            .is_ok_and(|status| status.success())
        {
            let deadline = Instant::now() + Duration::from_secs(8);
            while Instant::now() < deadline {
                if let Ok(Some(_)) = child.try_wait() {
                    return;
                }
                thread::sleep(Duration::from_millis(40));
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(all(test, unix))]
mod sidecar_exit_tests {
    use super::*;

    #[test]
    fn normal_quit_waits_for_child_cleanup() {
        use std::io::{BufRead, BufReader};
        let mut child = Command::new("/bin/sh")
            .args([
                "-c",
                "trap 'exit 37' TERM; echo ready; while :; do sleep 0.05; done",
            ])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut ready = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut ready)
            .unwrap();
        assert_eq!(ready.trim(), "ready");
        stop_sidecar_child(&mut child);
        assert_eq!(child.wait().unwrap().code(), Some(37));
    }
}

// ── 云宝桌宠（内嵌 helper）生命周期 ─────────────────────────────────────────
// 桌宠不再是独立 app（原「云宝伴侣.app」已废弃），而是作为 Tauri bundle resource
// 内嵌于 云宝工作台.app/Contents/Resources/embedded-pet/云宝桌宠.app，由工作台启动、退出时关闭。
// 用户只装/只见「云宝工作台」这一个产品，桌宠是它的一部分。
#[cfg(target_os = "macos")]
fn pet_helper_app_paths() -> Vec<PathBuf> {
    // current_exe = …/云宝工作台.app/Contents/MacOS/yunbao-workstation
    let Ok(exe) = std::env::current_exe() else {
        return Vec::new();
    };
    let Some(contents) = exe.parent().and_then(|parent| parent.parent()) else {
        return Vec::new();
    }; // …/Contents
    let resource_helper = contents
        .join("Resources")
        .join("embedded-pet")
        .join("云宝桌宠.app");
    let legacy_helper = contents.join("Helpers").join("云宝桌宠.app");
    [resource_helper, legacy_helper]
        .into_iter()
        .filter(|helper| helper.is_dir())
        .collect()
}

#[cfg(target_os = "macos")]
fn pet_helper_app_path() -> Option<PathBuf> {
    pet_helper_app_paths().into_iter().next()
}

// 路径限定 kill：只杀「本工作台包内资源目录」下的桌宠进程，
// 绝不误伤用户正式版 /Applications/云宝.app（com.ctyun.pet，可执行名同为 CtyunPet）。
#[cfg(target_os = "macos")]
fn kill_embedded_pet() {
    // Include the legacy Helpers location as well as the current resource path.
    // An app upgrade can otherwise leave the previous helper alive because its
    // executable keeps running after the old bundle directory is replaced.
    for helper in pet_helper_app_paths() {
        macos_process::signal_executable(&helper.join("Contents/MacOS/CtyunPet"), "-TERM", None);
    }
}

#[cfg(target_os = "macos")]
fn spawn_embedded_pet() {
    let Some(helper) = pet_helper_app_path() else {
        return; // dev 或未内嵌 → 静默跳过
    };
    // 先清理上一实例，保证 1:1。普通 companion 启动不能把工作台带到前台；
    // 只有一次性的用户手势 marker 会在 Reopen 分支恢复主窗口。
    kill_embedded_pet();
    let mut launch = std::process::Command::new("open");
    launch.arg("-g");
    // LaunchServices doesn't inherit the parent shell's data or preferences
    // overrides. Keep the helper and its focus marker in the same profile.
    if let Some(directory) = workstation_data_dir() {
        launch
            .arg("--env")
            .arg(format!("YUNBAO_STORAGE_DIR={}", directory.display()));
    }
    if let Some(home) = std::env::var_os("CFFIXED_USER_HOME") {
        launch
            .arg("--env")
            .arg(format!("CFFIXED_USER_HOME={}", home.to_string_lossy()));
    }
    if let Err(error) = launch.arg(&helper).status() {
        eprintln!("Failed to launch the desktop companion: {error}");
    }
}

#[cfg(not(target_os = "macos"))]
fn kill_embedded_pet() {}
#[cfg(not(target_os = "macos"))]
fn spawn_embedded_pet() {}

fn spawn_sidecar(_app: &tauri::AppHandle, token: &str) -> Result<Child, String> {
    #[cfg(debug_assertions)]
    {
        return spawn_dev_sidecar(token);
    }

    #[cfg(not(debug_assertions))]
    {
        let command = _app
            .shell()
            .sidecar("orchestrator")
            .map_err(|e| format!("无法加载 Sidecar 二进制：{e}"))?
            .env("YUNBAO_SIDECAR_TOKEN", token);
        #[cfg(target_os = "macos")]
        let command = {
            let pragma_bundle = _app
                .path()
                .resource_dir()
                .map_err(|e| format!("无法定位应用资源：{e}"))?
                .join("pragma-runtime");
            command.env("YUNBAO_PRAGMA_BUNDLE", pragma_bundle)
        };
        // Keep the child handle until exit so normal App quit can await the
        // sidecar's own command cleanup before resorting to a hard stop.
        let mut command: Command = command.into();
        return command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()
            .map_err(|e| format!("无法启动 Sidecar：{e}"));
    }
}

#[cfg(debug_assertions)]
fn orchestrator_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../services/orchestrator")
}

#[cfg(debug_assertions)]
fn spawn_dev_sidecar(token: &str) -> Result<std::process::Child, String> {
    let dir = orchestrator_dir();
    if !dir.join("src/main.py").is_file() {
        return Err(format!(
            "未找到 Sidecar 目录：{}。请从仓库根目录运行 pnpm tauri dev",
            dir.display()
        ));
    }

    let uv = std::env::var("YUNBAO_UV_BIN")
        .or_else(|_| std::env::var("CLUTCH_UV_BIN"))
        .unwrap_or_else(|_| "uv".to_string());
    let mut cmd = Command::new(uv);
    cmd.args([
        "run",
        "uvicorn",
        "src.main:app",
        "--host",
        "127.0.0.1",
        "--port",
        "8124",
    ])
    .current_dir(&dir)
    .env("YUNBAO_SIDECAR_TOKEN", token)
    .stdout(Stdio::null())
    .stderr(Stdio::null());

    for (key, value) in
        std::env::vars().filter(|(key, _)| key.starts_with("YUNBAO_") || key.starts_with("CLUTCH_"))
    {
        if key == "YUNBAO_SIDECAR_TOKEN" || key == "CLUTCH_SIDECAR_TOKEN" {
            continue;
        }
        cmd.env(key, value);
    }

    cmd.spawn()
        .map_err(|e| format!("无法启动 Sidecar（请确认已安装 uv）：{e}"))
}

fn wait_for_sidecar_port(port: u16, timeout: Duration) -> Result<(), String> {
    let addr = format!("127.0.0.1:{port}");
    let start = Instant::now();
    while start.elapsed() < timeout {
        if TcpStream::connect(&addr).is_ok() {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(400));
    }
    Err(format!(
        "Sidecar 启动超时：{port} 端口不可达。请检查编排服务是否已内嵌或本机 uv 环境"
    ))
}
