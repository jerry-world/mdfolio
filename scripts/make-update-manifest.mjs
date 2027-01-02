// 자동 업데이트 정보(latest.json)를 Release 에 올라온 서명 파일(.sig)로 만든다.
// 사용: node scripts/make-update-manifest.mjs <소유자/저장소> <태그> <.sig 폴더> <출력 파일>
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [repository, tag, signatureDirectory, output] = process.argv.slice(2);
if (!output) throw new Error("인자 4개가 필요합니다: 저장소, 태그, .sig 폴더, 출력 파일");
const version = tag.replace(/^v/, "");

const TARGETS = [
  { file: "PageFolio_aarch64.app.tar.gz", platforms: ["darwin-aarch64", "darwin-aarch64-app"] },
  { file: "PageFolio_x64.app.tar.gz", platforms: ["darwin-x86_64", "darwin-x86_64-app"] },
  { file: `PageFolio_${version}_x64_en-US.msi`, platforms: ["windows-x86_64", "windows-x86_64-msi"] },
  { file: `PageFolio_${version}_x64-setup.exe`, platforms: ["windows-x86_64-nsis"] },
  { file: `PageFolio_${version}_amd64.AppImage`, platforms: ["linux-x86_64", "linux-x86_64-appimage"] },
  { file: `PageFolio_${version}_amd64.deb`, platforms: ["linux-x86_64-deb"] },
  { file: `PageFolio-${version}-1.x86_64.rpm`, platforms: ["linux-x86_64-rpm"] },
];

// 하나라도 빠진 채 공개하면 그 OS 는 업데이트를 못 받으므로 멈춘다
const signatures = new Set(readdirSync(signatureDirectory));
const missing = TARGETS.filter(({ file }) => !signatures.has(`${file}.sig`)).map(({ file }) => `${file}.sig`);
if (missing.length) throw new Error(`서명 파일이 없습니다: ${missing.join(", ")}`);

const platforms = {};
for (const { file, platforms: names } of TARGETS) {
  const signature = readFileSync(join(signatureDirectory, `${file}.sig`), "utf8").trim();
  if (!signature) throw new Error(`서명 파일이 비어 있습니다: ${file}.sig`);
  const url = `https://github.com/${repository}/releases/download/${tag}/${file}`;
  for (const name of names) platforms[name] = { signature, url };
}

writeFileSync(output, `${JSON.stringify({ version, notes: "", pub_date: new Date().toISOString(), platforms }, null, 2)}\n`);
console.log(`${output}: ${version}, ${Object.keys(platforms).length}개 플랫폼`);
