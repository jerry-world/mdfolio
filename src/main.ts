import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openPath, openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import "./styles.css";
import { applyDocumentTheme, documentStyleSheet, type ResolvedTheme } from "./doc-styles";
import { Finder, type FindResult } from "./find";
import { basename, dirname, isExternalUrl, isMarkdownPath, resolvePath } from "./paths";
import { renderMarkdown, renderMermaid, slugify, upgradeCallouts } from "./render";
import { formatKeys, IS_MAC, SHORTCUT_GROUPS } from "./shortcuts";
import { fuzzyScore, Sidebar } from "./sidebar";
import { installTooltips } from "./tooltip";
import {
  autoColumns,
  defaultLayout,
  defaultTracks,
  isPreset,
  type LayoutMode,
  type LayoutState,
  MAX_CUSTOM_COLUMNS,
  MAX_PANES,
  MAX_SPAN_ROWS,
  modeForCount,
  packTiles,
  paneCountOf,
  PRESET_MODES,
  PRESETS,
  restoreLayout,
} from "./layout";

type ThemeMode = "auto" | "light" | "dark";

interface Tab {
  id: number;
  path: string;
  host: HTMLDivElement;
  root: ShadowRoot;
  doc: HTMLDivElement;
  source: string | null;
  scrollTop: number;
}

interface Pane {
  id: number;
  tabs: Tab[];
  activeTabId: number | null;
  element: HTMLDivElement;
  tabbar: HTMLDivElement;
  actions: HTMLDivElement;
  content: HTMLDivElement;
  empty: HTMLDivElement;
  findbar: HTMLDivElement;
  findInput: HTMLInputElement;
  findCount: HTMLSpanElement;
}

interface OpenRequest {
  files: string[];
  folder: string | null;
}

interface OpenOptions {
  pane?: Pane;
  heading?: string;
  activate?: boolean;
  scrollTop?: number;
}

interface SessionPane {
  tabs: { path: string; scrollTop: number }[];
  active: number;
}

interface Session {
  layout?: unknown;
  /** 예전 세션(배치 기능 전)의 좌우/상하 값 - 읽기만 */
  orientation?: "row" | "column";
  activePane: number;
  panes: SessionPane[];
}

type DropTarget =
  | { kind: "tab"; pane: Pane; index: number; marker: HTMLElement; side: "before" | "after" }
  | { kind: "end"; pane: Pane }
  | { kind: "pane"; pane: Pane }
  | { kind: "split"; pane: Pane; side: "before" | "after" };

const APP_NAME = "MD Viewer";
const MAX_CLOSED = 30;
const DRAG_THRESHOLD = 5;
const SPLIT_ZONE_RATIO = 0.25;
const RELOAD_DEBOUNCE_MS = 120;
const SAVE_DEBOUNCE_MS = 400;
const MIN_PANE_SIZE = 160;
const ZOOM_STEPS = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.2, 1.33, 1.5, 1.75, 2];
const DEFAULT_ZOOM_INDEX = ZOOM_STEPS.indexOf(1);
const THEME_ORDER: ThemeMode[] = ["auto", "light", "dark"];
const THEME_LABELS: Record<ThemeMode, string> = { auto: "시스템 설정 따르기", light: "라이트", dark: "다크" };
const OPEN_FILTER_EXTENSIONS = ["md", "markdown", "mdown", "mkd", "mdx", "txt"];
const STORAGE = { session: "mdviewer.session", theme: "mdviewer.theme", zoom: "mdviewer.zoom" };

const panesElement = document.getElementById("panes") as HTMLDivElement;
const overlay = document.getElementById("overlay") as HTMLDivElement;
const toastElement = document.getElementById("toast") as HTMLDivElement;
const appWindow = getCurrentWindow();
const finder = new Finder();
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

const state = {
  panes: [] as Pane[],
  activePaneId: 0,
  layout: defaultLayout() as LayoutState,
  closed: [] as string[],
  themeMode: readThemeMode(),
  zoomIndex: readZoomIndex(),
  restoring: false,
  layingOut: false,
};
let nextId = 1;
let saveTimer: number | undefined;
let toastTimer: number | undefined;
const reloadTimers = new Map<string, number>();
const sidebar = new Sidebar(document.getElementById("sidebar") as HTMLElement, document.getElementById("sidebar-resizer") as HTMLElement, {
  openFile: (path, inOtherPane) => void openFile(path, { pane: inOtherPane ? otherPane() : activePane() }),
  activePath: () => activeTab()?.path,
  chooseFolder: () => void showFolderDialog(),
  notify: showToast,
});
const MAX_QUICK_OPEN_RESULTS = 50;

function readThemeMode(): ThemeMode {
  const stored = localStorage.getItem(STORAGE.theme);
  return THEME_ORDER.includes(stored as ThemeMode) ? (stored as ThemeMode) : "auto";
}

function readZoomIndex(): number {
  const stored = Number(localStorage.getItem(STORAGE.zoom));
  return Number.isInteger(stored) && stored >= 0 && stored < ZOOM_STEPS.length && localStorage.getItem(STORAGE.zoom) !== null
    ? stored
    : DEFAULT_ZOOM_INDEX;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function showToast(message: string): void {
  toastElement.textContent = message;
  toastElement.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastElement.hidden = true), 2200);
}

/* ---------- 상태 조회 ---------- */

function allTabs(): Tab[] {
  return state.panes.flatMap((pane) => pane.tabs);
}

function activePane(): Pane {
  return state.panes.find((pane) => pane.id === state.activePaneId) ?? state.panes[0];
}

function activeTabOf(pane: Pane): Tab | undefined {
  return pane.tabs.find((tab) => tab.id === pane.activeTabId);
}

function activeTab(): Tab | undefined {
  return activeTabOf(activePane());
}

function paneOfTab(tab: Tab): Pane | undefined {
  return state.panes.find((pane) => pane.tabs.includes(tab));
}

function paneFromElement(element: Element | null): Pane | undefined {
  const paneElement = element?.closest(".pane");
  return state.panes.find((pane) => pane.element === paneElement);
}

/* ---------- 테마·확대 ---------- */

function resolvedTheme(): ResolvedTheme {
  if (state.themeMode === "auto") return darkQuery.matches ? "dark" : "light";
  return state.themeMode;
}

function applyTheme(repaint: boolean): void {
  const theme = resolvedTheme();
  document.documentElement.dataset.theme = theme;
  applyDocumentTheme(theme);
  if (!repaint) return;
  for (const tab of allTabs()) {
    if (tab.source !== null && tab.doc.querySelector(".mermaid-block")) void paint(tab, tab.source, true);
  }
}

function setThemeMode(mode: ThemeMode): void {
  state.themeMode = mode;
  localStorage.setItem(STORAGE.theme, mode);
  applyTheme(true);
  showToast(`테마: ${THEME_LABELS[mode]}`);
}

function cycleTheme(): void {
  setThemeMode(THEME_ORDER[(THEME_ORDER.indexOf(state.themeMode) + 1) % THEME_ORDER.length]);
}

function applyZoom(announce: boolean): void {
  const zoom = ZOOM_STEPS[state.zoomIndex];
  document.documentElement.style.setProperty("--doc-zoom", String(zoom));
  localStorage.setItem(STORAGE.zoom, String(state.zoomIndex));
  if (announce) showToast(`확대 ${Math.round(zoom * 100)}%`);
}

function changeZoom(delta: number | "reset"): void {
  state.zoomIndex =
    delta === "reset" ? DEFAULT_ZOOM_INDEX : Math.min(ZOOM_STEPS.length - 1, Math.max(0, state.zoomIndex + delta));
  applyZoom(true);
}

/* ---------- 문서 렌더링 ---------- */

function resolveImages(tab: Tab): void {
  const base = dirname(tab.path);
  tab.doc.querySelectorAll<HTMLImageElement>("img").forEach((image) => {
    const embed = image.dataset.wikiembed;
    if (embed) {
      void invoke<string | null>("resolve_wikilink", { from: tab.path, target: embed }).then((found) => {
        if (found) image.src = convertFileSrc(found);
      });
      return;
    }
    const source = image.getAttribute("src");
    if (!source || source.startsWith("data:") || isExternalUrl(source)) return;
    image.src = convertFileSrc(resolvePath(base, safeDecode(source)));
  });
}

