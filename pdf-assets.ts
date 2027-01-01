import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

const PACKAGE = resolve(import.meta.dirname, "node_modules/pdfjs-dist");

// 엔진이 실행 중에 읽는 파일만 고른다.
// 넣지 않는 것: LiberationSans 글꼴(GPL 계열 라이선스, 시스템 글꼴로 대신함), quickjs(PDF 안 스크립트 실행용)
const SOURCES: { from: string; to: string; keep: (name: string) => boolean }[] = [
  { from: "cmaps", to: "cmaps", keep: (name) => name.endsWith(".bcmap") },
  { from: "standard_fonts", to: "fonts", keep: (name) => name === "FoxitSymbol.pfb" || name === "FoxitDingbats.pfb" },
  { from: "wasm", to: "wasm", keep: (name) => ["openjpeg.wasm", "jbig2.wasm", "qcms_bg.wasm"].includes(name) },
  { from: "iccs", to: "iccs", keep: (name) => name.endsWith(".icc") },
];

export function pdfAssets(): Plugin {
  const files = new Map<string, string>();
  for (const { from, to, keep } of SOURCES) {
    for (const name of readdirSync(join(PACKAGE, from)).filter(keep)) files.set(`pdfjs/${to}/${name}`, join(PACKAGE, from, name));
  }
  return {
    name: "pdf-assets",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const source = files.get((request.url ?? "").split("?")[0].slice(1));
        if (!source) return next();
        response.setHeader("Content-Type", source.endsWith(".wasm") ? "application/wasm" : "application/octet-stream");
        response.end(readFileSync(source));
      });
    },
    generateBundle() {
      for (const [fileName, source] of files) this.emitFile({ type: "asset", fileName, source: readFileSync(source) });
    },
  };
}
