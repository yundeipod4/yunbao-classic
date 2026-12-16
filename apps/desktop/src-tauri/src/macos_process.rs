use std::path::Path;
use std::process::Command;

#[cfg(any(not(debug_assertions), test))]
pub(super) fn lock_instance(executable: &Path) -> std::io::Result<Option<std::fs::File>> {
    let file = std::fs::File::open(executable)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(error)) => Err(error),
    }
}

// BSD ps 'comm' is the executable path and excludes command-line arguments.
fn matching_pid(row: &str, executable: &Path) -> Option<u32> {
    let (pid, path) = row.trim_start().split_once(char::is_whitespace)?;
    if Path::new(path.trim_start()) != executable {
        return None;
    }
    pid.parse().ok()
}

pub(super) fn signal_executable(executable: &Path, signal: &str, restrict_to: Option<&[u32]>) {
    let Ok(output) = Command::new("/bin/ps")
        .args(["-axww", "-o", "pid=,comm="])
        .output()
    else {
        return;
    };
    for pid in String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| matching_pid(line, executable))
    {
        if restrict_to.is_none_or(|pids| pids.contains(&pid)) {
            let _ = Command::new("/bin/kill")
                .args([signal, &pid.to_string()])
                .status();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lock_lasts_until_the_owner_exits() {
        let executable = std::env::current_exe().unwrap();
        let first = lock_instance(&executable).unwrap().unwrap();
        assert!(lock_instance(&executable).unwrap().is_none());
        drop(first);
        assert!(lock_instance(&executable).unwrap().is_some());
    }

    #[test]
    fn cleanup_matches_only_the_full_executable_including_spaces() {
        let executable = Path::new("/Applications/云宝 工作台.app/Contents/MacOS/orchestrator");
        assert_eq!(
            matching_pid(&format!("  418  {}", executable.display()), executable),
            Some(418)
        );
        assert_eq!(matching_pid(" 418 /bin/zsh", executable), None);
        assert_eq!(
            matching_pid(&format!(" 418 {}-backup", executable.display()), executable),
            None
        );
    }
}
