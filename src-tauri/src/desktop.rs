use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::default_app;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use tauri::menu::{IsMenuItem, Menu, MenuItem, MenuItemBuilder, PredefinedMenuItem, Submenu, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};

const WIKILINK_SEARCH_DEPTH: usize = 6;
const WIKILINK_ANCESTOR_LEVELS: usize = 4;
const TREE_ENTRY_LIMIT: usize = 30_000;
const DOCUMENT_EXTENSIONS: [&str; 6] = ["md", "markdown", "mdown", "mkd", "mdx", "pdf"];
const IGNORED_DIRECTORIES: [&str; 5] = ["node_modules", "target", "dist", "build", "__pycache__"];

#[derive(Default, Clone, serde::Serialize, serde::Deserialize)]
struct OpenRequest {
    files: Vec<String>,
    folder: Option<String>,
}

#[derive(Default)]
struct OpenQueue {
    ready: bool,
    pending: OpenRequest,
    /** 새 창이 화면 준비를 마치면 가져갈 파일·폴더(창 이름별) */
    windows: HashMap<String, OpenRequest>,
}

struct FileWatcher {
    watcher: RecommendedWatcher,
    /** 파일별로 몇 개의 탭(여러 창 포함)이 보고 있는지 - 0 이 되어야 감시를 푼다 */
    files: HashMap<PathBuf, usize>,
    directories: HashMap<PathBuf, usize>,
}

struct AppState {
    queue: Mutex<OpenQueue>,
    watcher: Mutex<Option<FileWatcher>>,
    /** 창마다 연 폴더 감시(창 이름별) */
    folder_watchers: Mutex<HashMap<String, RecommendedWatcher>>,
    window_counter: AtomicUsize,
    /** 저장하지 않은 편집이 있는 창(이름) - ⌘Q 로 끌 때 먼저 묻는다 */
    dirty_windows: Mutex<HashSet<String>>,
}

const MAIN_WINDOW: &str = "main";
const NEW_WINDOW_OFFSET: f64 = 32.0;

// 메뉴·단축키·Finder 에서 온 파일은 지금 앞에 있는 창으로 보낸다(없으면 첫 창, 그것도 없으면 아무 창)
fn target_window(app: &AppHandle) -> Option<WebviewWindow> {
    let windows = app.webview_windows();
    windows
        .values()
        .find(|window| window.is_focused().unwrap_or(false))
        .or_else(|| windows.get(MAIN_WINDOW))
        .or_else(|| windows.values().next())
        .cloned()
}

fn is_document(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| DOCUMENT_EXTENSIONS.contains(&extension.to_lowercase().as_str()))
        .unwrap_or(false)
}

fn open_request_from(candidates: impl IntoIterator<Item = PathBuf>) -> OpenRequest {
    let mut request = OpenRequest::default();
    for path in candidates.into_iter().filter_map(|candidate| fs::canonicalize(candidate).ok()) {
        let text = path.to_string_lossy().into_owned();
        if path.is_dir() {
            request.folder = Some(text);
        } else if path.is_file() {
            request.files.push(text);
        }
    }
    request
}

fn open_request_from_args(arguments: impl IntoIterator<Item = String>) -> OpenRequest {
    open_request_from(
        arguments
            .into_iter()
            .filter(|argument| !argument.starts_with('-'))
            .map(PathBuf::from),
    )
}

fn focus_window(window: &WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.set_focus();
}

// 웹 화면이 준비되기 전에 들어온 파일·폴더는 모아 두었다가 frontend_ready 때 넘긴다(콜드 스타트 때 첫 파일이 사라지는 것 방지)
fn deliver(app: &AppHandle, request: OpenRequest) {
    if request.files.is_empty() && request.folder.is_none() {
        return;
    }
    let state = app.state::<AppState>();
    let mut queue = state.queue.lock().unwrap();
    if queue.ready {
        drop(queue);
        if let Some(window) = target_window(app) {
            let _ = app.emit_to(window.label(), "open-request", request);
            focus_window(&window);
        }
    } else {
        queue.pending.files.extend(request.files);
        if request.folder.is_some() {
            queue.pending.folder = request.folder;
        }
    }
}

