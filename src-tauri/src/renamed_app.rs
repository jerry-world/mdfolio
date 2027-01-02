// 자동 업데이트는 앱 파일의 내용만 바꾸고 파일 이름은 그대로 둔다. 예전 이름으로 설치한 앱은
// 업데이트 뒤에도 Finder·Dock 에 MDFolio 로 보여, 끝날 때 새 이름으로 바꾼다
use std::path::{Path, PathBuf};

use core_foundation::base::TCFType;
use core_foundation::url::{CFURL, CFURLRef};

const OLD_NAME: &str = "MDFolio.app";
const NEW_NAME: &str = "PageFolio.app";

#[link(name = "CoreServices", kind = "framework")]
unsafe extern "C" {
    fn LSRegisterURL(url: CFURLRef, update: u8) -> i32;
}

pub fn adopt_new_name(executable: &Path) -> Option<PathBuf> {
    let renamed = rename_bundle(executable)?;
    // 등록해 두지 않으면 문서의 기본 앱이 없어진 예전 위치를 가리킬 수 있다
    if let Some(url) = CFURL::from_path(&renamed, true) {
        unsafe { LSRegisterURL(url.as_concrete_TypeRef(), 1) };
    }
    Some(renamed)
}

fn rename_bundle(executable: &Path) -> Option<PathBuf> {
    let bundle = executable.ancestors().nth(3)?;
    if bundle.file_name()? != OLD_NAME {
        return None;
    }
    let renamed = bundle.with_file_name(NEW_NAME);
    if renamed.exists() {
        return None;
    }
    std::fs::rename(bundle, &renamed).ok()?;
    Some(renamed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn installed(name: &str, root: &str) -> (PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("{root}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let executable = root.join(name).join("Contents/MacOS/mdfolio");
        std::fs::create_dir_all(executable.parent().unwrap()).unwrap();
        std::fs::write(&executable, "").unwrap();
        (root, executable)
    }

    #[test]
    fn renames_only_the_old_name() {
        let (root, executable) = installed(OLD_NAME, "renamed-app-old");
        assert_eq!(rename_bundle(&executable), Some(root.join(NEW_NAME)));
        assert!(root.join(NEW_NAME).join("Contents/MacOS/mdfolio").exists());
        std::fs::remove_dir_all(&root).unwrap();

        let (root, executable) = installed("내 뷰어.app", "renamed-app-other");
        assert_eq!(rename_bundle(&executable), None);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn keeps_both_when_the_new_name_is_taken() {
        let (root, executable) = installed(OLD_NAME, "renamed-app-taken");
        std::fs::create_dir(root.join(NEW_NAME)).unwrap();
        assert_eq!(rename_bundle(&executable), None);
        assert!(executable.exists());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