async function paint(tab: Tab, text: string, keepScroll: boolean): Promise<void> {
  const scroll = tab.host.hidden ? tab.scrollTop : tab.host.scrollTop;
  if (finder.isActiveOn(tab.doc)) finder.clear();
  tab.source = text;
  const rendered = renderMarkdown(text);
  tab.doc.innerHTML = rendered.html;
  upgradeCallouts(tab.doc);
  resolveImages(tab);
  await renderMermaid(tab.doc, rendered.mermaidSources, resolvedTheme() === "dark");
  if (keepScroll) {
    tab.scrollTop = scroll;
    if (!tab.host.hidden) tab.host.scrollTop = scroll;
  }
  const pane = paneOfTab(tab);
  if (pane && pane.activeTabId === tab.id && !pane.findbar.hidden) runFind(pane);
}

async function loadTab(tab: Tab, keepScroll: boolean): Promise<void> {
  try {
    const text = await invoke<string>("read_text", { path: tab.path });
    await paint(tab, text, keepScroll);
  } catch (error) {
    tab.source = null;
    tab.doc.innerHTML = `<div class="load-error"><h3>파일을 열 수 없습니다</h3><p>${escapeHtml(tab.path)}</p><p>${escapeHtml(
      String(error),
    )}</p></div>`;
  }
}

function scrollToHeading(tab: Tab, id: string): void {
  const target = tab.root.getElementById(id) ?? tab.root.getElementById(slugify(id));
  target?.scrollIntoView({ block: "start" });
}

function handleDocumentClick(tab: Tab, event: MouseEvent): void {
  const anchor = (event.target as Element | null)?.closest?.("a");
  if (!anchor) return;
  event.preventDefault();
  const pane = paneOfTab(tab);
  const wikilink = anchor.dataset.wikilink;
  if (wikilink !== undefined) {
    const heading = anchor.dataset.heading || undefined;
    if (!wikilink) {
      if (heading) scrollToHeading(tab, heading);
      return;
    }
    void invoke<string | null>("resolve_wikilink", { from: tab.path, target: wikilink }).then((found) => {
      if (found) void openFile(found, { pane, heading });
      else showToast(`「${wikilink}」 문서를 찾지 못했습니다`);
    });
    return;
  }
  const href = anchor.getAttribute("href") ?? "";
  if (!href) return;
  if (href.startsWith("#")) {
    scrollToHeading(tab, safeDecode(href.slice(1)));
    return;
  }
  if (isExternalUrl(href)) {
    void openUrl(href);
    return;
  }
  const [pathPart, hash] = href.split("#");
  const target = resolvePath(dirname(tab.path), safeDecode(pathPart));
  if (isMarkdownPath(target)) void openFile(target, { pane, heading: hash ? safeDecode(hash) : undefined });
  else void openPath(target).catch((error) => showToast(`열 수 없습니다: ${error}`));
}

/* ---------- 탭 ---------- */

function createTab(path: string): Tab {
  const host = document.createElement("div");
  host.className = "doc-host";
  host.tabIndex = -1;
  host.hidden = true;
  const root = host.attachShadow({ mode: "open" });
  root.adoptedStyleSheets = [documentStyleSheet()];
  const doc = document.createElement("div");
  doc.className = "doc";
  root.append(doc);
  const tab: Tab = { id: nextId++, path, host, root, doc, source: null, scrollTop: 0 };
  doc.addEventListener("click", (event) => handleDocumentClick(tab, event));
  host.addEventListener(
    "scroll",
    () => {
      if (state.layingOut || host.hidden) return;
      tab.scrollTop = host.scrollTop;
      scheduleSave();
    },
    { passive: true },
  );
  void invoke("watch_file", { path }).catch(() => undefined);
  return tab;
}

function findOpenTab(path: string): Tab | undefined {
  return activePane().tabs.find((tab) => tab.path === path) ?? allTabs().find((tab) => tab.path === path);
}

async function openFile(path: string, options: OpenOptions = {}): Promise<Tab> {
  const existing = options.pane ? options.pane.tabs.find((tab) => tab.path === path) : findOpenTab(path);
  if (existing) {
    const pane = paneOfTab(existing)!;
    if (options.activate !== false) activateTab(pane, existing);
    if (options.heading) scrollToHeading(existing, options.heading);
    return existing;
  }
  const pane = options.pane ?? activePane();
  const tab = createTab(path);
  tab.scrollTop = options.scrollTop ?? 0;
  const activeIndex = pane.tabs.findIndex((candidate) => candidate.id === pane.activeTabId);
  pane.tabs.splice(activeIndex >= 0 ? activeIndex + 1 : pane.tabs.length, 0, tab);
  pane.content.append(tab.host);
  if (options.activate !== false) activateTab(pane, tab);
  else renderTabbar(pane);
  await loadTab(tab, false);
  if (!tab.host.hidden) tab.host.scrollTop = tab.scrollTop;
  if (options.heading) scrollToHeading(tab, options.heading);
  scheduleSave();
  return tab;
}

async function openFiles(paths: string[], pane?: Pane): Promise<void> {
  const accepted = paths.filter((path) => isMarkdownPath(path) || /\.txt$/i.test(path));
  if (accepted.length < paths.length) showToast("마크다운(.md) 파일만 열 수 있습니다");
  for (const path of accepted) await openFile(path, { pane });
}

function activateTab(pane: Pane, tab: Tab): void {
  const previous = activeTabOf(pane);
  if (previous && previous !== tab) previous.host.hidden = true;
  pane.activeTabId = tab.id;
  tab.host.hidden = false;
  tab.host.scrollTop = tab.scrollTop;
  setActivePane(pane);
  renderTabbar(pane);
  updateEmpty(pane);
  if (!pane.findbar.hidden) runFind(pane);
  else if (finder.isActiveOn(previous?.doc as HTMLElement)) finder.clear();
  if (document.activeElement !== pane.findInput) tab.host.focus({ preventScroll: true });
  scrollTabIntoView(pane, tab);
  scheduleSave();
}

function disposeTab(tab: Tab, remember: boolean): void {
  if (finder.isActiveOn(tab.doc)) finder.clear();
  tab.host.remove();
  if (remember) {
    state.closed.push(tab.path);
    if (state.closed.length > MAX_CLOSED) state.closed.shift();
  }
  if (!allTabs().some((candidate) => candidate.path === tab.path)) {
    void invoke("unwatch_file", { path: tab.path }).catch(() => undefined);
  }
}

function closeTab(pane: Pane, tab: Tab, remember = true): void {
  const index = pane.tabs.indexOf(tab);
  if (index < 0) return;
  pane.tabs.splice(index, 1);
  disposeTab(tab, remember);
  if (pane.activeTabId === tab.id) {
    pane.activeTabId = null;
    const next = pane.tabs[index] ?? pane.tabs[index - 1];
    if (next) activateTab(pane, next);
  }
  if (!pane.tabs.length && state.panes.length > 1 && !state.layout.locked) {
    removePane(pane, true);
  } else {
    renderTabbar(pane);
    updateEmpty(pane);
    updateWindowTitle();
  }
  scheduleSave();
}

function closeActiveTab(): void {
  const pane = activePane();
  const tab = activeTabOf(pane);
  if (tab) closeTab(pane, tab);
  else if (state.panes.length > 1) removePane(pane, true);
}

function reopenClosedTab(): void {
  const path = state.closed.pop();
  if (path) void openFile(path);
}

function nextTab(delta: number): void {
  const pane = activePane();
  if (!pane.tabs.length) return;
  const index = pane.tabs.findIndex((tab) => tab.id === pane.activeTabId);
  const length = pane.tabs.length;
  activateTab(pane, pane.tabs[(((index + delta) % length) + length) % length]);
}

