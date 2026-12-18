import markdownIt, { type MarkdownIt, type StateInline } from "markdown-it";
import footnote from "markdown-it-footnote";
import taskLists from "markdown-it-task-lists";
import anchor from "markdown-it-anchor";
import hljs from "highlight.js/lib/common";
import { load as loadYaml } from "js-yaml";
import DOMPurify from "dompurify";

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replace(/ /g, "-");
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

function wikilinkRule(state: StateInline, silent: boolean): boolean {
  const source = state.src;
  let position = state.pos;
  const isEmbed = source.charCodeAt(position) === 0x21 && source.startsWith("[[", position + 1);
  if (isEmbed) position += 1;
  if (!source.startsWith("[[", position)) return false;
  const end = source.indexOf("]]", position + 2);
  if (end < 0) return false;
  const inner = source.slice(position + 2, end);
  if (!inner.trim() || inner.includes("\n")) return false;
  if (!silent) {
    const [targetWithHeading, alias] = inner.split("|");
    const [target, heading = ""] = targetWithHeading.split("#");
    const label = (alias ?? targetWithHeading).trim();
    if (isEmbed && IMAGE_EXTENSION.test(target)) {
      const image = state.push("wiki_embed", "img", 0);
      image.meta = { target: target.trim(), label };
    } else {
      const open = state.push("wikilink_open", "a", 1);
      open.attrs = [
        ["href", "#"],
        ["class", "wikilink"],
        ["data-wikilink", target.trim()],
        ["data-heading", heading.trim()],
      ];
      const text = state.push("text", "", 0);
      text.content = label;
      state.push("wikilink_close", "a", -1);
    }
  }
  state.pos = end + 2;
  return true;
}

function createMarkdown(): MarkdownIt {
  const markdown: MarkdownIt = markdownIt({
    html: true,
    linkify: true,
    typographer: false,
    highlight: (code, language) => {
      if (language && hljs.getLanguage(language)) {
        try {
          return `<pre class="hljs"><code>${hljs.highlight(code, { language, ignoreIllegals: true }).value}</code></pre>`;
        } catch {
          return "";
        }
      }
      return "";
    },
  })
    .use(footnote)
    .use(taskLists, { enabled: false, label: true })
    .use(anchor, { slugify, tabIndex: false });

  markdown.inline.ruler.before("link", "wikilink", wikilinkRule);
  markdown.renderer.rules.wiki_embed = (tokens, index) => {
    const { target, label } = tokens[index].meta as { target: string; label: string };
    return `<img class="wiki-embed" data-wikiembed="${escapeHtml(target)}" alt="${escapeHtml(label)}">`;
  };

  const defaultFence = markdown.renderer.rules.fence!;
  markdown.renderer.rules.fence = (tokens, index, options, environment, self) => {
    const token = tokens[index];
    // 원문을 속성에 담으면 DOMPurify 가 "-->" 가 든 속성 값을 지운다(주석 우회 공격 차단 규칙) → 원문은 env 로 따로 넘긴다
    if (token.info.trim().toLowerCase() === "mermaid") {
      const store = environment as { mermaidSources?: string[] };
      const sources = store.mermaidSources ?? [];
      store.mermaidSources = sources;
      sources.push(token.content);
      return `<div class="mermaid-block" data-mermaid-index="${sources.length - 1}"></div>`;
    }
    return defaultFence(tokens, index, options, environment, self);
  };
  return markdown;
}

const markdown = createMarkdown();

interface FrontMatter {
  data: unknown;
  raw: string;
  body: string;
}

function splitFrontMatter(text: string): FrontMatter | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/.exec(text);
  if (!match) return null;
  const raw = match[1];
  let data: unknown = undefined;
  try {
    data = loadYaml(raw);
  } catch {
    data = undefined;
  }
  return { data, raw, body: text.slice(match[0].length) };
}

function renderValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) {
    return `<ul>${value.map((item) => `<li>${renderValue(item)}</li>`).join("")}</ul>`;
  }
  if (value instanceof Date) return escapeHtml(value.toISOString().slice(0, 10));
  if (typeof value === "object") return renderTable(value as Record<string, unknown>);
  return markdown.renderInline(String(value));
}