#[tauri::command]
fn default_app_status(app: AppHandle) -> default_app::DefaultAppStatus {
    default_app::status(&app.config().identifier)
}

#[tauri::command]
fn make_default_app(app: AppHandle) -> Result<default_app::DefaultAppStatus, String> {
    default_app::make_default(&app.config().identifier)
}

#[tauri::command]
fn classify_paths(paths: Vec<String>) -> OpenRequest {
    open_request_from(paths.into_iter().map(PathBuf::from))
}

#[tauri::command]
fn frontend_ready(window: WebviewWindow, state: State<AppState>) -> OpenRequest {
    let mut queue = state.queue.lock().unwrap();
    if window.label() != MAIN_WINDOW {
        return queue.windows.remove(window.label()).unwrap_or_default();
    }
    queue.ready = true;
    std::mem::take(&mut queue.pending)
}

// 새 창은 같은 프로세스 안에 만든다(파일 감시·메뉴·Finder 연결을 함께 쓴다). 윈도우에서 동기 명령으로 창을 만들면 멈추므로 async
#[tauri::command]
async fn new_window(app: AppHandle, state: State<'_, AppState>, request: OpenRequest) -> Result<String, String> {
    let number = state.window_counter.fetch_add(1, Ordering::SeqCst) + 1;
    let label = format!("window-{number}");
    state.queue.lock().unwrap().windows.insert(label.clone(), request);
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .title("PageFolio")
        .inner_size(1100.0, 800.0)
        .min_inner_size(520.0, 360.0);
    #[cfg(target_os = "macos")]
    {
        builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    }
    if let Some(current) = target_window(&app) {
        if let (Ok(position), Ok(scale)) = (current.outer_position(), current.scale_factor()) {
            builder = builder.position(
                f64::from(position.x) / scale + NEW_WINDOW_OFFSET,
                f64::from(position.y) / scale + NEW_WINDOW_OFFSET,
            );
        }
    }
    builder.build().map_err(|error| error.to_string())?;
    Ok(label)
}

#[derive(serde::Serialize)]
struct TreeNode {
    name: String,
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    children: Option<Vec<TreeNode>>,
}

fn is_ignored_name(name: &str) -> bool {
    name.starts_with('.') || IGNORED_DIRECTORIES.contains(&name)
}

/** 설정 화면의 폴더 트리 옵션 - 숨김 항목 표시, 트리에서 뺄 폴더 이름 */
#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct TreeOptions {
    show_hidden: bool,
    ignored: Vec<String>,
}

impl Default for TreeOptions {
    fn default() -> Self {
        Self { show_hidden: false, ignored: IGNORED_DIRECTORIES.iter().map(|name| name.to_string()).collect() }
    }
}

impl TreeOptions {
    fn skips(&self, name: &str) -> bool {
        (!self.show_hidden && name.starts_with('.')) || self.ignored.iter().any(|ignored| ignored == name)
    }
}

// 마크다운·PDF 가 하나도 없는 폴더는 트리에서 뺀다. 심볼릭 링크 폴더는 순환을 막으려고 따라가지 않는다
fn build_tree(directory: &Path, options: &TreeOptions, budget: &mut usize) -> Vec<TreeNode> {
    let Ok(entries) = fs::read_dir(directory) else {
        return Vec::new();
    };
    let mut folders = Vec::new();
    let mut files = Vec::new();
    for entry in entries.flatten() {
        if *budget == 0 {
            break;
        }
        *budget -= 1;
        let name = entry.file_name().to_string_lossy().into_owned();
        if options.skips(&name) {
            continue;
        }
        let Ok(file_type) = entry.file_type() else { continue };
        let path = entry.path();
        if file_type.is_dir() {
            let children = build_tree(&path, options, budget);
            if !children.is_empty() {
                folders.push(TreeNode { name, path: path.to_string_lossy().into_owned(), children: Some(children) });
            }
        } else if (file_type.is_file() || file_type.is_symlink()) && is_document(&path) {
            files.push(TreeNode { name, path: path.to_string_lossy().into_owned(), children: None });
        }
    }
    let by_name = |left: &TreeNode, right: &TreeNode| left.name.to_lowercase().cmp(&right.name.to_lowercase());
    folders.sort_by(by_name);
    files.sort_by(by_name);
    folders.extend(files);
    folders
}