function selectTabByNumber(number: number): void {
  const pane = activePane();
  const tab = number === 9 ? pane.tabs[pane.tabs.length - 1] : pane.tabs[number - 1];
  if (tab) activateTab(pane, tab);
}

function scrollTabIntoView(pane: Pane, tab: Tab): void {
  const element = pane.tabbar.querySelector<HTMLElement>(`[data-tab-id="${tab.id}"]`);
  element?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function renderTabbar(pane: Pane): void {
  const elements = pane.tabs.map((tab) => {
    const element = document.createElement("div");
    element.className = `tab${tab.id === pane.activeTabId ? " active" : ""}`;
    element.dataset.tabId = String(tab.id);
    element.title = tab.path;
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = basename(tab.path);
    const close = document.createElement("button");
    close.className = "close";
    close.textContent = "×";
    close.dataset.tip = `탭 닫기 (${formatKeys("Mod+W")})`;
    close.addEventListener("pointerdown", (event) => event.stopPropagation());
    close.addEventListener("click", () => closeTab(pane, tab));
    element.addEventListener("auxclick", (event) => {
      if (event.button === 1) closeTab(pane, tab);
    });
    element.addEventListener("pointerdown", (event) => startTabDrag(event, pane, tab));
    element.append(label, close);
    return element;
  });
  const spacer = document.createElement("div");
  spacer.className = "tabbar-spacer";
  spacer.addEventListener("dblclick", () => void showOpenDialog());
  pane.tabbar.replaceChildren(...elements, spacer);
}

function updateEmpty(pane: Pane): void {
  pane.empty.hidden = pane.tabs.length > 0;
}

function updateWindowTitle(): void {
  const tab = activeTab();
  void appWindow.setTitle(tab ? `${basename(tab.path)} - ${APP_NAME}` : APP_NAME);
  sidebar.highlight();
}

function otherPane(): Pane {
  const current = activePane();
  if (state.panes.length > 1) return state.panes[(state.panes.indexOf(current) + 1) % state.panes.length];
  return addPane(current, "after") ?? current;
}

/* ---------- 분할 창(배치) ---------- */

type PaneSide = "before" | "after";

const GRID_GAP_PX = 4;
const LAYOUT_LOCKED_MESSAGE = "배치가 잠겨 있습니다 (배치 버튼에서 잠금 해제)";
const gutterLayer = document.createElement("div");
gutterLayer.className = "gutter-layer";
const layoutPopover = document.createElement("div");
layoutPopover.id = "layout-popover";
layoutPopover.hidden = true;
document.body.append(layoutPopover);

function setActivePane(pane: Pane): void {
  state.activePaneId = pane.id;
  state.panes.forEach((candidate) => candidate.element.classList.toggle("active", candidate === pane));
  updateWindowTitle();
}

function createPane(reference?: Pane, side: PaneSide = "after"): Pane {
  const element = document.createElement("div");
  element.className = "pane";
  const head = document.createElement("div");
  head.className = "pane-head";
  const tabbar = document.createElement("div");
  tabbar.className = "tabbar";
  const actions = document.createElement("div");
  actions.className = "pane-actions";
  head.append(tabbar, actions);
  const findbar = document.createElement("div");
  findbar.className = "findbar";
  findbar.hidden = true;
  const findInput = document.createElement("input");
  findInput.placeholder = "문서에서 찾기";
  const findCount = document.createElement("span");
  findCount.className = "count";
  const previousButton = document.createElement("button");
  previousButton.textContent = "↑";
  previousButton.dataset.tip = `이전 찾기 (${formatKeys("Mod+Shift+G")})`;
  const nextButton = document.createElement("button");
  nextButton.textContent = "↓";
  nextButton.dataset.tip = `다음 찾기 (${formatKeys("Mod+G")})`;
  const closeButton = document.createElement("button");
  closeButton.textContent = "닫기";
  closeButton.dataset.tip = "찾기 닫기 (Esc)";
  findbar.append(findInput, findCount, previousButton, nextButton, closeButton);
  const content = document.createElement("div");
  content.className = "content";
  const empty = document.createElement("div");
  empty.className = "empty";
  empty.innerHTML = `<h2>열린 문서가 없습니다</h2>
    <p>.md 파일을 끌어다 놓거나 <kbd>${formatKeys("Mod+O")}</kbd> 로 여세요.<br>단축키 전체 목록은 <kbd>${formatKeys("Mod+/")}</kbd></p>`;
  const openButton = document.createElement("button");
  openButton.textContent = "파일 열기";
  openButton.addEventListener("click", () => void showOpenDialog());
  empty.append(openButton);
  content.append(empty);
  const spanHandle = document.createElement("div");
  spanHandle.className = "span-handle";
  spanHandle.dataset.tip = "끌어서 이 칸의 크기(가로·세로 몇 칸) 정하기";
  element.append(head, findbar, content, spanHandle);

  const pane: Pane = {
    id: nextId++,
    tabs: [],
    activeTabId: null,
    element,
    tabbar,
    actions,
    content,
    empty,
    findbar,
    findInput,
    findCount,
  };
  element.addEventListener(
    "pointerdown",
    () => {
      if (state.activePaneId !== pane.id) setActivePane(pane);
    },
    true,
  );
  findInput.addEventListener("input", () => runFind(pane));
  findInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      updateFindCount(pane, finder.move(event.shiftKey ? -1 : 1));
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeFind(pane);
    }
  });
  previousButton.addEventListener("click", () => updateFindCount(pane, finder.move(-1)));
  nextButton.addEventListener("click", () => updateFindCount(pane, finder.move(1)));
  closeButton.addEventListener("click", () => closeFind(pane));
  spanHandle.addEventListener("pointerdown", (event) => startSpanDrag(event, pane));

  const index = reference ? state.panes.indexOf(reference) + (side === "after" ? 1 : 0) : state.panes.length;
  state.panes.splice(index, 0, pane);
  state.layout.spans.splice(index, 0, { columns: 1, rows: 1 });
  renderTabbar(pane);
  return pane;
}

// 배치를 바꾸는 동안(경계선·칸 모서리·탭 끌기) 문서 글자가 선택되거나 끌리지 않게 문서 영역을 잠시 막는다
function beginLayoutEdit(): void {
  document.body.classList.add("layout-editing");
  window.getSelection()?.removeAllRanges();
}

function endLayoutEdit(): void {
  document.body.classList.remove("layout-editing");
}

function fitSpans(): void {
  const spans = state.layout.spans;
  while (spans.length < state.panes.length) spans.push({ columns: 1, rows: 1 });
  spans.length = state.panes.length;
}

function applyGrid(): void {
  const layout = state.layout;
  fitSpans();
  if (isPreset(layout.mode)) {
    const tracks = layout.tracks[layout.mode] ?? defaultTracks(layout.mode);
    panesElement.style.gridTemplateColumns = tracks.columns.map((value) => `minmax(0, ${value}fr)`).join(" ");
    panesElement.style.gridTemplateRows = tracks.rows.map((value) => `minmax(0, ${value}fr)`).join(" ");
    state.panes.forEach((pane) => {
      pane.element.style.gridColumn = "";
      pane.element.style.gridRow = "";
    });
  } else {
    const { placements, rows } = packTiles(layout.spans, layout.customColumns);
    panesElement.style.gridTemplateColumns = `repeat(${layout.customColumns}, minmax(0, 1fr))`;
    panesElement.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
    placements.forEach((placement, index) => {
      const element = state.panes[index].element;
      element.style.gridColumn = `${placement.column} / span ${placement.columns}`;
      element.style.gridRow = `${placement.row} / span ${placement.rows}`;
    });
  }
}