function renderTable(record: Record<string, unknown>): string {
  const rows = Object.entries(record)
    .map(([key, value]) => `<tr><th>${escapeHtml(key)}</th><td>${renderValue(value)}</td></tr>`)
    .join("");
  return `<table class="front-matter"><tbody>${rows}</tbody></table>`;
}

function renderFrontMatter(frontMatter: FrontMatter): string {
  if (frontMatter.data && typeof frontMatter.data === "object" && !Array.isArray(frontMatter.data)) {
    return renderTable(frontMatter.data as Record<string, unknown>);
  }
  return `<pre class="front-matter-raw"><code>${escapeHtml(frontMatter.raw)}</code></pre>`;
}

export interface RenderedDocument {
  html: string;
  mermaidSources: string[];
}

export function renderMarkdown(text: string): RenderedDocument {
  const frontMatter = splitFrontMatter(text);
  const body = frontMatter ? frontMatter.body : text;
  const environment: { mermaidSources?: string[] } = {};
  const rendered = (frontMatter ? renderFrontMatter(frontMatter) : "") + markdown.render(body, environment);
  const html = DOMPurify.sanitize(rendered, {
    ADD_ATTR: ["data-mermaid-index", "data-wikilink", "data-heading", "data-wikiembed", "target"],
    ALLOW_DATA_ATTR: true,
  });
  return { html, mermaidSources: environment.mermaidSources ?? [] };
}

const CALLOUT_LINE = /^\[!([\w-]+)\]([+-]?)\s*(.*)$/;

// Obsidian 안내 상자: > [!note] 제목 → div.callout
export function upgradeCallouts(root: ParentNode): void {
  root.querySelectorAll("blockquote").forEach((quote) => {
    const firstParagraph = quote.querySelector(":scope > p:first-child");
    if (!firstParagraph) return;
    const [firstLine, ...rest] = firstParagraph.innerHTML.split(/\n|<br\s*\/?>/);
    const match = CALLOUT_LINE.exec(firstLine.trim());
    if (!match) return;
    const [, type, fold, title] = match;
    const callout = document.createElement("div");
    callout.className = `callout callout-${type.toLowerCase()}`;
    const titleElement = document.createElement("div");
    titleElement.className = "callout-title";
    titleElement.innerHTML = title || type.charAt(0).toUpperCase() + type.slice(1);
    const content = document.createElement("div");
    content.className = "callout-content";
    if (rest.length) {
      const paragraph = document.createElement("p");
      paragraph.innerHTML = rest.join("\n");
      content.append(paragraph);
    }
    firstParagraph.remove();
    content.append(...Array.from(quote.childNodes));
    callout.append(titleElement, content);
    if (fold === "-") callout.classList.add("collapsed");
    titleElement.addEventListener("click", () => callout.classList.toggle("collapsed"));
    quote.replaceWith(callout);
  });
}

// 설정에서 Mermaid 그리기를 끄면 다이어그램 대신 원문 코드를 보여 준다
export function showMermaidSource(root: ParentNode, sources: string[]): void {
  root.querySelectorAll<HTMLElement>(".mermaid-block").forEach((block) => {
    block.innerHTML = `<pre><code>${escapeHtml(sources[Number(block.dataset.mermaidIndex)] ?? "")}</code></pre>`;
    block.classList.add("mermaid-source");
  });
}

let mermaidCounter = 0;

export async function renderMermaid(root: ParentNode, sources: string[], dark: boolean): Promise<void> {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>(".mermaid-block"));
  if (!blocks.length) return;
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({ startOnLoad: false, theme: dark ? "dark" : "default", securityLevel: "strict" });
  for (const block of blocks) {
    const code = sources[Number(block.dataset.mermaidIndex)] ?? "";
    try {
      mermaidCounter += 1;
      const { svg } = await mermaid.render(`mermaid-${mermaidCounter}`, code);
      block.innerHTML = svg;
    } catch (error) {
      block.innerHTML = `<pre class="mermaid-error"><code>${escapeHtml(String(error))}\n\n${escapeHtml(code)}</code></pre>`;
    }
  }
}
