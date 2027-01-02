#[cfg(desktop)]
mod default_app;
#[cfg(desktop)]
mod desktop;
#[cfg(target_os = "macos")]
mod renamed_app;
#[cfg(mobile)]
mod mobile;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)]
    desktop::run();
    #[cfg(mobile)]
    mobile::run();
}