// 분할 창 DOM 을 다시 배치하면 스크롤 위치가 0으로 돌아가므로, 순서가 그대로면 옮기지 않고 바뀐 경우만 되돌린다
function layoutPanes(): void {
  state.layingOut = true;
  const layout = state.layout;
  panesElement.className = `layout-${layout.mode}${layout.locked ? " locked" : ""}`;
  const wanted = [...state.panes.map((pane) => pane.element), gutterLayer];
  const current = Array.from(panesElement.children);
  if (wanted.length !== current.length || wanted.some((element, index) => element !== current[index])) {
    panesElement.replaceChildren(...wanted);
    for (const pane of state.panes) {
      const tab = activeTabOf(pane);
      if (tab) tab.host.scrollTop = tab.scrollTop;
    }
  }
  applyGrid();
  state.panes.forEach(renderPaneActions);
  requestAnimationFrame(() => {
    state.layingOut = false;
    renderGutters();
  });
}

function trackSizes(template: string): number[] {
  return template
    .split(" ")
    .map((value) => Number.parseFloat(value))
    .filter((value) => Number.isFinite(value));
}

// 고정 배치에서 칸 사이 경계선을 끌어 비율을 정한다(배치마다 따로 기억, 두 번 누르면 같은 크기로)
function renderGutters(): void {
  gutterLayer.replaceChildren();
  const layout = state.layout;
  if (!isPreset(layout.mode) || layout.locked) return;
  const mode = layout.mode;
  const style = getComputedStyle(panesElement);
  for (const axis of ["columns", "rows"] as const) {
    const sizes = trackSizes(axis === "columns" ? style.gridTemplateColumns : style.gridTemplateRows);
    let offset = 0;
    for (let index = 1; index < sizes.length; index += 1) {
      offset += sizes[index - 1] + (index > 1 ? GRID_GAP_PX : 0);
      const gutter = document.createElement("div");
      gutter.className = `gutter ${axis === "columns" ? "vertical" : "horizontal"}`;
      gutter.style[axis === "columns" ? "left" : "top"] = `${offset + GRID_GAP_PX / 2}px`;
      gutter.dataset.tip = "끌어서 크기 조절 · 두 번 누르면 같은 크기로";
      gutter.addEventListener("dblclick", () => {
        layout.tracks[mode] = defaultTracks(mode);
        applyGrid();
        renderGutters();
        scheduleSave();
      });
      gutter.addEventListener("pointerdown", (event) => startGutterDrag(event, gutter, axis, index, sizes));
      gutterLayer.append(gutter);
    }
  }
}

function startGutterDrag(event: PointerEvent, gutter: HTMLElement, axis: "columns" | "rows", index: number, startSizes: number[]): void {
  const layout = state.layout;
  if (!isPreset(layout.mode)) return;
  const mode = layout.mode;
  event.preventDefault();
  gutter.setPointerCapture(event.pointerId);
  gutter.classList.add("dragging");
  beginLayoutEdit();
  const start = axis === "columns" ? event.clientX : event.clientY;
  const before = startSizes[index - 1];
  const after = startSizes[index];
  const onMove = (moveEvent: PointerEvent) => {
    const delta = (axis === "columns" ? moveEvent.clientX : moveEvent.clientY) - start;
    const size = Math.min(before + after - MIN_PANE_SIZE, Math.max(MIN_PANE_SIZE, before + delta));
    const sizes = [...startSizes];
    sizes[index - 1] = size;
    sizes[index] = before + after - size;
    const tracks = layout.tracks[mode] ?? defaultTracks(mode);
    layout.tracks[mode] = { ...tracks, [axis]: sizes };
    applyGrid();
    gutter.style[axis === "columns" ? "left" : "top"] = `${sizes.slice(0, index).reduce((sum, value) => sum + value, 0) + GRID_GAP_PX * (index - 1) + GRID_GAP_PX / 2}px`;
  };
  const onUp = () => {
    gutter.removeEventListener("pointermove", onMove);
    gutter.removeEventListener("pointerup", onUp);
    endLayoutEdit();
    renderGutters();
    scheduleSave();
  };
  gutter.addEventListener("pointermove", onMove);
  gutter.addEventListener("pointerup", onUp);
}

// 사용자 지정 배치: 칸 오른쪽 아래 모서리를 끌어 그 칸이 가로·세로 몇 칸을 차지할지 정한다(나머지는 빈자리 채우기)
function startSpanDrag(event: PointerEvent, pane: Pane): void {
  const layout = state.layout;
  if (layout.mode !== "custom" || layout.locked) return;
  event.preventDefault();
  event.stopPropagation();
  const handle = event.currentTarget as HTMLElement;
  handle.setPointerCapture(event.pointerId);
  beginLayoutEdit();
  const area = panesElement.getBoundingClientRect();
  const rows = packTiles(layout.spans, layout.customColumns).rows;
  const cellWidth = (area.width - GRID_GAP_PX * (layout.customColumns - 1)) / layout.customColumns;
  const cellHeight = (area.height - GRID_GAP_PX * (rows - 1)) / rows;
  const origin = pane.element.getBoundingClientRect();
  const onMove = (moveEvent: PointerEvent) => {
    const index = state.panes.indexOf(pane);
    const columns = Math.min(layout.customColumns, Math.max(1, Math.round((moveEvent.clientX - origin.left + GRID_GAP_PX) / (cellWidth + GRID_GAP_PX))));
    const spanRows = Math.min(MAX_SPAN_ROWS, Math.max(1, Math.round((moveEvent.clientY - origin.top + GRID_GAP_PX) / (cellHeight + GRID_GAP_PX))));
    const span = layout.spans[index];
    if (span.columns === columns && span.rows === spanRows) return;
    layout.spans[index] = { columns, rows: spanRows };
    applyGrid();
  };
  const onUp = () => {
    handle.removeEventListener("pointermove", onMove);
    handle.removeEventListener("pointerup", onUp);
    endLayoutEdit();
    scheduleSave();
  };
  handle.addEventListener("pointermove", onMove);
  handle.addEventListener("pointerup", onUp);
}

function layoutIcon(mode: LayoutMode): string {
  const cells: Record<LayoutMode, string> = {
    single: '<rect x="2" y="2" width="20" height="14" rx="1"/>',
    columns2: '<rect x="2" y="2" width="9.5" height="14" rx="1"/><rect x="12.5" y="2" width="9.5" height="14" rx="1"/>',
    rows2: '<rect x="2" y="2" width="20" height="6.5" rx="1"/><rect x="2" y="9.5" width="20" height="6.5" rx="1"/>',
    columns3: '<rect x="2" y="2" width="6" height="14" rx="1"/><rect x="9" y="2" width="6" height="14" rx="1"/><rect x="16" y="2" width="6" height="14" rx="1"/>',
    grid4: '<rect x="2" y="2" width="9.5" height="6.5" rx="1"/><rect x="12.5" y="2" width="9.5" height="6.5" rx="1"/><rect x="2" y="9.5" width="9.5" height="6.5" rx="1"/><rect x="12.5" y="9.5" width="9.5" height="6.5" rx="1"/>',
    custom: '<rect x="2" y="2" width="13" height="14" rx="1"/><rect x="16" y="2" width="6" height="6.5" rx="1"/><rect x="16" y="9.5" width="6" height="6.5" rx="1"/>',
  };
  return `<svg viewBox="0 0 24 18" width="24" height="18" aria-hidden="true" fill="currentColor" fill-opacity="0.55" stroke="currentColor" stroke-width="0.8">${cells[mode]}</svg>`;
}

const LAYOUT_BUTTON_ICON =
  '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M8 2.5v11M1.5 8h6.5"/></svg>';

function paneActionButton(pane: Pane, html: string, tip: string, action: (button: HTMLButtonElement) => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.innerHTML = html;
  button.dataset.tip = tip;
  button.setAttribute("aria-label", tip.replace(/\s*\(.*\)$/, ""));
  button.addEventListener("pointerdown", (event) => event.stopPropagation());
  button.addEventListener("click", () => {
    setActivePane(pane);
    action(button);
  });
  return button;
}

function renderPaneActions(pane: Pane): void {
  const buttons = [
    paneActionButton(pane, LAYOUT_BUTTON_ICON, `배치 고르기·사용자 지정·잠금 (${formatKeys("Mod+Alt+L")})`, (button) => toggleLayoutPicker(button)),
  ];
  if (state.panes.length > 1 && !state.layout.locked) {
    buttons.push(paneActionButton(pane, "✕", "이 칸 닫기 (탭은 옆 칸으로 합쳐짐)", () => removePane(pane)));
  }
  pane.actions.replaceChildren(...buttons);
}

