#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

use std::path::{Path, PathBuf};

#[cfg(target_os = "linux")]
use tauri::menu::MenuItem;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use tauri::menu::{Menu, MenuBuilder, SubmenuBuilder};
#[cfg(target_os = "linux")]
use tauri::Emitter;
#[cfg(target_os = "windows")]
use tauri::LogicalSize;
use tauri::{ipc::InvokeError, AppHandle, Manager};
use tauri_plugin_fs::FsExt;
#[cfg(target_os = "windows")]
use tauri_plugin_window_state::StateFlags;
mod evaluation_import;
mod plugins;
mod project_bundle;

#[cfg(target_os = "windows")]
const WINDOWS_MIN_WINDOW_WIDTH: f64 = 800.0;
#[cfg(target_os = "windows")]
const WINDOWS_MIN_WINDOW_HEIGHT: f64 = 600.0;

fn main() {
    // Fix $PATH on MacOS and Linux to include the bashrc/zshrc
    if let Err(err) = fix_path_env::fix() {
        eprintln!("Error fixing $PATH: {}", err);
    }

    std::env::remove_var("_VOLTA_TOOL_RECURSION");

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(create_window_state_plugin_builder().build())
        .invoke_handler(tauri::generate_handler![
            get_environment_variable,
            evaluation_import::read_legacy_evaluations,
            plugins::extract_package_plugin_tarball,
            allow_data_file_scope,
            read_relative_project_file,
            read_project_bundle
        ]);

    #[cfg(target_os = "macos")]
    let builder =
        builder
            .menu(create_macos_menu)
            .on_menu_event(|app, event| match event.id().as_ref() {
                "quit" => app.exit(0),
                _ => {}
            });

    #[cfg(target_os = "linux")]
    let builder = builder.menu(create_linux_menu).on_menu_event(|app, event| {
        let window = app
            .webview_windows()
            .into_values()
            .find(|window| window.is_focused().unwrap_or(false))
            .or_else(|| app.get_webview_window("main"));
        if let Some(window) = &window {
            let _ = window.emit("rivet://menu", event.id().as_ref());
        }
        match event.id().as_ref() {
            "toggle_devtools" => {
                if let Some(window) = window {
                    if window.is_devtools_open() {
                        window.close_devtools();
                    } else {
                        window.open_devtools();
                    }
                }
            }
            "quit" => app.exit(0),
            _ => {}
        }
    });

    builder
        .setup(|app| {
            if let Ok(path) = app.path().app_local_data_dir() {
                app.fs_scope().allow_directory(path, true)?;
            }

            #[cfg(target_os = "windows")]
            configure_windows_frameless_window(app)?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(target_os = "windows")]
fn create_window_state_plugin_builder() -> tauri_plugin_window_state::Builder {
    let mut state_flags = StateFlags::all();
    state_flags.remove(StateFlags::DECORATIONS);

    tauri_plugin_window_state::Builder::default().with_state_flags(state_flags)
}

#[cfg(not(target_os = "windows"))]
fn create_window_state_plugin_builder() -> tauri_plugin_window_state::Builder {
    tauri_plugin_window_state::Builder::default()
}

#[cfg(target_os = "windows")]
fn configure_windows_frameless_window(app: &mut tauri::App) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("main") {
        window.set_min_size(Some(LogicalSize {
            width: WINDOWS_MIN_WINDOW_WIDTH,
            height: WINDOWS_MIN_WINDOW_HEIGHT,
        }))?;
        window.set_decorations(false)?;
    }

    Ok(())
}

#[tauri::command]
fn get_environment_variable(name: &str) -> String {
    std::env::var(name).unwrap_or_default()
}

#[tauri::command]
async fn allow_data_file_scope(
    app_handle: AppHandle,
    project_file_path: String,
) -> Result<(), InvokeError> {
    let scope = app_handle.fs_scope();
    let project = PathBuf::from(project_file_path);
    if !scope.is_allowed(&project) {
        return Err(InvokeError::from(
            "Project path is outside the permitted filesystem scope.",
        ));
    }
    // Metadata and file identity checks can stall on a network volume.
    let data = tauri::async_runtime::spawn_blocking(move || checked_data_file_path(&project))
        .await
        .map_err(|_| InvokeError::from("Could not check the project data file."))?
        .map_err(InvokeError::from)?;
    scope.allow_file(data)?;
    Ok(())
}

fn checked_data_file_path(project: &Path) -> Result<PathBuf, &'static str> {
    if project.file_name().is_none()
        || project
            .extension()
            .is_some_and(|ext| !ext.eq_ignore_ascii_case("rivet-project"))
    {
        return Err("Invalid project file path. Choose a .rivet-project file.");
    }
    let data = project.with_extension("rivet-data");
    // A new Save As target may be absent. A directory, broken symlink or
    // unreadable entry must not be mistaken for a new file.
    let exists = |path: &Path| match path.symlink_metadata() {
        Ok(_) if path.is_file() => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        _ => Err("Could not access the project or its .rivet-data file."),
    };
    let project_exists = exists(project)?;
    let data_exists = exists(&data)?;
    if project_exists
        && data_exists
        && same_file::is_same_file(project, &data)
            .map_err(|_| "Could not compare the project and its .rivet-data file.")?
    {
        return Err("The project and its .rivet-data file point to the same file.");
    }
    Ok(data)
}

