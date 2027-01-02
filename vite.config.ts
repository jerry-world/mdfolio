import { defineConfig } from "vite";
// @ts-expect-error type error without @types/node package
import process from "node:process";
import { pdfAssets } from "./pdf-assets.ts";

const host = process.env.TAURI_DEV_HOST;
// 두 화면을 한 번에 빌드하면 공용 CSS 가 먼저 적용되어 데스크톱 모양이 바뀐다
const page = ["android", "ios"].includes(process.env.TAURI_ENV_PLATFORM ?? "") ? "mobile.html" : "index.html";

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [pdfAssets()],
  build: { rollupOptions: { input: page } },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
