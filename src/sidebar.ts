import { invoke } from "@tauri-apps/api/core";
import { basename, isPdfPath } from "./paths";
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
  previewFile: (path: string) => void;
  /** 트리 파일을 칸으로 끌기 시작 - 실제로 끌기 시작하면 onStart 를 부른다(뒤따르는 클릭을 무시하려고) */
  startFileDrag: (event: PointerEvent, path: string, onStart: () => void) => void;
  activePath: () => string | undefined;
  chooseFolder: () => void;
  reload: () => void;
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
// 방향키를 꾹 누르고 있을 때 지나가는 파일마다 탭을 바꿔 끼우지 않게, 잠깐 멈춘 뒤에 미리보기를 띄운다
const PREVIEW_DELAY_MS = 120;
const OPEN_OTHER_FOLDER = "__open-other__";
const ICON_ATTRIBUTES = 'viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';
const TREE_ICONS = {
  folder:
    '<svg class="tree-icon folder-icon" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M1.5 4a1 1 0 0 1 1-1h3.6l1.4 1.5h6a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="currentColor"/></svg>',
  folderOpen:
    '<svg class="tree-icon folder-icon" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M1.5 4a1 1 0 0 1 1-1h3.6l1.4 1.5h5a1 1 0 0 1 1 1V7H4.3a1 1 0 0 0-.95.68L1.5 12.5z" fill="currentColor" opacity="0.75"/><path d="M3.4 7.7A1 1 0 0 1 4.35 7H14.6a.6.6 0 0 1 .57.79l-1.55 4.5a1 1 0 0 1-.95.71H1.9z" fill="currentColor"/></svg>',
  markdown:
    '<svg class="tree-icon md-icon" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.5 1.5h6l3 3v9a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z" fill="currentColor"/><path d="M9.5 1.5v3h3" fill="none" stroke="#fff" stroke-opacity="0.6" stroke-width="1"/><text x="8" y="12.3" text-anchor="middle" font-size="5.2" font-weight="800" fill="#fff" font-family="-apple-system, Helvetica, sans-serif">MD</text></svg>',
  pdf:
    '<svg class="tree-icon pdf-icon" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.5 1.5h6l3 3v9a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z" fill="currentColor"/><path d="M9.5 1.5v3h3" fill="none" stroke="#fff" stroke-opacity="0.6" stroke-width="1"/><text x="7.5" y="12.3" text-anchor="middle" font-size="4.6" font-weight="800" fill="#fff" font-family="-apple-system, Helvetica, sans-serif">PDF</text></svg>',
};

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
  private previewTimer: number | undefined;
  /** 트리에서 키보드·클릭으로 고른 항목(파일·폴더 경로) */
  private selected: string | null = null;
  /** 파일을 끌었다 같은 자리에 놓으면 클릭이 이어 오므로, 끌기가 시작됐으면 그 클릭은 무시한다 */
  private suppressClick = false;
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
      this.button(SIDEBAR_ICONS.refresh, `새로 고침 (${formatKeys("Mod+R")})`, () => this.callbacks.reload()),
      this.button(SIDEBAR_ICONS.collapseAll, "모두 접기", () => this.collapseAll()),
      this.button(SIDEBAR_ICONS.openFolder, `폴더 열기 (${formatKeys("Mod+Alt+O")})`, () => this.callbacks.chooseFolder()),
    );
    header.append(this.folderSelect, actions);
    this.filterInput = document.createElement("input");
    this.filterInput.className = "sidebar-filter";
    this.filterInput.placeholder = "검색";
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
        if (first) this.callbacks.openFile(first.dataset.path!, false);
      } else if (event.key === "ArrowDown" && !event.isComposing) {
        event.preventDefault();
        const first = this.visibleRows()[0];
        if (first) {
          this.select(first, true);
          this.treeElement.focus();
        }
      }
    });
    this.treeElement = document.createElement("div");
    this.treeElement.className = "tree";
    this.treeElement.tabIndex = 0;
    this.treeElement.addEventListener("keydown", (event) => this.onTreeKey(event));
    this.emptyElement = document.createElement("div");
    this.emptyElement.className = "sidebar-empty";
    element.append(header, this.filterInput, this.treeElement, this.emptyElement);
    this.setWidth(readJson<number>(STORAGE.width, DEFAULT_WIDTH));
    this.attachResizer();
    this.applyVisibility();
    this.render();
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
      tree = await invoke<TreeNode[]>("list_document_tree", { root: folder, options: this.callbacks.treeOptions() });
    } catch (error) {
      this.callbacks.notify(`폴더를 열 수 없음: ${error}`);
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
    if (!tree.length) this.callbacks.notify("마크다운·PDF 파일 없음");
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
    if (this.folder) options.push(new Option("목록에서 제거", FORGET_CURRENT_FOLDER));
    this.folderSelect.replaceChildren(...options);
    this.folderSelect.value = this.folder ?? "";
    this.folderSelect.dataset.tip = this.folder ? this.folder : "최근 폴더";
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
      this.tree = await invoke<TreeNode[]>("list_document_tree", { root: this.folder, options: this.callbacks.treeOptions() });
      this.render();
    } catch (error) {
      this.callbacks.notify(`새로 고침 실패: ${error}`);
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
      this.callbacks.notify("폴더 밖 파일");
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

  // ⌘F1 - 트리로 포커스를 옮기고 지금 보는 파일을 고른다(트리 밖 파일·문서 없음이면 첫 항목)
  focusTree(path: string | undefined): void {
    if (!this.folder) {
      this.show();
      return;
    }
    this.show();
    if (path && path.startsWith(this.folder)) this.reveal(path);
    const rows = this.visibleRows();
    const target = rows.find((row) => row.dataset.path === path) ?? rows.find((row) => row.dataset.path === this.selected) ?? rows[0];
    if (target) this.select(target, false);
    this.treeElement.focus();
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
    row.style.paddingLeft = `${8 + depth * INDENT_PX + 16}px`;
    const label = document.createElement("span");
    label.className = "tree-label";
    label.textContent = this.callbacks.hideMarkdownExtension() ? name.replace(MARKDOWN_SUFFIX, "") : name;
    row.insertAdjacentHTML("beforeend", isPdfPath(path) ? TREE_ICONS.pdf : TREE_ICONS.markdown);
    row.append(label);
    if (hint) {
      const hintElement = document.createElement("span");
      hintElement.className = "tree-hint";
      hintElement.textContent = hint;
      row.append(hintElement);
    }
    row.addEventListener("pointerdown", (event) => {
      this.suppressClick = false;
      if (event.button !== 0 || (IS_MAC ? event.metaKey : event.ctrlKey)) return;
      this.callbacks.startFileDrag(event, path, () => (this.suppressClick = true));
    });
    row.addEventListener("click", (event) => {
      if (this.suppressClick) {
        this.suppressClick = false;
        return;
      }
      if (IS_MAC ? event.metaKey : event.ctrlKey) {
        this.callbacks.openFile(path, true);
        return;
      }
      this.select(row, false);
      this.treeElement.focus();
      this.callbacks.previewFile(path);
    });
    row.addEventListener("dblclick", () => this.callbacks.openFile(path, false));
    return row;
  }

  private folderRow(node: TreeNode, depth: number): HTMLDivElement {
    const isOpen = this.expanded.has(node.path);
    const row = document.createElement("div");
    row.className = "tree-row folder";
    row.dataset.kind = "folder";
    row.dataset.path = node.path;
    row.title = node.path;
    row.style.paddingLeft = `${8 + depth * INDENT_PX}px`;
    const caret = document.createElement("span");
    caret.className = "tree-caret";
    caret.textContent = isOpen ? "▾" : "▸";
    const label = document.createElement("span");
    label.className = "tree-label";
    label.textContent = node.name;
    row.append(caret);
    row.insertAdjacentHTML("beforeend", isOpen ? TREE_ICONS.folderOpen : TREE_ICONS.folder);
    row.append(label);
    row.addEventListener("click", () => {
      this.selected = node.path;
      this.toggleFolder(node.path);
      this.treeElement.focus();
    });
    return row;
  }

  private toggleFolder(path: string, open?: boolean): void {
    const isOpen = this.expanded.has(path);
    if (open === isOpen) return;
    if (isOpen) this.expanded.delete(path);
    else this.expanded.add(path);
    this.persistExpanded();
    this.render();
  }

  private visibleRows(): HTMLElement[] {
    return Array.from(this.treeElement.querySelectorAll<HTMLElement>(".tree-row"));
  }

  private selectedRow(): HTMLElement | undefined {
    return this.visibleRows().find((row) => row.dataset.path === this.selected);
  }

  // 고른 항목 표시. 파일이면 잠깐 뒤 미리보기 탭에 띄운다(포커스는 트리에 둔 채)
  private select(row: HTMLElement, preview: boolean): void {
    this.selected = row.dataset.path ?? null;
    this.visibleRows().forEach((candidate) => candidate.classList.toggle("selected", candidate === row));
    row.scrollIntoView({ block: "nearest" });
    window.clearTimeout(this.previewTimer);
    if (preview && row.dataset.kind === "file") {
      const path = row.dataset.path!;
      this.previewTimer = window.setTimeout(() => this.callbacks.previewFile(path), PREVIEW_DELAY_MS);
    }
  }

  // 트리에 포커스가 있을 때의 키보드 - IntelliJ 프로젝트 창과 같은 동작
  private onTreeKey(event: KeyboardEvent): void {
    const rows = this.visibleRows();
    if (!rows.length) return;
    const current = this.selectedRow();
    const index = current ? rows.indexOf(current) : -1;
    const move = (next: number) => this.select(rows[Math.max(0, Math.min(rows.length - 1, next))], true);
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    switch (event.key) {
      case "ArrowDown":
        handled();
        move(index + 1);
        return;
      case "ArrowUp":
        handled();
        if (index <= 0 && !this.filterInput.hidden) this.filterInput.focus();
        else move(index - 1);
        return;
      case "Home":
        handled();
        move(0);
        return;
      case "End":
        handled();
        move(rows.length - 1);
        return;
      case "ArrowRight":
        if (!current || current.dataset.kind !== "folder") return;
        handled();
        if (!this.expanded.has(current.dataset.path!)) this.toggleFolder(current.dataset.path!, true);
        else move(index + 1);
        return;
      case "ArrowLeft": {
        if (!current) return;
        handled();
        if (current.dataset.kind === "folder" && this.expanded.has(current.dataset.path!)) {
          this.toggleFolder(current.dataset.path!, false);
          return;
        }
        const path = current.dataset.path!;
        const parent = path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));
        const parentRow = rows.find((row) => row.dataset.path === parent);
        if (parentRow) this.select(parentRow, false);
        return;
      }
      case "Enter":
        if (!current || event.isComposing) return;
        handled();
        if (current.dataset.kind === "folder") this.toggleFolder(current.dataset.path!);
        else {
          window.clearTimeout(this.previewTimer);
          this.callbacks.openFile(current.dataset.path!, IS_MAC ? event.metaKey : event.ctrlKey);
        }
        return;
    }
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
    this.selectedRow()?.classList.add("selected");
    this.filterInput.hidden = !this.folder;
    this.treeElement.hidden = !this.folder;
    if (this.folder) this.highlight();
    this.renderEmpty();
  }

  private renderEmpty(): void {
    this.emptyElement.hidden = !!this.folder;
    if (this.folder) return;
    const recent = this.recentFolders();
    this.emptyElement.replaceChildren();
    const openButton = document.createElement("button");
    openButton.textContent = "폴더 열기";
    openButton.addEventListener("click", () => this.callbacks.chooseFolder());
    this.emptyElement.append(openButton);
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
