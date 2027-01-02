use std::io::Read;

use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{AppHandle, Manager, Wry};

#[cfg(target_os = "android")]
const PLUGIN_PACKAGE: &str = "dev.jerryworld.pagefolio";

/// 휴대폰은 파일을 경로로 열 수 없어, 시스템이 허락한 주소(content://)를 Kotlin 쪽에서 다룬다
struct Documents(PluginHandle<Wry>);

fn documents_plugin() -> TauriPlugin<Wry> {
    Builder::new("documents")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            app.manage(Documents(api.register_android_plugin(PLUGIN_PACKAGE, "DocumentsPlugin")?));
            Ok(())
        })
        .build()
}

async fn call<T: DeserializeOwned>(app: &AppHandle, command: &str, payload: Value) -> Result<T, String> {
    let handle = app.state::<Documents>().0.clone();
    handle.run_mobile_plugin_async(command, payload).await.map_err(|error| error.to_string())
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Result<Value, String> {
    call(&app, "pickFolder", json!({})).await
}

#[tauri::command]
async fn open_downloads(app: AppHandle) -> Result<Value, String> {
    call(&app, "openDownloads", json!({})).await
}

#[tauri::command]
async fn pick_file(app: AppHandle) -> Result<Value, String> {
    call(&app, "pickFile", json!({})).await
}

#[tauri::command]
async fn list_folder(app: AppHandle, uri: String) -> Result<Value, String> {
    call(&app, "listFolder", json!({ "uri": uri })).await
}

#[tauri::command]
async fn forget_folder(app: AppHandle, uri: String) -> Result<Value, String> {
    call(&app, "forgetFolder", json!({ "uri": uri })).await
}

#[tauri::command]
async fn take_opened(app: AppHandle) -> Result<Value, String> {
    call(&app, "takeOpened", json!({})).await
}

#[tauri::command]
async fn set_bars(app: AppHandle, dark: bool, color: String) -> Result<Value, String> {
    call(&app, "setBars", json!({ "dark": dark, "color": color })).await
}

#[tauri::command]
async fn leave_app(app: AppHandle) -> Result<Value, String> {
    call(&app, "leave", json!({})).await
}

#[derive(serde::Deserialize)]
struct OpenedDescriptor {
    descriptor: i32,
}

// 파일을 통째로 JSON 에 담아 넘기면 큰 PDF 에서 느리므로, 연 파일 번호만 받아 여기서 읽는다
#[tauri::command]
async fn read_document(app: AppHandle, uri: String) -> Result<tauri::ipc::Response, String> {
    let opened: OpenedDescriptor = call(&app, "openDocument", json!({ "uri": uri })).await?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        use std::os::fd::FromRawFd;
        // SAFETY: Kotlin 쪽이 detachFd 로 소유권을 넘긴 번호라 여기서만 닫는다
        let mut file = unsafe { std::fs::File::from_raw_fd(opened.descriptor) };
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).map(|_| bytes)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(documents_plugin())
        .invoke_handler(tauri::generate_handler![
            pick_folder,
            open_downloads,
            pick_file,
            list_folder,
            forget_folder,
            take_opened,
            set_bars,
            leave_app,
            read_document
        ])
        .run(tauri::generate_context!())
        .expect("PageFolio 를 시작하지 못했습니다");
}
