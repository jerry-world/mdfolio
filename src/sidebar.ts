import { invoke } from "@tauri-apps/api/core";
import { basename } from "./paths";
import { formatKeys, IS_MAC } from "./shortcuts";

export interface TreeNode {
  name: string;
  path: string;
  children?: TreeNode[];
}

export interface FolderFile {
  path: string;
  name: string;
  relative: string;
}

interface SidebarCallbacks {
  openFile: (path: string, inOtherPane: boolean) => void;
  activePath: () => string | undefined;
  chooseFolder: () => void;
  notify: (message: string) => void;
  treeOptions: () => { showHidden: boolean; ignored: string[] };
  hideMarkdownExtension: () => boolean;
}

const STORAGE = {
  folder: "mdfolio.folder",
  recent: "mdfolio.recentFolders",
  visible: "mdfolio.sidebarVisible",
  width: "mdfolio.sidebarWidth",
  expandedPrefix: "mdfolio.expanded:",
};
const MAX_RECENT_FOLDERS = 15;
const MIN_WIDTH = 180;
const MAX_WIDTH = 600;
const DEFAULT_WIDTH = 260;
const REFRESH_DEBOUNCE_MS = 300;
const MAX_FILTER_RESULTS = 300;
const INDENT_PX = 14;
const MARKDOWN_SUFFIX = /\.(md|markdown|mdown|mkd|mdx)$/i;
const OPEN_OTHER_FOLDER = "__open-other__";
const ICON_ATTRIBUTES = 'viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';
const SIDEBAR_ICONS = {
  refresh: `<svg ${ICON_ATTRIBUTES}><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 2.5v3h-3"/></svg>`,
  collapseAll: `<svg ${ICON_ATTRIBUTES}><rect x="3.5" y="5.5" width="10" height="8" rx="1.2"/><path d="M1.5 11.5v-8a1 1 0 0 1 1-1h8"/><path d="M6.5 10.5l2-2 2 2"/></svg>`,
  openFolder: `<svg ${ICON_ATTRIBUTES}><path d="M1.5 12.5v-8a1 1 0 0 1 1-1h3.2l1.5 1.5h5.3a1 1 0 0 1 1 1v1.5"/><path d="M1.5 12.5l1.8-5h11.2l-1.8 5z"/></svg>`,
};
const FORGET_CURRENT_FOLDER = "__forget-current__";

function scoreFrom(needle: string, haystack: string, start: number): number | null {
  let score = 0;
  let position = start - 1;
  let streak = 0;
  for (const character of needle) {
    const found = haystack.indexOf(character, position + 1);
    if (found < 0) return null;
    streak = found === position + 1 && position >= start ? streak + 1 : 0;
    const atWordStart = found === 0 || "/\\-_ .".includes(haystack[found - 1]);
    score += 1 + streak * 2 + (atWordStart ? 3 : 0);
    position = found;
  }
  return score;
}