#[tauri::command]
async fn list_document_tree(root: String, options: Option<TreeOptions>) -> Result<Vec<TreeNode>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(root);
        if !root.is_dir() {
            return Err("폴더를 찾을 수 없습니다".to_string());
        }
        let mut budget = TREE_ENTRY_LIMIT;
        Ok(build_tree(&root, &options.unwrap_or_default(), &mut budget))
    })
    .await
    .map_err(|error| error.to_string())?
}

// 폴더 안에서 파일이 생기거나 지워지거나 이름이 바뀌면 트리를 다시 그리도록 알린다(내용 변경은 file-changed 가 맡는다)
#[tauri::command]
fn watch_folder(app: AppHandle, window: WebviewWindow, state: State<AppState>, root: String) -> Result<(), String> {
    let handle = app.clone();
    let event_root = root.clone();
    let label = window.label().to_string();
    let target = label.clone();
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        let Ok(event) = result else { return };
        let structural = matches!(
            event.kind,
            notify::EventKind::Create(_)
                | notify::EventKind::Remove(_)
                | notify::EventKind::Modify(notify::event::ModifyKind::Name(_))
        );
        let relevant = event.paths.iter().any(|path| {
            !path.components().any(|component| is_ignored_name(&component.as_os_str().to_string_lossy()))
        });
        if structural && relevant {
            let _ = handle.emit_to(target.as_str(), "folder-changed", event_root.clone());
        }
    })
    .map_err(|error| error.to_string())?;
    watcher
        .watch(Path::new(&root), RecursiveMode::Recursive)
        .map_err(|error| error.to_string())?;
    state.folder_watchers.lock().unwrap().insert(label, watcher);
    Ok(())
}

#[tauri::command]
fn unwatch_folder(window: WebviewWindow, state: State<AppState>) {
    state.folder_watchers.lock().unwrap().remove(window.label());
}

// 편집 저장 - 같은 폴더의 임시 파일에 다 쓴 뒤 바꿔치기해 쓰는 도중 실패해도 원본이 깨지지 않게 한다. 원래 권한은 유지
#[tauri::command]
fn write_text(path: String, text: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    let directory = target.parent().ok_or("저장할 폴더를 알 수 없습니다")?;
    let name = target.file_name().ok_or("파일 이름을 알 수 없습니다")?.to_string_lossy().into_owned();
    let temporary = directory.join(format!(".{name}.mdfolio-save"));
    fs::write(&temporary, text.as_bytes()).map_err(|error| error.to_string())?;
    if let Ok(metadata) = fs::metadata(&target) {
        let _ = fs::set_permissions(&temporary, metadata.permissions());
    }
    fs::rename(&temporary, &target).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        error.to_string()
    })
}

#[tauri::command]
fn set_window_dirty(window: WebviewWindow, state: State<AppState>, dirty: bool) {
    let mut windows = state.dirty_windows.lock().unwrap();
    if dirty {
        windows.insert(window.label().to_string());
    } else {
        windows.remove(window.label());
    }
}

// 업데이트 후 다시 시작하기 전에, 이 창 말고 저장하지 않은 창이 있는지 본다
#[tauri::command]
fn other_dirty_windows(window: WebviewWindow, state: State<AppState>) -> usize {
    let windows = state.dirty_windows.lock().unwrap();
    windows.iter().filter(|label| label.as_str() != window.label()).count()
}

