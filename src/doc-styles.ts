import waterLight from "water.css/out/light.css?raw";
import waterDark from "water.css/out/dark.css?raw";
import highlightLight from "highlight.js/styles/github.css?raw";
import highlightDark from "highlight.js/styles/github-dark.css?raw";

export type ResolvedTheme = "light" | "dark";

// water.css 는 문서 전체(:root, html, body)를 대상으로 쓰여 있어, 탭마다 둔 Shadow DOM 안에서 먹도록 선택자를 바꾼다
export function scopeToShadow(css: string): string {
  return css
    .replace(/:root/g, ":host")
    .replace(/(^|[\s,{}>+~(])(html|body)(?=[\s,{:.[>+~)]|$)/gm, (_match, prefix: string, tag: string) =>
      prefix + (tag === "html" ? ":host" : ".doc"),
    );
}

const EXTRA_STYLES = `
:host { display: block; background: var(--background-body); color: var(--text-main); }
.doc { max-width: var(--doc-max-width, 860px); font-family: var(--doc-font-family, inherit); zoom: var(--doc-zoom, 1); padding: 8px 28px 80px; word-break: keep-all; overflow-wrap: anywhere; }
.doc img { max-width: 100%; }
.doc table { display: block; overflow-x: auto; }
.doc pre code { white-space: var(--code-white-space, pre); }
.doc pre.hljs { padding: 0; }
.doc pre.hljs > code { display: block; padding: 10px; }
.doc .task-list-item { list-style: none; }
.doc .task-list-item input { margin: 0 6px 0 -20px; vertical-align: middle; }
.doc a.wikilink { text-decoration: underline dotted; }
.doc a.wikilink.missing { color: var(--text-muted); cursor: not-allowed; }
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
.doc .load-error { padding: 24px; color: var(--text-muted); }
`;

function buildCss(theme: ResolvedTheme): string {
  const water = theme === "dark" ? waterDark : waterLight;
  const highlight = theme === "dark" ? highlightDark : highlightLight;
  return scopeToShadow(water) + highlight + EXTRA_STYLES;
}

const sheet = new CSSStyleSheet();

export function documentStyleSheet(): CSSStyleSheet {
  return sheet;
}

export function applyDocumentTheme(theme: ResolvedTheme): void {
  sheet.replaceSync(buildCss(theme));
}