function closeLayoutPicker(): void {
  layoutPopover.hidden = true;
  layoutPopover.replaceChildren();
}

function toggleLayoutPicker(anchor?: HTMLElement): void {
  if (!layoutPopover.hidden) {
    closeLayoutPicker();
    return;
  }
  renderLayoutPicker();
  layoutPopover.hidden = false;
  const target = (anchor ?? activePane().actions).getBoundingClientRect();
  const box = layoutPopover.getBoundingClientRect();
  layoutPopover.style.left = `${Math.max(6, Math.min(window.innerWidth - box.width - 6, target.right - box.width))}px`;
  layoutPopover.style.top = `${target.bottom + 6}px`;
}

function renderLayoutPicker(): void {
  const layout = state.layout;
  const title = document.createElement("div");
  title.className = "popover-title";
  title.textContent = "배치";
  const options = document.createElement("div");
  options.className = "layout-options";
  for (const mode of [...PRESET_MODES, "custom"] as LayoutMode[]) {
    const option = document.createElement("button");
    option.className = `layout-option${layout.mode === mode ? " active" : ""}`;
    option.disabled = layout.locked;
    option.innerHTML = `${layoutIcon(mode)}<span>${isPreset(mode) ? PRESETS[mode].label : "사용자 지정"}</span>`;
    option.addEventListener("click", () => {
      setLayoutMode(mode);
      renderLayoutPicker();
    });
    options.append(option);
  }
  const children: HTMLElement[] = [title, options];
  if (layout.mode === "custom") {
    const custom = document.createElement("div");
    custom.className = "custom-controls";
    const label = document.createElement("span");
    label.textContent = `열 수 ${layout.customColumns}`;
    const minus = popoverButton("−", "열 하나 줄이기", () => changeCustomColumns(-1));
    const plus = popoverButton("+", "열 하나 늘리기", () => changeCustomColumns(1));
    const add = popoverButton("칸 추가", `빈 칸 하나 더 (최대 ${MAX_PANES}칸)`, () => addPane(state.panes[state.panes.length - 1], "after"));
    const reset = popoverButton("크기 초기화", "모든 칸을 1×1 로", () => {
      layout.spans = layout.spans.map(() => ({ columns: 1, rows: 1 }));
      layoutPanes();
      scheduleSave();
    });
    for (const button of [minus, plus, add, reset]) button.disabled = layout.locked;
    custom.append(label, minus, plus, add, reset);
    const hint = document.createElement("p");
    hint.className = "popover-hint";
    hint.textContent = "칸 오른쪽 아래 모서리를 끌면 그 칸의 크기가 바뀝니다";
    children.push(custom, hint);
  }
  const lock = popoverButton(layout.locked ? "🔒 배치 잠금 해제" : "🔓 배치 잠그기", "잠그면 칸 수·크기·경계선을 바꿀 수 없습니다", toggleLayoutLock);
  lock.className = "lock-button";
  children.push(lock);
  layoutPopover.replaceChildren(...children);
}

function popoverButton(label: string, tip: string, action: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.textContent = label;
  button.dataset.tip = tip;
  button.addEventListener("click", () => {
    action();
    if (!layoutPopover.hidden) renderLayoutPicker();
  });
  return button;
}

document.addEventListener(
  "pointerdown",
  (event) => {
    if (layoutPopover.hidden) return;
    const target = event.target as Element;
    if (layoutPopover.contains(target) || target.closest?.(".pane-actions")) return;
    closeLayoutPicker();
  },
  true,
);

function toggleLayoutLock(): void {
  state.layout.locked = !state.layout.locked;
  layoutPanes();
  scheduleSave();
  showToast(state.layout.locked ? "배치를 잠갔습니다" : "배치 잠금을 풀었습니다");
}

function changeCustomColumns(delta: number): void {
  const layout = state.layout;
  layout.customColumns = Math.min(MAX_CUSTOM_COLUMNS, Math.max(1, layout.customColumns + delta));
  layoutPanes();
  scheduleSave();
}

function syncModeToCount(): void {
  const layout = state.layout;
  const next = modeForCount(state.panes.length, layout.mode);
  if (next === "custom" && layout.mode !== "custom") layout.customColumns = autoColumns(state.panes.length);
  layout.mode = next;
}

// 탭을 다른 칸으로 옮긴다. 같은 파일이 이미 있으면 옮기지 않고 닫는다(옮기는 쪽 칸은 지우지 않는다)
function transferTabs(from: Pane, to: Pane): void {
  const moving = from.tabs.splice(0);
  from.activeTabId = null;
  for (const tab of moving) {
    if (to.tabs.some((candidate) => candidate.path === tab.path)) {
      disposeTab(tab, false);
      continue;
    }
    tab.host.hidden = true;
    to.tabs.push(tab);
    to.content.append(tab.host);
  }
  renderTabbar(to);
  updateEmpty(to);
  if (!activeTabOf(to) && to.tabs.length) activateTab(to, to.tabs[0]);
}

function detachPane(pane: Pane): void {
  const index = state.panes.indexOf(pane);
  if (index < 0) return;
  state.panes.splice(index, 1);
  state.layout.spans.splice(index, 1);
  pane.element.remove();
  if (state.activePaneId === pane.id) {
    const next = state.panes[Math.min(index, state.panes.length - 1)];
    setActivePane(next);
    activeTabOf(next)?.host.focus({ preventScroll: true });
  }
}

// 칸 수를 맞춘다 - 늘어난 칸은 비우고, 줄어든 칸의 탭은 남는 마지막 칸으로 합친다(모니터 분할과 같되 탭을 버리지 않음)
function resizePaneCount(target: number): void {
  while (state.panes.length < target) createPane(state.panes[state.panes.length - 1], "after");
  while (state.panes.length > target) {
    const pane = state.panes[state.panes.length - 1];
    transferTabs(pane, state.panes[target - 1]);
    detachPane(pane);
  }
}

function setLayoutMode(mode: LayoutMode): void {
  const layout = state.layout;
  if (layout.locked) {
    showToast(LAYOUT_LOCKED_MESSAGE);
    return;
  }
  if (isPreset(mode)) resizePaneCount(paneCountOf(mode));
  else if (layout.mode !== "custom") layout.customColumns = autoColumns(state.panes.length);
  layout.mode = mode;
  layoutPanes();
  scheduleSave();
}

function addPane(reference: Pane, side: PaneSide): Pane | null {
  if (state.layout.locked) {
    showToast(LAYOUT_LOCKED_MESSAGE);
    return null;
  }
  if (state.panes.length >= MAX_PANES) {
    showToast(`칸은 ${MAX_PANES}개까지 만들 수 있습니다`);
    return null;
  }
  const pane = createPane(reference, side);
  syncModeToCount();
  layoutPanes();
  scheduleSave();
  return pane;
}

function removePane(pane: Pane, automatic = false): void {
  const index = state.panes.indexOf(pane);
  if (index < 0 || state.panes.length === 1) return;
  if (state.layout.locked) {
    if (!automatic) showToast(LAYOUT_LOCKED_MESSAGE);
    return;
  }
  const neighbor = state.panes[index - 1] ?? state.panes[index + 1];
  transferTabs(pane, neighbor);
  detachPane(pane);
  syncModeToCount();
  layoutPanes();
  scheduleSave();
}

function splitActivePane(side: PaneSide = "after"): void {
  const pane = activePane();
  const tab = activeTabOf(pane);
  const newPane = addPane(pane, side);
  if (!newPane) return;
  if (tab) void openFile(tab.path, { pane: newPane, scrollTop: tab.host.scrollTop });
  else setActivePane(newPane);
}