#[tauri::command]
async fn read_project_bundle(
    app_handle: AppHandle,
    project_file_path: String,
    bundle_manifest_path: Option<String>,
) -> Result<Option<project_bundle::NativeProjectBundle>, InvokeError> {
    let scope = app_handle.fs_scope();
    let selected = Path::new(&project_file_path);
    if !scope.is_allowed(selected) {
        return Err(InvokeError::from(
            "Project path is outside the permitted filesystem scope.",
        ));
    }
    if let Some(manifest) = &bundle_manifest_path {
        if !scope.is_allowed(Path::new(manifest)) {
            return Err(InvokeError::from(
                "Bundle manifest is outside the permitted filesystem scope. Reopen the bundle.",
            ));
        }
    }
    let bundle = tauri::async_runtime::spawn_blocking(move || {
        let selected = Path::new(&project_file_path);
        match bundle_manifest_path.as_deref() {
            Some(manifest) => {
                project_bundle::read_bundle_with_manifest(selected, Some(Path::new(manifest)))
            }
            None => project_bundle::read_bundle(selected),
        }
    })
    .await
    .map_err(|_| InvokeError::from("Bundle reader failed."))?
    .map_err(InvokeError::from)?;
    if let Some(bundle) = &bundle {
        // Permit only explicitly listed, contained files, never the whole parent directory.
        scope.allow_file(&bundle.manifest_path)?;
        for file in &bundle.files {
            scope.allow_file(&file.source_project_path)?;
        }
    }
    Ok(bundle)
}

#[tauri::command]
fn read_relative_project_file(
    relative_from: &str,
    project_file_path: &str,
) -> Result<String, InvokeError> {
    let mut source_dir = PathBuf::from(relative_from);
    source_dir.pop();

    if !Path::new(project_file_path)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("rivet-project"))
    {
        return Err(InvokeError::from("Invalid project file path"));
    }

    let full_path = source_dir.join(project_file_path);
    std::fs::read_to_string(full_path).map_err(|_| InvokeError::from("Failed to read file"))
}

#[cfg(target_os = "macos")]
fn create_macos_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let app_menu = SubmenuBuilder::new(app, "App")
        .text("quit", "Exit")
        .build()?;
    // Native Edit items route shortcuts to the focused Monaco/form editor.
    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    MenuBuilder::new(app)
        .item(&app_menu)
        .item(&edit_menu)
        .build()
}

#[cfg(target_os = "linux")]
fn create_linux_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, text: &str, accelerator: Option<&str>| {
        MenuItem::with_id(app, id, text, true, accelerator)
    };
    let app_menu = SubmenuBuilder::new(app, "App")
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .text("settings", "Settings...")
        .separator()
        .text("quit", "Quit")
        .build()?;
    let file_menu = SubmenuBuilder::new(app, "File")
        .item(&item("new_project", "New Project", Some("CmdOrCtrl+N"))?)
        .separator()
        .item(&item(
            "open_project",
            "Open Project...",
            Some("CmdOrCtrl+O"),
        )?)
        .separator()
        .item(&item("save_project", "Save Project", Some("CmdOrCtrl+S"))?)
        .item(&item(
            "save_project_as",
            "Save Project As...",
            Some("CmdOrCtrl+Shift+S"),
        )?)
        .separator()
        .item(&item(
            "export_graph",
            "Export Graph...",
            Some("CmdOrCtrl+Shift+E"),
        )?)
        .text("import_graph", "Import Graph...")
        .build()?;
    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let run_menu = SubmenuBuilder::new(app, "Run")
        .item(&item("run", "Run Graph", Some("CmdOrCtrl+Enter"))?)
        .text("clear_outputs", "Clear Outputs")
        .build()?;
    let view_menu = SubmenuBuilder::new(app, "View").fullscreen().build()?;
    let debug_menu = SubmenuBuilder::new(app, "Debug")
        .item(&item("remote_debugger", "Remote Debugger...", Some("F5"))?)
        .item(&item(
            "load_recording",
            "Load Recording...",
            Some("CmdOrCtrl+Shift+O"),
        )?)
        .build()?;
    let window_menu = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .build()?;
    let help_menu = SubmenuBuilder::new(app, "Help")
        .text("get_help", "Get Help")
        .item(&item(
            "toggle_devtools",
            "Toggle Developer Tools",
            Some("CmdOrCtrl+Shift+I"),
        )?)
        .build()?;
    MenuBuilder::new(app)
        .items(&[
            &app_menu,
            &file_menu,
            &edit_menu,
            &run_menu,
            &view_menu,
            &debug_menu,
            &window_menu,
            &help_menu,
        ])
        .build()
}

#[cfg(test)]
mod tests {
    use super::checked_data_file_path;
    use std::{fs, path::Path};

    #[test]
    fn project_and_data_must_be_distinct_files() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("Book.v2.RIVET-PROJECT");
        let data = dir.path().join("Book.v2.rivet-data");
        assert_eq!(checked_data_file_path(&project).unwrap(), data);
        assert_eq!(
            checked_data_file_path(&dir.path().join("Book")).unwrap(),
            dir.path().join("Book.rivet-data")
        );
        assert!(checked_data_file_path(Path::new("")).is_err());
        assert!(checked_data_file_path(&data).is_err());
        fs::write(&project, "original").unwrap();
        fs::create_dir(&data).unwrap();
        assert!(checked_data_file_path(&project).is_err());
        fs::remove_dir(&data).unwrap();
        fs::hard_link(&project, &data).unwrap();
        assert!(checked_data_file_path(&project)
            .unwrap_err()
            .contains("same file"));
        fs::remove_file(&data).unwrap();
        fs::write(&data, "separate").unwrap();
        assert_eq!(checked_data_file_path(&project).unwrap(), data);
    }
}
