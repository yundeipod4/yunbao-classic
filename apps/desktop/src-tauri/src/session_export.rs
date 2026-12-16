use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

fn dialog_labels(format: Option<&str>) -> Result<(&'static str, &'static str, &'static str), String> {
    match format {
        None | Some("markdown") => Ok(("导出对话为 Markdown", "Markdown", "md")),
        Some("svg") => Ok(("导出图表为 SVG", "SVG", "svg")),
        Some(_) => Err("不支持的导出格式".into()),
    }
}

/// The webview supplies text, never a destination path. Cancellation writes nothing.
#[tauri::command]
pub async fn clutch_export_session_markdown(
    app: AppHandle,
    window: WebviewWindow,
    filename: String,
    content: String,
    format: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let name = std::path::Path::new(&filename)
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("导出文件名无效")?;
        let (title, label, extension) = dialog_labels(format.as_deref())?;
        let selected = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title(title)
            .set_file_name(name)
            .add_filter(label, &[extension])
            .blocking_save_file();
        let Some(selected) = selected else {
            return Ok(None);
        };
        let path = selected.into_path().map_err(|error| error.to_string())?;
        std::fs::write(&path, content).map_err(|error| format!("导出失败：{error}"))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::dialog_labels;

    #[test]
    fn svg_uses_its_own_filter_and_unknown_formats_are_rejected() {
        assert_eq!(dialog_labels(Some("svg")).unwrap(), ("导出图表为 SVG", "SVG", "svg"));
        assert_eq!(dialog_labels(None).unwrap().2, "md");
        assert!(dialog_labels(Some("html")).is_err());
    }
}