// ⌘Q - 저장하지 않은 창이 있으면 그 창들에 닫기 확인을 띄우고(모두 닫히면 앱이 끝난다), 없으면 바로 끈다
fn request_quit(app: &AppHandle) {
    let dirty: Vec<String> = app.state::<AppState>().dirty_windows.lock().unwrap().iter().cloned().collect();
    if dirty.is_empty() {
        app.exit(0);
        return;
    }
    for label in dirty {
        if let Some(window) = app.get_webview_window(&label) {
            focus_window(&window);
            let _ = app.emit_to(label.as_str(), "confirm-close", ());
        }
    }
}

#[tauri::command]
fn read_text(path: String) -> Result<String, String> {
    fs::read(&path)
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .map_err(|error| error.to_string())
}

// 큰 파일을 JSON 숫자 배열로 바꾸지 않고 그대로 넘긴다
#[tauri::command(async)]
fn read_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    fs::read(&path).map(tauri::ipc::Response::new).map_err(|error| error.to_string())
}

#[tauri::command]
fn path_exists(path: String) -> bool {
    Path::new(&path).is_file()
}

fn create_watcher(app: &AppHandle) -> notify::Result<FileWatcher> {
    let handle = app.clone();
    let watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        let Ok(event) = result else { return };
        let state = handle.state::<AppState>();
        let changed: Vec<String> = {
            let guard = state.watcher.lock().unwrap();
            let Some(file_watcher) = guard.as_ref() else { return };
            event
                .paths
                .iter()
                .filter(|path| file_watcher.files.contains_key(*path))
                .map(|path| path.to_string_lossy().into_owned())
                .collect()
        };
        for path in changed {
            let _ = handle.emit("file-changed", path);
        }
    })?;
    Ok(FileWatcher {
        watcher,
        files: HashMap::new(),
        directories: HashMap::new(),
    })
}

// 편집기는 저장할 때 임시 파일로 바꿔치기하는 경우가 많아, 파일이 아니라 상위 폴더를 감시한다
#[tauri::command]
fn watch_file(app: AppHandle, state: State<AppState>, path: String) -> Result<(), String> {
    let file = PathBuf::from(&path);
    let Some(directory) = file.parent().map(Path::to_path_buf) else {
        return Ok(());
    };
    let mut guard = state.watcher.lock().unwrap();
    if guard.is_none() {
        *guard = Some(create_watcher(&app).map_err(|error| error.to_string())?);
    }
    let file_watcher = guard.as_mut().unwrap();
    let viewers = file_watcher.files.entry(file).or_insert(0);
    *viewers += 1;
    if *viewers > 1 {
        return Ok(());
    }
    let count = file_watcher.directories.entry(directory.clone()).or_insert(0);
    if *count == 0 {
        file_watcher
            .watcher
            .watch(&directory, RecursiveMode::NonRecursive)
            .map_err(|error| error.to_string())?;
    }
    *count += 1;
    Ok(())
}

#[tauri::command]
fn unwatch_file(state: State<AppState>, path: String) {
    let file = PathBuf::from(&path);
    let mut guard = state.watcher.lock().unwrap();
    let Some(file_watcher) = guard.as_mut() else { return };
    let Some(viewers) = file_watcher.files.get_mut(&file) else { return };
    *viewers -= 1;
    if *viewers > 0 {
        return;
    }
    file_watcher.files.remove(&file);
    let Some(directory) = file.parent().map(Path::to_path_buf) else { return };
    if let Some(count) = file_watcher.directories.get_mut(&directory) {
        *count -= 1;
        if *count == 0 {
            file_watcher.directories.remove(&directory);
            let _ = file_watcher.watcher.unwatch(&directory);
        }
    }
}