function mergePanes(): void {
  if (state.panes.length === 1) return;
  if (state.layout.locked) {
    showToast(LAYOUT_LOCKED_MESSAGE);
    return;
  }
  const target = activePane();
  for (const pane of [...state.panes]) {
    if (pane === target) continue;
    transferTabs(pane, target);
    detachPane(pane);
  }
  state.layout.mode = "single";
  setActivePane(target);
  layoutPanes();
  scheduleSave();
  showToast("칸을 하나로 합쳤습니다");
}

function toggleOrientation(): void {
  const layout = state.layout;
  if (layout.locked) {
    showToast(LAYOUT_LOCKED_MESSAGE);
    return;
  }
  if (layout.mode !== "columns2" && layout.mode !== "rows2") {
    showToast("좌우·상하 전환은 2칸 배치에서만 됩니다");
    return;
  }
  layout.mode = layout.mode === "columns2" ? "rows2" : "columns2";
  layoutPanes();
  scheduleSave();
  showToast(PRESETS[layout.mode].label);
}

function focusPane(delta: number): void {
  if (state.panes.length < 2) return;
  const index = state.panes.indexOf(activePane());
  const length = state.panes.length;
  const pane = state.panes[(((index + delta) % length) + length) % length];
  setActivePane(pane);
  activeTabOf(pane)?.host.focus({ preventScroll: true });
}

function moveTab(tab: Tab, from: Pane, to: Pane, index: number, activate = true): void {
  if (from === to) {
    const currentIndex = from.tabs.indexOf(tab);
    from.tabs.splice(currentIndex, 1);
    from.tabs.splice(index > currentIndex ? index - 1 : index, 0, tab);
    renderTabbar(from);
    scheduleSave();
    return;
  }
  const duplicate = to.tabs.find((candidate) => candidate.path === tab.path);
  if (duplicate) {
    closeTab(from, tab, false);
    if (activate) activateTab(to, duplicate);
    return;
  }
  tab.scrollTop = tab.host.hidden ? tab.scrollTop : tab.host.scrollTop;
  const fromIndex = from.tabs.indexOf(tab);
  from.tabs.splice(fromIndex, 1);
  if (from.activeTabId === tab.id) {
    from.activeTabId = null;
    tab.host.hidden = true;
    const next = from.tabs[fromIndex] ?? from.tabs[fromIndex - 1];
    if (next) activateTab(from, next);
  }
  to.tabs.splice(Math.min(index, to.tabs.length), 0, tab);
  to.content.append(tab.host);
  if (activate) activateTab(to, tab);
  else renderTabbar(to);
  renderTabbar(from);
  updateEmpty(from);
  updateEmpty(to);
  if (!from.tabs.length && state.panes.length > 1) removePane(from, true);
  scheduleSave();
}

function moveActiveTabToPane(delta: number): void {
  const pane = activePane();
  const tab = activeTabOf(pane);
  if (!tab) return;
  if (state.panes.length === 1) {
    if (pane.tabs.length === 1) return;
    const newPane = addPane(pane, delta > 0 ? "after" : "before");
    if (newPane) moveTab(tab, pane, newPane, 0);
    return;
  }
  const length = state.panes.length;
  const next = state.panes[(((state.panes.indexOf(pane) + delta) % length) + length) % length];
  moveTab(tab, pane, next, next.tabs.length);
}

/* ---------- 탭 끌어서 옮기기(포인터 방식: 세 OS 공통) ---------- */

function clearDropMarkers(): void {
  document.querySelectorAll(".drop-before, .drop-after").forEach((element) => element.classList.remove("drop-before", "drop-after"));
  document.querySelectorAll(".tabbar.drop-end").forEach((element) => element.classList.remove("drop-end"));
  document.querySelectorAll(".drop-zone").forEach((element) => element.remove());
}

function showDropZone(pane: Pane, side: PaneSide | null): void {
  const zone = document.createElement("div");
  zone.className = "drop-zone";
  if (side === "before") Object.assign(zone.style, { top: "0", bottom: "0", left: "0", width: "25%" });
  else if (side === "after") Object.assign(zone.style, { top: "0", bottom: "0", right: "0", width: "25%" });
  else Object.assign(zone.style, { inset: "0" });
  pane.content.append(zone);
}

function findDropTarget(x: number, y: number): DropTarget | null {
  const element = document.elementFromPoint(x, y);
  const pane = paneFromElement(element);
  if (!element || !pane) return null;
  const tabElement = element.closest<HTMLElement>(".tab");
  if (tabElement) {
    const tabIndex = pane.tabs.findIndex((tab) => String(tab.id) === tabElement.dataset.tabId);
    const rect = tabElement.getBoundingClientRect();
    const side = x < rect.left + rect.width / 2 ? "before" : "after";
    return { kind: "tab", pane, index: side === "before" ? tabIndex : tabIndex + 1, marker: tabElement, side };
  }
  if (element.closest(".tabbar")) return { kind: "end", pane };
  if (element.closest(".content")) {
    const rect = pane.content.getBoundingClientRect();
    const canSplit = !state.layout.locked && state.panes.length < MAX_PANES;
    if (canSplit && x < rect.left + rect.width * SPLIT_ZONE_RATIO) return { kind: "split", pane, side: "before" };
    if (canSplit && x > rect.right - rect.width * SPLIT_ZONE_RATIO) return { kind: "split", pane, side: "after" };
    return { kind: "pane", pane };
  }
  return null;
}

function startTabDrag(event: PointerEvent, pane: Pane, tab: Tab): void {
  if (event.button !== 0) return;
  activateTab(pane, tab);
  const startX = event.clientX;
  const startY = event.clientY;
  let ghost: HTMLDivElement | null = null;
  let target: DropTarget | null = null;

  const onMove = (moveEvent: PointerEvent) => {
    if (!ghost) {
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < DRAG_THRESHOLD) return;
      ghost = document.createElement("div");
      ghost.className = "drag-ghost";
      ghost.textContent = basename(tab.path);
      document.body.append(ghost);
      beginLayoutEdit();
    }
    ghost.style.left = `${moveEvent.clientX + 12}px`;
    ghost.style.top = `${moveEvent.clientY + 8}px`;
    clearDropMarkers();
    target = findDropTarget(moveEvent.clientX, moveEvent.clientY);
    if (!target) return;
    if (target.kind === "tab") target.marker.classList.add(target.side === "before" ? "drop-before" : "drop-after");
    else if (target.kind === "end") target.pane.tabbar.classList.add("drop-end");
    else showDropZone(target.pane, target.kind === "split" ? target.side : null);
  };

  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    clearDropMarkers();
    if (!ghost) return;
    ghost.remove();
    endLayoutEdit();
    const from = paneOfTab(tab);
    if (!target || !from) return;
    if (target.kind === "tab") moveTab(tab, from, target.pane, target.index);
    else if (target.kind === "end" || target.kind === "pane") {
      if (target.pane !== from) moveTab(tab, from, target.pane, target.pane.tabs.length);
      else if (target.kind === "end") moveTab(tab, from, from, from.tabs.length);
    } else if (target.kind === "split") {
      if (from === target.pane && from.tabs.length === 1) return;
      const newPane = addPane(target.pane, target.side);
      if (newPane) moveTab(tab, from, newPane, 0);
    }
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
}

/* ---------- 찾기 ---------- */

function updateFindCount(pane: Pane, result: FindResult): void {
  pane.findCount.textContent = pane.findInput.value ? `${result.current} / ${result.count}` : "";
}

function runFind(pane: Pane): void {
  const tab = activeTabOf(pane);
  if (!tab) return;
  updateFindCount(pane, finder.search(tab.doc, pane.findInput.value));
}

function openFind(): void {
  const pane = activePane();
  pane.findbar.hidden = false;
  pane.findInput.focus();
  pane.findInput.select();
  runFind(pane);
}

function findStep(delta: number): void {
  const pane = activePane();
  const tab = activeTabOf(pane);
  if (pane.findbar.hidden || !tab) {
    openFind();
    return;
  }
  if (!finder.isActiveOn(tab.doc)) runFind(pane);
  else updateFindCount(pane, finder.move(delta));
}

function closeFind(pane: Pane): void {
  pane.findbar.hidden = true;
  finder.clear();
  activeTabOf(pane)?.host.focus({ preventScroll: true });
}

