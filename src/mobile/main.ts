import { openUrl } from "@tauri-apps/plugin-opener";
import "../pdf.css";
import "./mobile.css";
import { applyDocumentTheme } from "../doc-styles";
import { Finder, type FindResult } from "../find";
import { basename, isExternalUrl, isPdfPath } from "../paths";
import { clampZoom, pinchZoom, stepZoom } from "../zoom";
import { DocumentView, type ViewHost } from "./document-view";
import { icon, type IconName } from "./icons";
import * as native from "./native";
import { type Entry, loadState, saveState, type ThemeMode, timeAgo, withRecent } from "./store";
import { countDocuments, filesIn, findByPath, findWikilink, folderAt, type FolderNode, isDocumentName, relativeTo, searchByName, visibleItems } from "./tree";

type Screen = "home" | "folder" | "doc" | "tabs";
type Sheet = "more" | "outline" | "page" | "settings" | "folder" | "open";
type PaneIndex = 0 | 1;

const WIDE_WIDTH = 600;
const WIDE_HEIGHT = 480;
const EXPANDED_WIDTH = 840;
const BAR_HEIGHT = 56;
const SCROLL_SLOP_PX = 6;
const SWIPE_CLOSE_PX = 80;
const MAX_LIVE_VIEWS = 5;
const SAVE_DELAY_MS = 300;
const LICENSES: Entry = { uri: "app:licenses", name: "오픈소스 라이선스.txt" };
const THEMES: [ThemeMode, string][] = [["auto", "시스템"], ["light", "라이트"], ["dark", "다크"]];
const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif", bmp: "image/bmp" };

const state = loadState();
const finder = new Finder();
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
const views = new Map<string, DocumentView>();
const trees = new Map<string, Promise<FolderNode[]>>();
/** 목록을 그릴 때 쓰는, 다 읽은 폴더 */
const loadedTrees = new Map<string, FolderNode[] | Error>();

let screen: Screen = "home";
/** 문서에서 뒤로 갈 곳 */
let origin: "home" | "folder" = "home";
let folder: { uri: string; names: string[] } | null = null;
let filter = "";
let sheet: Sheet | null = null;
let outline: { title: string; depth: number; go: () => void }[] | null = null;
let finding: PaneIndex | null = null;
let barHidden = false;
let lastTop = 0;
let fullHeight = window.innerHeight;
let knownWidth = window.innerWidth;
let saveTimer: number | undefined;
let toastTimer: number | undefined;

/* ---------- 뼈대 ---------- */

const app = document.getElementById("app") as HTMLDivElement;
app.innerHTML = `
  <div class="strip" hidden></div>
  <main>
    <section class="screen home"></section>
    <section class="screen folder" hidden><div class="bar"></div><div class="filter"><input type="search" data-input="filter" aria-label="이름으로 찾기" placeholder="이 폴더에서 이름으로 찾기" autocomplete="off"></div><div class="list"></div></section>
    <section class="screen tabs" hidden></section>
    <section class="pane" data-pane="0" hidden><div class="bar"></div><div class="slot"></div><button class="pill" data-act="page" hidden></button></section>
    <section class="pane" data-pane="1" hidden><div class="bar"></div><div class="slot"></div><button class="pill" data-act="page" hidden></button></section>
  </main>
  <div class="sheet-layer" hidden></div>
  <div class="toast" role="status" hidden></div>`;
const part = <T extends HTMLElement = HTMLElement>(selector: string) => app.querySelector(selector) as T;
const stripElement = part(".strip");
const homeElement = part(".home");
const folderElement = part(".screen.folder");
const filterInput = part<HTMLInputElement>("[data-input=filter]");
const tabsElement = part(".tabs");
const paneElements = [part("[data-pane='0']"), part("[data-pane='1']")] as const;
const sheetElement = part(".sheet-layer");
const toastElement = part(".toast");

const html = (text: string) => text.replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character]!);

// 같은 내용이면 다시 그리지 않는다 - 입력 중인 찾기 칸과 목록의 스크롤이 그대로 남는다
const drawn = new WeakMap<Element, string>();
function setHtml(element: Element, content: string): boolean {
  if (drawn.get(element) === content) return false;
  drawn.set(element, content);
  element.innerHTML = content;
  return true;
}

function iconButton(act: string, name: IconName, label: string, pressed?: boolean): string {
  return `<button class="icon" data-act="${act}" aria-label="${label}"${pressed === undefined ? "" : ` aria-pressed="${pressed}"`}>${icon(name)}</button>`;
}

function toast(text: string): void {
  toastElement.textContent = text;
  toastElement.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastElement.hidden = true), 2600);
}

function scheduleSave(): void {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(saveNow, SAVE_DELAY_MS);
}

function saveNow(): void {
  window.clearTimeout(saveTimer);
  saveState(state);
}