fn find_in_tree(root: &Path, file_name: &str, depth: usize) -> Option<PathBuf> {
    let candidate = root.join(file_name);
    if candidate.is_file() {
        return Some(candidate);
    }
    if depth == 0 {
        return None;
    }
    let mut directories: Vec<PathBuf> = fs::read_dir(root)
        .ok()?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .map(|name| !name.starts_with('.') && name != "node_modules" && name != "target")
                .unwrap_or(false)
        })
        .collect();
    directories.sort();
    directories
        .iter()
        .find_map(|directory| find_in_tree(directory, file_name, depth - 1))
}

fn is_vault_root(directory: &Path) -> bool {
    directory.join(".obsidian").is_dir() || directory.join(".git").exists()
}

// [[이름]] 은 같은 폴더부터 찾고, 없으면 상위 폴더로 올라가며(볼트·저장소 루트에서 멈춤) 하위 폴더까지 찾는다
#[tauri::command]
fn resolve_wikilink(from: String, target: String) -> Option<String> {
    let target = target.trim();
    if target.is_empty() {
        return None;
    }
    let file_names: Vec<String> = if Path::new(target).extension().is_some() {
        vec![target.to_string()]
    } else {
        vec![format!("{target}.md"), format!("{target}.markdown")]
    };
    let mut directory = Path::new(&from).parent()?.to_path_buf();
    for _ in 0..=WIKILINK_ANCESTOR_LEVELS {
        for file_name in &file_names {
            if let Some(found) = find_in_tree(&directory, file_name, WIKILINK_SEARCH_DEPTH) {
                return Some(found.to_string_lossy().into_owned());
            }
        }
        if is_vault_root(&directory) {
            break;
        }
        match directory.parent() {
            Some(parent) => directory = parent.to_path_buf(),
            None => break,
        }
    }
    None
}

