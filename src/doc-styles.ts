import waterLight from "water.css/out/light.css?raw";
import waterDark from "water.css/out/dark.css?raw";
import githubLight from "github-markdown-css/github-markdown-light.css?raw";
import githubDark from "github-markdown-css/github-markdown-dark.css?raw";
import simple from "simpledotcss/simple.css?raw";
import newCss from "@exampledev/new.css/new.css?raw";
import sakuraLight from "sakura.css/css/sakura.css?raw";
import sakuraDark from "sakura.css/css/sakura-dark.css?raw";
import tufte from "tufte-css/tufte.css?raw";
import highlightLight from "highlight.js/styles/github.css?raw";
import highlightDark from "highlight.js/styles/github-dark.css?raw";

export type ResolvedTheme = "light" | "dark";

interface DocThemeSpec {
  label: string;
  light: string;
  dark: string;
  /** 테마 고유의 손질(예: sakura 는 html 글자 크기를 10px 로 바꿔 rem 을 쓴다) */
  transform?: (css: string) => string;
}

// rem 기준을 10px 로 잡는 테마(sakura)를 그대로 px 로 바꾼다 - Shadow DOM 안에서는 html 글자 크기를 바꿀 수 없다
function remToPx(base: number) {
  return (css: string) => css.replace(/(-?\d*\.?\d+)rem\b/g, (_match, value: string) => `${Number.parseFloat(value) * base}px`);
}

export const DOC_THEMES = {
  water: { label: "Water", light: waterLight, dark: waterDark },
  github: { label: "GitHub", light: githubLight, dark: githubDark },
  simple: { label: "Simple", light: simple, dark: simple },
  newcss: { label: "new.css", light: newCss, dark: newCss },
  sakura: { label: "Sakura", light: sakuraLight, dark: sakuraDark, transform: remToPx(10) },
  tufte: { label: "Tufte", light: tufte, dark: tufte },
} satisfies Record<string, DocThemeSpec>;

export type DocTheme = keyof typeof DOC_THEMES;

export function isDocTheme(value: unknown): value is DocTheme {
  return typeof value === "string" && value in DOC_THEMES;
}