/* ---------- 화면 폭 ---------- */

const wide = () => window.innerWidth >= WIDE_WIDTH && fullHeight >= WIDE_HEIGHT;
const expanded = () => wide() && window.innerWidth >= EXPANDED_WIDTH;
const dual = () => screen === "doc" && expanded() && state.split && state.current[1] !== null;
const currentUri = () => state.current[state.focus];
const currentEntry = () => state.tabs.find((tab) => tab.uri === currentUri()) ?? null;
const currentView = () => views.get(currentUri() ?? "") ?? null;
const spreadOn = (entry: Entry | null) => state.spread && wide() && !dual() && !!entry && isPdfPath(entry.name);
const sideOpen = () => screen === "doc" && expanded() && !dual() && folder !== null && !spreadOn(currentEntry());

// 키보드가 올라오면 높이만 줄어든다. 그때 휴대폰 배치로 바뀌면 입력하던 칸이 사라지므로 높이를 그대로 본다
function onResize(): void {
  const typing = document.activeElement instanceof HTMLInputElement;
  if (!typing || window.innerWidth !== knownWidth) fullHeight = window.innerHeight;
  else fullHeight = Math.max(fullHeight, window.innerHeight);
  knownWidth = window.innerWidth;
  if (wide() && screen === "tabs") screen = currentUri() ? "doc" : "home";
  render();
}

/* ---------- 문서 ---------- */

const viewHost: ViewHost = {
  state,
  finder,
  topInset: BAR_HEIGHT,
  dark: () => document.documentElement.dataset.theme === "dark",
  read: async (entry) => {
    if (entry.uri !== LICENSES.uri) return native.readDocument(entry.uri);
    const { default: text } = await import("../../THIRD_PARTY_LICENSES.android.md?raw");
    return new TextEncoder().encode(text).buffer as ArrayBuffer;
  },
  image: async (entry, source, wiki) => {
    const found = await resolve(entry, source, wiki);
    if (!found?.node.uri) return null;
    const type = IMAGE_TYPES[found.node.name.split(".").pop()!.toLowerCase()];
    return type ? URL.createObjectURL(new Blob([await native.readDocument(found.node.uri)], { type })) : null;
  },
  link: (view, anchor) => void followLink(view, anchor),
  openExternal: (url) => void openUrl(url).catch(() => toast("링크를 열 수 없습니다")),
  toast,
  changed: scheduleSave,
  scrolled: (view, top) => {
    if (view !== currentView()) return;
    const moved = top - lastTop;
    if (Math.abs(moved) < SCROLL_SLOP_PX) return;
    lastTop = top;
    if (!wide() && finding === null) setBarHidden(moved > 0 && top > BAR_HEIGHT);
  },
  tapped: (view) => {
    if (!wide() && finding === null && view === currentView()) setBarHidden(!barHidden);
  },
  pageChanged: (view) => updatePill(view),
  setZoom: (zoom) => setZoom(pinchZoom(zoom)),
};

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

