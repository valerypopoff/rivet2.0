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
mod evaluation_store;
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
            evaluation_store::evaluation_store_get,
            evaluation_store::evaluation_store_set,
            evaluation_store::evaluation_store_delete,
            evaluation_store::evaluation_store_apply_batch,
            evaluation_store::evaluation_store_migration_completed,
            evaluation_store::evaluation_store_import_legacy,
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
fn allow_data_file_scope(
    app_handle: AppHandle,
    project_file_path: &str,
) -> Result<(), InvokeError> {
    let scope = app_handle.fs_scope();

    let folder_path = Path::new(project_file_path).parent().unwrap();
    let file_name_no_extension = Path::new(project_file_path)
        .file_stem()
        .unwrap()
        .to_str()
        .unwrap();
    let data_file_path = folder_path.join(format!("{}.rivet-data", file_name_no_extension));

    scope.allow_file(&data_file_path)?;

    Ok(())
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

    if project_file_path.ends_with(".rivet-project") == false {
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
