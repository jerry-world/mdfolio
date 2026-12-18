// .md 계열 확장자의 기본 앱 확인·지정. macOS 는 LaunchServices(터미널 duti 와 같은 API)로 직접 바꾸고,
// 다른 OS 는 아직 자동 지정을 하지 않고 기본 앱 설정 화면을 연다
pub const MARKDOWN_EXTENSIONS: [&str; 4] = ["md", "markdown", "mdown", "mkd"];

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionHandler {
    pub extension: String,
    pub handler: Option<String>,
    pub is_default: bool,
}

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DefaultAppStatus {
    pub supported: bool,
    pub is_default: bool,
    pub extensions: Vec<ExtensionHandler>,
}

#[cfg(target_os = "macos")]
mod platform {
    use core_foundation::array::{CFArray, CFArrayRef};
    use core_foundation::base::TCFType;
    use core_foundation::string::{CFString, CFStringRef};

    const ROLES_ALL: u32 = 0xFFFF_FFFF;

    #[link(name = "CoreServices", kind = "framework")]
    unsafe extern "C" {
        static kUTTagClassFilenameExtension: CFStringRef;
        fn UTTypeCreatePreferredIdentifierForTag(tag_class: CFStringRef, tag: CFStringRef, conforming_to: CFStringRef) -> CFStringRef;
        fn UTTypeCreateAllIdentifiersForTag(tag_class: CFStringRef, tag: CFStringRef, conforming_to: CFStringRef) -> CFArrayRef;
        fn LSCopyDefaultRoleHandlerForContentType(content_type: CFStringRef, role: u32) -> CFStringRef;
        fn LSSetDefaultRoleHandlerForContentType(content_type: CFStringRef, role: u32, handler: CFStringRef) -> i32;
    }

    // 한 확장자에 형식 이름(UTI)이 여럿 걸려 있다(.md: public.markdown·net.daringfireball.markdown·com.unknown.md).
    // 조건 없이 고르면 다른 앱(Word 등)이 등록한 public.markdown 이 나와, Finder 와 같은 public.data 계열로 고른다
    fn preferred_content_type(extension: &str, conforming_to: &str) -> Option<CFString> {
        let tag = CFString::new(extension);
        let conforming = CFString::new(conforming_to);
        // SAFETY: CF 함수는 Create 규칙으로 새 참조를 돌려주므로 wrap_under_create_rule 로 소유권을 넘겨받는다
        unsafe {
            let raw = UTTypeCreatePreferredIdentifierForTag(kUTTagClassFilenameExtension, tag.as_concrete_TypeRef(), conforming.as_concrete_TypeRef());
            (!raw.is_null()).then(|| CFString::wrap_under_create_rule(raw))
        }
    }

    // 지정할 때는 그 확장자에 걸린 형식 이름 모두에 건다 - 어느 경로로 열어도 같은 앱이 열리게
    fn all_content_types(extension: &str) -> Vec<CFString> {
        let tag = CFString::new(extension);
        let mut types: Vec<CFString> = Vec::new();
        // SAFETY: Create 규칙 반환값이라 wrap_under_create_rule 로 해제를 맡긴다
        unsafe {
            let raw = UTTypeCreateAllIdentifiersForTag(kUTTagClassFilenameExtension, tag.as_concrete_TypeRef(), std::ptr::null());
            if !raw.is_null() {
                let array: CFArray<CFString> = CFArray::wrap_under_create_rule(raw);
                types.extend(array.iter().map(|item| item.clone()));
            }
        }
        for conforming in ["public.data", "public.text"] {
            if let Some(found) = preferred_content_type(extension, conforming) {
                if !types.iter().any(|existing| existing.to_string() == found.to_string()) {
                    types.push(found);
                }
            }
        }
        types
    }

    pub fn handler(extension: &str) -> Option<String> {
        let content_type = preferred_content_type(extension, "public.data")?;
        // SAFETY: Copy 규칙 반환값이라 wrap_under_create_rule 로 해제를 맡긴다
        unsafe {
            let raw = LSCopyDefaultRoleHandlerForContentType(content_type.as_concrete_TypeRef(), ROLES_ALL);
            (!raw.is_null()).then(|| CFString::wrap_under_create_rule(raw).to_string())
        }
    }

    pub fn set_handler(extension: &str, bundle_id: &str) -> Result<(), String> {
        let types = all_content_types(extension);
        if types.is_empty() {
            return Err(format!(".{extension} 의 형식을 알 수 없습니다"));
        }
        let handler = CFString::new(bundle_id);
        // SAFETY: CFString 들은 이 함수가 끝날 때까지 살아 있다
        let failures: Vec<i32> = types
            .iter()
            .map(|content_type| unsafe { LSSetDefaultRoleHandlerForContentType(content_type.as_concrete_TypeRef(), ROLES_ALL, handler.as_concrete_TypeRef()) })
            .filter(|status| *status != 0)
            .collect();
        if failures.len() == types.len() {
            Err(format!(".{extension} 기본 앱을 바꾸지 못했습니다 (코드 {})", failures[0]))
        } else {
            Ok(())
        }
    }

    #[cfg(test)]
    pub fn describe(extension: &str) -> String {
        let types: Vec<String> = all_content_types(extension).iter().map(|item| item.to_string()).collect();
        format!("{types:?}")
    }
}

#[cfg(target_os = "macos")]
pub fn status(bundle_id: &str) -> DefaultAppStatus {
    let extensions: Vec<ExtensionHandler> = MARKDOWN_EXTENSIONS
        .iter()
        .map(|extension| {
            let handler = platform::handler(extension);
            let is_default = handler.as_deref().is_some_and(|value| value.eq_ignore_ascii_case(bundle_id));
            ExtensionHandler { extension: extension.to_string(), handler, is_default }
        })
        .collect();
    DefaultAppStatus { supported: true, is_default: extensions.iter().all(|item| item.is_default), extensions }
}

#[cfg(target_os = "macos")]
pub fn make_default(bundle_id: &str) -> Result<DefaultAppStatus, String> {
    for extension in MARKDOWN_EXTENSIONS {
        platform::set_handler(extension, bundle_id)?;
    }
    Ok(status(bundle_id))
}

#[cfg(not(target_os = "macos"))]
pub fn status(_bundle_id: &str) -> DefaultAppStatus {
    DefaultAppStatus { supported: false, is_default: false, extensions: Vec::new() }
}

#[cfg(not(target_os = "macos"))]
pub fn make_default(_bundle_id: &str) -> Result<DefaultAppStatus, String> {
    Err("이 OS 에서는 기본 앱을 자동으로 지정하지 않습니다. 시스템 설정의 기본 앱 화면에서 지정해 주세요".into())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    // 실제 이 맥의 기본 앱 설정을 읽기만 한다(바꾸지 않음). 환경에 따라 결과가 달라 평소에는 돌리지 않는다
    #[test]
    #[ignore]
    fn reads_current_handlers_without_changing_them() {
        let current = status("dev.jerryworld.mdfolio");
        for item in &current.extensions {
            println!(".{} → {:?} (기본={}) 형식 {}", item.extension, item.handler, item.is_default, platform::describe(&item.extension));
        }
        assert_eq!(current.extensions.len(), MARKDOWN_EXTENSIONS.len());
        assert!(current.extensions.iter().all(|item| item.handler.is_some()));
    }
}