// 순서대로 들어 있는 글자(부분열)면 점수를 매긴다. 연속·단어 시작 일치에 가산점.
// 첫 글자가 나오는 자리마다 맞춰 보고 가장 높은 점수를 쓴다(앞쪽 글자에 먼저 붙어 연속 일치를 놓치지 않게)
export function fuzzyScore(query: string, text: string): number | null {
  const needle = query.toLowerCase().replace(/\s+/g, "");
  if (!needle) return 0;
  const haystack = text.toLowerCase();
  let best: number | null = null;
  for (let start = haystack.indexOf(needle[0]); start >= 0; start = haystack.indexOf(needle[0], start + 1)) {
    const score = scoreFrom(needle, haystack, start);
    if (score === null) break;
    if (best === null || score > best) best = score;
  }
  return best === null ? null : best - haystack.length * 0.01;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export class Sidebar {
  folder: string | null = null;
  private tree: TreeNode[] = [];
  private expanded = new Set<string>();
  private filter = "";
  private refreshTimer: number | undefined;
  private visible = readJson<boolean>(STORAGE.visible, true);
  private readonly folderSelect: HTMLSelectElement;
  private readonly filterInput: HTMLInputElement;
  private readonly treeElement: HTMLDivElement;
  private readonly emptyElement: HTMLDivElement;

  constructor(
    private readonly element: HTMLElement,
    private readonly resizer: HTMLElement,
    private readonly callbacks: SidebarCallbacks,
    /** 마지막 폴더를 기억할지 - 첫 창만 기억하고 새 창은 기억하지 않는다(창끼리 덮어쓰지 않게) */
    private readonly persistFolder = true,
  ) {
    const header = document.createElement("div");
    header.className = "sidebar-header";
    this.folderSelect = document.createElement("select");
    this.folderSelect.className = "folder-select";
    this.folderSelect.addEventListener("change", () => void this.onFolderSelected());
    const actions = document.createElement("div");
    actions.className = "sidebar-actions";
    actions.append(
      this.button(SIDEBAR_ICONS.refresh, "트리 새로 고침", () => void this.refresh()),
      this.button(SIDEBAR_ICONS.collapseAll, "모든 폴더 접기", () => this.collapseAll()),
      this.button(SIDEBAR_ICONS.openFolder, `다른 폴더 열기 (${formatKeys("Mod+Alt+O")})`, () => this.callbacks.chooseFolder()),
    );
    header.append(this.folderSelect, actions);
    this.filterInput = document.createElement("input");
    this.filterInput.className = "sidebar-filter";
    this.filterInput.placeholder = "파일 이름으로 거르기";
    this.filterInput.addEventListener("input", () => {
      this.filter = this.filterInput.value.trim();
      this.render();
    });
    this.filterInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        this.filterInput.value = "";
        this.filter = "";
        this.render();
      } else if (event.key === "Enter" && !event.isComposing) {
        const first = this.treeElement.querySelector<HTMLElement>(".tree-row[data-kind='file']");
        first?.click();
      }
    });
    this.treeElement = document.createElement("div");
    this.treeElement.className = "tree";
    this.emptyElement = document.createElement("div");
    this.emptyElement.className = "sidebar-empty";
    element.append(header, this.filterInput, this.treeElement, this.emptyElement);
    this.setWidth(readJson<number>(STORAGE.width, DEFAULT_WIDTH));
    this.attachResizer();
    this.applyVisibility();
  }

  private button(icon: string, title: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.innerHTML = icon;
    button.dataset.tip = title;
    button.setAttribute("aria-label", title);
    button.addEventListener("click", onClick);
    return button;
  }

  get lastFolder(): string | null {
    return this.persistFolder ? localStorage.getItem(STORAGE.folder) : null;
  }

  recentFolders(): string[] {
    return readJson<string[]>(STORAGE.recent, []);
  }

  isVisible(): boolean {
    return this.visible;
  }

  toggle(): void {
    this.visible = !this.visible;
    localStorage.setItem(STORAGE.visible, JSON.stringify(this.visible));
    this.applyVisibility();
    if (this.visible && this.folder) this.filterInput.focus();
  }

  show(): void {
    if (this.visible) return;
    this.toggle();
  }

  private applyVisibility(): void {
    this.element.hidden = !this.visible;
    this.resizer.hidden = !this.visible;
    this.renderEmpty();
  }

  private setWidth(width: number): void {
    const clamped = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width));
    this.element.style.width = `${clamped}px`;
  }

  private attachResizer(): void {
    this.resizer.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      this.resizer.setPointerCapture(event.pointerId);
      this.resizer.classList.add("dragging");
      const startX = event.clientX;
      const startWidth = this.element.offsetWidth;
      const onMove = (moveEvent: PointerEvent) => this.setWidth(startWidth + moveEvent.clientX - startX);
      const onUp = () => {
        this.resizer.classList.remove("dragging");
        this.resizer.removeEventListener("pointermove", onMove);
        this.resizer.removeEventListener("pointerup", onUp);
        localStorage.setItem(STORAGE.width, JSON.stringify(this.element.offsetWidth));
      };
      this.resizer.addEventListener("pointermove", onMove);
      this.resizer.addEventListener("pointerup", onUp);
    });
  }

  async open(folder: string, showSidebar = true): Promise<boolean> {
    let tree: TreeNode[];
    try {
      tree = await invoke<TreeNode[]>("list_markdown_tree", { root: folder, options: this.callbacks.treeOptions() });
    } catch (error) {
      this.callbacks.notify(`폴더를 열 수 없습니다: ${error}`);
      this.forgetFolder(folder);
      return false;
    }
    this.folder = folder;
    this.tree = tree;
    this.expanded = new Set(readJson<string[]>(STORAGE.expandedPrefix + folder, []));
    this.filter = "";
    this.filterInput.value = "";
    if (this.persistFolder) localStorage.setItem(STORAGE.folder, folder);
    const recent = [folder, ...this.recentFolders().filter((candidate) => candidate !== folder)].slice(0, MAX_RECENT_FOLDERS);
    localStorage.setItem(STORAGE.recent, JSON.stringify(recent));
    void invoke("watch_folder", { root: folder }).catch(() => undefined);
    if (showSidebar) this.show();
    this.render();
    if (!tree.length) this.callbacks.notify("이 폴더에는 마크다운 파일이 없습니다");
    return true;
  }

  private forgetFolder(folder: string): void {
    localStorage.setItem(STORAGE.recent, JSON.stringify(this.recentFolders().filter((candidate) => candidate !== folder)));
    this.renderFolderSelect();
    this.renderEmpty();
  }

  private async onFolderSelected(): Promise<void> {
    const value = this.folderSelect.value;
    if (value === OPEN_OTHER_FOLDER) {
      this.renderFolderSelect();
      this.callbacks.chooseFolder();
      return;
    }
    if (value === FORGET_CURRENT_FOLDER) {
      if (this.folder) {
        const folder = this.folder;
        this.close();
        this.forgetFolder(folder);
      }
      return;
    }
    if (value && value !== this.folder && !(await this.open(value))) this.renderFolderSelect();
  }

  // 같은 이름 폴더가 여러 개면 상위 폴더 이름을 붙여 구분한다
  private folderLabel(folder: string, all: string[]): string {
    const name = basename(folder);
    const sameName = all.filter((candidate) => basename(candidate) === name).length > 1;
    const parent = basename(folder.slice(0, Math.max(0, folder.length - name.length - 1)));
    return sameName && parent ? `${name} (${parent})` : name;
  }

  private renderFolderSelect(): void {
    const recent = this.recentFolders();
    const folders = this.folder && !recent.includes(this.folder) ? [this.folder, ...recent] : recent;
    const options: HTMLOptionElement[] = [];
    if (!this.folder) options.push(new Option("폴더 선택", "", true, true));
    for (const folder of folders) {
      const option = new Option(this.folderLabel(folder, folders), folder, false, folder === this.folder);
      option.title = folder;
      options.push(option);
    }
    const separator = new Option("──────────", "__separator__");
    separator.disabled = true;
    options.push(separator, new Option("다른 폴더 열기…", OPEN_OTHER_FOLDER));
    if (this.folder) options.push(new Option("이 폴더를 목록에서 지우기", FORGET_CURRENT_FOLDER));
    this.folderSelect.replaceChildren(...options);
    this.folderSelect.value = this.folder ?? "";
    this.folderSelect.dataset.tip = this.folder ? `${this.folder}\n(눌러서 최근 폴더로 바꾸기)` : "최근 폴더 고르기";
  }

  close(): void {
    this.folder = null;
    this.tree = [];
    if (this.persistFolder) localStorage.removeItem(STORAGE.folder);
    void invoke("unwatch_folder").catch(() => undefined);
    this.render();
  }

  scheduleRefresh(): void {
    window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => void this.refresh(), REFRESH_DEBOUNCE_MS);
  }

  async refresh(): Promise<void> {
    if (!this.folder) return;
    try {
      this.tree = await invoke<TreeNode[]>("list_markdown_tree", { root: this.folder, options: this.callbacks.treeOptions() });
      this.render();
    } catch (error) {
      this.callbacks.notify(`폴더를 다시 읽지 못했습니다: ${error}`);
    }
  }

  files(): FolderFile[] {
    const result: FolderFile[] = [];
    const prefixLength = this.folder ? this.folder.length + 1 : 0;
    const walk = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        if (node.children) walk(node.children);
        else result.push({ path: node.path, name: node.name, relative: node.path.slice(prefixLength) });
      }
    };
    walk(this.tree);
    return result;
  }

  private persistExpanded(): void {
    if (this.folder) localStorage.setItem(STORAGE.expandedPrefix + this.folder, JSON.stringify([...this.expanded]));
  }

  private collapseAll(): void {
    this.expanded.clear();
    this.persistExpanded();
    this.render();
  }

  reveal(path: string | undefined): void {
    if (!path || !this.folder || !path.startsWith(this.folder)) {
      this.callbacks.notify("현재 파일은 열린 폴더 밖에 있습니다");
      return;
    }
    this.show();
    this.filter = "";
    this.filterInput.value = "";
    let directory = path;
    while (true) {
      const index = Math.max(directory.lastIndexOf("/"), directory.lastIndexOf("\\"));
      if (index <= this.folder.length) break;
      directory = directory.slice(0, index);
      this.expanded.add(directory);
    }
    this.persistExpanded();
    this.render();
    this.treeElement.querySelector(".tree-row.active")?.scrollIntoView({ block: "center" });
  }

  highlight(): void {
    const active = this.callbacks.activePath();
    this.treeElement.querySelectorAll<HTMLElement>(".tree-row[data-kind='file']").forEach((row) => {
      row.classList.toggle("active", row.dataset.path === active);
    });
  }

  private fileRow(path: string, name: string, depth: number, hint?: string): HTMLDivElement {
    const row = document.createElement("div");
    row.className = "tree-row";
    row.dataset.kind = "file";
    row.dataset.path = path;
    row.title = path;
    row.style.paddingLeft = `${8 + depth * INDENT_PX + 14}px`;
    const label = document.createElement("span");
    label.className = "tree-label";
    label.textContent = this.callbacks.hideMarkdownExtension() ? name.replace(MARKDOWN_SUFFIX, "") : name;
    row.append(label);
    if (hint) {
      const hintElement = document.createElement("span");
      hintElement.className = "tree-hint";
      hintElement.textContent = hint;
      row.append(hintElement);
    }
    row.addEventListener("click", (event) => {
      const otherPane = IS_MAC ? event.metaKey : event.ctrlKey;
      this.callbacks.openFile(path, otherPane);
    });
    return row;
  }

  private folderRow(node: TreeNode, depth: number): HTMLDivElement {
    const isOpen = this.expanded.has(node.path);
    const row = document.createElement("div");
    row.className = "tree-row folder";
    row.dataset.kind = "folder";
    row.title = node.path;
    row.style.paddingLeft = `${8 + depth * INDENT_PX}px`;
    const caret = document.createElement("span");
    caret.className = "tree-caret";
    caret.textContent = isOpen ? "▾" : "▸";
    const label = document.createElement("span");
    label.className = "tree-label";
    label.textContent = node.name;
    row.append(caret, label);
    row.addEventListener("click", () => {
      if (isOpen) this.expanded.delete(node.path);
      else this.expanded.add(node.path);
      this.persistExpanded();
      this.render();
    });
    return row;
  }

  private renderNodes(nodes: TreeNode[], depth: number, rows: HTMLElement[]): void {
    for (const node of nodes) {
      if (node.children) {
        rows.push(this.folderRow(node, depth));
        if (this.expanded.has(node.path)) this.renderNodes(node.children, depth + 1, rows);
      } else {
        rows.push(this.fileRow(node.path, node.name, depth));
      }
    }
  }

  render(): void {
    this.renderFolderSelect();
    const rows: HTMLElement[] = [];
    if (this.folder && this.filter) {
      const matches = this.files()
        .map((file) => ({ file, score: fuzzyScore(this.filter, file.relative) }))
        .filter((match): match is { file: FolderFile; score: number } => match.score !== null)
        .sort((left, right) => right.score - left.score)
        .slice(0, MAX_FILTER_RESULTS);
      for (const { file } of matches) {
        const directory = file.relative.slice(0, Math.max(0, file.relative.length - file.name.length - 1));
        rows.push(this.fileRow(file.path, file.name, 0, directory));
      }
    } else if (this.folder) {
      this.renderNodes(this.tree, 0, rows);
    }
    this.treeElement.replaceChildren(...rows);
    this.filterInput.hidden = !this.folder;
    this.highlight();
    this.renderEmpty();
  }

  private renderEmpty(): void {
    this.emptyElement.hidden = !!this.folder;
    if (this.folder) return;
    const recent = this.recentFolders();
    this.emptyElement.replaceChildren();
    const message = document.createElement("p");
    message.textContent = "폴더를 열면 그 안의 마크다운 파일을 트리로 봅니다.";
    const openButton = document.createElement("button");
    openButton.textContent = `폴더 열기 (${formatKeys("Mod+Alt+O")})`;
    openButton.addEventListener("click", () => this.callbacks.chooseFolder());
    this.emptyElement.append(message, openButton);
    if (recent.length) {
      const heading = document.createElement("h4");
      heading.textContent = "최근 폴더";
      this.emptyElement.append(heading);
      for (const folder of recent) {
        const item = document.createElement("div");
        item.className = "tree-row";
        item.title = folder;
        item.textContent = basename(folder);
        item.addEventListener("click", () => void this.open(folder));
        this.emptyElement.append(item);
      }
    }
  }
}