/* ---------- 겹창(목차·단축키) ---------- */

function closeOverlay(): void {
  overlay.hidden = true;
  overlay.replaceChildren();
  activeTab()?.host.focus({ preventScroll: true });
}

function openOverlay(panel: HTMLElement): void {
  overlay.replaceChildren(panel);
  overlay.hidden = false;
}

overlay.addEventListener("pointerdown", (event) => {
  if (event.target === overlay) closeOverlay();
});

function showShortcuts(): void {
  const panel = document.createElement("div");
  panel.className = "overlay-panel";
  panel.innerHTML = SHORTCUT_GROUPS.map(
    (group) =>
      `<h3>${group.title}</h3><table>${group.items
        .map(([keys, label]) => `<tr><td><kbd>${escapeHtml(formatKeys(keys))}</kbd></td><td>${escapeHtml(label)}</td></tr>`)
        .join("")}</table>`,
  ).join("");
  openOverlay(panel);
}

function showOutline(): void {
  const tab = activeTab();
  if (!tab) return;
  const headings = Array.from(tab.doc.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"));
  if (!headings.length) {
    showToast("이 문서에는 제목이 없습니다");
    return;
  }
  const panel = document.createElement("div");
  panel.className = "overlay-panel";
  const input = document.createElement("input");
  input.placeholder = "제목 검색 (↑↓ 이동, Enter 열기)";
  const list = document.createElement("div");
  panel.append(input, list);
  let visible: HTMLElement[] = headings;
  let selected = 0;

  const go = (heading: HTMLElement | undefined) => {
    if (!heading) return;
    closeOverlay();
    heading.scrollIntoView({ block: "start" });
  };
  const draw = () => {
    list.replaceChildren(
      ...visible.map((heading, index) => {
        const item = document.createElement("div");
        item.className = `outline-item${index === selected ? " selected" : ""}`;
        item.style.paddingLeft = `${8 + (Number(heading.tagName[1]) - 1) * 14}px`;
        item.textContent = (heading.textContent ?? "").trim();
        item.addEventListener("click", () => go(heading));
        return item;
      }),
    );
    list.children[selected]?.scrollIntoView({ block: "nearest" });
  };
  input.addEventListener("input", () => {
    const query = input.value.trim().toLowerCase();
    visible = headings.filter((heading) => (heading.textContent ?? "").toLowerCase().includes(query));
    selected = 0;
    draw();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      selected = Math.max(0, Math.min(visible.length - 1, selected + (event.key === "ArrowDown" ? 1 : -1)));
      draw();
    } else if (event.key === "Enter") {
      event.preventDefault();
      go(visible[selected]);
    }
  });
  draw();
  openOverlay(panel);
  input.focus();
}

/* ---------- 파일 작업 ---------- */

async function showOpenDialog(): Promise<void> {
  const current = activeTab();
  const selected = await openDialog({
    multiple: true,
    defaultPath: current ? dirname(current.path) : undefined,
    filters: [{ name: "Markdown", extensions: OPEN_FILTER_EXTENSIONS }],
  });
  if (!selected) return;
  await openFiles(Array.isArray(selected) ? selected : [selected]);
}

async function showFolderDialog(): Promise<void> {
  const current = activeTab();
  const selected = await openDialog({
    directory: true,
    multiple: false,
    defaultPath: sidebar.folder ?? (current ? dirname(current.path) : undefined),
  });
  if (typeof selected === "string") await sidebar.open(selected);
}

async function handleOpenRequest(request: OpenRequest, pane?: Pane): Promise<void> {
  if (request.folder) await sidebar.open(request.folder);
  if (request.files.length) await openFiles(request.files, pane);
}

function showQuickOpen(): void {
  const candidates = sidebar.folder
    ? sidebar.files()
    : allTabs().map((tab) => ({ path: tab.path, name: basename(tab.path), relative: tab.path }));
  if (!candidates.length) {
    showToast(`먼저 폴더를 여세요 (${formatKeys("Mod+Alt+O")})`);
    return;
  }
  const panel = document.createElement("div");
  panel.className = "overlay-panel";
  const input = document.createElement("input");
  input.placeholder = sidebar.folder ? "파일 이름 일부를 입력 (↑↓ 이동, Enter 열기)" : "열린 탭에서 찾기";
  const list = document.createElement("div");
  panel.append(input, list);
  let matches = candidates.slice(0, MAX_QUICK_OPEN_RESULTS);
  let selected = 0;
  const open = (index: number, inOtherPane: boolean) => {
    const match = matches[index];
    if (!match) return;
    closeOverlay();
    void openFile(match.path, { pane: inOtherPane ? otherPane() : activePane() });
  };
  const draw = () => {
    list.replaceChildren(
      ...matches.map((match, index) => {
        const item = document.createElement("div");
        item.className = `outline-item${index === selected ? " selected" : ""}`;
        const name = document.createElement("span");
        name.textContent = match.name;
        const hint = document.createElement("span");
        hint.className = "quick-hint";
        hint.textContent = match.relative.slice(0, Math.max(0, match.relative.length - match.name.length - 1));
        item.append(name, hint);
        item.title = match.path;
        item.addEventListener("click", (event) => open(index, IS_MAC ? event.metaKey : event.ctrlKey));
        return item;
      }),
    );
    list.children[selected]?.scrollIntoView({ block: "nearest" });
  };
  input.addEventListener("input", () => {
    const query = input.value.trim();
    matches = query
      ? candidates
          .map((candidate) => ({ candidate, score: fuzzyScore(query, candidate.relative) }))
          .filter((entry): entry is { candidate: (typeof candidates)[number]; score: number } => entry.score !== null)
          .sort((left, right) => right.score - left.score)
          .slice(0, MAX_QUICK_OPEN_RESULTS)
          .map((entry) => entry.candidate)
      : candidates.slice(0, MAX_QUICK_OPEN_RESULTS);
    selected = 0;
    draw();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      selected = Math.max(0, Math.min(matches.length - 1, selected + (event.key === "ArrowDown" ? 1 : -1)));
      draw();
    } else if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      open(selected, IS_MAC ? event.metaKey : event.ctrlKey);
    }
  });
  draw();
  openOverlay(panel);
  input.focus();
}

function revealActive(): void {
  const tab = activeTab();
  if (tab) void revealItemInDir(tab.path).catch((error) => showToast(String(error)));
}

function copyActivePath(): void {
  const tab = activeTab();
  if (!tab) return;
  void navigator.clipboard
    .writeText(tab.path)
    .then(() => showToast("파일 경로를 복사했습니다"))
    .catch(() => showToast("경로를 복사하지 못했습니다"));
}

function reloadActive(): void {
  const tab = activeTab();
  if (tab) void loadTab(tab, true).then(() => showToast("다시 읽었습니다"));
}

function scheduleReload(path: string): void {
  window.clearTimeout(reloadTimers.get(path));
  reloadTimers.set(
    path,
    window.setTimeout(() => {
      reloadTimers.delete(path);
      for (const tab of allTabs()) if (tab.path === path) void loadTab(tab, true);
    }, RELOAD_DEBOUNCE_MS),
  );
}

/* ---------- 세션 저장·복원 ---------- */

function scheduleSave(): void {
  if (state.restoring) return;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(saveSession, SAVE_DEBOUNCE_MS);
}

function saveSession(): void {
  const session: Session = {
    layout: state.layout,
    activePane: state.panes.indexOf(activePane()),
    panes: state.panes.map((pane) => ({
      tabs: pane.tabs.map((tab) => ({ path: tab.path, scrollTop: tab.scrollTop })),
      active: pane.tabs.findIndex((tab) => tab.id === pane.activeTabId),
    })),
  };
  localStorage.setItem(STORAGE.session, JSON.stringify(session));
}