// 문서 전체(:root, html, body)를 대상으로 쓰인 CSS 를 탭마다 둔 Shadow DOM 안에서 먹도록 선택자를 바꾼다
export function scopeToShadow(css: string): string {
  return css
    .replace(/:root/g, ":host")
    .replace(/(^|[\s,{}>+~(])(html|body)(?=[\s,{:.[>+~)]|$)/gm, (_match, prefix: string, tag: string) =>
      prefix + (tag === "html" ? ":host" : ".doc"),
    );
}

// 한 파일 안에 @media (prefers-color-scheme) 로 라이트/다크가 섞인 테마를 앱 테마에 맞춘다.
// 고른 쪽 묶음은 조건을 벗겨 항상 적용하고, 다른 쪽 묶음은 지운다(시스템 설정이 아니라 앱 설정을 따르게)
export function resolveColorScheme(css: string, theme: ResolvedTheme): string {
  const pattern = /@media\s*\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)\s*\{/g;
  let result = "";
  let cursor = 0;
  for (let match = pattern.exec(css); match; match = pattern.exec(css)) {
    let depth = 1;
    let index = pattern.lastIndex;
    while (index < css.length && depth > 0) {
      if (css[index] === "{") depth += 1;
      else if (css[index] === "}") depth -= 1;
      index += 1;
    }
    const inner = css.slice(pattern.lastIndex, index - 1);
    result += css.slice(cursor, match.index) + (match[1] === theme ? inner : "");
    cursor = index;
    pattern.lastIndex = index;
  }
  return result + css.slice(cursor);
}

const EXTRA_STYLES = `
:host([data-no-select]) .doc, :host([data-no-select]) .doc * { user-select: none; -webkit-user-select: none; }
:host { display: block; background: var(--doc-bg); }
.doc { box-sizing: border-box; max-width: var(--doc-max-width, 860px); margin: 0 auto; font-family: var(--doc-font-family, inherit); zoom: var(--doc-zoom, 1); will-change: transform; padding: 8px 28px 80px; word-break: keep-all; overflow-wrap: anywhere; }
.doc img { max-width: 100%; }
.doc table { display: block; overflow-x: auto; }
.doc pre code { white-space: var(--code-white-space, pre); }
.doc pre.hljs { padding: 0; }
.doc pre.hljs > code { display: block; padding: 10px; }
.doc .task-list-item { list-style: none; }
.doc .task-list-item input { margin: 0 6px 0 -20px; vertical-align: middle; }
.doc a.wikilink { text-decoration: underline dotted; }
.doc a.wikilink.missing { color: var(--text-muted, #888); cursor: not-allowed; }
.doc .header-anchor { text-decoration: none; }
.doc table.front-matter { font-size: 0.9em; margin-bottom: 2em; }
.doc table.front-matter th { white-space: nowrap; vertical-align: top; width: 1%; }
.doc table.front-matter ul { margin: 0; padding-left: 1.2em; }
.doc .mermaid-block { margin: 1.2em 0; text-align: center; overflow-x: auto; }
.doc .mermaid-block.mermaid-source { text-align: left; }
.doc .mermaid-block svg { max-width: 100%; height: auto; }
.doc .mermaid-error { text-align: left; color: #d33; }
.doc .callout { border-left: 4px solid var(--callout-color, #4a8bdc); background: color-mix(in srgb, var(--callout-color, #4a8bdc) 10%, transparent); border-radius: 6px; padding: 10px 14px; margin: 1.2em 0; }
.doc .callout-title { font-weight: 700; cursor: pointer; color: var(--callout-color, #4a8bdc); }
.doc .callout-content > :last-child { margin-bottom: 0; }
.doc .callout-content > :first-child { margin-top: 6px; }
.doc .callout.collapsed .callout-content { display: none; }
.doc .callout-note, .doc .callout-info, .doc .callout-todo { --callout-color: #4a8bdc; }
.doc .callout-tip, .doc .callout-hint, .doc .callout-important, .doc .callout-success, .doc .callout-check, .doc .callout-done { --callout-color: #2ea66f; }
.doc .callout-warning, .doc .callout-caution, .doc .callout-attention, .doc .callout-question, .doc .callout-help, .doc .callout-faq { --callout-color: #d9822b; }
.doc .callout-danger, .doc .callout-error, .doc .callout-bug, .doc .callout-failure, .doc .callout-fail, .doc .callout-missing { --callout-color: #d64545; }
.doc .callout-example, .doc .callout-quote, .doc .callout-cite, .doc .callout-abstract, .doc .callout-summary, .doc .callout-tldr { --callout-color: #8a63d2; }
.doc mark.find-hit { background: #ffe066; color: #111; border-radius: 2px; }
.doc mark.find-hit.current { background: #ff922b; }
.doc .load-error { padding: 24px; color: var(--text-muted, #888); }
`;

export function buildDocumentCss(theme: ResolvedTheme, docTheme: DocTheme): string {
  const spec: DocThemeSpec = DOC_THEMES[docTheme];
  let css = resolveColorScheme(theme === "dark" ? spec.dark : spec.light, theme);
  if (spec.transform) css = spec.transform(css);
  const highlight = theme === "dark" ? highlightDark : highlightLight;
  return scopeToShadow(css) + highlight + EXTRA_STYLES;
}

const sheet = new CSSStyleSheet();

export function documentStyleSheet(): CSSStyleSheet {
  return sheet;
}

const FALLBACK_BACKGROUND: Record<ResolvedTheme, string> = { light: "#ffffff", dark: "#1e1e22" };

// 테마마다 배경색이 달라, 숨긴 시험용 문서를 그려 실제 배경색을 잰 뒤 칸 배경(--doc-bg)으로 쓴다
function measureBackground(theme: ResolvedTheme, target: CSSStyleSheet = sheet): string {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;left:-9999px;top:0;width:10px;height:10px;visibility:hidden";
  const root = probe.attachShadow({ mode: "open" });
  root.adoptedStyleSheets = [target];
  const doc = document.createElement("div");
  doc.className = "doc markdown-body";
  root.append(doc);
  document.body.append(probe);
  const background = getComputedStyle(doc).backgroundColor;
  probe.remove();
  const transparent = !background || background === "transparent" || /rgba\(.*,\s*0\)$/.test(background);
  return transparent ? FALLBACK_BACKGROUND[theme] : background;
}

export function applyDocumentTheme(theme: ResolvedTheme, docTheme: DocTheme): void {
  sheet.replaceSync(buildDocumentCss(theme, docTheme));
  document.documentElement.style.setProperty("--doc-bg", measureBackground(theme));
}

const previews = new Map<string, { sheet: CSSStyleSheet; background: string }>();

// 설정 창 미리보기용 - 지금 문서에 적용된 스타일은 건드리지 않는다
export function previewStyle(theme: ResolvedTheme, docTheme: DocTheme): { sheet: CSSStyleSheet; background: string } {
  const key = `${theme}:${docTheme}`;
  let preview = previews.get(key);
  if (!preview) {
    const target = new CSSStyleSheet();
    target.replaceSync(buildDocumentCss(theme, docTheme));
    preview = { sheet: target, background: measureBackground(theme, target) };
    previews.set(key, preview);
  }
  return preview;
}