fn menu_item(app: &AppHandle, id: &str, label: &str, accelerator: Option<&str>) -> tauri::Result<MenuItem<Wry>> {
    let builder = MenuItemBuilder::with_id(id, label);
    match accelerator {
        Some(accelerator) => builder.accelerator(accelerator).build(app),
        None => builder.build(app),
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let reveal_label = if cfg!(target_os = "macos") { "Finder에서 보기" } else { "폴더에서 보기" };

    let file_menu = SubmenuBuilder::new(app, "파일")
        .item(&menu_item(app, "new-tab", "새 탭", Some("CmdOrCtrl+T"))?)
        .item(&menu_item(app, "new-window", "새 창", Some("CmdOrCtrl+N"))?)
        .item(&menu_item(app, "move-tab-new-window", "새 창으로 이동", Some("CmdOrCtrl+Shift+N"))?)
        .separator()
        .item(&menu_item(app, "open", "열기…", Some("CmdOrCtrl+O"))?)
        .item(&menu_item(app, "save", "저장", Some("CmdOrCtrl+S"))?)
        .item(&menu_item(app, "open-folder", "폴더 열기…", Some("CmdOrCtrl+Alt+O"))?)
        .item(&menu_item(app, "recent-files", "최근 연 파일…", Some("CmdOrCtrl+P"))?)
        .item(&menu_item(app, "close-folder", "폴더 닫기", None)?)
        .separator()
        .item(&menu_item(app, "reopen-closed", "닫은 탭 다시 열기", Some("CmdOrCtrl+Shift+T"))?)
        .separator()
        .item(&menu_item(app, "close-tab", "탭 닫기", Some("CmdOrCtrl+W"))?)
        .separator()
        .item(&menu_item(app, "reveal", reveal_label, Some("CmdOrCtrl+Shift+R"))?)
        .item(&menu_item(app, "copy-path", "파일 경로 복사", Some("CmdOrCtrl+Alt+C"))?);
    // macOS 는 앱 메뉴에 설정이 있고, 윈도우·리눅스는 파일 메뉴 끝에 둔다
    let file_menu = if cfg!(target_os = "macos") {
        file_menu.build()?
    } else {
        file_menu
            .separator()
            .item(&menu_item(app, "check-update", "업데이트 확인…", None)?)
            .item(&menu_item(app, "settings", "설정…", Some("CmdOrCtrl+Comma"))?)
            .build()?
    };

    let edit_menu = SubmenuBuilder::new(app, "편집")
        .item(&PredefinedMenuItem::undo(app, Some("실행 취소"))?)
        .item(&PredefinedMenuItem::redo(app, Some("실행 복귀"))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some("잘라내기"))?)
        .item(&PredefinedMenuItem::copy(app, Some("복사하기"))?)
        .item(&PredefinedMenuItem::paste(app, Some("붙여넣기"))?)
        .item(&PredefinedMenuItem::select_all(app, Some("전체 선택"))?)
        .separator()
        .item(&menu_item(app, "find", "찾기…", Some("CmdOrCtrl+F"))?)
        .item(&menu_item(app, "find-next", "다음 찾기", Some("CmdOrCtrl+G"))?)
        .item(&menu_item(app, "find-previous", "이전 찾기", Some("CmdOrCtrl+Shift+G"))?)
        .build()?;

    let theme_menu = SubmenuBuilder::new(app, "테마")
        .item(&menu_item(app, "theme-auto", "시스템", None)?)
        .item(&menu_item(app, "theme-light", "라이트", None)?)
        .item(&menu_item(app, "theme-dark", "다크", None)?)
        .separator()
        .item(&menu_item(app, "theme-cycle", "테마 전환", Some("CmdOrCtrl+Shift+L"))?)
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "보기")
        .item(&menu_item(app, "toggle-edit", "편집 모드", Some("CmdOrCtrl+E"))?)
        .separator()
        .item(&menu_item(app, "toggle-sidebar", "사이드바", Some("CmdOrCtrl+B"))?)
        .item(&menu_item(app, "focus-tree", "폴더 트리로 이동", Some("CmdOrCtrl+F1"))?)
        .item(&menu_item(app, "reveal-in-sidebar", "사이드바에서 현재 파일 표시", Some("CmdOrCtrl+Shift+E"))?)
        .separator()
        .item(&menu_item(app, "reload", "새로 고침", Some("CmdOrCtrl+R"))?)
        .separator()
        .item(&menu_item(app, "layout-picker", "배치 고르기…", Some("CmdOrCtrl+Alt+L"))?)
        .item(&menu_item(app, "layout-lock", "배치 잠금/해제", None)?)
        .item(&menu_item(app, "split", "칸 추가", Some("CmdOrCtrl+Backslash"))?)
        .item(&menu_item(app, "split-left", "왼쪽에 칸 추가", None)?)
        .item(&menu_item(app, "unsplit", "칸 합치기", Some("CmdOrCtrl+Shift+Backslash"))?)
        .item(&menu_item(app, "split-orientation", "좌우 / 상하 전환", Some("CmdOrCtrl+Alt+Backslash"))?)
        .item(&menu_item(app, "pane-next", "다음 칸", Some("CmdOrCtrl+Alt+Right"))?)
        .item(&menu_item(app, "pane-previous", "이전 칸", Some("CmdOrCtrl+Alt+Left"))?)
        .item(&menu_item(app, "move-tab-next-pane", "탭을 다음 칸으로", Some("CmdOrCtrl+Alt+Shift+Right"))?)
        .item(&menu_item(app, "move-tab-previous-pane", "탭을 이전 칸으로", Some("CmdOrCtrl+Alt+Shift+Left"))?)
        .separator()
        .item(&menu_item(app, "tab-next", "다음 탭", Some("CmdOrCtrl+Shift+BracketRight"))?)
        .item(&menu_item(app, "tab-previous", "이전 탭", Some("CmdOrCtrl+Shift+BracketLeft"))?)
        .separator()
        .item(&menu_item(app, "outline", "목차 보기", Some("CmdOrCtrl+Shift+O"))?)
        .separator()
        .item(&menu_item(app, "zoom-in", "확대", Some("CmdOrCtrl+Equal"))?)
        .item(&menu_item(app, "zoom-out", "축소", Some("CmdOrCtrl+Minus"))?)
        .item(&menu_item(app, "zoom-reset", "실제 크기", Some("CmdOrCtrl+0"))?)
        .separator()
        .item(&theme_menu)
        .separator()
        .item(&menu_item(app, "shortcuts", "단축키 보기", Some("CmdOrCtrl+Slash"))?)
        .build()?;

    let mut submenus: Vec<Submenu<Wry>> = Vec::new();
    if cfg!(target_os = "macos") {
        submenus.push(
            SubmenuBuilder::new(app, "PageFolio")
                .item(&PredefinedMenuItem::about(app, Some("PageFolio에 관하여"), None)?)
                .item(&menu_item(app, "check-update", "업데이트 확인…", None)?)
                .separator()
                .item(&menu_item(app, "settings", "설정…", Some("CmdOrCtrl+Comma"))?)
                .separator()
                .item(&PredefinedMenuItem::services(app, Some("서비스"))?)
                .separator()
                .item(&PredefinedMenuItem::hide(app, Some("PageFolio 가리기"))?)
                .item(&PredefinedMenuItem::hide_others(app, Some("기타 가리기"))?)
                .item(&PredefinedMenuItem::show_all(app, Some("모두 보기"))?)
                .separator()
                .item(&menu_item(app, "quit", "PageFolio 종료", Some("CmdOrCtrl+Q"))?)
                .build()?,
        );
    }
    submenus.push(file_menu);
    submenus.push(edit_menu);
    submenus.push(view_menu);
    if cfg!(target_os = "macos") {
        submenus.push(
            SubmenuBuilder::new(app, "윈도우")
                .item(&PredefinedMenuItem::minimize(app, Some("최소화"))?)
                .item(&PredefinedMenuItem::maximize(app, Some("확대/축소"))?)
                .item(&PredefinedMenuItem::fullscreen(app, Some("전체 화면"))?)
                .build()?,
        );
    }
    let references: Vec<&dyn IsMenuItem<Wry>> = submenus.iter().map(|submenu| submenu as &dyn IsMenuItem<Wry>).collect();
    Menu::with_items(app, &references)
}

pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(any(target_os = "macos", windows, target_os = "linux"))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            deliver(app, open_request_from_args(argv.into_iter().skip(1)));
            if let Some(window) = target_window(app) {
                focus_window(&window);
            }
        }));
    }

    let app = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(AppState {
            queue: Mutex::new(OpenQueue::default()),
            watcher: Mutex::new(None),
            folder_watchers: Mutex::new(HashMap::new()),
            window_counter: AtomicUsize::new(0),
            dirty_windows: Mutex::new(HashSet::new()),
        })
        .setup(|app| {
            let handle = app.handle().clone();
            app.set_menu(build_menu(&handle)?)?;
            app.on_menu_event(|app, event| {
                if event.id().0 == "quit" {
                    request_quit(app);
                    return;
                }
                if let Some(window) = target_window(app) {
                    let _ = app.emit_to(window.label(), "menu", event.id().0.clone());
                }
            });
            deliver(&handle, open_request_from_args(std::env::args().skip(1)));
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let state = window.app_handle().state::<AppState>();
                state.folder_watchers.lock().unwrap().remove(window.label());
                state.dirty_windows.lock().unwrap().remove(window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            frontend_ready,
            other_dirty_windows,
            read_text,
            path_exists,
            watch_file,
            unwatch_file,
            resolve_wikilink,
            list_document_tree,
            read_bytes,
            classify_paths,
            watch_folder,
            unwatch_folder,
            new_window,
            default_app_status,
            make_default_app,
            write_text,
            set_window_dirty
        ])
        .build(tauri::generate_context!())
        .expect("PageFolio 를 시작하지 못했습니다");

    #[cfg(target_os = "macos")]
    let mut restarting = false;
    app.run(move |_app, _event| {
        #[cfg(target_os = "macos")]
        match &_event {
            tauri::RunEvent::Opened { urls } => {
                let paths = urls.iter().filter_map(|url| url.to_file_path().ok());
                deliver(_app, open_request_from(paths));
            }
            tauri::RunEvent::ExitRequested { code, .. } => restarting = *code == Some(tauri::RESTART_EXIT_CODE),
            // 다시 시작할 때는 지금 경로로 새 앱을 띄우므로 이름을 바꾸면 안 된다
            tauri::RunEvent::Exit if !restarting => {
                if let Ok(executable) = std::env::current_exe() {
                    crate::renamed_app::adopt_new_name(&executable);
                }
            }
            _ => {}
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temporary_tree(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("mdfolio-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("notes/deep")).unwrap();
        fs::create_dir_all(root.join(".obsidian")).unwrap();
        fs::write(root.join("notes/current.md"), "# current").unwrap();
        fs::write(root.join("notes/deep/target.md"), "# target").unwrap();
        fs::write(root.join("top.md"), "# top").unwrap();
        root
    }

    #[test]
    fn wikilink_resolves_from_subfolder_and_vault_root() {
        let root = temporary_tree("wikilink");
        let from = root.join("notes/current.md").to_string_lossy().into_owned();
        let deep = resolve_wikilink(from.clone(), "target".into()).unwrap();
        assert!(deep.ends_with("notes/deep/target.md"));
        let top = resolve_wikilink(from.clone(), "top".into()).unwrap();
        assert!(top.ends_with("top.md"));
        assert!(resolve_wikilink(from, "missing".into()).is_none());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn write_text_replaces_content_and_leaves_no_temporary_file() {
        let root = temporary_tree("write");
        let file = root.join("top.md");
        write_text(file.to_string_lossy().into_owned(), "# 바뀐 내용\n".into()).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "# 바뀐 내용\n");
        assert!(!root.join(".top.md.mdfolio-save").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn open_request_splits_files_and_folder_and_skips_flags() {
        let root = temporary_tree("args");
        let file = root.join("top.md").to_string_lossy().into_owned();
        let folder = root.join("notes").to_string_lossy().into_owned();
        let request = open_request_from_args(vec!["--flag".into(), file, "/nope/missing.md".into(), folder]);
        assert_eq!(request.files.len(), 1);
        assert!(request.folder.unwrap().ends_with("notes"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn tree_keeps_only_documents_and_skips_hidden_and_empty_folders() {
        let root = temporary_tree("tree");
        fs::create_dir_all(root.join("empty")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::write(root.join("node_modules/pkg/readme.md"), "x").unwrap();
        fs::write(root.join(".obsidian/hidden.md"), "x").unwrap();
        fs::write(root.join("image.png"), "x").unwrap();
        let mut budget = TREE_ENTRY_LIMIT;
        let tree = build_tree(&root, &TreeOptions::default(), &mut budget);
        let names: Vec<&str> = tree.iter().map(|node| node.name.as_str()).collect();
        assert_eq!(names, vec!["notes", "top.md"]);
        let notes = tree[0].children.as_ref().unwrap();
        assert_eq!(notes.iter().map(|node| node.name.as_str()).collect::<Vec<_>>(), vec!["deep", "current.md"]);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn tree_options_show_hidden_and_custom_ignored_folders() {
        let root = temporary_tree("tree-options");
        fs::write(root.join(".obsidian/hidden.md"), "x").unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::write(root.join("node_modules/pkg/readme.md"), "x").unwrap();
        let options = TreeOptions { show_hidden: true, ignored: vec!["notes".into()] };
        let mut budget = TREE_ENTRY_LIMIT;
        let names: Vec<String> = build_tree(&root, &options, &mut budget).into_iter().map(|node| node.name).collect();
        assert_eq!(names, vec![".obsidian", "node_modules", "top.md"]);
        let _ = fs::remove_dir_all(root);
    }
}