async function restoreSession(): Promise<void> {
  let session: Session;
  try {
    session = JSON.parse(localStorage.getItem(STORAGE.session) ?? "null");
  } catch {
    return;
  }
  if (!session?.panes?.length) return;
  state.restoring = true;
  const restored = restoreLayout(session.layout);
  const savedPanes = session.panes.slice(0, MAX_PANES);
  while (state.panes.length < savedPanes.length) createPane(state.panes[state.panes.length - 1], "after");
  restored.spans = restored.spans.slice(0, savedPanes.length);
  state.layout = restored;
  if (!session.layout && session.orientation === "column" && savedPanes.length === 2) state.layout.mode = "rows2";
  if (isPreset(state.layout.mode) && paneCountOf(state.layout.mode) !== state.panes.length) syncModeToCount();
  layoutPanes();
  for (const [paneIndex, saved] of savedPanes.entries()) {
    const pane = state.panes[paneIndex];
    const tabs: Tab[] = [];
    for (const entry of saved.tabs) {
      if (!(await invoke<boolean>("path_exists", { path: entry.path }))) continue;
      tabs.push(await openFile(entry.path, { pane, activate: false, scrollTop: entry.scrollTop }));
    }
    if (tabs.length) activateTab(pane, tabs[Math.max(0, Math.min(saved.active, tabs.length - 1))] ?? tabs[0]);
  }
  const active = state.panes[Math.min(Math.max(session.activePane, 0), state.panes.length - 1)];
  if (active) setActivePane(active);
  state.restoring = false;
}

/* ---------- 메뉴·단축키 ---------- */

const MENU_ACTIONS: Record<string, () => void> = {
  open: () => void showOpenDialog(),
  "open-folder": () => void showFolderDialog(),
  "quick-open": showQuickOpen,
  "close-folder": () => sidebar.close(),
  "toggle-sidebar": () => sidebar.toggle(),
  "reveal-in-sidebar": () => sidebar.reveal(activeTab()?.path),
  "reopen-closed": reopenClosedTab,
  "close-tab": closeActiveTab,
  reveal: revealActive,
  "copy-path": copyActivePath,
  find: openFind,
  "find-next": () => findStep(1),
  "find-previous": () => findStep(-1),
  reload: reloadActive,
  split: () => splitActivePane("after"),
  "split-left": () => splitActivePane("before"),
  unsplit: mergePanes,
  "split-orientation": toggleOrientation,
  "pane-next": () => focusPane(1),
  "pane-previous": () => focusPane(-1),
  "move-tab-next-pane": () => moveActiveTabToPane(1),
  "move-tab-previous-pane": () => moveActiveTabToPane(-1),
  "layout-picker": () => toggleLayoutPicker(),
  "layout-lock": toggleLayoutLock,
  "tab-next": () => nextTab(1),
  "tab-previous": () => nextTab(-1),
  outline: showOutline,
  "zoom-in": () => changeZoom(1),
  "zoom-out": () => changeZoom(-1),
  "zoom-reset": () => changeZoom("reset"),
  "theme-auto": () => setThemeMode("auto"),
  "theme-light": () => setThemeMode("light"),
  "theme-dark": () => setThemeMode("dark"),
  "theme-cycle": cycleTheme,
  shortcuts: showShortcuts,
};

interface KeyBinding {
  code: string;
  shift?: boolean;
  alt?: boolean;
  action: string;
}

// 키 위치(event.code)로 판별한다 - 한글 입력 상태에서는 ⌘F 의 event.key 가 "ㄹ" 로 들어온다
const KEY_BINDINGS: KeyBinding[] = [
  { code: "KeyO", action: "open" },
  { code: "KeyO", alt: true, action: "open-folder" },
  { code: "KeyP", action: "quick-open" },
  { code: "KeyB", action: "toggle-sidebar" },
  { code: "KeyE", shift: true, action: "reveal-in-sidebar" },
  { code: "KeyT", shift: true, action: "reopen-closed" },
  { code: "KeyW", action: "close-tab" },
  { code: "KeyR", shift: true, action: "reveal" },
  { code: "KeyC", alt: true, action: "copy-path" },
  { code: "KeyF", action: "find" },
  { code: "KeyG", action: "find-next" },
  { code: "KeyG", shift: true, action: "find-previous" },
  { code: "KeyR", action: "reload" },
  { code: "Backslash", action: "split" },
  { code: "Backslash", shift: true, action: "unsplit" },
  { code: "Backslash", alt: true, action: "split-orientation" },
  { code: "KeyL", alt: true, action: "layout-picker" },
  { code: "ArrowLeft", alt: true, shift: true, action: "move-tab-previous-pane" },
  { code: "ArrowRight", alt: true, action: "pane-next" },
  { code: "ArrowLeft", alt: true, action: "pane-previous" },
  { code: "ArrowRight", alt: true, shift: true, action: "move-tab-next-pane" },
  { code: "BracketRight", shift: true, action: "tab-next" },
  { code: "BracketLeft", shift: true, action: "tab-previous" },
  { code: "KeyO", shift: true, action: "outline" },
  { code: "Equal", action: "zoom-in" },
  { code: "Minus", action: "zoom-out" },
  { code: "Digit0", action: "zoom-reset" },
  { code: "KeyL", shift: true, action: "theme-cycle" },
  { code: "Slash", action: "shortcuts" },
];
const DUPLICATE_ACTION_WINDOW_MS = 150;
let lastAction = { id: "", at: 0 };

// 메뉴 단축키와 웹뷰 키 입력이 둘 다 들어오는 경우(OS·웹뷰마다 다름) 한 번만 실행한다
function runAction(id: string): void {
  const now = performance.now();
  if (lastAction.id === id && now - lastAction.at < DUPLICATE_ACTION_WINDOW_MS) return;
  lastAction = { id, at: now };
  MENU_ACTIONS[id]?.();
}

window.addEventListener("keydown", (event) => {
  const modifier = IS_MAC ? event.metaKey : event.ctrlKey;
  if (event.key === "Escape") {
    if (!layoutPopover.hidden) closeLayoutPicker();
    else if (!overlay.hidden) closeOverlay();
    else if (!activePane().findbar.hidden) closeFind(activePane());
    return;
  }
  if (event.ctrlKey && event.code === "Tab") {
    event.preventDefault();
    nextTab(event.shiftKey ? -1 : 1);
    return;
  }
  if (!modifier) return;
  const digit = /^Digit([1-9])$/.exec(event.code);
  if (digit && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    selectTabByNumber(Number(digit[1]));
    return;
  }
  const binding = KEY_BINDINGS.find(
    (candidate) =>
      candidate.code === event.code && !!candidate.shift === event.shiftKey && !!candidate.alt === event.altKey,
  );
  if (!binding) return;
  event.preventDefault();
  runAction(binding.action);
});

window.addEventListener("beforeunload", saveSession);

darkQuery.addEventListener("change", () => {
  if (state.themeMode === "auto") applyTheme(true);
});

async function start(): Promise<void> {
  installTooltips();
  applyTheme(false);
  applyZoom(false);
  setActivePane(createPane());
  layoutPanes();
  await restoreSession();

  await listen<OpenRequest>("open-request", (event) => void handleOpenRequest(event.payload));
  await listen<string>("folder-changed", () => sidebar.scheduleRefresh());
  await listen<string>("file-changed", (event) => scheduleReload(event.payload));
  await listen<string>("menu", (event) => runAction(event.payload));
  await getCurrentWebview().onDragDropEvent((event) => {
    if (event.payload.type !== "drop") return;
    const scale = window.devicePixelRatio || 1;
    const { x, y } = event.payload.position;
    const pane = paneFromElement(document.elementFromPoint(x / scale, y / scale));
    void invoke<OpenRequest>("classify_paths", { paths: event.payload.paths }).then((request) => handleOpenRequest(request, pane));
  });

  const pending = await invoke<OpenRequest>("frontend_ready");
  const lastFolder = sidebar.lastFolder;
  if (!pending.folder && lastFolder) {
    const restored = await invoke<OpenRequest>("classify_paths", { paths: [lastFolder] });
    if (restored.folder) await sidebar.open(restored.folder, false);
    else sidebar.close();
  }
  await handleOpenRequest(pending);
  activeTab()?.host.focus({ preventScroll: true });
}

void start();