async function resolve(entry: Entry, target: string, wiki: boolean) {
  if (!entry.root || !entry.path) return undefined;
  const files = filesIn(await readTree(entry.root));
  return wiki ? findWikilink(files, entry.path, target) : findByPath(files, relativeTo(entry.path, safeDecode(target.split(/[?#]/)[0])));
}

async function followLink(view: DocumentView, anchor: HTMLAnchorElement): Promise<void> {
  const wikilink = anchor.dataset.wikilink;
  const href = anchor.getAttribute("href") ?? "";
  if (wikilink === undefined && isExternalUrl(href)) return viewHost.openExternal(href);
  const hash = wikilink === undefined ? safeDecode(href.split("#")[1] ?? "") : (anchor.dataset.heading ?? "");
  const target = wikilink ?? href.split("#")[0];
  if (!target) {
    if (hash) view.goToHeading(hash);
    return;
  }
  if (!view.entry.root) return toast("폴더를 열면 문서 사이의 링크를 따라갈 수 있습니다");
  const found = await resolve(view.entry, target, wikilink !== undefined).catch(() => undefined);
  if (!found?.node.uri || !isDocumentName(found.node.name)) return toast(`문서 없음: ${basename(safeDecode(target))}`);
  openEntry({ uri: found.node.uri, name: found.node.name, root: view.entry.root, path: found.path });
  if (hash) views.get(found.node.uri)?.goToHeading(hash);
}

function viewOf(entry: Entry): DocumentView {
  let view = views.get(entry.uri);
  if (view) views.delete(entry.uri);
  else view = new DocumentView(entry, viewHost);
  views.set(entry.uri, view);
  return view;
}

// 오래 안 본 문서부터 메모리에서 내린다. 위치는 따로 적어 두어 다시 열면 이어진다
function trimViews(): void {
  for (const [uri, view] of views) {
    if (views.size <= MAX_LIVE_VIEWS) return;
    if (view.element.isConnected) continue;
    view.destroy();
    views.delete(uri);
  }
}

function openEntry(entry: Entry): void {
  if (!state.tabs.some((tab) => tab.uri === entry.uri)) state.tabs.push(entry);
  const other = (1 - state.focus) as PaneIndex;
  closeFind();
  if (state.split && state.current[other] === entry.uri) state.focus = other;
  else state.current[state.focus] = entry.uri;
  if (entry.uri !== LICENSES.uri) state.recents = withRecent(state.recents, entry, Date.now());
  if (screen === "home" || screen === "folder") origin = screen;
  screen = "doc";
  sheet = null;
  barHidden = false;
  render();
  scheduleSave();
}

function unsplit(keep: PaneIndex): void {
  state.current = [state.current[keep], null];
  state.focus = 0;
  state.split = false;
}

function closeEntry(uri: string): void {
  closeFind();
  state.tabs = state.tabs.filter((tab) => tab.uri !== uri);
  views.get(uri)?.destroy();
  views.delete(uri);
  const pane = state.current.indexOf(uri);
  if (pane >= 0) {
    if (state.split) unsplit((1 - pane) as PaneIndex);
    else state.current[0] = state.tabs[state.tabs.length - 1]?.uri ?? null;
  }
  sheet = null;
  if (!currentUri() && screen !== "folder") screen = origin === "folder" && folder ? "folder" : "home";
  render();
  scheduleSave();
}

/* ---------- 폴더 ---------- */

function readTree(uri: string, refresh = false): Promise<FolderNode[]> {
  let tree = trees.get(uri);
  if (!tree || refresh) {
    tree = native.listFolder(uri).then(({ items, truncated }) => {
      if (truncated) toast("파일이 너무 많아 일부만 표시합니다");
      return items;
    });
    trees.set(uri, tree);
    tree.then(
      (items) => loadedTrees.set(uri, items),
      (error) => {
        trees.delete(uri);
        loadedTrees.set(uri, error instanceof Error ? error : new Error(String(error)));
      },
    ).then(render);
  }
  return tree;
}

function openFolder(uri: string): void {
  folder = { uri, names: [] };
  setFilter("");
  screen = "folder";
  void readTree(uri, loadedTrees.get(uri) instanceof Error).catch(() => undefined);
  render();
}

function setFilter(text: string): void {
  filter = text;
  if (filterInput.value !== text) filterInput.value = text;
}

async function chooseFolder(): Promise<void> {
  const picked = await native.pickFolder().catch(() => null);
  if (picked === null) return toast("폴더를 열 수 없습니다");
  addFolder(picked);
}

async function chooseDownloads(): Promise<void> {
  const picked = await native.openDownloads().catch(() => null);
  if (picked === null) return toast("폴더를 열 수 없습니다");
  if (picked.denied) return toast("모든 파일 접근을 허용해야 다운로드 폴더를 열 수 있습니다");
  addFolder(picked);
}

function addFolder(picked: native.Picked): void {
  if (!picked.uri || !picked.name) return;
  if (!state.folders.some((known) => known.uri === picked.uri)) state.folders.push({ uri: picked.uri, name: picked.name });
  scheduleSave();
  openFolder(picked.uri);
}

async function chooseFile(): Promise<void> {
  const picked = await native.pickFile().catch(() => null);
  if (picked === null) return toast("파일을 열 수 없습니다");
  if (!picked.uri || !picked.name) return;
  if (!isDocumentName(picked.name) && !/\.txt$/i.test(picked.name)) return toast("마크다운과 PDF만 열 수 있습니다");
  openEntry({ uri: picked.uri, name: picked.name });
}

async function openReceived(): Promise<void> {
  try {
    const { uri, name } = await native.takeOpened();
    if (!uri || !name) return;
    views.get(uri)?.destroy();
    views.delete(uri);
    openEntry({ uri, name });
  } catch (error) {
    toast(String(error));
  }
}

/* ---------- 그리기: 목록 ---------- */

function countButton(): string {
  if (wide() || !state.tabs.length) return "";
  return `<button class="icon" data-act="tabs" aria-label="열린 문서 ${state.tabs.length}개"><span class="count">${state.tabs.length}</span></button>`;
}

function fileRow(entry: Entry, detail: string, act: string, selected = false): string {
  const pdf = isPdfPath(entry.name);
  return `<button class="row${selected ? " selected" : ""}" ${act}><i class="badge ${pdf ? "pdf" : "text"}">${pdf ? "PDF" : "MD"}</i><span><b>${html(entry.name)}</b><small>${html(detail)}</small></span></button>`;
}

function folderRow(name: string, detail: string, act: string): string {
  return `<button class="row" ${act}><i class="folder-icon">${icon("folder")}</i><span><b>${html(name)}</b><small>${html(detail)}</small></span><i class="go">${icon("go")}</i></button>`;
}

function pageText(uri: string): string {
  const saved = state.pdfs[uri];
  return saved?.count ? ` · ${saved.shown} / ${saved.count}쪽` : "";
}

function renderHome(): void {
  const folders = state.folders.map((item) => {
    const tree = loadedTrees.get(item.uri);
    const detail = tree instanceof Error ? "열 수 없음" : tree ? `문서 ${countDocuments(tree)}개` : "폴더";
    return folderRow(item.name, detail, `data-act="root" data-uri="${html(item.uri)}"`);
  });
  const now = Date.now();
  const recents = state.recents.map((entry) => fileRow(entry, timeAgo(entry.at, now) + pageText(entry.uri), `data-act="recent" data-uri="${html(entry.uri)}"`));
  const empty = !folders.length && !recents.length;
  setHtml(
    homeElement,
    `<div class="list"><header><h1><i class="logo"></i>PageFolio</h1>${countButton()}${iconButton("settings", "more", "설정")}</header>${
      empty ? '<p class="none">오른쪽 아래 폴더 버튼으로 문서가 든 폴더를 열어 주세요.<br>폴더 안의 마크다운과 PDF가 여기에 모입니다.</p>' : ""
    }${folders.length ? `<h2>폴더</h2>${folders.join("")}` : ""}${recents.length ? `<h2>최근 문서</h2>${recents.join("")}` : ""}</div>
    <div class="actions"><button class="fab plain" data-act="open-file" aria-label="파일 열기">${icon("openFile")}</button><button class="fab" data-act="open-folder" aria-label="폴더 열기">${icon("openFolder")}</button></div>`,
  );
}

function renderFolder(): void {
  if (!folder) return;
  const { uri, names } = folder;
  const side = sideOpen();
  const title = names[names.length - 1] ?? state.folders.find((item) => item.uri === uri)?.name ?? "폴더";
  const back = side && !names.length ? "" : iconButton(side ? "folder-up" : "back", "back", side ? "위 폴더" : "뒤로");
  setHtml(part(".folder .bar"), `${back}<span class="title${back ? "" : " inset"}">${html(title)}</span>${side ? "" : countButton()}${iconButton("folder-menu", "more", "폴더 메뉴")}`);
  const list = part(".folder .list");
  const tree = loadedTrees.get(uri);
  if (!tree) return void setHtml(list, '<p class="none">폴더를 읽는 중입니다</p>');
  if (tree instanceof Error) return void setHtml(list, '<p class="none">폴더를 읽을 수 없습니다.<br>지웠거나 권한이 없어졌다면 첫 화면에서 다시 열어 주세요.</p>');
  let current = folderAt(tree, names);
  if (!current) {
    folder.names = [];
    current = tree;
  }
  const prefix = names.map((name) => `${name}/`).join("");
  const shown = screen === "doc" ? currentUri() : null;
  const row = (node: FolderNode, path: string, detail: string) =>
    fileRow({ uri: node.uri!, name: node.name }, detail + pageText(node.uri!), `data-act="file" data-uri="${html(node.uri!)}" data-path="${html(path)}"`, node.uri === shown);
  const date = (node: FolderNode) => (node.modified ? timeAgo(node.modified, Date.now()) : "");
  const rows = filter.trim()
    ? searchByName(current, filter).map(({ node, path }) => row(node, prefix + path, path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : date(node)))
    : visibleItems(current).map((node) => (node.children ? folderRow(node.name, `문서 ${countDocuments(node.children)}개`, `data-act="into" data-name="${html(node.name)}"`) : row(node, prefix + node.name, date(node))));
  setHtml(list, rows.join("") || `<p class="none">${filter.trim() ? "이름이 맞는 문서가 없습니다." : "이 폴더에는 마크다운이나 PDF가 없습니다."}</p>`);
}

function renderTabs(): void {
  const cards = state.tabs.map(
    (tab) =>
      `<article class="card${tab.uri === currentUri() ? " selected" : ""}" data-uri="${html(tab.uri)}"><div class="picture"><i class="badge ${isPdfPath(tab.name) ? "pdf" : "text"}">${isPdfPath(tab.name) ? "PDF" : "MD"}</i></div><button class="cover" data-act="tab" data-uri="${html(tab.uri)}" aria-label="${html(tab.name)} 보기"></button><footer><span>${html(tab.name)}</span><button class="icon" data-act="close" data-uri="${html(tab.uri)}" aria-label="${html(tab.name)} 닫기">${icon("close")}</button></footer></article>`,
  );
  drawn.delete(tabsElement);
  setHtml(
    tabsElement,
    `<div class="bar">${iconButton("back", "back", "뒤로")}<span class="title">열린 문서 ${state.tabs.length}개</span></div><div class="list"><div class="cards">${cards.join("")}</div></div><div class="actions"><button class="fab" data-act="open-file" aria-label="파일 열기">${icon("openFile")}</button></div>`,
  );
  for (const card of tabsElement.querySelectorAll<HTMLElement>(".card")) {
    const view = views.get(card.dataset.uri!);
    if (view) card.querySelector(".picture")!.append(view.preview());
  }
}

/* ---------- 그리기: 문서 칸 ---------- */

function renderStrip(): void {
  stripElement.hidden = !wide() || !state.tabs.length;
  if (stripElement.hidden) return;
  const shown = screen === "doc" ? currentUri() : null;
  const tabs = state.tabs.map(
    (tab) =>
      `<div class="tab${tab.uri === shown ? " selected" : ""}"><button data-act="tab" data-uri="${html(tab.uri)}">${html(tab.name)}</button><button class="icon" data-act="close" data-uri="${html(tab.uri)}" aria-label="${html(tab.name)} 닫기">${icon("close")}</button></div>`,
  );
  const changed = setHtml(stripElement, `${iconButton("home", "home", "첫 화면")}<div class="tab-list">${tabs.join("")}</div>${iconButton("open-file", "plus", "파일 열기")}${expanded() && screen === "doc" ? iconButton("split", "split", "2칸 보기", dual()) : ""}`);
  if (changed) stripElement.querySelector(".tab.selected")?.scrollIntoView({ inline: "nearest", block: "nearest" });
}

function barOf(index: PaneIndex, entry: Entry): string {
  if (finding === index) {
    return `${iconButton("find-end", "back", "찾기 닫기")}<input type="search" data-input="find" aria-label="찾을 말" placeholder="문서에서 찾기" autocomplete="off" enterkeyhint="search"><span class="hits"></span>${iconButton("find-previous", "up", "이전")}${iconButton("find-next", "down", "다음")}`;
  }
  const title = `<span class="title${wide() ? " inset" : ""}${dual() && state.focus === index ? " focused" : ""}">${html(entry.name)}</span>`;
  if (!wide()) return `${iconButton("back", "back", "뒤로")}${title}${iconButton("outline", "outline", "목차")}${countButton()}${iconButton("more", "more", "더보기")}`;
  const spread = isPdfPath(entry.name) && !dual() ? iconButton("spread", "spread", "두 쪽 보기", state.spread) : "";
  return `${title}${iconButton("find", "find", "찾기")}${iconButton("outline", "outline", "목차")}${spread}${iconButton("more", "more", "더보기")}`;
}

function renderPane(index: PaneIndex): void {
  const element = paneElements[index];
  const visible = screen === "doc" && (dual() || state.focus === index);
  const entry = state.tabs.find((tab) => tab.uri === state.current[index]);
  const slot = element.querySelector(".slot")!;
  const before = slot.firstElementChild;
  element.hidden = !visible || !entry;
  if (element.hidden || !entry) {
    for (const view of views.values()) if (view.element === before) view.hide();
    return;
  }
  const view = viewOf(entry);
  setHtml(element.querySelector(".bar")!, barOf(index, entry));
  if (before !== view.element) {
    for (const other of views.values()) if (other.element === before) other.hide();
    slot.replaceChildren(view.element);
  }
  view.pdf?.setSpread(spreadOn(entry));
  view.restore();
  if (index === state.focus) lastTop = view.element.scrollTop;
  updatePill(view);
}

function updatePill(view: DocumentView): void {
  const pane = view.element.closest(".pane");
  const pill = pane?.querySelector<HTMLElement>(".pill");
  if (!pill) return;
  const { page, count } = view.pdf?.pageState ?? { page: 0, count: 0 };
  pill.hidden = !count;
  pill.innerHTML = `<span>${page} / ${count}</span>`;
  pill.setAttribute("aria-label", `${count}쪽 중 ${page}쪽, 눌러서 이동`);
}

function setBarHidden(hidden: boolean): void {
  barHidden = hidden;
  app.classList.toggle("bar-hidden", hidden && !wide() && finding === null);
}

/* ---------- 그리기: 아래에서 올라오는 창 ---------- */

function choices(label: string, act: string, options: [string, string][], selected: string): string {
  return `<div class="item"><span>${label}</span><div class="choices">${options.map(([value, text]) => `<button data-act="${act}" data-value="${value}" aria-pressed="${value === selected}">${text}</button>`).join("")}</div></div>`;
}

function item(act: string, label: string): string {
  return `<button class="item" data-act="${act}"><span>${label}</span></button>`;
}

function sheetContent(): string {
  const entry = currentEntry();
  const themes = choices("테마", "theme", THEMES, state.theme);
  const size = `<div class="item"><span>글자 크기 <small>${Math.round(state.zoom * 100)}%</small></span><div class="choices"><button data-act="zoom" data-value="-1" aria-label="글자 작게">가-</button><button data-act="zoom" data-value="1" aria-label="글자 크게" class="large">가+</button></div></div>`;
  switch (sheet) {
    case "more": {
      if (!entry) return "";
      const pdf = isPdfPath(entry.name);
      const fit = choices("화면 맞춤", "fit", [["auto", "폭"], ["page", "쪽"]], currentView()?.pdf?.fitMode === "page" ? "page" : currentView()?.pdf?.fitMode ? "auto" : "");
      return `${wide() ? "" : item("find", "찾기")}${pdf ? fit : size}${themes}${item("reload", "다시 읽기")}${item("close-current", "문서 닫기")}`;
    }
    case "outline": {
      if (!outline) return "<h3>목차</h3><p class=\"none\">목차를 읽는 중입니다</p>";
      const top = Math.min(...outline.map(({ depth }) => depth));
      return `<h3>목차</h3>${outline.map(({ title, depth }, index) => `<button class="item entry" style="--depth:${Math.min(depth - top, 4)}" data-act="outline-go" data-value="${index}"><span>${html(title || "제목 없음")}</span></button>`).join("") || '<p class="none">목차가 없는 문서입니다.</p>'}`;
    }
    case "page":
      return `<h3>쪽 이동</h3><form class="ask"><input data-input="page" inputmode="numeric" aria-label="쪽 번호" placeholder="1부터 ${currentView()?.pdf?.pageState.count ?? 1}까지" autocomplete="off"><button>이동</button></form><p class="error" role="alert"></p>`;
    case "settings":
      return `<h3>설정</h3>${themes}${size}${item("licenses", "오픈소스 라이선스")}`;
    case "open":
      return `<h3>폴더 열기</h3><button class="item" data-act="open-downloads"><span>다운로드 폴더<br><small>처음 한 번 모든 파일 접근 허용이 필요합니다</small></span></button>${item("pick-folder", "다른 폴더 고르기")}`;
    case "folder":
      return `${item("folder-refresh", "다시 읽기")}${item("folder-forget", "첫 화면에서 빼기")}`;
    default:
      return "";
  }
}

function renderSheet(): void {
  sheetElement.hidden = !sheet;
  paintBars();
  if (!sheet) {
    drawn.delete(sheetElement);
    sheetElement.replaceChildren();
    return;
  }
  const section = sheetElement.querySelector("section");
  if (section?.dataset.kind === sheet) return void setHtml(section.querySelector(".content")!, sheetContent());
  sheetElement.innerHTML = `<section role="dialog" aria-modal="true" data-kind="${sheet}"><div class="grab"></div><div class="content"></div></section>`;
  setHtml(sheetElement.querySelector(".content")!, sheetContent());
}

function render(): void {
  app.classList.toggle("wide", wide());
  setBarHidden(barHidden);
  renderStrip();
  homeElement.hidden = screen !== "home";
  if (!homeElement.hidden) renderHome();
  folderElement.hidden = screen !== "folder" && !sideOpen();
  folderElement.classList.toggle("side", sideOpen());
  if (!folderElement.hidden) renderFolder();
  tabsElement.hidden = screen !== "tabs";
  if (!tabsElement.hidden) renderTabs();
  renderPane(0);
  renderPane(1);
  renderSheet();
  trimViews();
}

/* ---------- 찾기 ---------- */

function openFind(): void {
  sheet = null;
  finding = state.focus;
  barHidden = false;
  render();
  paneElements[state.focus].querySelector<HTMLInputElement>("[data-input=find]")?.focus();
}

function closeFind(): void {
  if (finding === null) return;
  views.get(state.current[finding] ?? "")?.clearFind();
  finding = null;
}

function showHits({ count, current }: FindResult, query: string): void {
  const hits = app.querySelector(".hits");
  if (hits) hits.textContent = !query ? "" : count ? `${current} / ${count}` : "없음";
}

function runFind(query: string): void {
  currentView()?.find(query, (result) => showHits(result, query));
}

function stepFind(delta: number): void {
  const input = app.querySelector<HTMLInputElement>("[data-input=find]");
  const view = currentView();
  if (view && input?.value) showHits(view.findStep(delta), input.value);
}

/* ---------- 동작 ---------- */

// 아래 창이 떠 있는 동안 상태 줄 자리도 뒤 화면과 같은 색으로 어둡게 한다
const BAR_COLORS = { light: "#ffffff", dark: "#1f2329", lightDimmed: "#949494", darkDimmed: "#121418" };
let barColor = "";

function paintBars(): void {
  const theme = viewHost.dark() ? "dark" : "light";
  const color = BAR_COLORS[sheet ? (`${theme}Dimmed` as const) : theme];
  if (color === barColor) return;
  barColor = color;
  void native.setBars(theme === "dark", color).catch(() => undefined);
}

function applyTheme(): void {
  const dark = state.theme === "dark" || (state.theme === "auto" && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  applyDocumentTheme(dark ? "dark" : "light", "water");
  for (const view of views.values()) view.themeChanged();
  paintBars();
}

function setZoom(zoom: number): void {
  state.zoom = clampZoom(zoom);
  document.documentElement.style.setProperty("--doc-zoom", String(state.zoom));
  for (const view of views.values()) if (!view.pdf) view.restore();
  renderSheet();
  scheduleSave();
}

function back(): void {
  if (sheet) sheet = null;
  else if (finding !== null) closeFind();
  else if (screen === "tabs") screen = currentUri() ? "doc" : "home";
  else if (screen === "doc") screen = origin === "folder" && folder ? "folder" : "home";
  else if (screen === "folder" && filter) setFilter("");
  else if (screen === "folder" && folder?.names.length) folder.names.pop();
  else if (screen === "folder") {
    folder = null;
    screen = "home";
  } else {
    saveNow();
    void native.leaveApp();
    return;
  }
  render();
}

function toggleSplit(): void {
  if (dual()) unsplit(state.focus);
  else {
    const other = [...state.tabs].reverse().find((tab) => tab.uri !== currentUri());
    if (!other) return toast("나란히 볼 문서를 하나 더 열어 주세요");
    state.current = [currentUri(), other.uri];
    state.focus = 0;
    state.split = true;
  }
  scheduleSave();
  render();
}

async function showOutline(): Promise<void> {
  const view = currentView();
  if (!view) return;
  outline = null;
  sheet = "outline";
  render();
  const items = await view.outline().catch(() => []);
  if (sheet !== "outline" || view !== currentView()) return;
  outline = items;
  renderSheet();
}

function goToTypedPage(): void {
  const pdf = currentView()?.pdf;
  const typed = sheetElement.querySelector<HTMLInputElement>("[data-input=page]")?.value.trim() ?? "";
  if (!pdf) return;
  const { count } = pdf.pageState;
  const page = /^\d+$/.test(typed) ? Number(typed) : 0;
  if (page < 1 || page > count) {
    sheetElement.querySelector(".error")!.textContent = `1부터 ${count} 사이의 번호를 넣어 주세요.`;
    return;
  }
  sheet = null;
  render();
  pdf.goToPage(page - 1);
}

const ACTIONS: Record<string, (data: DOMStringMap) => void> = {
  back,
  home: () => {
    closeFind();
    screen = "home";
    render();
  },
  tabs: () => {
    closeFind();
    screen = "tabs";
    render();
  },
  settings: () => openSheet("settings"),
  more: () => openSheet("more"),
  "folder-menu": () => openSheet("folder"),
  page: () => {
    openSheet("page");
    sheetElement.querySelector<HTMLInputElement>("input")?.focus();
  },
  outline: () => void showOutline(),
  "outline-go": ({ value }) => {
    const target = outline?.[Number(value)];
    sheet = null;
    render();
    target?.go();
  },
  "open-folder": () => openSheet("open"),
  "open-downloads": () => {
    sheet = null;
    render();
    void chooseDownloads();
  },
  "pick-folder": () => {
    sheet = null;
    render();
    void chooseFolder();
  },
  "open-file": () => void chooseFile(),
  root: ({ uri }) => openFolder(uri!),
  into: ({ name }) => {
    folder?.names.push(name!);
    setFilter("");
    render();
    part(".folder .list").scrollTop = 0;
  },
  "folder-up": () => {
    folder?.names.pop();
    setFilter("");
    render();
  },
  "folder-refresh": () => {
    sheet = null;
    if (folder) void readTree(folder.uri, true).catch(() => undefined);
    render();
  },
  "folder-forget": () => {
    if (!folder) return;
    const { uri } = folder;
    for (const tab of state.tabs.filter((entry) => entry.root === uri)) closeEntry(tab.uri);
    state.folders = state.folders.filter((known) => known.uri !== uri);
    state.recents = state.recents.filter((recent) => recent.root !== uri);
    trees.delete(uri);
    loadedTrees.delete(uri);
    void native.forgetFolder(uri).catch(() => undefined);
    folder = null;
    sheet = null;
    if (screen === "folder") screen = "home";
    scheduleSave();
    render();
  },
  file: ({ uri, path }) => openEntry({ uri: uri!, name: basename(path!), root: folder!.uri, path }),
  recent: ({ uri }) => {
    const found = state.recents.find((recent) => recent.uri === uri);
    if (found) openEntry({ uri: found.uri, name: found.name, root: found.root, path: found.path });
  },
  tab: ({ uri }) => {
    const found = state.tabs.find((tab) => tab.uri === uri);
    if (found) openEntry(found);
  },
  close: ({ uri }) => closeEntry(uri!),
  "close-current": () => closeEntry(currentUri()!),
  reload: () => {
    sheet = null;
    render();
    currentView()?.reload();
  },
  find: openFind,
  "find-end": back,
  "find-next": () => stepFind(1),
  "find-previous": () => stepFind(-1),
  spread: () => {
    state.spread = !state.spread;
    scheduleSave();
    render();
  },
  split: toggleSplit,
  fit: ({ value }) => {
    currentView()?.pdf?.setFit(value === "page" ? "page" : "auto");
    renderSheet();
  },
  zoom: ({ value }) => setZoom(stepZoom(state.zoom, Number(value))),
  theme: ({ value }) => {
    state.theme = value as ThemeMode;
    applyTheme();
    renderSheet();
    scheduleSave();
  },
  licenses: () => openEntry(LICENSES),
};

function openSheet(kind: Sheet): void {
  sheet = kind;
  render();
}

/* ---------- 입력 ---------- */

// 2칸 보기에서는 누른 칸이 기준이 된다
app.addEventListener(
  "pointerdown",
  (event) => {
    const pane = (event.target as Element).closest<HTMLElement>(".pane");
    const index = Number(pane?.dataset.pane) as PaneIndex;
    if (!pane || !dual() || index === state.focus) return;
    closeFind();
    state.focus = index;
    renderStrip();
    for (const other of [0, 1] as const) {
      const entry = state.tabs.find((tab) => tab.uri === state.current[other]);
      if (entry) setHtml(paneElements[other].querySelector(".bar")!, barOf(other, entry));
    }
    scheduleSave();
  },
  { capture: true },
);

let swipe: { card: HTMLElement; x: number; moved: number } | null = null;
let swiped = false;
app.addEventListener("pointerdown", (event) => {
  const card = (event.target as Element).closest<HTMLElement>(".card");
  swiped = false;
  if (card) swipe = { card, x: event.clientX, moved: 0 };
});
app.addEventListener("pointermove", (event) => {
  if (!swipe) return;
  swipe.moved = event.clientX - swipe.x;
  if (Math.abs(swipe.moved) < 8) return;
  swiped = true;
  swipe.card.style.transform = `translateX(${swipe.moved}px)`;
  swipe.card.style.opacity = String(1 - Math.min(0.8, Math.abs(swipe.moved) / 220));
});
for (const name of ["pointerup", "pointercancel"]) {
  app.addEventListener(name, () => {
    if (!swipe) return;
    const { card, moved } = swipe;
    swipe = null;
    if (name === "pointerup" && Math.abs(moved) > SWIPE_CLOSE_PX) closeEntry(card.dataset.uri!);
    else card.style.transform = card.style.opacity = "";
  });
}

app.addEventListener("click", (event) => {
  if (event.target === sheetElement) return back();
  const button = (event.target as Element).closest<HTMLElement>("[data-act]");
  if (!button || (swiped && button.closest(".card"))) return;
  ACTIONS[button.dataset.act!](button.dataset);
});

app.addEventListener("input", (event) => {
  const input = event.target as HTMLInputElement;
  if (input.dataset.input === "find") runFind(input.value);
  if (input.dataset.input === "filter") {
    filter = input.value;
    renderFolder();
  }
});
app.addEventListener("keydown", (event) => {
  const input = event.target as HTMLInputElement;
  if (event.isComposing || event.key !== "Enter" || input.dataset.input !== "find") return;
  event.preventDefault();
  stepFind(event.shiftKey ? -1 : 1);
});
sheetElement.addEventListener("submit", (event) => {
  event.preventDefault();
  goToTypedPage();
});

window.addEventListener("resize", onResize);
window.addEventListener("pagefolio-back", back);
window.addEventListener("pagefolio-opened", () => void openReceived());
darkQuery.addEventListener("change", applyTheme);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return saveNow();
  // 다른 앱에서 폴더를 바꾸고 돌아왔을 수 있다
  if (folder) void readTree(folder.uri, true).catch(() => undefined);
  else render();
});

/* ---------- 시작 ---------- */

document.documentElement.style.setProperty("--doc-zoom", String(state.zoom));
applyTheme();
if (currentUri()) {
  const entry = currentEntry();
  screen = "doc";
  if (entry?.root && state.folders.some((known) => known.uri === entry.root)) {
    folder = { uri: entry.root, names: (entry.path ?? "").split("/").slice(0, -1) };
    origin = "folder";
  }
}
render();
for (const { uri } of state.folders) void readTree(uri).catch(() => undefined);
void openReceived();
