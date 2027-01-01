"""앱에 묶여 배포되는 서드파티 라이브러리의 라이선스 고지문(THIRD_PARTY_LICENSES.md)을 만든다.

- npm: 실행 의존성(devDependencies 제외) 전체
- Rust: 대상 플랫폼용으로 실제 빌드되는 crate(개발·빌드 전용 제외, 앱 자신 제외)
- 같은 라이선스 문구는 한 번만 싣고, 그 문구를 쓰는 패키지를 묶어 적는다
실행: python3 scripts/generate-licenses.py [rust-target]  (기본 aarch64-apple-darwin)
"""
import json, pathlib, re, subprocess, sys, collections

ROOT = pathlib.Path(__file__).resolve().parent.parent
TARGET = sys.argv[1] if len(sys.argv) > 1 else "aarch64-apple-darwin"
LICENSE_FILE = re.compile(r"^(licen[cs]e|copying|notice)([-._].*)?$", re.IGNORECASE)

def license_texts(directory: pathlib.Path) -> list[str]:
    files = sorted(p for p in directory.iterdir() if p.is_file() and LICENSE_FILE.match(p.name))
    return [p.read_text(encoding="utf-8", errors="replace").strip() for p in files]

# 패키지 안에 따로 라이선스가 붙어 오는 파일 중 앱에 실제로 넣는 것(pdf-assets.ts 와 맞춘다)
BUNDLED_PARTS = {
    "pdfjs-dist": [
        ("Adobe CMap 문자표", "BSD-3-Clause", ["cmaps/LICENSE"]),
        ("Foxit 기호 글꼴(PDFium)", "BSD-3-Clause", ["standard_fonts/LICENSE_FOXIT"]),
        ("CGATS001 색상 프로파일", "CC0-1.0", ["iccs/LICENSE"]),
        ("OpenJPEG 해독기", "BSD-2-Clause", ["wasm/LICENSE_OPENJPEG", "wasm/LICENSE_PDFJS_OPENJPEG"]),
        ("JBIG2 해독기(PDFium)", "BSD-3-Clause AND Apache-2.0", ["wasm/LICENSE_JBIG2", "wasm/LICENSE_PDFJS_JBIG2"]),
        ("qcms 색상 변환기", "MIT", ["wasm/LICENSE_QCMS", "wasm/LICENSE_PDFJS_QCMS"]),
    ]
}
# 노드에서만 쓰는 선택 의존성이라 앱에 묶이지 않는다
NOT_BUNDLED = re.compile(r"^@napi-rs/canvas")

def npm_packages():
    out = subprocess.run(["npm", "ls", "--omit=dev", "--all", "--parseable"], cwd=ROOT, capture_output=True, text=True).stdout
    seen = set()
    for line in out.splitlines()[1:]:
        directory = pathlib.Path(line)
        meta = json.loads((directory / "package.json").read_text(encoding="utf-8"))
        key = (meta["name"], meta.get("version", ""))
        if key in seen or NOT_BUNDLED.match(meta["name"]):
            continue
        seen.add(key)
        for label, part_license, files in BUNDLED_PARTS.get(meta["name"], []):
            yield f'{meta["name"]} {meta.get("version", "")} - {label}', part_license, [(directory / f).read_text(encoding="utf-8", errors="replace").strip() for f in files]
        license = meta.get("license") or "UNKNOWN"
        if isinstance(license, dict):
            license = license.get("type", "UNKNOWN")
        yield f'{meta["name"]} {meta.get("version", "")}', license, license_texts(directory)

def rust_packages():
    tauri = ROOT / "src-tauri"
    tree = subprocess.run(["cargo", "tree", "--edges", "normal", "--target", TARGET, "--prefix", "none", "--format", "{p}"],
                          cwd=tauri, capture_output=True, text=True).stdout
    built = {tuple(line.split()[:2]) for line in tree.splitlines() if line.strip()}
    meta = json.loads(subprocess.run(["cargo", "metadata", "--format-version", "1"], cwd=tauri, capture_output=True, text=True).stdout)
    for package in meta["packages"]:
        if (package["name"], "v" + package["version"]) not in built or package["name"] == "mdfolio":
            continue
        directory = pathlib.Path(package["manifest_path"]).parent
        yield f'{package["name"]} {package["version"]}', package.get("license") or "UNKNOWN", license_texts(directory)

def section(title, packages):
    groups = collections.OrderedDict()
    licenses = {}
    for name, license, texts in sorted(packages):
        key = "\n\n-----\n\n".join(texts) if texts else f"(라이선스 파일 없음 - 패키지 메타데이터의 라이선스: {license})"
        groups.setdefault(key, []).append(name)
        licenses[name] = license
    lines = [f"## {title}", "", f"패키지 {sum(len(v) for v in groups.values())}개, 서로 다른 고지문 {len(groups)}개", ""]
    for text, names in groups.items():
        lines.append("### " + ", ".join(f"{n} ({licenses[n]})" for n in names))
        lines += ["", "```text", text.replace("```", "'''"), "```", ""]
    return lines

def main():
    lines = ["# 서드파티 라이선스 고지", "",
             "MDFolio 에 포함되어 배포되는 오픈소스 라이브러리의 저작권·라이선스 고지입니다. "
             "이 파일은 `scripts/generate-licenses.py` 로 만듭니다.", "",
             "MPL-2.0 로 배포되는 crate(cssparser, selectors 등)는 수정하지 않고 사용하며, 원본 소스는 https://crates.io 에서 받을 수 있습니다.", ""]
    lines += section("JavaScript (npm)", list(npm_packages()))
    lines += section(f"Rust ({TARGET})", list(rust_packages()))
    (ROOT / "THIRD_PARTY_LICENSES.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("THIRD_PARTY_LICENSES.md written")

main()
