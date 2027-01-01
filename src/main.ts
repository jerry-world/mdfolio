import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getName, getVersion } from "@tauri-apps/api/app";
import { resolveResource } from "@tauri-apps/api/path";
import { ask, message, open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { openPath, openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import "./styles.css";
import "./pdf.css";
import { applyDocumentTheme, DOC_THEMES, previewStyle, type DocTheme, documentStyleSheet, isDocTheme, type ResolvedTheme } from "./doc-styles";
import { createMarkdownEditor, type MarkdownEditor } from "./editor";
import { DEFAULT_ZOOM, gestureZoomFactor, MAX_ZOOM, MIN_ZOOM, parseZoom, pinchZoom, stepZoom, wheelZoomFactor, ZOOM_STEPS } from "./zoom";
import { recentFiles, rememberFile } from "./recent";
import { checkForUpdates, type UpdateUi } from "./updater";
import { Finder, type FindResult } from "./find";
import { basename, dirname, isExternalUrl, isMarkdownPath, isPdfPath, resolvePath } from "./paths";
import { type PdfPosition, PdfView } from "./pdf";
import { isPdfFit, MAX_SCALE, MIN_SCALE } from "./pdf-scale";
import { renderMarkdown, renderMermaid, showMermaidSource, slugify, upgradeCallouts } from "./render";
import {
  DEFAULT_SETTINGS,
  DOC_FONTS,
  DOC_WIDTHS,
  ignoredFolderList,
  loadSettings,
  onSettingsChangedElsewhere,
  saveSettings,
  type Settings,
  STORAGE_PREFIX,
} from "./settings";
import { formatKeys, IS_MAC, SHORTCUT_GROUPS } from "./shortcuts";
import { fuzzyScore, Sidebar } from "./sidebar";
import { installTooltips } from "./tooltip";
import {
  autoColumns,
  closeGap,
  insertRowBelow,
  type CellPosition,
  defaultLayout,
  effectiveColumns,
  emptyCells,
  moveItemTo,
  defaultTracks,
  isPreset,
  type LayoutMode,
  type LayoutState,
  type Placement,
  type TileSpan,
  MAX_CUSTOM_COLUMNS,
  MAX_PANES,
  modeForCount,
  packTiles,
  paneCountOf,
  PRESET_MODES,
  PRESETS,
  restoreLayout,
  trackRatios,
  type Tracks,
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
  /** 미리보기 탭(IntelliJ 방식) - 칸마다 하나, 다른 파일을 미리보면 이 탭을 바꿔 끼운다. Enter·더블클릭으로 고정 */
  preview: boolean;
  /** 기본은 읽기, 칸 오른쪽 위 편집 버튼(⌘E)으로 바꾼다 */
  mode: "read" | "edit";
  editor: MarkdownEditor | null;
  editorHost: HTMLDivElement | null;
  /** 디스크에 있는 내용(마지막으로 읽거나 저장한 것) - 편집기 내용과 다르면 저장 안 함(•) */
  savedText: string | null;
  /** ⌘T 로 만든 저장 전 새 문서 - 경로가 없어 감시·다시 읽기·세션 복원에서 뺀다. 처음 저장할 때 위치를 묻는다 */
  untitled: string | null;
  /** PDF 탭이면 뷰어 - 읽기 전용이고 배율·위치를 문서와 따로 가진다 */
  pdf: PdfView | null;
  /** 아직 읽지 않은 PDF 의 되돌아갈 위치 */
  pdfPosition: PdfPosition | undefined;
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
  pdfPosition?: PdfPosition;
  preview?: boolean;
  /** false 면 탭을 열어도 키보드 포커스를 옮기지 않는다(트리에서 방향키로 훑어볼 때) */
  focus?: boolean;
}

interface SessionPane {
  tabs: { path: string; scrollTop: number; pdf?: PdfPosition }[];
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
  | { kind: "insert"; pane: Pane; side: "before" | "after"; axis: "horizontal" | "vertical" }
  | { kind: "cell"; cell: CellPosition; marker: HTMLElement };

const APP_NAME = "MDFolio";
const MAX_CLOSED = 30;
const DRAG_THRESHOLD = 5;
const EDGE_ZONE_PX = 56;
const EDGE_ZONE_MAX_RATIO = 0.15;
const BOTTOM_ZONE_RATIO = 0.3;
const WHEEL_PINCH_END_MS = 180;
const PINCH_LAYOUT_BUDGET_MS = 10;
// 끌기를 막 시작했을 때 칸 윗부분을 스치기만 해도 배치가 바뀌어 보이지 않게, 이만큼 움직이기 전에는 칸을 넣는 미리보기를 하지 않는다
const LAYOUT_PREVIEW_MIN_DRAG_PX = 24;
const RELOAD_DEBOUNCE_MS = 120;
const SAVE_DEBOUNCE_MS = 400;
const MIN_PANE_SIZE = 160;
const THEME_ORDER: ThemeMode[] = ["auto", "light", "dark"];
const THEME_LABELS: Record<ThemeMode, string> = { auto: "시스템", light: "라이트", dark: "다크" };
const OPEN_FILTER_EXTENSIONS = ["md", "markdown", "mdown", "mkd", "mdx", "txt", "pdf"];
const STORAGE = { session: "mdfolio.session", theme: "mdfolio.theme", zoom: "mdfolio.zoomLevel", legacyZoom: "mdfolio.zoom" };
const currentWindow = getCurrentWebviewWindow();
const IS_MAIN_WINDOW = currentWindow.label === "main";
// 탭·배치는 창마다 따로 저장한다. 앱을 다시 켜면 첫 창(main)만 복원한다
const SESSION_KEY = IS_MAIN_WINDOW ? STORAGE.session : `${STORAGE.session}.${currentWindow.label}`;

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
  zoom: readZoom(),
  restoring: false,
  layingOut: false,
};
let nextId = 1;
let saveTimer: number | undefined;
let toastTimer: number | undefined;
const reloadTimers = new Map<string, number>();
let settings: Settings = loadSettings();
const titlebarTitle = document.getElementById("titlebar-title") as HTMLDivElement;
const sidebar = new Sidebar(document.getElementById("sidebar") as HTMLElement, document.getElementById("sidebar-resizer") as HTMLElement, {
  openFile: (path, inOtherPane) => void openFile(path, { pane: inOtherPane ? otherPane() : activePane() }),
  previewFile: (path) => void openFile(path, { preview: true, focus: false }),
  startFileDrag: (event, path, onStart) => startFileDrag(event, path, onStart),
  activePath: () => (state.panes.length ? activeTab()?.path : undefined),
  chooseFolder: () => void showFolderDialog(),
  reload: () => reloadActive(),
  notify: showToast,
  treeOptions: () => ({ showHidden: settings.showHidden, ignored: ignoredFolderList(settings) }),
  hideMarkdownExtension: () => settings.hideMdExtension,
}, IS_MAIN_WINDOW);
const MAX_FILE_RESULTS = 50;

function readThemeMode(): ThemeMode {
  const stored = localStorage.getItem(STORAGE.theme);
  return THEME_ORDER.includes(stored as ThemeMode) ? (stored as ThemeMode) : "auto";
}

function readZoom(): number {
  return parseZoom(localStorage.getItem(STORAGE.zoom), localStorage.getItem(STORAGE.legacyZoom));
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
  applyDocumentTheme(theme, settings.docTheme as DocTheme);
  for (const tab of allTabs()) tab.editor?.setDark(theme === "dark");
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

let zoomSaveTimer: number | undefined;

function applyZoom(announce: boolean): void {
  document.documentElement.style.setProperty("--doc-zoom", String(state.zoom));
  // 핀치하는 동안 매번 저장하면 다른 창까지 계속 따라 그리므로 멈춘 뒤에 저장한다
  window.clearTimeout(zoomSaveTimer);
  zoomSaveTimer = window.setTimeout(() => localStorage.setItem(STORAGE.zoom, String(state.zoom)), 200);
  if (announce) showToast(`확대 ${Math.round(state.zoom * 100)}%`);
}

function changeZoom(delta: number | "reset"): void {
  const pdf = activeTab()?.pdf;
  if (pdf) {
    if (delta === "reset") pdf.setFit("auto");
    else pdf.step(delta);
    showToast(`확대 ${pdf.percentText}`);
    return;
  }
  state.zoom = delta === "reset" ? DEFAULT_ZOOM : stepZoom(state.zoom, delta);
  applyZoom(true);
}

// 예전 WebKit 은 zoom 이 걸린 요소의 위치를 배율로 나눈 값으로 돌려준다. 한 번 재서 화면 좌표로 되돌린다
let zoomedRectsAreLocal: boolean | null = null;

function screenRect(element: Element): { top: number; left: number; width: number; height: number } {
  if (zoomedRectsAreLocal === null) {
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;visibility:hidden;zoom:2";
    const inner = document.createElement("div");
    inner.style.cssText = "width:10px;height:10px";
    probe.append(inner);
    document.body.append(probe);
    zoomedRectsAreLocal = inner.getBoundingClientRect().width < 15;
    probe.remove();
  }
  const scale = zoomedRectsAreLocal ? (pinch?.shown ?? state.zoom) : 1;
  const rect = element.getBoundingClientRect();
  return { top: rect.top * scale, left: rect.left * scale, width: rect.width * scale, height: rect.height * scale };
}

// 핀치를 시작한 자리의 글자가 배율이 바뀌어도 그 자리에 있게, 바뀐 뒤 부를 함수를 돌려준다
function anchorZoom(x: number, y: number): () => void {
  const pane = paneFromElement(document.elementFromPoint(x, y));
  const tab = pane && activeTabOf(pane);
  if (!tab) return () => undefined;
  if (tab.mode === "edit" && tab.editor) return tab.editor.anchorAt(x, y);
  const hit = tab.root.elementFromPoint(x, y);
  const element = hit && hit !== tab.host && tab.doc.contains(hit) ? hit : tab.doc;
  const before = screenRect(element);
  const ratioX = before.width ? (x - before.left) / before.width : 0;
  const ratioY = before.height ? (y - before.top) / before.height : 0;
  return () => {
    const after = screenRect(element);
    tab.host.scrollTop += after.top + after.height * ratioY - y;
    tab.host.scrollLeft += after.left + after.width * ratioX - x;
  };
}

interface Pinch {
  base: number;
  target: number;
  /** 지금 글줄이 배치된 배율. live 가 아니면 target 과의 차이를 transform 으로 늘려 보여 준다 */
  shown: number;
  live: boolean;
  slowFrames: number;
  frame: number;
  view: HTMLElement | null;
  x: number;
  y: number;
  /** PDF 위에서 시작했으면 문서 배율 대신 그 PDF 의 배율을 바꾼다 */
  pdf: PdfView | null;
  restore: () => void;
}
let pinch: Pinch | null = null;
let wheelPinchTimer: number | undefined;

function startPinch(x: number, y: number): void {
  endPinch();
  const pane = paneFromElement(document.elementFromPoint(x, y));
  const tab = pane && activeTabOf(pane);
  const editor = tab?.mode === "edit" ? tab.editor : null;
  if (tab?.pdf) {
    const { scale } = tab.pdf;
    pinch = { base: scale, target: scale, shown: scale, live: true, slowFrames: 0, frame: 0, view: null, x, y, pdf: tab.pdf, restore: () => undefined };
    return;
  }
  pinch = { base: state.zoom, target: state.zoom, shown: state.zoom, live: true, slowFrames: 0, frame: 0, view: editor?.element ?? tab?.doc ?? null, x, y, pdf: null, restore: anchorZoom(x, y) };
}

// 문서는 CSS 의 will-change 로 늘 자기 레이어에 둔다 - 핀치 도중에 레이어를 새로 만들면 WebKit 이 옛 그림을 지우지 않아 뒤에 겹쳐 보인다.
// 손을 뗐을 때의 왼쪽 끝(본문 폭이 정해진 문서는 가운데 정렬)에 맞춰 늘려, 다시 배치될 때 옆으로 튀지 않게 한다
function stretchView({ view, shown, target, y }: Pinch): void {
  if (!view) return;
  if (!view.style.transform) {
    const rect = screenRect(view);
    view.style.transformOrigin = `0 ${((y - rect.top) / rect.height) * 100}%`;
  }
  const available = (view.getRootNode() as ShadowRoot).host.clientWidth;
  const maxWidth = Number.parseFloat(getComputedStyle(view).maxWidth) || Infinity;
  const widthAt = (zoom: number) => Math.min(available, maxWidth * zoom);
  const shift = ((widthAt(shown) - widthAt(target)) / 2 / widthAt(shown)) * 100;
  view.style.transform = `translateX(${shift}%) scale(${target / shown})`;
}

function drawPinch(): void {
  if (!pinch) return;
  pinch.frame = 0;
  if (pinch.pdf) {
    pinch.pdf.zoomTo(pinch.target, pinch.x, pinch.y);
    showToast(`확대 ${pinch.pdf.percentText}`);
    return;
  }
  showToast(`확대 ${Math.round(pinch.target * 100)}%`);
  if (!pinch.live) {
    stretchView(pinch);
    return;
  }
  const startedAt = performance.now();
  pinch.view?.style.setProperty("--doc-zoom", String(pinch.target));
  pinch.shown = pinch.target;
  pinch.restore();
  // 긴 문서는 매 프레임 다시 배치하면 끊기므로 여기서부터는 그려진 화면을 늘리기만 한다. 첫 프레임만 느린 경우가 많아 연달아 느릴 때만 바꾼다
  pinch.slowFrames = performance.now() - startedAt > PINCH_LAYOUT_BUDGET_MS ? pinch.slowFrames + 1 : 0;
  // 편집기는 보이는 줄만 그려 가볍고, 늘리면 편집 화면 밖의 바탕이 드러나므로 늘 다시 배치한다
  if (pinch.slowFrames >= 2 && pinch.view?.classList.contains("doc")) pinch.live = false;
}

function pinchTo(zoom: number): void {
  if (!pinch) return;
  const [minimum, maximum] = pinch.pdf ? [MIN_SCALE, MAX_SCALE] : [MIN_ZOOM, MAX_ZOOM];
  pinch.target = Math.min(maximum, Math.max(minimum, zoom));
  pinch.frame ||= requestAnimationFrame(drawPinch);
}

function endPinch(): void {
  window.clearTimeout(wheelPinchTimer);
  wheelPinchTimer = undefined;
  if (!pinch) return;
  const { base, target, frame, view, x, y, pdf, restore } = pinch;
  pinch = null;
  cancelAnimationFrame(frame);
  if (pdf) {
    if (target !== base) {
      pdf.zoomTo(target, x, y);
      showToast(`확대 ${pdf.percentText}`);
    }
    return;
  }
  if (view) for (const property of ["transform", "transform-origin", "--doc-zoom"]) view.style.removeProperty(property);
  if (target === base) return;
  state.zoom = pinchZoom(target);
  applyZoom(true);
  restore();
}

// 맥 웹뷰는 핀치를 gesture 이벤트로, 크롬 계열(Windows)은 Ctrl 이 눌린 wheel 로 보낸다
function installPinchZoom(): void {
  type GestureEvent = MouseEvent & { scale: number };
  panesElement.addEventListener("gesturestart", (event) => {
    event.preventDefault();
    startPinch((event as GestureEvent).clientX, (event as GestureEvent).clientY);
  });
  panesElement.addEventListener("gesturechange", (event) => {
    event.preventDefault();
    if (pinch) pinchTo(pinch.base * gestureZoomFactor((event as GestureEvent).scale));
  });
  // 손을 떼는 순간 포인터가 문서 밖에 있어도 마무리되게 창에서 받는다
  window.addEventListener("gestureend", (event) => {
    event.preventDefault();
    endPinch();
  });
  panesElement.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      if (wheelPinchTimer === undefined) startPinch(event.clientX, event.clientY);
      window.clearTimeout(wheelPinchTimer);
      wheelPinchTimer = window.setTimeout(endPinch, WHEEL_PINCH_END_MS);
      if (pinch) pinchTo(pinch.target * wheelZoomFactor(event.deltaY));
    },
    { passive: false, capture: true },
  );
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
  if (settings.mermaid) await renderMermaid(tab.doc, rendered.mermaidSources, resolvedTheme() === "dark");
  else showMermaidSource(tab.doc, rendered.mermaidSources);
  if (keepScroll) {
    tab.scrollTop = scroll;
    if (!tab.host.hidden) tab.host.scrollTop = scroll;
  }
  const pane = paneOfTab(tab);
  if (pane && pane.activeTabId === tab.id && !pane.findbar.hidden) runFind(pane);
}

async function loadTab(tab: Tab, keepScroll: boolean): Promise<void> {
  if (tab.untitled) return;
  if (tab.pdf) {
    await tab.pdf.load(() => invoke<ArrayBuffer>("read_bytes", { path: tab.path }), tab.pdfPosition);
    tab.pdfPosition = undefined;
    const pane = paneOfTab(tab);
    if (pane && pane.activeTabId === tab.id && !pane.findbar.hidden) runFind(pane, true);
    return;
  }
  try {
    const text = await invoke<string>("read_text", { path: tab.path });
    if (tab.editor) {
      // 편집하다 저장하지 않은 내용은 바깥 변경으로 덮어쓰지 않는다
      if (isDirty(tab)) {
        if (text !== tab.savedText) showToast(`다른 곳에서 바뀜: ${basename(tab.path)}`);
        return;
      }
      tab.savedText = text;
      tab.editor.setText(text);
    }
    tab.savedText = text;
    await paint(tab, text, keepScroll);
  } catch (error) {
    tab.source = null;
    tab.doc.innerHTML = `<div class="load-error"><h3>파일을 열 수 없습니다</h3><p>${escapeHtml(tab.path)}</p><p>${escapeHtml(
      String(error),
    )}</p></div>`;
  }
}

function scrollToHeading(tab: Tab, id: string): void {
  if (tab.pdf) {
    const page = /^page=(\d+)/.exec(id);
    if (page) tab.pdf.goToPage(Number(page[1]) - 1);
    return;
  }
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
      else showToast(`문서 없음: ${wikilink}`);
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
  if (isMarkdownPath(target) || isPdfPath(target)) void openFile(target, { pane, heading: hash ? safeDecode(hash) : undefined });
  else void openPath(target).catch((error) => showToast(`열 수 없음: ${error}`));
}

/* ---------- 탭 ---------- */

function createTab(path: string, untitled: string | null = null): Tab {
  const host = document.createElement("div");
  host.className = "doc-host";
  host.tabIndex = -1;
  host.hidden = true;
  const root = host.attachShadow({ mode: "open" });
  const isPdf = !untitled && isPdfPath(path);
  if (!isPdf) root.adoptedStyleSheets = [documentStyleSheet()];
  const doc = document.createElement("div");
  doc.className = "doc markdown-body";
  // PDF 는 글자 선택을 document 의 선택으로 다뤄야 해서 Shadow DOM 밖에 그리고 slot 으로 비춘다
  root.append(isPdf ? document.createElement("slot") : doc);
  const tab: Tab = { id: nextId++, path, host, root, doc, source: null, scrollTop: 0, preview: false, mode: "read", editor: null, editorHost: null, savedText: null, untitled, pdf: null, pdfPosition: undefined };
  if (isPdf) {
    tab.pdf = new PdfView(host, {
      openExternal: (url) => void openUrl(url).catch((error) => showToast(`열 수 없음: ${error}`)),
      notify: showToast,
      positionChanged: scheduleSave,
      focus: () => host.focus({ preventScroll: true }),
    });
  }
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
  if (!untitled) void invoke("watch_file", { path }).catch(() => undefined);
  return tab;
}

function tabTitle(tab: Tab): string {
  return tab.untitled ?? basename(tab.path);
}

function findOpenTab(path: string): Tab | undefined {
  return activePane().tabs.find((tab) => tab.path === path) ?? allTabs().find((tab) => tab.path === path);
}

function makePermanent(pane: Pane, tab: Tab): void {
  if (!tab.preview) return;
  tab.preview = false;
  noteOpened(tab.path);
  renderTabbar(pane);
  scheduleSave();
}

// 세션을 되살리며 다시 여는 파일은 최근 순서를 바꾸지 않는다. 미리보기만 한 파일도 넣지 않는다
let recordOpened = false;

function noteOpened(path: string): void {
  if (recordOpened) rememberFile(path);
}

async function openFile(path: string, options: OpenOptions = {}): Promise<Tab> {
  const focus = options.focus !== false;
  if (!options.preview) noteOpened(path);
  const existing = options.pane ? options.pane.tabs.find((tab) => tab.path === path) : findOpenTab(path);
  if (existing) {
    const pane = paneOfTab(existing)!;
    if (!options.preview) makePermanent(pane, existing);
    if (options.activate !== false) activateTab(pane, existing, focus);
    if (options.heading) scrollToHeading(existing, options.heading);
    return existing;
  }
  const pane = options.pane ?? activePane();
  const replaced = options.preview ? pane.tabs.find((candidate) => candidate.preview) : undefined;
  const tab = createTab(path);
  tab.preview = Boolean(options.preview);
  tab.scrollTop = options.scrollTop ?? 0;
  tab.pdfPosition = options.pdfPosition;
  const activeIndex = pane.tabs.findIndex((candidate) => candidate.id === pane.activeTabId);
  const index = replaced ? pane.tabs.indexOf(replaced) : activeIndex >= 0 ? activeIndex + 1 : pane.tabs.length;
  pane.tabs.splice(index, 0, tab);
  attachTabTo(pane, tab);
  if (options.activate !== false) activateTab(pane, tab, focus);
  else renderTabbar(pane);
  // 새 미리보기를 먼저 띄운 뒤 예전 미리보기를 닫아야 닫힌 자리의 옆 탭이 잠깐 활성화되지 않는다
  if (replaced) closeTab(pane, replaced, false);
  await loadTab(tab, false);
  if (!tab.host.hidden) restoreScroll(tab);
  if (options.heading) scrollToHeading(tab, options.heading);
  scheduleSave();
  return tab;
}

async function openFiles(paths: string[], pane?: Pane): Promise<void> {
  const accepted = paths.filter((path) => isMarkdownPath(path) || isPdfPath(path) || /\.txt$/i.test(path));
  if (accepted.length < paths.length) showToast("마크다운·PDF 파일만 열 수 있습니다");
  for (const path of accepted) await openFile(path, { pane });
}

// PDF 는 칸 폭에 따라 높이가 달라져 픽셀 대신 쪽과 비율로 되돌아간다
function restoreScroll(tab: Tab): void {
  if (tab.pdf) tab.pdf.sync();
  else tab.host.scrollTop = tab.scrollTop;
}

function activateTab(pane: Pane, tab: Tab, focus = true): void {
  const previous = activeTabOf(pane);
  if (previous && previous !== tab) showTabView(previous, false);
  pane.activeTabId = tab.id;
  showTabView(tab, true);
  restoreScroll(tab);
  if (previous !== tab) previous?.pdf?.clearFind();
  setActivePane(pane);
  renderTabbar(pane);
  updateEmpty(pane);
  if (!pane.findbar.hidden) runFind(pane);
  else if (finder.isActiveOn(previous?.doc as HTMLElement)) finder.clear();
  if (focus && document.activeElement !== pane.findInput) {
    if (tab.mode === "edit" && tab.editor) tab.editor.focus();
    else tab.host.focus({ preventScroll: true });
  }
  scrollTabIntoView(pane, tab);
  scheduleSave();
}

function disposeTab(tab: Tab, remember: boolean): void {
  if (finder.isActiveOn(tab.doc)) finder.clear();
  tab.host.remove();
  tab.editor?.destroy();
  tab.pdf?.destroy();
  tab.editorHost?.remove();
  if (remember && !tab.untitled) {
    state.closed.push(tab.path);
    if (state.closed.length > MAX_CLOSED) state.closed.shift();
  }
  if (!tab.untitled && !allTabs().some((candidate) => candidate.path === tab.path)) {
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
  if (tab) void requestCloseTab(pane, tab);
  else if (state.panes.length > 1) removePane(pane, true);
  else void appWindow.close();
}

async function openNewWindow(files: string[]): Promise<boolean> {
  try {
    await invoke("new_window", { request: { files, folder: sidebar.folder } });
    return true;
  } catch (error) {
    showToast(`새 창 열기 실패: ${error}`);
    return false;
  }
}

function moveActiveTabToNewWindow(): void {
  const pane = activePane();
  const tab = activeTabOf(pane);
  if (!tab) {
    void openNewWindow([]);
    return;
  }
  void openNewWindow([tab.path]).then((opened) => {
    if (opened) closeTab(pane, tab, false);
  });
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

/* ---------- 편집 모드 ---------- */

const EDIT_ICON =
  '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11.2 2.3l2.5 2.5-8 8H3.2v-2.5z"/><path d="M9.6 3.9l2.5 2.5"/></svg>';
const READ_ICON =
  '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>';
let windowDirty = false;

function isDirty(tab: Tab): boolean {
  return tab.editor !== null && tab.editor.getText() !== (tab.savedText ?? "");
}

// 읽기면 문서, 편집이면 편집기를 보인다
function showTabView(tab: Tab, visible: boolean): void {
  const editing = tab.mode === "edit" && tab.editorHost !== null;
  tab.host.hidden = !visible || editing;
  if (tab.editorHost) tab.editorHost.hidden = !visible || !editing;
  if (tab.pdf) {
    tab.pdf.bar.hidden = !visible;
    if (!visible) tab.pdf.hide();
  }
}

function attachTabTo(pane: Pane, tab: Tab): void {
  pane.content.append(tab.host);
  if (tab.editorHost) pane.content.append(tab.editorHost);
  if (tab.pdf) pane.content.append(tab.pdf.bar);
}

// 글자를 칠 때마다 탭 바 전체를 다시 그리지 않고 표시만 바꾼다. 창 단위 저장 안 함 여부는 바뀔 때만 Rust 에 알린다(⌘Q 확인용)
function updateDirty(tab: Tab): void {
  const pane = paneOfTab(tab);
  pane?.tabbar.querySelector(`[data-tab-id="${tab.id}"]`)?.classList.toggle("changed", isDirty(tab));
  if (pane && activeTabOf(activePane()) === tab) updateWindowTitle();
  const anyDirty = allTabs().some(isDirty);
  if (anyDirty !== windowDirty) {
    windowDirty = anyDirty;
    void invoke("set_window_dirty", { dirty: anyDirty }).catch(() => undefined);
  }
}

function toggleEdit(): void {
  const pane = activePane();
  const tab = activeTabOf(pane);
  if (!tab) return;
  if (tab.pdf) {
    showToast("PDF는 편집할 수 없습니다");
    return;
  }
  if (tab.mode === "read") enterEdit(pane, tab);
  else leaveEdit(tab);
  renderPaneActions(pane);
}

function enterEdit(pane: Pane, tab: Tab): void {
  if (tab.savedText === null) {
    showToast("열 수 없는 파일");
    return;
  }
  makePermanent(pane, tab);
  if (!tab.editor) {
    const host = document.createElement("div");
    host.className = "editor-host";
    pane.content.append(host);
    tab.editorHost = host;
    tab.editor = createMarkdownEditor(host, tab.savedText, resolvedTheme() === "dark", () => updateDirty(tab));
  }
  if (finder.isActiveOn(tab.doc)) finder.clear();
  pane.findbar.hidden = true;
  tab.mode = "edit";
  showTabView(tab, true);
  tab.editor.focus();
}

// 읽기로 돌아오면 저장하지 않았어도 고친 내용 그대로 보여 준다
function leaveEdit(tab: Tab): void {
  tab.mode = "read";
  const text = tab.editor?.getText() ?? tab.source ?? "";
  showTabView(tab, true);
  if (text !== tab.source) void paint(tab, text, true);
  tab.host.focus({ preventScroll: true });
}

async function saveTab(target?: Tab): Promise<boolean> {
  const tab = target ?? activeTab();
  if (!tab?.editor) return true;
  const text = tab.editor.getText();
  if (tab.untitled) return saveUntitled(tab, text);
  if (text === tab.savedText) return true;
  try {
    await invoke("write_text", { path: tab.path, text });
    tab.savedText = text;
    updateDirty(tab);
    if (tab.mode === "read" && text !== tab.source) void paint(tab, text, true);
    return true;
  } catch (error) {
    showToast(`저장 실패: ${error}`);
    return false;
  }
}

// 새 문서의 첫 저장 - 위치를 고르면 그 파일이 되고 감시를 시작한다(열린 폴더가 기본 위치)
async function saveUntitled(tab: Tab, text: string): Promise<boolean> {
  const base = sidebar.folder ?? (activeTabOf(activePane())?.untitled ? undefined : dirname(activeTab()?.path ?? ""));
  const chosen = await saveDialog({
    defaultPath: base ? `${base}/${tab.untitled}.md` : `${tab.untitled}.md`,
    filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
  });
  if (!chosen) return false;
  try {
    await invoke("write_text", { path: chosen, text });
  } catch (error) {
    showToast(`저장 실패: ${error}`);
    return false;
  }
  tab.path = chosen;
  tab.untitled = null;
  noteOpened(chosen);
  tab.savedText = text;
  void invoke("watch_file", { path: chosen }).catch(() => undefined);
  const pane = paneOfTab(tab);
  if (pane) renderTabbar(pane);
  updateDirty(tab);
  updateWindowTitle();
  scheduleSave();
  return true;
}

let untitledCount = 0;

// ⌘T - 지금 탭 바로 오른쪽에 빈 새 문서를 편집 모드로 연다
function newUntitledTab(): void {
  const pane = activePane();
  untitledCount += 1;
  const tab = createTab(`untitled:${untitledCount}`, untitledCount === 1 ? "제목 없음" : `제목 없음 ${untitledCount}`);
  tab.savedText = "";
  tab.source = "";
  const activeIndex = pane.tabs.findIndex((candidate) => candidate.id === pane.activeTabId);
  pane.tabs.splice(activeIndex >= 0 ? activeIndex + 1 : pane.tabs.length, 0, tab);
  pane.content.append(tab.host);
  activateTab(pane, tab);
  enterEdit(pane, tab);
  renderPaneActions(pane);
}

// 저장 안 한 탭이 있으면 저장 / 저장 안 함 / 취소를 묻는다. 닫아도 되면 true
async function confirmDiscard(tabs: Tab[]): Promise<boolean> {
  const dirty = tabs.filter(isDirty);
  if (!dirty.length) return true;
  const answer = await message(`${dirty.map(tabTitle).join(", ")}\n변경 사항을 저장할까요?`, {
    title: APP_NAME,
    kind: "warning",
    buttons: { yes: "저장", no: "저장 안 함", cancel: "취소" },
  });
  if (answer === "Yes" || answer === "저장") {
    for (const tab of dirty) if (!(await saveTab(tab))) return false;
    return true;
  }
  if (answer === "No" || answer === "저장 안 함") {
    for (const tab of dirty) tab.editor?.setText(tab.savedText ?? "");
    return true;
  }
  return false;
}

async function requestCloseTab(pane: Pane, tab: Tab): Promise<void> {
  if (await confirmDiscard([tab])) closeTab(pane, tab);
  updateDirty(tab);
}

function renderTabbar(pane: Pane): void {
  const elements = pane.tabs.map((tab) => {
    const element = document.createElement("div");
    element.className = `tab${tab.id === pane.activeTabId ? " active" : ""}${tab.preview ? " preview" : ""}${isDirty(tab) ? " changed" : ""}`;
    element.addEventListener("dblclick", () => makePermanent(pane, tab));
    element.dataset.tabId = String(tab.id);
    element.dataset.tip = tab.untitled ? "저장하지 않은 새 문서" : tab.path;
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = tabTitle(tab);
    const close = document.createElement("button");
    close.className = "close";
    close.textContent = "×";
    close.dataset.tip = `탭 닫기 (${formatKeys("Mod+W")})`;
    close.addEventListener("pointerdown", (event) => event.stopPropagation());
    close.addEventListener("click", () => void requestCloseTab(pane, tab));
    element.addEventListener("auxclick", (event) => {
      if (event.button === 1) void requestCloseTab(pane, tab);
    });
    element.addEventListener("pointerdown", (event) => startTabDrag(event, pane, tab));
    element.append(label, close);
    return element;
  });
  renderPaneActions(pane);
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
  const title = tab ? `${isDirty(tab) ? "• " : ""}${tabTitle(tab)} - ${APP_NAME}` : APP_NAME;
  void appWindow.setTitle(title);
  titlebarTitle.textContent = title;
  if (tab && !tab.untitled) titlebarTitle.dataset.tip = tab.path;
  else delete titlebarTitle.dataset.tip;
  sidebar.highlight();
}

function otherPane(): Pane {
  const current = activePane();
  if (state.panes.length > 1) return state.panes[(state.panes.indexOf(current) + 1) % state.panes.length];
  return addPane(current, "after") ?? current;
}

/* ---------- 분할 창(배치) ---------- */

// 빈 칸 그림: .md 문서를 점선 상자로 끌어다 놓는 모습
const DROP_ILLUSTRATION = `<svg class="drop-illustration" viewBox="0 0 120 104" width="120" height="104" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="10" y="62" width="100" height="38" rx="8" stroke-dasharray="5 5"/>
  <path d="M44 6h24l12 12v34a4 4 0 0 1-4 4H44a4 4 0 0 1-4-4V10a4 4 0 0 1 4-4z"/>
  <path d="M68 6v12h12"/>
  <text x="60" y="41" text-anchor="middle" font-size="13" font-weight="700" fill="currentColor" stroke="none" font-family="-apple-system, sans-serif">MD</text>
  <path d="M60 64v22M53 79l7 7 7-7"/>
</svg>`;

type PaneSide = "before" | "after";

const GRID_GAP_PX = 4;
const LAYOUT_LOCKED_MESSAGE = "배치 잠김";
const gutterLayer = document.createElement("div");
gutterLayer.className = "gutter-layer";
const cellLayer = document.createElement("div");
cellLayer.className = "cell-layer";
const LAYOUT_ANIMATION_MS = 160;
const PREVIEW_SETTLE_MS = 120;

/** 끄는 동안 그릴 배치(칸 순서·크기). 놓으면 확정하고 지운다 */
interface GridPreview {
  elements: HTMLElement[];
  spans: TileSpan[];
  custom: boolean;
  /** 열 수 설정(없으면 지금 설정, null 이면 자동) */
  columns?: number | null;
}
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
  findInput.placeholder = "찾기";
  const findCount = document.createElement("span");
  findCount.className = "count";
  const previousButton = document.createElement("button");
  previousButton.textContent = "↑";
  previousButton.dataset.tip = `이전 (${formatKeys("Mod+Shift+G")})`;
  const nextButton = document.createElement("button");
  nextButton.textContent = "↓";
  nextButton.dataset.tip = `다음 (${formatKeys("Mod+G")})`;
  const closeButton = document.createElement("button");
  closeButton.textContent = "닫기";
  closeButton.dataset.tip = "닫기 (Esc)";
  findbar.append(findInput, findCount, previousButton, nextButton, closeButton);
  const content = document.createElement("div");
  content.className = "content";
  const empty = document.createElement("div");
  empty.className = "empty";
  empty.innerHTML = `${DROP_ILLUSTRATION}<h2>열린 문서가 없습니다</h2>`;
  const openButton = document.createElement("button");
  openButton.textContent = "파일 열기";
  openButton.addEventListener("click", () => void showOpenDialog());
  empty.append(openButton);
  content.append(empty);
  const spanHandle = document.createElement("div");
  spanHandle.className = "span-handle";
  spanHandle.dataset.tip = "크기 조절";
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
  content.addEventListener("pointerdown", (event) => {
    if (event.button === 0) lockSelectionTo(pane);
  });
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
  spanHandle.addEventListener("pointerdown", (event) => startCornerDrag(event, pane));
  spanHandle.addEventListener("dblclick", () => {
    setTracks(null);
    applyGrid();
    renderGutters();
    scheduleSave();
  });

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

// preview 가 있으면 끄는 동안의 미리보기 배치로, 없으면 지금 배치로 그린다. 칸 자리는 순서대로 명시해 DOM 을 옮기지 않는다(스크롤 유지)
function applyGrid(preview?: GridPreview): void {
  const layout = state.layout;
  fitSpans();
  const elements = preview?.elements ?? state.panes.map((pane) => pane.element);
  const spans = preview?.spans ?? layout.spans;
  const custom = preview?.custom ?? layout.mode === "custom";
  if (!custom && isPreset(layout.mode)) {
    const tracks = layout.tracks[layout.mode] ?? defaultTracks(layout.mode);
    const columns = tracks.columns.length;
    panesElement.style.gridTemplateColumns = tracks.columns.map((value) => `minmax(0, ${value}fr)`).join(" ");
    panesElement.style.gridTemplateRows = tracks.rows.map((value) => `minmax(0, ${value}fr)`).join(" ");
    elements.forEach((element, index) => {
      element.style.gridColumn = String((index % columns) + 1);
      element.style.gridRow = String(Math.floor(index / columns) + 1);
    });
    renderEmptyCells([]);
    return;
  }
  const columns = effectiveColumns(preview && preview.columns !== undefined ? preview.columns : layout.customColumns, elements.length);
  const { placements, rows } = packTiles(spans, columns);
  // 끄는 중 미리보기는 칸 수가 달라질 수 있어 같은 크기로, 지금 배치는 끌어 정한 비율로 그린다
  const saved = preview ? undefined : layout.customTracks;
  panesElement.style.gridTemplateColumns = trackRatios(saved?.columns, columns).map((value) => `minmax(0, ${value}fr)`).join(" ");
  panesElement.style.gridTemplateRows = trackRatios(saved?.rows, rows).map((value) => `minmax(0, ${value}fr)`).join(" ");
  placements.forEach((placement, index) => {
    elements[index].style.gridColumn = `${placement.column} / span ${placement.columns}`;
    elements[index].style.gridRow = `${placement.row} / span ${placement.rows}`;
  });
  renderEmptyCells(emptyCells(placements, rows, columns));
}

// 칸이 새 자리로 옮겨 갈 때 미끄러지듯 움직이게 한다(FLIP: 옮기기 전 자리 → 옮긴 자리)
function animateGrid(change: () => void): void {
  const elements = [...state.panes.map((pane) => pane.element), ...Array.from(cellLayer.children)] as HTMLElement[];
  const before = new Map(elements.map((element) => [element, element.getBoundingClientRect()]));
  change();
  for (const [element, from] of before) {
    if (!element.isConnected) continue;
    const to = element.getBoundingClientRect();
    if (!to.width || !to.height) continue;
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(from.width - to.width) < 1 && Math.abs(from.height - to.height) < 1) continue;
    element.animate(
      [
        { transformOrigin: "top left", transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width}, ${from.height / to.height})` },
        { transformOrigin: "top left", transform: "none" },
      ],
      { duration: LAYOUT_ANIMATION_MS, easing: "ease-out" },
    );
  }
}

// 사용자 지정 배치의 빈자리 - 누르면 그 자리에 칸을 만들고, 탭을 끌어 놓으면 그 자리에 칸을 만들어 옮긴다
function renderEmptyCells(cells: CellPosition[]): void {
  const placeholder = cellLayer.querySelector(".pane-placeholder");
  const show = !state.layout.locked && state.panes.length < MAX_PANES;
  const elements = (show ? cells : []).map((cell) => {
    const element = document.createElement("div");
    element.className = "empty-cell";
    element.style.gridColumn = String(cell.column);
    element.style.gridRow = String(cell.row);
    element.dataset.column = String(cell.column);
    element.dataset.row = String(cell.row);
    const button = document.createElement("button");
    button.textContent = "＋ 새 칸";
    button.addEventListener("click", () => void addPaneAtCell(cell));
    element.append(button);
    return element;
  });
  cellLayer.replaceChildren(...elements, ...(placeholder ? [placeholder] : []));
}

function switchToCustom(): void {
  if (state.layout.mode === "custom") return;
  state.layout.mode = "custom";
  state.layout.customColumns = null;
}

function addPaneAtCell(cell: CellPosition): Pane | null {
  if (state.layout.locked || state.panes.length >= MAX_PANES) return addPane(activePane(), "after");
  switchToCustom();
  const pane = addPane(state.panes[state.panes.length - 1], "after");
  if (!pane) return null;
  state.layout.spans[state.panes.indexOf(pane)] = { columns: 1, rows: 1, pin: cell };
  applyGrid();
  setActivePane(pane);
  scheduleSave();
  return pane;
}

interface InsertPlan {
  columns: number;
  /** 지금 칸들의 새 크기·고정 자리(state.panes 순서) */
  spans: TileSpan[];
  newSpan: TileSpan;
  index: number;
}

function currentPlacements(): { columns: number; placements: Placement[] } {
  const layout = state.layout;
  if (isPreset(layout.mode)) {
    const columns = PRESETS[layout.mode].columns;
    return {
      columns,
      placements: state.panes.map((_, index) => ({ column: (index % columns) + 1, row: Math.floor(index / columns) + 1, columns: 1, rows: 1 })),
    };
  }
  const columns = effectiveColumns(layout.customColumns, state.panes.length);
  return { columns, placements: packTiles(layout.spans, columns).placements };
}

// 가장자리에 놓을 때 새 칸 자리를 정한다. 지금 칸들은 보이는 자리에 고정하고,
// 왼쪽·오른쪽이면 열을 하나 늘려 같은 줄에서 그 뒤 칸만 오른쪽으로 밀고(최대 4열, 넘으면 순서대로 채움),
// 위·아래면 같은 열에서 그 아래 칸만 한 줄 내린다. 다른 줄·열은 그대로라 새 열·줄의 나머지는 빈자리로 남는다
function planInsert(reference: Pane, side: PaneSide, axis: "horizontal" | "vertical"): InsertPlan {
  const { columns, placements } = currentPlacements();
  const targetIndex = state.panes.indexOf(reference);
  const index = targetIndex + (side === "after" ? 1 : 0);
  const target = placements[targetIndex];
  const pinned = (placement: Placement): TileSpan => ({
    columns: placement.columns,
    rows: placement.rows,
    pin: { column: placement.column, row: placement.row },
  });
  if (axis === "horizontal") {
    if (columns >= MAX_CUSTOM_COLUMNS) {
      return { columns, spans: state.layout.spans.map((span) => ({ columns: span.columns, rows: span.rows })), newSpan: { columns: 1, rows: 1 }, index };
    }
    const insertColumn = side === "after" ? target.column + target.columns : target.column;
    const spans = placements.map((placement) => {
      const span = pinned(placement);
      if (placement.row === target.row && placement.column >= insertColumn) span.pin!.column += 1;
      return span;
    });
    return { columns: columns + 1, spans, newSpan: { columns: 1, rows: 1, pin: { column: insertColumn, row: target.row } }, index };
  }
  const { spans, newSpan } = insertRowBelow(placements, targetIndex);
  return { columns, spans, newSpan, index };
}

// 탭을 칸 가장자리로 끌어 놓았을 때 - 고정 배치였으면 사용자 지정(열 수 자동)으로 넘어가 순서대로 가로로 붙고, 줄이 차면 세로로 늘어난다
function insertPaneNextTo(reference: Pane, side: PaneSide, axis: "horizontal" | "vertical"): Pane | null {
  if (state.layout.locked) {
    showToast(LAYOUT_LOCKED_MESSAGE);
    return null;
  }
  if (state.panes.length >= MAX_PANES) {
    showToast(`최대 ${MAX_PANES}칸`);
    return null;
  }
  const plan = planInsert(reference, side, axis);
  switchToCustom();
  state.layout.customColumns = plan.columns;
  state.layout.spans = plan.spans;
  const pane = createPane(reference, side);
  state.layout.spans[state.panes.indexOf(pane)] = plan.newSpan;
  layoutPanes();
  scheduleSave();
  return pane;
}

// 분할 창 DOM 을 다시 배치하면 스크롤 위치가 0으로 돌아가므로, 순서가 그대로면 옮기지 않고 바뀐 경우만 되돌린다
// 칸 수나 사용자 지정 배치 구조가 바뀌면 끌어 정한 비율을 버린다(남은 비율 때문에 새 칸이 좁게 열리지 않게)
// 시작할 때 세션을 되살리며 칸이 늘어나는 것은 구조 변경으로 치지 않는다(복원이 끝난 뒤 켠다)
let layoutShape: { count: number; custom: string } | null = null;
let trackShapeChanges = false;

function forgetStaleTracks(): void {
  const layout = state.layout;
  fitSpans();
  const shape = {
    count: state.panes.length,
    custom: layout.mode === "custom" ? `${layout.customColumns}:${JSON.stringify(layout.spans)}` : "",
  };
  if (trackShapeChanges && layoutShape) {
    if (layout.mode === "custom" && (shape.count !== layoutShape.count || shape.custom !== layoutShape.custom)) layout.customTracks = undefined;
    else if (layout.mode !== "custom" && shape.count !== layoutShape.count) delete layout.tracks[layout.mode];
  }
  layoutShape = shape;
}

function layoutPanes(): void {
  state.layingOut = true;
  forgetStaleTracks();
  const layout = state.layout;
  panesElement.className = `layout-${layout.mode}${layout.locked ? " locked" : ""}`;
  const wanted = [...state.panes.map((pane) => pane.element), cellLayer, gutterLayer];
  const current = Array.from(panesElement.children);
  if (wanted.length !== current.length || wanted.some((element, index) => element !== current[index])) {
    panesElement.replaceChildren(...wanted);
    for (const pane of state.panes) {
      const tab = activeTabOf(pane);
      if (tab) restoreScroll(tab);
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

// 지금 배치의 열·줄 비율을 읽고 쓴다(고정 배치는 배치마다, 사용자 지정은 하나)
function currentTracks(): Tracks {
  const layout = state.layout;
  if (isPreset(layout.mode)) return layout.tracks[layout.mode] ?? defaultTracks(layout.mode);
  const style = getComputedStyle(panesElement);
  const columns = trackSizes(style.gridTemplateColumns).length;
  const rows = trackSizes(style.gridTemplateRows).length;
  return { columns: trackRatios(layout.customTracks?.columns, columns), rows: trackRatios(layout.customTracks?.rows, rows) };
}

function setTracks(tracks: Tracks | null): void {
  const layout = state.layout;
  if (isPreset(layout.mode)) layout.tracks[layout.mode] = tracks ?? defaultTracks(layout.mode);
  else layout.customTracks = tracks ?? undefined;
}

// 칸 사이 경계선을 끌어 비율을 정한다(고정 배치는 배치마다 따로 기억, 두 번 누르면 같은 크기로)
function renderGutters(): void {
  gutterLayer.replaceChildren();
  const layout = state.layout;
  for (const pane of state.panes) {
    const { column, row } = cornerEdges(pane);
    pane.element.classList.toggle("no-corner", column === null && row === null);
  }
  if (layout.locked) return;
  const style = getComputedStyle(panesElement);
  for (const axis of ["columns", "rows"] as const) {
    const sizes = trackSizes(axis === "columns" ? style.gridTemplateColumns : style.gridTemplateRows);
    let offset = 0;
    for (let index = 1; index < sizes.length; index += 1) {
      offset += sizes[index - 1] + (index > 1 ? GRID_GAP_PX : 0);
      const gutter = document.createElement("div");
      gutter.className = `gutter ${axis === "columns" ? "vertical" : "horizontal"}`;
      gutter.style[axis === "columns" ? "left" : "top"] = `${offset + GRID_GAP_PX / 2}px`;
      gutter.dataset.tip = "크기 조절";
      gutter.dataset.axis = axis;
      gutter.dataset.index = String(index);
      gutter.addEventListener("dblclick", () => {
        setTracks(null);
        applyGrid();
        renderGutters();
        scheduleSave();
      });
      gutter.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        gutter.setPointerCapture(event.pointerId);
        gutter.classList.add("dragging");
        startTrackDrag(event, gutter, axis === "columns" ? index : null, axis === "rows" ? index : null);
      });
      gutterLayer.append(gutter);
    }
  }
}

// 경계선(열 경계 column, 줄 경계 row - 1부터, 그 앞뒤 칸 사이)을 끈다. 모서리 손잡이는 둘을 함께 끈다
function startTrackDrag(event: PointerEvent, capture: HTMLElement, column: number | null, row: number | null): void {
  beginLayoutEdit();
  const style = getComputedStyle(panesElement);
  const startPixels = { columns: trackSizes(style.gridTemplateColumns), rows: trackSizes(style.gridTemplateRows) };
  const startX = event.clientX;
  const startY = event.clientY;
  // 비율은 픽셀 크기 그대로 둔다(fr 은 서로의 비만 본다)
  const resize = (sizes: number[], index: number, delta: number): number[] => {
    const before = sizes[index - 1];
    const after = sizes[index];
    const limit = Math.min(MIN_PANE_SIZE, (before + after) / 4);
    const size = Math.min(before + after - limit, Math.max(limit, before + delta));
    const next = [...sizes];
    next[index - 1] = size;
    next[index] = before + after - size;
    return next;
  };
  const onMove = (moveEvent: PointerEvent) => {
    const columns = column === null ? startPixels.columns : resize(startPixels.columns, column, moveEvent.clientX - startX);
    const rows = row === null ? startPixels.rows : resize(startPixels.rows, row, moveEvent.clientY - startY);
    setTracks({ columns, rows });
    applyGrid();
    placeGutters();
  };
  const onUp = () => {
    capture.removeEventListener("pointermove", onMove);
    capture.removeEventListener("pointerup", onUp);
    capture.classList.remove("dragging");
    endLayoutEdit();
    renderGutters();
    scheduleSave();
  };
  capture.addEventListener("pointermove", onMove);
  capture.addEventListener("pointerup", onUp);
}

// 경계선을 지금 칸 크기에 맞춰 옮긴다(다시 만들면 끄는 중인 포인터를 놓친다)
function placeGutters(): void {
  const style = getComputedStyle(panesElement);
  const sizes = { columns: trackSizes(style.gridTemplateColumns), rows: trackSizes(style.gridTemplateRows) };
  for (const gutter of gutterLayer.querySelectorAll<HTMLElement>(".gutter")) {
    const axis = gutter.dataset.axis as "columns" | "rows";
    const index = Number(gutter.dataset.index);
    const offset = sizes[axis].slice(0, index).reduce((sum, value) => sum + value, 0) + GRID_GAP_PX * (index - 1);
    gutter.style[axis === "columns" ? "left" : "top"] = `${offset + GRID_GAP_PX / 2}px`;
  }
}

// 창 크기·사이드바 너비가 바뀌면 경계도 움직이므로 손잡이를 따라 옮긴다
new ResizeObserver(placeGutters).observe(panesElement);

// 그 칸의 오른쪽·아래 경계선 번호. 맨 끝이라 경계선이 없으면 null
function cornerEdges(pane: Pane): { column: number | null; row: number | null } {
  const { columns, rows } = currentTracks();
  const area = gridArea(pane);
  return {
    column: area.columnEnd <= columns.length ? area.columnEnd - 1 : null,
    row: area.rowEnd <= rows.length ? area.rowEnd - 1 : null,
  };
}

// 칸 오른쪽 아래 모서리 - 그 칸의 오른쪽·아래 경계선을 함께 끌어 크기를 바꾼다
function startCornerDrag(event: PointerEvent, pane: Pane): void {
  if (event.button !== 0 || state.layout.locked || state.panes.length < 2) return;
  const { column, row } = cornerEdges(pane);
  if (column === null && row === null) return;
  event.preventDefault();
  event.stopPropagation();
  const handle = event.currentTarget as HTMLElement;
  handle.setPointerCapture(event.pointerId);
  handle.classList.add("dragging");
  startTrackDrag(event, handle, column, row);
}

// 칸이 차지한 격자 끝 선 번호(CSS grid 선 번호, 1부터)
function gridArea(pane: Pane): { columnEnd: number; rowEnd: number } {
  const style = getComputedStyle(pane.element);
  const end = (start: string, finish: string) => {
    const first = Number.parseInt(start, 10) || 1;
    const span = /span\s+(\d+)/.exec(finish);
    if (span) return first + Number(span[1]);
    const line = Number.parseInt(finish, 10);
    return Number.isFinite(line) ? line : first + 1;
  };
  return {
    columnEnd: end(style.gridColumnStart, style.gridColumnEnd),
    rowEnd: end(style.gridRowStart, style.gridRowEnd),
  };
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

const GRIP_ICON =
  '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="currentColor"><circle cx="6" cy="4" r="1.2"/><circle cx="10" cy="4" r="1.2"/><circle cx="6" cy="8" r="1.2"/><circle cx="10" cy="8" r="1.2"/><circle cx="6" cy="12" r="1.2"/><circle cx="10" cy="12" r="1.2"/></svg>';

function renderPaneActions(pane: Pane): void {
  const movable = state.panes.length > 1 && !state.layout.locked;
  const buttons: HTMLElement[] = [];
  const current = activeTabOf(pane);
  if (current && !current.pdf) {
    const editing = current.mode === "edit";
    const toggle = paneActionButton(pane, editing ? READ_ICON : EDIT_ICON, `${editing ? "읽기" : "편집"} (${formatKeys("Mod+E")})`, () => toggleEdit());
    toggle.classList.add("edit-toggle");
    toggle.classList.toggle("on", editing);
    buttons.push(toggle);
  }
  if (movable) {
    const grip = document.createElement("button");
    grip.className = "pane-grip";
    grip.innerHTML = GRIP_ICON;
    grip.dataset.tip = "칸 이동";
    grip.setAttribute("aria-label", "칸 이동");
    grip.addEventListener("pointerdown", (event) => startPaneDrag(event, pane));
    buttons.push(grip);
  }
  if (movable) buttons.push(paneActionButton(pane, "✕", "칸 닫기", () => removePane(pane)));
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
  const target = (anchor ?? (document.getElementById("titlebar-layout") as HTMLElement)).getBoundingClientRect();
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
    label.textContent =
      layout.customColumns === null ? `열 수 자동(${autoColumns(state.panes.length)})` : `열 수 ${layout.customColumns}`;
    const minus = popoverButton("−", "열 줄이기", () => changeCustomColumns(-1));
    const plus = popoverButton("+", "열 늘리기", () => changeCustomColumns(1));
    const auto = popoverButton("자동", "열 수 자동", () => {
      layout.customColumns = null;
      layoutPanes();
      scheduleSave();
    });
    const add = popoverButton("칸 추가", `최대 ${MAX_PANES}칸`, () => addPane(state.panes[state.panes.length - 1], "after"));
    const reset = popoverButton("크기 초기화", "모든 칸 1×1", () => {
      layout.spans = layout.spans.map(() => ({ columns: 1, rows: 1 }));
      layoutPanes();
      scheduleSave();
    });
    for (const button of [minus, plus, auto, add, reset]) button.disabled = layout.locked;
    auto.disabled ||= layout.customColumns === null;
    custom.append(label, minus, plus, auto, add, reset);
    children.push(custom);
  }
  const lock = popoverButton(layout.locked ? "잠금 해제" : "배치 잠금", layout.locked ? "배치 잠김" : "칸 수·크기·경계선 고정", toggleLayoutLock);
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
    if (layoutPopover.contains(target) || target.closest?.("#titlebar-layout")) return;
    closeLayoutPicker();
  },
  true,
);

function toggleLayoutLock(): void {
  state.layout.locked = !state.layout.locked;
  layoutPanes();
  scheduleSave();
  showToast(state.layout.locked ? "배치 잠금" : "배치 잠금 해제");
}

function changeCustomColumns(delta: number): void {
  const layout = state.layout;
  const current = effectiveColumns(layout.customColumns, state.panes.length);
  layout.customColumns = Math.min(MAX_CUSTOM_COLUMNS, Math.max(1, current + delta));
  layoutPanes();
  scheduleSave();
}

function syncModeToCount(): void {
  const layout = state.layout;
  const next = modeForCount(state.panes.length, layout.mode);
  if (next === "custom" && layout.mode !== "custom") layout.customColumns = null;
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
    showTabView(tab, false);
    to.tabs.push(tab);
    attachTabTo(to, tab);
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
  else if (layout.mode !== "custom") layout.customColumns = null;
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
    showToast(`최대 ${MAX_PANES}칸`);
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
  const filled = state.layout.mode === "custom" ? closeGap(currentPlacements().placements, index) : null;
  transferTabs(pane, neighbor);
  detachPane(pane);
  if (state.panes.length === 1) state.layout.mode = "single";
  else syncModeToCount();
  if (filled && state.layout.mode === "custom") {
    state.layout.customColumns = filled.columns;
    state.layout.spans = filled.spans;
    state.layout.customTracks = undefined;
  }
  layoutPanes();
  scheduleSave();
}

function splitActivePane(side: PaneSide = "after"): void {
  const pane = activePane();
  const tab = activeTabOf(pane);
  const newPane = addPane(pane, side);
  if (!newPane) return;
  if (tab) void openFile(tab.path, { pane: newPane, scrollTop: tab.host.scrollTop, pdfPosition: tab.pdf?.savedPosition });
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
}

function toggleOrientation(): void {
  const layout = state.layout;
  if (layout.locked) {
    showToast(LAYOUT_LOCKED_MESSAGE);
    return;
  }
  if (layout.mode !== "columns2" && layout.mode !== "rows2") {
    showToast("2칸 배치에서만 가능");
    return;
  }
  layout.mode = layout.mode === "columns2" ? "rows2" : "columns2";
  layoutPanes();
  scheduleSave();
  showToast(PRESETS[layout.mode].label);
}

// 글자를 끌어 고르는 동안 다른 칸으로 선택이 번지지 않게, 손을 뗄 때까지 다른 칸은 고를 수 없게 한다
function lockSelectionTo(pane: Pane): void {
  pane.element.classList.add("selection-source");
  panesElement.classList.add("selecting");
  const others = state.panes.filter((other) => other !== pane).flatMap((other) => other.tabs.map((tab) => tab.host));
  for (const host of others) host.dataset.noSelect = "";
  const release = () => {
    for (const host of others) delete host.dataset.noSelect;
    window.removeEventListener("pointerup", release);
    window.removeEventListener("pointercancel", release);
    panesElement.classList.remove("selecting");
    pane.element.classList.remove("selection-source");
  };
  window.addEventListener("pointerup", release);
  window.addEventListener("pointercancel", release);
}

type Direction = "left" | "right" | "up" | "down";

// 지금 칸의 가운데에서 그 방향에 있는 칸 중 가장 가까운 칸(옆으로 어긋난 정도는 두 배로 친다)
function focusPaneToward(direction: Direction): void {
  const from = activePane();
  const origin = from.element.getBoundingClientRect();
  const ox = origin.left + origin.width / 2;
  const oy = origin.top + origin.height / 2;
  let best: Pane | null = null;
  let bestScore = Infinity;
  for (const pane of state.panes) {
    if (pane === from) continue;
    const rect = pane.element.getBoundingClientRect();
    const ahead =
      direction === "left" ? origin.left - rect.right : direction === "right" ? rect.left - origin.right : direction === "up" ? origin.top - rect.bottom : rect.top - origin.bottom;
    if (ahead < -GRID_GAP_PX) continue;
    const horizontal = direction === "left" || direction === "right";
    const side = horizontal
      ? Math.max(0, rect.top - oy, oy - rect.bottom)
      : Math.max(0, rect.left - ox, ox - rect.right);
    const score = Math.max(0, ahead) + side * 2;
    if (score < bestScore) {
      bestScore = score;
      best = pane;
    }
  }
  if (!best) return;
  setActivePane(best);
  const tab = activeTabOf(best);
  if (tab?.mode === "edit" && tab.editor) tab.editor.focus();
  else tab?.host.focus({ preventScroll: true });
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
    showTabView(tab, false);
    const next = from.tabs[fromIndex] ?? from.tabs[fromIndex - 1];
    if (next) activateTab(from, next);
  }
  to.tabs.splice(Math.min(index, to.tabs.length), 0, tab);
  attachTabTo(to, tab);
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
  document.querySelectorAll(".empty-cell.drop-target").forEach((element) => element.classList.remove("drop-target"));
}

function showDropZone(pane: Pane, side: PaneSide | null): void {
  const zone = document.createElement("div");
  zone.className = "drop-zone";
  if (side === "before") Object.assign(zone.style, { top: "0", bottom: "0", left: "0", width: "25%" });
  else if (side === "after") Object.assign(zone.style, { top: "0", bottom: "0", right: "0", width: "25%" });
  else Object.assign(zone.style, { inset: "0" });
  pane.content.append(zone);
}

// undefined = 미리보기 자리(새 칸 자리표시) 위라 직전 판정을 그대로 둔다, null = 놓을 곳 없음
function findDropTarget(x: number, y: number, source?: Pane): DropTarget | null | undefined {
  const element = document.elementFromPoint(x, y);
  if (!element) return null;
  if (element.closest(".pane-placeholder")) return undefined;
  const cellElement = element.closest<HTMLElement>(".empty-cell");
  if (cellElement) {
    return { kind: "cell", cell: { column: Number(cellElement.dataset.column), row: Number(cellElement.dataset.row) }, marker: cellElement };
  }
  const pane = paneFromElement(element);
  // 칸 사이 틈(미리보기로 칸이 움직이는 중이면 포인터가 자주 걸린다)은 놓을 곳 없음이 아니라 직전 판정을 유지한다
  if (!pane) return panesElement.contains(element) ? undefined : null;
  const tabElement = element.closest<HTMLElement>(".tab");
  if (tabElement) {
    const tabIndex = pane.tabs.findIndex((tab) => String(tab.id) === tabElement.dataset.tabId);
    const rect = tabElement.getBoundingClientRect();
    const side = x < rect.left + rect.width / 2 ? "before" : "after";
    return { kind: "tab", pane, index: side === "before" ? tabIndex : tabIndex + 1, marker: tabElement, side };
  }
  if (element.closest(".pane-head")) return { kind: "end", pane };
  if (!element.closest(".content")) return null;
  if (state.layout.locked || state.panes.length >= MAX_PANES) return { kind: "pane", pane };
  if (pane === source && pane.tabs.length === 1) return { kind: "pane", pane };
  // 칸 끝에서만 칸을 늘린다 - 왼쪽·오른쪽 좁은 띠는 열, 아래쪽 30%는 줄. 위쪽은 탭을 잡자마자 지나가는 곳이라 쓰지 않는다
  const rect = pane.content.getBoundingClientRect();
  const horizontalZone = Math.min(EDGE_ZONE_PX, rect.width * EDGE_ZONE_MAX_RATIO);
  const verticalZone = rect.height * BOTTOM_ZONE_RATIO;
  const edges = [
    { side: "before" as const, axis: "horizontal" as const, distance: (x - rect.left) / horizontalZone },
    { side: "after" as const, axis: "horizontal" as const, distance: (rect.right - x) / horizontalZone },
    { side: "after" as const, axis: "vertical" as const, distance: (rect.bottom - y) / verticalZone },
  ].filter((edge) => edge.distance < 1);
  if (!edges.length) return { kind: "pane", pane };
  edges.sort((left, right) => left.distance - right.distance);
  return { kind: "insert", pane, side: edges[0].side, axis: edges[0].axis };
}

function dropTargetKey(target: DropTarget | null): string {
  if (!target) return "";
  if (target.kind === "cell") return `cell:${target.cell.column}:${target.cell.row}`;
  if (target.kind === "insert") return `insert:${target.pane.id}:${target.side}:${target.axis}`;
  if (target.kind === "tab") return `tab:${target.pane.id}:${target.index}`;
  return `${target.kind}:${target.pane.id}`;
}

function changesLayout(target: DropTarget | null): boolean {
  return target?.kind === "insert" || target?.kind === "cell";
}

interface DropSession {
  /** 포인터(화면 좌표)가 움직였을 때. 판정이 바뀌면 표시·미리보기를 다시 그린다 */
  update: (x: number, y: number, allowLayoutChange?: boolean) => void;
  /** 끝내고 마지막 놓을 곳을 돌려준다(표시는 지운다) */
  finish: () => DropTarget | null;
}

// 칸 위로 끌어 놓기의 판정·표시(탭·트리 파일·바깥 파일 공용) - 칸 가장자리·빈자리 위에서는 새 칸이 들어갈 자리를 미리 열고
// 다른 칸이 비켜나는 모습을 보여 준다(영상 벽 방식)
function createDropSession(source?: Pane): DropSession {
  let target: DropTarget | null = null;
  let targetKey = "";
  let pending: { key: string; target: DropTarget | null; timer: number } | null = null;
  const placeholder = document.createElement("div");
  placeholder.className = "pane-placeholder";
  placeholder.textContent = "새 칸";
  beginLayoutEdit();

  const showPreview = (next: DropTarget | null) => {
    let columns: number | null = state.layout.mode === "custom" ? state.layout.customColumns : null;
    let spans = state.layout.spans.map((span) => ({ ...span }));
    const elements = state.panes.map((candidate) => candidate.element);
    if (next?.kind === "insert") {
      const plan = planInsert(next.pane, next.side, next.axis);
      elements.splice(plan.index, 0, placeholder);
      spans = plan.spans;
      spans.splice(plan.index, 0, plan.newSpan);
      columns = plan.columns;
    } else if (next?.kind === "cell") {
      elements.push(placeholder);
      spans.push({ columns: 1, rows: 1, pin: next.cell });
    } else {
      if (!placeholder.isConnected) return;
      placeholder.remove();
      animateGrid(() => applyGrid());
      return;
    }
    if (!placeholder.isConnected) cellLayer.append(placeholder);
    animateGrid(() => applyGrid({ elements, spans, custom: true, columns }));
  };

  const commit = (next: DropTarget | null) => {
    target = next;
    targetKey = dropTargetKey(next);
    clearDropMarkers();
    if (target?.kind === "tab") target.marker.classList.add(target.side === "before" ? "drop-before" : "drop-after");
    else if (target?.kind === "end") target.pane.tabbar.classList.add("drop-end");
    else if (target?.kind === "pane") showDropZone(target.pane, null);
    showPreview(target);
  };
  const cancelPending = () => {
    window.clearTimeout(pending?.timer);
    pending = null;
  };

  return {
    update(x, y, allowLayoutChange = true) {
      let next = findDropTarget(x, y, source);
      if (next === undefined) {
        cancelPending();
        return;
      }
      if (next && changesLayout(next) && !allowLayoutChange) next = next.kind === "insert" ? { kind: "pane", pane: next.pane } : null;
      const key = dropTargetKey(next);
      if (key === targetKey) {
        cancelPending();
        return;
      }
      if (!changesLayout(next) && !changesLayout(target)) {
        cancelPending();
        commit(next);
        return;
      }
      // 칸을 여닫는 판정은 잠깐 머물렀을 때만 반영한다 - 지나가는 길의 칸 경계마다 배치가 출렁이지 않고, 멈춘 자리는 놓치지 않게
      if (pending?.key === key) return;
      cancelPending();
      const settled = next;
      pending = {
        key,
        target: settled,
        timer: window.setTimeout(() => {
          pending = null;
          commit(settled);
        }, PREVIEW_SETTLE_MS),
      };
    },
    finish() {
      if (pending) target = pending.target;
      cancelPending();
      clearDropMarkers();
      const hadPreview = placeholder.isConnected;
      placeholder.remove();
      endLayoutEdit();
      if (hadPreview && !target) applyGrid();
      return target;
    },
  };
}

interface DragToPanesOptions {
  label: string;
  /** 끄는 탭이 있던 칸(탭 하나뿐인 자기 칸의 가장자리는 판정하지 않는다) */
  source?: Pane;
  onStart?: () => void;
  onDrop: (target: DropTarget) => void;
}

function dragToPanes(event: PointerEvent, options: DragToPanesOptions): void {
  const startX = event.clientX;
  const startY = event.clientY;
  let ghost: HTMLDivElement | null = null;
  let session: DropSession | null = null;

  const onMove = (moveEvent: PointerEvent) => {
    const distance = Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY);
    if (!ghost) {
      if (distance < DRAG_THRESHOLD) return;
      ghost = document.createElement("div");
      ghost.className = "drag-ghost";
      ghost.textContent = options.label;
      document.body.append(ghost);
      session = createDropSession(options.source);
      options.onStart?.();
    }
    ghost.style.left = `${moveEvent.clientX + 12}px`;
    ghost.style.top = `${moveEvent.clientY + 8}px`;
    session?.update(moveEvent.clientX, moveEvent.clientY, distance >= LAYOUT_PREVIEW_MIN_DRAG_PX);
  };

  const preventNative = (nativeEvent: Event) => nativeEvent.preventDefault();
  const onUp = (upEvent: PointerEvent) => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    window.removeEventListener("selectstart", preventNative, true);
    window.removeEventListener("dragstart", preventNative, true);
    if (!ghost || !session) return;
    ghost.remove();
    const dropped = session.finish();
    if (upEvent.type === "pointercancel") applyGrid();
    else if (dropped) {
      options.onDrop(dropped);
      applyGrid();
    }
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
  // 탭을 끄는 동안 글자 선택이나 브라우저 기본 끌기가 시작되면 놓을 곳 판정이 끊긴다
  window.addEventListener("selectstart", preventNative, true);
  window.addEventListener("dragstart", preventNative, true);
}

function startTabDrag(event: PointerEvent, pane: Pane, tab: Tab): void {
  if (event.button !== 0) return;
  activateTab(pane, tab);
  dragToPanes(event, {
    label: tabTitle(tab),
    source: pane,
    onDrop: (dropped) => {
      const from = paneOfTab(tab);
      if (!from) return;
      if (dropped.kind === "tab") moveTab(tab, from, dropped.pane, dropped.index);
      else if (dropped.kind === "end" || dropped.kind === "pane") {
        if (dropped.pane !== from) moveTab(tab, from, dropped.pane, dropped.pane.tabs.length);
        else if (dropped.kind === "end") moveTab(tab, from, from, from.tabs.length);
      } else if (dropped.kind === "insert") {
        const newPane =
          from === dropped.pane && from.tabs.length === 1 ? null : insertPaneNextTo(dropped.pane, dropped.side, dropped.axis);
        if (newPane) moveTab(tab, from, newPane, 0);
      } else if (dropped.kind === "cell") {
        const newPane = addPaneAtCell(dropped.cell);
        if (newPane) moveTab(tab, from, newPane, 0);
      }
    },
  });
}

// 사이드바 트리의 파일을 칸으로 끌어 놓기 - 놓은 칸(탭 사이면 그 자리, 끝 띠면 새 칸, 빈자리면 그 자리)에 연다
function startFileDrag(event: PointerEvent, path: string, onStart: () => void): void {
  if (event.button !== 0) return;
  dragToPanes(event, { label: basename(path), onStart, onDrop: (dropped) => void openFileAt(path, dropped) });
}

async function openDroppedFiles(request: OpenRequest, target: DropTarget | null): Promise<void> {
  if (request.folder) await sidebar.open(request.folder);
  if (!request.files.length) return;
  if (!target) {
    await openFiles(request.files);
    return;
  }
  const [first, ...rest] = request.files;
  const tab = await openFileAt(first, target);
  const pane = tab ? paneOfTab(tab) : null;
  for (const path of rest) await openFile(path, pane ? { pane } : {});
  applyGrid();
  if (tab && pane) activateTab(pane, tab);
}

async function openFileAt(path: string, dropped: DropTarget): Promise<Tab | null> {
  let pane: Pane | null = null;
  if (dropped.kind === "tab" || dropped.kind === "end" || dropped.kind === "pane") pane = dropped.pane;
  else if (dropped.kind === "insert") pane = insertPaneNextTo(dropped.pane, dropped.side, dropped.axis);
  else if (dropped.kind === "cell") pane = addPaneAtCell(dropped.cell);
  if (!pane) return null;
  const tab = await openFile(path, { pane });
  if (dropped.kind === "tab" && paneOfTab(tab) === pane) moveTab(tab, pane, pane, dropped.index);
  return tab;
}

// 칸 순서 끌기 - 다른 칸 위에 오면 그 자리로 옮겨 그리고 다른 칸은 비켜난다. 빈자리 위면 그 자리에 고정해 미리 그린다.
// 방금 자리를 바꾼 칸 위에서는 포인터가 벗어날 때까지 다시 바꾸지 않는다(크기가 다른 칸끼리 번갈아 튕기지 않게)
function startPaneDrag(event: PointerEvent, pane: Pane): void {
  if (event.button !== 0 || state.layout.locked || state.panes.length < 2) return;
  event.preventDefault();
  event.stopPropagation();
  const startX = event.clientX;
  const startY = event.clientY;
  const custom = state.layout.mode === "custom";
  const originalSpans = new Map(state.panes.map((candidate, index) => [candidate, { ...state.layout.spans[index] }]));
  let dragging = false;
  let order = [...state.panes];
  let pin: CellPosition | undefined;
  let lastSwapped: Pane | null = null;

  const render = () => {
    const spans = order.map((candidate) => {
      const span = { ...originalSpans.get(candidate)! };
      if (candidate === pane && pin) span.pin = pin;
      return span;
    });
    animateGrid(() => applyGrid({ elements: order.map((candidate) => candidate.element), spans, custom }));
  };

  const onMove = (moveEvent: PointerEvent) => {
    if (!dragging) {
      if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < DRAG_THRESHOLD) return;
      dragging = true;
      beginLayoutEdit();
      pane.element.classList.add("pane-dragging");
    }
    const element = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
    const cellElement = element?.closest<HTMLElement>(".empty-cell");
    if (cellElement && custom) {
      const cell = { column: Number(cellElement.dataset.column), row: Number(cellElement.dataset.row) };
      if (pin?.column === cell.column && pin.row === cell.row) return;
      pin = cell;
      order = [...state.panes];
      lastSwapped = null;
      render();
      return;
    }
    const over = paneFromElement(element);
    if (!over || over === pane) {
      lastSwapped = null;
      return;
    }
    if (over === lastSwapped) return;
    lastSwapped = over;
    pin = undefined;
    order = moveItemTo(order, pane, over);
    render();
  };

  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    pane.element.classList.remove("pane-dragging");
    if (!dragging) return;
    endLayoutEdit();
    const spans = order.map((candidate) => ({ ...originalSpans.get(candidate)! }));
    const moved = spans[order.indexOf(pane)];
    if (pin) moved.pin = pin;
    else if (order.some((candidate, index) => candidate !== state.panes[index])) delete moved.pin;
    state.panes.splice(0, state.panes.length, ...order);
    state.layout.spans = spans;
    layoutPanes();
    setActivePane(pane);
    scheduleSave();
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
}

/* ---------- 찾기 ---------- */

function updateFindCount(pane: Pane, result: FindResult): void {
  pane.findCount.textContent = pane.findInput.value ? `${result.current} / ${result.count}` : "";
}

function runFind(pane: Pane, keepView = false): void {
  const tab = activeTabOf(pane);
  if (!tab) return;
  if (tab.pdf) {
    void tab.pdf.find(pane.findInput.value, (result) => {
      if (!pane.findbar.hidden && activeTabOf(pane) === tab) updateFindCount(pane, result);
    }, keepView);
    return;
  }
  updateFindCount(pane, finder.search(tab.doc, pane.findInput.value));
}

function openFind(): void {
  const editing = activeTab();
  if (editing?.mode === "edit" && editing.editor) {
    editing.editor.openSearch();
    return;
  }
  const pane = activePane();
  pane.findbar.hidden = false;
  pane.findInput.focus();
  pane.findInput.select();
  runFind(pane);
}

function findStep(delta: number): void {
  const pane = activePane();
  const tab = activeTabOf(pane);
  if (tab?.mode === "edit") {
    openFind();
    return;
  }
  if (pane.findbar.hidden || !tab) {
    openFind();
    return;
  }
  if (tab.pdf) {
    if (tab.pdf.findQuery !== pane.findInput.value) runFind(pane);
    else updateFindCount(pane, tab.pdf.findStep(delta));
  } else if (!finder.isActiveOn(tab.doc)) runFind(pane);
  else updateFindCount(pane, finder.move(delta));
}

function closeFind(pane: Pane): void {
  pane.findbar.hidden = true;
  finder.clear();
  activeTabOf(pane)?.pdf?.clearFind();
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

interface OutlineEntry {
  title: string;
  depth: number;
  go: () => void;
}

async function outlineOf(tab: Tab): Promise<OutlineEntry[]> {
  if (tab.pdf) return tab.pdf.outline();
  return Array.from(tab.doc.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"), (heading) => ({
    title: (heading.textContent ?? "").trim(),
    depth: Number(heading.tagName[1]) - 1,
    go: () => heading.scrollIntoView({ block: "start" }),
  }));
}

async function showOutline(): Promise<void> {
  const tab = activeTab();
  if (!tab) return;
  const headings = await outlineOf(tab);
  if (activeTab() !== tab) return;
  if (!headings.length) {
    showToast(tab.pdf ? "목차가 없는 PDF" : "제목 없음");
    return;
  }
  const panel = document.createElement("div");
  panel.className = "overlay-panel";
  const input = document.createElement("input");
  input.placeholder = "제목 검색";
  const list = document.createElement("div");
  panel.append(input, list);
  let visible = headings;
  let selected = 0;

  const go = (heading: OutlineEntry | undefined) => {
    if (!heading) return;
    closeOverlay();
    heading.go();
  };
  const draw = () => {
    list.replaceChildren(
      ...visible.map((heading, index) => {
        const item = document.createElement("div");
        item.className = `outline-item${index === selected ? " selected" : ""}`;
        item.style.paddingLeft = `${8 + heading.depth * 14}px`;
        item.textContent = heading.title;
        item.addEventListener("click", () => go(heading));
        return item;
      }),
    );
    list.children[selected]?.scrollIntoView({ block: "nearest" });
  };
  input.addEventListener("input", () => {
    const query = input.value.trim().toLowerCase();
    visible = headings.filter((heading) => heading.title.toLowerCase().includes(query));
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
    filters: [{ name: "Markdown, PDF", extensions: OPEN_FILTER_EXTENSIONS }],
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

interface FileCandidate {
  path: string;
  name: string;
  directory: string;
  /** 검색에 쓰는 글자 - 폴더 안 파일은 폴더 기준 경로, 밖의 파일은 이름만 */
  search: string;
}

// 최근 연 파일 - 처음에는 최근 순으로 보이고, 이름을 치면 열린 폴더의 파일까지 함께 찾는다
async function showRecentFiles(): Promise<void> {
  const current = activeTab()?.path;
  const paths = recentFiles().filter((path) => path !== current);
  // 지워진 파일은 숨기기만 한다(외장 디스크처럼 잠깐 안 보이는 파일의 기록을 잃지 않게)
  const exists = await Promise.all(paths.map((path) => invoke<boolean>("path_exists", { path }).catch(() => false)));
  const recent: FileCandidate[] = paths
    .filter((_, index) => exists[index])
    .map((path) => ({ path, name: basename(path), directory: dirname(path), search: basename(path) }));
  const folderFiles: FileCandidate[] = sidebar.files().map((file) => ({
    path: file.path,
    name: file.name,
    directory: file.relative.slice(0, Math.max(0, file.relative.length - file.name.length - 1)),
    search: file.relative,
  }));
  const inFolder = new Set(folderFiles.map((file) => file.path));
  const searchable = [...recent.filter((file) => !inFolder.has(file.path)), ...folderFiles];
  const panel = document.createElement("div");
  panel.className = "overlay-panel";
  const input = document.createElement("input");
  input.placeholder = sidebar.folder ? "최근 연 파일 - 입력하면 폴더에서도 찾기" : "최근 연 파일 검색";
  const list = document.createElement("div");
  panel.append(input, list);
  let matches = recent;
  let selected = 0;
  const open = (index: number, inOtherPane: boolean) => {
    const match = matches[index];
    if (!match) return;
    closeOverlay();
    void openFile(match.path, inOtherPane ? { pane: otherPane() } : {});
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
        hint.textContent = match.directory;
        item.append(name, hint);
        item.title = match.path;
        item.addEventListener("click", (event) => open(index, IS_MAC ? event.metaKey : event.ctrlKey));
        return item;
      }),
    );
    if (!matches.length) {
      const empty = document.createElement("div");
      empty.className = "recent-empty";
      empty.textContent = input.value.trim() ? "찾은 파일 없음" : "최근 연 파일 없음";
      list.append(empty);
    }
    list.children[selected]?.scrollIntoView({ block: "nearest" });
  };
  input.addEventListener("input", () => {
    const query = input.value.trim();
    matches = query
      ? searchable
          .map((candidate) => ({ candidate, score: fuzzyScore(query, candidate.search) }))
          .filter((entry): entry is { candidate: FileCandidate; score: number } => entry.score !== null)
          .sort((left, right) => right.score - left.score)
          .slice(0, MAX_FILE_RESULTS)
          .map((entry) => entry.candidate)
      : recent;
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
  if (!tab || tab.untitled) return;
  void navigator.clipboard
    .writeText(tab.path)
    .then(() => showToast("경로 복사됨"))
    .catch(() => showToast("복사 실패"));
}

// ⌘R·사이드바 새로 고침 버튼 - 현재 문서와 폴더 트리를 함께 다시 읽는다
function reloadActive(): void {
  const tab = activeTab();
  if (tab) void loadTab(tab, true);
  void sidebar.refresh();
}

function scheduleReload(path: string): void {
  if (!settings.autoReload) return;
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
    // 미리보기 탭은 복원하지 않는다
    panes: state.panes.map((pane) => {
      const kept = pane.tabs.filter((tab) => !tab.preview && !tab.untitled);
      return {
        tabs: kept.map((tab) => ({ path: tab.path, scrollTop: tab.scrollTop, pdf: tab.pdfPosition ?? tab.pdf?.savedPosition })),
        active: kept.findIndex((tab) => tab.id === pane.activeTabId),
      };
    }),
  };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function parsePdfPosition(saved: PdfPosition | undefined): PdfPosition | undefined {
  if (!saved || ![saved.page, saved.ratio, saved.scale].every(Number.isFinite)) return undefined;
  return { page: Math.max(0, Math.trunc(saved.page)), ratio: saved.ratio, scale: saved.scale, fit: isPdfFit(saved.fit) ? saved.fit : null };
}

async function restoreSession(): Promise<void> {
  let session: Session;
  try {
    session = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null");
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
      tabs.push(await openFile(entry.path, { pane, activate: false, scrollTop: entry.scrollTop, pdfPosition: parsePdfPosition(entry.pdf) }));
    }
    if (tabs.length) activateTab(pane, tabs[Math.max(0, Math.min(saved.active, tabs.length - 1))] ?? tabs[0]);
  }
  const active = state.panes[Math.min(Math.max(session.activePane, 0), state.panes.length - 1)];
  if (active) setActivePane(active);
  state.restoring = false;
  // 저장하지 않는 탭(미리보기·새 문서)이나 지워진 파일만 있던 칸은 빈 채로 남기지 않는다
  for (const pane of [...state.panes]) if (!pane.tabs.length) removePane(pane, true);
  if (state.panes.length === 1 && state.layout.mode === "custom" && !state.layout.locked) {
    state.layout.mode = "single";
    layoutPanes();
  }
}

/* ---------- 메뉴·단축키 ---------- */

const MENU_ACTIONS: Record<string, () => void> = {
  open: () => void showOpenDialog(),
  "new-window": () => void openNewWindow([]),
  "new-tab": newUntitledTab,
  save: () => void saveTab(),
  "toggle-edit": () => toggleEdit(),
  settings: () => showSettings(),
  "check-update": () => void checkForUpdates(UPDATE_UI, true),
  "move-tab-new-window": moveActiveTabToNewWindow,
  "open-folder": () => void showFolderDialog(),
  "recent-files": () => void showRecentFiles(),
  "close-folder": () => sidebar.close(),
  "toggle-sidebar": () => sidebar.toggle(),
  "reveal-in-sidebar": () => sidebar.reveal(activeTab()?.path),
  "focus-tree": () => sidebar.focusTree(activeTab()?.path),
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
  outline: () => void showOutline(),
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
  { code: "KeyT", action: "new-tab" },
  { code: "KeyS", action: "save" },
  { code: "KeyE", action: "toggle-edit" },
  { code: "Comma", action: "settings" },
  { code: "KeyN", action: "new-window" },
  { code: "KeyN", shift: true, action: "move-tab-new-window" },
  { code: "KeyO", alt: true, action: "open-folder" },
  { code: "KeyP", action: "recent-files" },
  { code: "KeyB", action: "toggle-sidebar" },
  { code: "KeyE", shift: true, action: "reveal-in-sidebar" },
  { code: "F1", action: "focus-tree" },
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
  // ⌥(Alt)+방향키 - 그 방향의 칸으로. 편집기 안에서는 단어 이동·줄 옮기기로 두고, 트리는 트리 이동으로 둔다
  const arrow = /^Arrow(Left|Right|Up|Down)$/.exec(event.code);
  if (arrow && event.altKey && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
    const target = event.target as HTMLElement | null;
    if (!target?.closest?.(".cm-editor, input, textarea, select")) {
      event.preventDefault();
      focusPaneToward(arrow[1].toLowerCase() as Direction);
    }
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

const TITLEBAR_ICONS = {
  sidebar:
    '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M6 2.5v11"/></svg>',
  recentFiles:
    '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/></svg>',
  layout:
    '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M8 2.5v11M1.5 8h6.5"/></svg>',
  settings:
    '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/><circle cx="8" cy="8" r="4.6"/></svg>',
  newWindow:
    '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor"><rect x="1.5" y="4.5" width="10" height="9" rx="1.5"/><path d="M4.5 4.5v-2h10v9h-3"/></svg>',
};

// 전역 기능(사이드바·최근 연 파일·배치·새 창)은 칸마다가 아니라 창 맨 위 도구 줄에 둔다
function renderTitlebarActions(): void {
  const actions = document.getElementById("titlebar-actions") as HTMLDivElement;
  const items: [string, string, string, () => void][] = [
    ["titlebar-sidebar", TITLEBAR_ICONS.sidebar, `사이드바 (${formatKeys("Mod+B")})`, () => sidebar.toggle()],
    ["titlebar-recent-files", TITLEBAR_ICONS.recentFiles, `최근 연 파일 (${formatKeys("Mod+P")})`, () => void showRecentFiles()],
    ["titlebar-layout", TITLEBAR_ICONS.layout, `배치 (${formatKeys("Mod+Alt+L")})`, () => toggleLayoutPicker()],
    ["titlebar-new-window", TITLEBAR_ICONS.newWindow, `새 창 (${formatKeys("Mod+N")})`, () => void openNewWindow([])],
    ["titlebar-settings", TITLEBAR_ICONS.settings, `설정 (${formatKeys("Mod+,")})`, () => showSettings()],
  ];
  actions.replaceChildren(
    ...items.map(([id, icon, tip, action]) => {
      const button = document.createElement("button");
      button.id = id;
      button.innerHTML = icon;
      button.dataset.tip = tip;
      button.setAttribute("aria-label", tip.replace(/\s*\(.*\)$/, ""));
      button.addEventListener("click", action);
      return button;
    }),
  );
}

/* ---------- 설정 ---------- */

function applyDocumentSettings(): void {
  const style = document.documentElement.style;
  style.setProperty("--doc-max-width", DOC_WIDTHS[settings.docWidth].css);
  style.setProperty("--doc-font-family", DOC_FONTS[settings.docFont].css);
  style.setProperty("--code-white-space", settings.codeWrap ? "pre-wrap" : "pre");
}

function applySettingsChange(previous: Settings): void {
  applyDocumentSettings();
  if (previous.docTheme !== settings.docTheme && isDocTheme(settings.docTheme)) applyTheme(false);
  if (previous.mermaid !== settings.mermaid) {
    for (const tab of allTabs()) if (tab.source !== null) void paint(tab, tab.source, true);
  }
  if (previous.showHidden !== settings.showHidden || previous.ignoredFolders !== settings.ignoredFolders) void sidebar.refresh();
  else if (previous.hideMdExtension !== settings.hideMdExtension) sidebar.render();
}

/* 설정 창 - IntelliJ(JetBrains) 설정 창 방식: 왼쪽 검색·분류, 오른쪽 분류 이름·구분선으로 묶은 항목,
   아래 기본값으로 되돌리기·취소·적용·확인. 바꾼 값은 적용/확인 때 반영하고, 아직 적용 안 한 항목은 이름을 파랗게 표시한다 */

interface SettingsDraft extends Settings {
  themeMode: ThemeMode;
  zoom: number;
}
type DraftKey = keyof SettingsDraft;

type FieldSpec =
  | { kind: "checkbox"; key: DraftKey; label: string; help?: string }
  | { kind: "select"; key: DraftKey; label: string; help?: string; options: [string, string][] }
  | { kind: "text"; key: DraftKey; label: string; help?: string; placeholder?: string }
  | { kind: "docTheme"; key: "docTheme"; label: string; help?: string }
  | { kind: "custom"; label: string; help?: string; render: () => HTMLElement };

interface GroupSpec {
  title: string;
  fields: FieldSpec[];
}

interface PageSpec {
  id: string;
  title: string;
  groups: GroupSpec[];
}

function currentDraft(): SettingsDraft {
  return { ...settings, themeMode: state.themeMode, zoom: state.zoom };
}

function defaultDraft(): SettingsDraft {
  return { ...DEFAULT_SETTINGS, themeMode: "auto", zoom: DEFAULT_ZOOM };
}

function applyDraft(draft: SettingsDraft): void {
  const { themeMode, zoom, ...rest } = draft;
  const previous = settings;
  settings = rest;
  saveSettings(settings);
  applySettingsChange(previous);
  if (themeMode !== state.themeMode) {
    state.themeMode = themeMode;
    localStorage.setItem(STORAGE.theme, themeMode);
    applyTheme(true);
  }
  if (zoom !== state.zoom) {
    state.zoom = zoom;
    applyZoom(false);
  }
}

interface DefaultAppStatus {
  supported: boolean;
  isDefault: boolean;
  extensions: { extension: string; handler: string | null; isDefault: boolean }[];
}

function handlerLabel(handler: string | null): string {
  if (!handler) return "지정 안 됨";
  const known: Record<string, string> = {
    "com.microsoft.vscode": "VS Code",
    "com.apple.textedit": "텍스트 편집기",
    "com.apple.dt.xcode": "Xcode",
    "md.obsidian": "Obsidian",
    "org.sbarex.qlmarkdown": "QLMarkdown",
    "com.microsoft.word": "Word",
  };
  return known[handler.toLowerCase()] ?? handler;
}

// 기본 앱 지정은 바로 시스템에 적용되는 동작이라 적용/확인과 따로 움직인다
function defaultAppControl(): HTMLElement {
  const box = document.createElement("div");
  box.className = "jb-default-app";
  const status = document.createElement("div");
  status.className = "jb-help";
  status.textContent = "확인하는 중…";
  const action = document.createElement("div");
  box.append(action, status);
  const render = (current: DefaultAppStatus) => {
    action.replaceChildren();
    if (!current.supported) {
      status.textContent = "시스템 설정에서 지정";
      return;
    }
    status.textContent = current.extensions.map((item) => `.${item.extension}: ${item.isDefault ? APP_NAME : handlerLabel(item.handler)}`).join("  ·  ");
    if (current.isDefault) {
      const done = document.createElement("span");
      done.className = "jb-ok";
      done.textContent = "✓ 기본 앱";
      action.append(done);
      return;
    }
    const button = document.createElement("button");
    button.className = "jb-button";
    button.textContent = "기본 앱으로 지정";
    button.addEventListener("click", () => {
      button.disabled = true;
      void invoke<DefaultAppStatus>("make_default_app")
        .then((next) => {
          render(next);
          showToast(next.isDefault ? "기본 앱으로 지정됨" : "일부 확장자 지정 실패");
        })
        .catch((error) => {
          button.disabled = false;
          showToast(String(error));
        });
    });
    action.append(button);
  };
  void invoke<DefaultAppStatus>("default_app_status")
    .then(render)
    .catch((error) => (status.textContent = `확인 실패: ${error}`));
  return box;
}

function aboutControl(): HTMLElement {
  const text = document.createElement("span");
  text.textContent = APP_NAME;
  void Promise.all([getName(), getVersion()]).then(([name, version]) => (text.textContent = `${name} ${version}`));
  return text;
}

function actionButton(label: string, onClick: () => void, danger = false): HTMLElement {
  const button = document.createElement("button");
  button.className = `jb-button${danger ? " danger" : ""}`;
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

function openLicenses(): void {
  closeOverlay();
  void resolveResource("THIRD_PARTY_LICENSES.md")
    .then((path) => openFile(path))
    .catch((error) => showToast(`열 수 없음: ${error}`));
}

async function resetAppData(): Promise<void> {
  const confirmed = await ask("설정·세션·최근 폴더를 지웁니다. 파일은 그대로입니다.", {
    title: "앱 데이터 초기화",
    kind: "warning",
    okLabel: "초기화",
    cancelLabel: "취소",
  });
  if (!confirmed) return;
  window.removeEventListener("beforeunload", saveSession);
  for (const key of Object.keys(localStorage)) if (key.startsWith(STORAGE_PREFIX)) localStorage.removeItem(key);
  location.reload();
}

function settingsPages(): PageSpec[] {
  return [
    {
      id: "general",
      title: "일반",
      groups: [
        { title: "기본 앱", fields: [{ kind: "custom", label: ".md 파일", render: defaultAppControl }] },
        {
          title: "시작",
          fields: [
            { kind: "checkbox", key: "restoreSession", label: "시작 시 이전 세션 복원" },
            { kind: "checkbox", key: "checkUpdates", label: "시작할 때 새 버전 확인" },
          ],
        },
        {
          title: "파일",
          fields: [{ kind: "checkbox", key: "autoReload", label: "파일 변경 시 자동 새로 고침" }],
        },
      ],
    },
    {
      id: "appearance",
      title: "모양",
      groups: [
        {
          title: "테마",
          fields: [
            { kind: "select", key: "themeMode", label: "테마", options: THEME_ORDER.map((mode) => [mode, THEME_LABELS[mode]]) },
            { kind: "docTheme", key: "docTheme", label: "문서 테마" },
          ],
        },
        {
          title: "글자",
          fields: [
            {
              kind: "select",
              key: "zoom",
              label: "글자 크기",
              // 핀치로 맞춘 배율은 단계에 없을 수 있어 함께 넣는다
              options: [...new Set([...ZOOM_STEPS, state.zoom])].sort((left, right) => left - right).map((zoom) => [String(zoom), `${Math.round(zoom * 100)}%`]),
            },
            { kind: "select", key: "docFont", label: "본문 글꼴", options: Object.entries(DOC_FONTS).map(([key, font]) => [key, font.label]) },
          ],
        },
      ],
    },
    {
      id: "document",
      title: "문서",
      groups: [
        {
          title: "본문",
          fields: [{ kind: "select", key: "docWidth", label: "본문 폭", options: Object.entries(DOC_WIDTHS).map(([key, width]) => [key, width.label]) }],
        },
        {
          title: "코드·다이어그램",
          fields: [
            { kind: "checkbox", key: "codeWrap", label: "코드 블록 줄바꿈" },
            { kind: "checkbox", key: "mermaid", label: "Mermaid 렌더링" },
          ],
        },
      ],
    },
    {
      id: "folder",
      title: "폴더",
      groups: [
        {
          title: "폴더 트리",
          fields: [
            { kind: "checkbox", key: "showHidden", label: "숨김 파일 표시" },
            { kind: "text", key: "ignoredFolders", label: "제외 폴더", help: "쉼표로 구분", placeholder: "node_modules, dist" },
            { kind: "checkbox", key: "hideMdExtension", label: ".md 확장자 숨김" },
          ],
        },
      ],
    },
    {
      id: "about",
      title: "정보",
      groups: [
        { title: APP_NAME, fields: [{ kind: "custom", label: "버전", render: aboutControl }] },
        {
          title: "도움말",
          fields: [
            { kind: "custom", label: "단축키", render: () => actionButton("보기", showShortcuts) },
            { kind: "custom", label: "오픈소스 라이선스", render: () => actionButton("보기", openLicenses) },
          ],
        },
        {
          title: "데이터",
          fields: [
            {
              kind: "custom",
              label: "앱 데이터 초기화",
              render: () => actionButton("초기화…", () => void resetAppData(), true),
            },
          ],
        },
      ],
    },
  ];
}

const THEME_SAMPLE = `<h2>제목</h2>
<p>본문과 <strong>굵은 글씨</strong>, <a href="#">링크</a>, <code>code</code></p>
<blockquote><p>인용문</p></blockquote>
<ul><li>목록</li></ul>
<pre class="hljs"><code><span class="hljs-keyword">const</span> x = <span class="hljs-number">1</span>;</code></pre>`;
const THEME_CARD_SCALE = 0.55;

// 문서 테마를 실제로 그린 작은 문서로 보여 주고 눌러서 고른다. 아직 적용하지 않은 밝기·글꼴·글자 크기도 반영한다
function docThemeCards(draft: SettingsDraft, onPick: (theme: DocTheme) => void): HTMLElement {
  const scheme: ResolvedTheme = draft.themeMode === "auto" ? (darkQuery.matches ? "dark" : "light") : draft.themeMode;
  const grid = document.createElement("div");
  grid.className = "theme-cards";
  for (const [key, theme] of Object.entries(DOC_THEMES) as [DocTheme, { label: string }][]) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "theme-card";
    card.dataset.theme = key;
    card.setAttribute("aria-pressed", String(draft.docTheme === key));
    const preview = document.createElement("div");
    preview.className = "theme-preview";
    preview.inert = true;
    const { sheet, background } = previewStyle(scheme, key);
    preview.style.setProperty("--doc-bg", background);
    preview.style.setProperty("--doc-zoom", String(draft.zoom * THEME_CARD_SCALE));
    preview.style.setProperty("--doc-font-family", DOC_FONTS[draft.docFont].css);
    const root = preview.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [sheet];
    const doc = document.createElement("div");
    doc.className = "doc markdown-body";
    doc.innerHTML = THEME_SAMPLE;
    root.append(doc);
    const name = document.createElement("span");
    name.textContent = theme.label;
    card.append(preview, name);
    card.addEventListener("click", () => onPick(key));
    grid.append(card);
  }
  return grid;
}

function searchText(group: GroupSpec, field: FieldSpec): string {
  return `${group.title} ${field.label} ${field.help ?? ""}`.toLowerCase();
}

// 검색어와 맞는 글자를 <mark> 로 감싼다(글자 단위라 HTML 을 다루지 않는다)
function highlighted(text: string, query: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  if (!query) {
    fragment.append(text);
    return fragment;
  }
  const lower = text.toLowerCase();
  let position = 0;
  for (let index = lower.indexOf(query); index >= 0; index = lower.indexOf(query, position)) {
    fragment.append(text.slice(position, index));
    const mark = document.createElement("mark");
    mark.textContent = text.slice(index, index + query.length);
    fragment.append(mark);
    position = index + query.length;
  }
  fragment.append(text.slice(position));
  return fragment;
}

function showSettings(pageId = "general"): void {
  const pages = settingsPages();
  const saved = currentDraft();
  let draft = { ...saved };
  let current = pageId;
  let query = "";

  const dialog = document.createElement("div");
  dialog.className = "overlay-panel jb-settings";
  const side = document.createElement("div");
  side.className = "jb-side";
  const search = document.createElement("input");
  search.className = "jb-search";
  search.placeholder = "설정 검색";
  const tree = document.createElement("div");
  tree.className = "jb-tree";
  side.append(search, tree);
  const main = document.createElement("div");
  main.className = "jb-main";
  const crumb = document.createElement("div");
  crumb.className = "jb-crumb";
  const body = document.createElement("div");
  body.className = "jb-body";
  main.append(crumb, body);
  const footer = document.createElement("div");
  footer.className = "jb-footer";
  const resetDefaults = actionButton("기본값으로 되돌리기", () => {
    draft = { ...draft, ...defaultDraft() };
    render();
  });
  resetDefaults.classList.add("link");
  const spacer = document.createElement("div");
  spacer.style.flex = "1";
  const cancel = actionButton("취소", () => closeOverlay());
  const apply = actionButton("적용", () => {
    applyDraft(draft);
    Object.assign(saved, draft);
    render();
  });
  const ok = actionButton("확인", () => {
    applyDraft(draft);
    closeOverlay();
  });
  ok.classList.add("primary");
  footer.append(resetDefaults, spacer, cancel, apply, ok);
  dialog.append(side, main, footer);

  const isModified = (key: DraftKey) => draft[key] !== saved[key];
  const matches = (group: GroupSpec, field: FieldSpec) => !query || searchText(group, field).includes(query);
  const matchCount = (page: PageSpec) =>
    page.groups.reduce((sum, group) => sum + group.fields.filter((field) => matches(group, field)).length, 0);

  const fieldRow = (field: FieldSpec): HTMLElement => {
    const row = document.createElement("div");
    row.className = `jb-row jb-row-${field.kind}`;
    const label = document.createElement("span");
    label.className = "jb-label";
    label.append(highlighted(field.kind === "checkbox" ? field.label : `${field.label}:`, query));
    if (field.kind !== "custom" && isModified(field.key)) row.classList.add("modified");
    if (field.kind === "checkbox") {
      const wrapper = document.createElement("label");
      wrapper.className = "jb-check";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = Boolean(draft[field.key]);
      input.addEventListener("change", () => {
        (draft as Record<string, unknown>)[field.key] = input.checked;
        render();
      });
      wrapper.append(input, label);
      row.append(wrapper);
    } else if (field.kind === "select") {
      const select = document.createElement("select");
      select.className = "jb-select";
      const value = String(draft[field.key]);
      for (const [optionValue, optionLabel] of field.options) select.append(new Option(optionLabel, optionValue, false, optionValue === value));
      select.addEventListener("change", () => {
        const numeric = typeof saved[field.key] === "number";
        (draft as Record<string, unknown>)[field.key] = numeric ? Number(select.value) : select.value;
        render();
      });
      row.append(label, select);
    } else if (field.kind === "docTheme") {
      const cards = docThemeCards(draft, (theme) => {
        draft.docTheme = theme;
        render();
        body.querySelector<HTMLElement>(`.theme-card[data-theme="${theme}"]`)?.focus({ preventScroll: true });
      });
      row.append(label, cards);
    } else if (field.kind === "text") {
      const input = document.createElement("input");
      input.className = "jb-text";
      input.value = String(draft[field.key]);
      input.placeholder = field.placeholder ?? "";
      input.addEventListener("input", () => {
        (draft as Record<string, unknown>)[field.key] = input.value;
        row.classList.toggle("modified", isModified(field.key));
        updateFooter();
        renderTree();
      });
      row.append(label, input);
    } else {
      row.append(label, field.render());
    }
    if (field.help) {
      const help = document.createElement("div");
      help.className = "jb-help";
      help.append(highlighted(field.help, query));
      row.append(help);
    }
    return row;
  };

  const pageModified = (page: PageSpec) =>
    page.groups.some((group) => group.fields.some((field) => field.kind !== "custom" && isModified(field.key)));

  const renderTree = () => {
    tree.replaceChildren(
      ...pages.map((page) => {
        const count = matchCount(page);
        const item = document.createElement("button");
        item.className = "jb-tree-item";
        item.classList.toggle("active", page.id === current);
        item.classList.toggle("dim", Boolean(query) && count === 0);
        item.classList.toggle("modified", pageModified(page));
        item.textContent = page.title;
        if (query && count) {
          const badge = document.createElement("span");
          badge.className = "jb-count";
          badge.textContent = String(count);
          item.append(badge);
        }
        item.addEventListener("click", () => {
          current = page.id;
          render();
        });
        return item;
      }),
    );
  };

  const updateFooter = () => {
    const changed = (Object.keys(saved) as DraftKey[]).some(isModified);
    apply.toggleAttribute("disabled", !changed);
  };

  const render = () => {
    if (query && !matchCount(pages.find((page) => page.id === current)!)) {
      current = pages.find((page) => matchCount(page) > 0)?.id ?? current;
    }
    const page = pages.find((candidate) => candidate.id === current)!;
    crumb.textContent = page.title;
    const sections: HTMLElement[] = [];
    for (const group of page.groups) {
      const fields = group.fields.filter((field) => matches(group, field));
      if (!fields.length) continue;
      const section = document.createElement("section");
      section.className = "jb-group";
      const title = document.createElement("div");
      title.className = "jb-group-title";
      const titleText = document.createElement("span");
      titleText.append(highlighted(group.title, query));
      title.append(titleText);
      section.append(title, ...fields.map(fieldRow));
      sections.push(section);
    }
    if (!sections.length) {
      const empty = document.createElement("div");
      empty.className = "jb-empty";
      empty.textContent = "결과 없음";
      sections.push(empty);
    }
    body.replaceChildren(...sections);
    renderTree();
    updateFooter();
  };

  search.addEventListener("input", () => {
    query = search.value.trim().toLowerCase();
    render();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing && (event.target as HTMLElement).tagName !== "BUTTON") {
      event.preventDefault();
      ok.click();
    }
  });
  render();
  openOverlay(dialog);
  search.focus();
}

// 다른 창에서 바꾼 설정·테마·확대를 이 창에도 바로 반영한다
onSettingsChangedElsewhere((next) => {
  const previous = settings;
  settings = next;
  applySettingsChange(previous);
});
window.addEventListener("storage", (event) => {
  if (event.key === STORAGE.theme) {
    state.themeMode = readThemeMode();
    applyTheme(true);
  } else if (event.key === STORAGE.zoom) {
    state.zoom = readZoom();
    applyZoom(false);
  }
});

async function start(): Promise<void> {
  document.body.classList.toggle("platform-mac", IS_MAC);
  applyDocumentSettings();
  renderTitlebarActions();
  installTooltips();
  installPinchZoom();
  applyTheme(false);
  applyZoom(false);
  setActivePane(createPane());
  layoutPanes();
  if (IS_MAIN_WINDOW && settings.restoreSession) await restoreSession();
  layoutShape = null;
  forgetStaleTracks();
  trackShapeChanges = true;
  recordOpened = true;
  if (!recentFiles().length) for (const tab of allTabs()) if (!tab.untitled) noteOpened(tab.path);

  // 메뉴·열기 요청·폴더 변경은 이 창 앞으로 온 것만 받는다(다른 창으로 간 것까지 받지 않게 창 단위로 듣는다)
  await currentWindow.listen<OpenRequest>("open-request", (event) => void handleOpenRequest(event.payload));
  await currentWindow.listen<string>("folder-changed", () => sidebar.scheduleRefresh());
  await currentWindow.listen<string>("file-changed", (event) => scheduleReload(event.payload));
  await currentWindow.listen<string>("menu", (event) => runAction(event.payload));
  // ⌘Q 로 끌 때 저장 안 한 창에 보내온다 - 창 닫기와 같은 확인을 거친다
  await currentWindow.listen("confirm-close", () => void appWindow.close());
  await currentWindow.onCloseRequested(async (event) => {
    if (!(await confirmDiscard(allTabs()))) event.preventDefault();
  });
  // Finder·탐색기에서 끌어 온 파일 - 탭을 끌 때와 같은 판정으로 놓은 칸·탭 사이·새 칸에 연다
  let externalDrop: DropSession | null = null;
  await getCurrentWebview().onDragDropEvent((event) => {
    const payload = event.payload;
    if (payload.type === "leave") {
      externalDrop?.finish();
      externalDrop = null;
      return;
    }
    const scale = window.devicePixelRatio || 1;
    const x = payload.position.x / scale;
    const y = payload.position.y / scale;
    if (payload.type === "enter" || payload.type === "over") {
      externalDrop ??= createDropSession();
      externalDrop.update(x, y);
      return;
    }
    if (!externalDrop) externalDrop = createDropSession();
    externalDrop.update(x, y);
    const target = externalDrop.finish();
    externalDrop = null;
    void invoke<OpenRequest>("classify_paths", { paths: payload.paths }).then((request) => openDroppedFiles(request, target));
  });

  const pending = await invoke<OpenRequest>("frontend_ready");
  const lastFolder = IS_MAIN_WINDOW ? sidebar.lastFolder : null;
  if (!pending.folder && lastFolder) {
    const restored = await invoke<OpenRequest>("classify_paths", { paths: [lastFolder] });
    if (restored.folder) await sidebar.open(restored.folder, false);
    else sidebar.close();
  }
  await handleOpenRequest(pending);
  activeTab()?.host.focus({ preventScroll: true });
  if (IS_MAIN_WINDOW && settings.checkUpdates) window.setTimeout(() => void checkForUpdates(UPDATE_UI, false), UPDATE_CHECK_DELAY_MS);
}

const UPDATE_CHECK_DELAY_MS = 5000;

const UPDATE_UI: UpdateUi = {
  appName: APP_NAME,
  notify: showToast,
  confirm: (text) => ask(text, { title: APP_NAME, kind: "info", okLabel: "업데이트", cancelLabel: "나중에" }),
  tell: async (text) => {
    await message(text, { title: APP_NAME, kind: "info" });
  },
  readyToRestart: async () => {
    if ((await invoke<number>("other_dirty_windows").catch(() => 0)) > 0) {
      await message("다른 창에 저장하지 않은 문서가 있습니다. 저장하거나 닫은 뒤 다시 업데이트해 주세요.", { title: APP_NAME, kind: "warning" });
      return false;
    }
    return confirmDiscard(allTabs());
  },
};

void start();
