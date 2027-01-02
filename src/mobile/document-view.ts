import { documentStyleSheet } from "../doc-styles";
import type { Finder, FindResult } from "../find";
import { isMarkdownPath, isPdfPath } from "../paths";
import { type PdfOutlineItem, PdfView } from "../pdf";
import { ACTUAL_SIZE } from "../pdf-scale";
import { renderMarkdown, renderMermaid, slugify, upgradeCallouts } from "../render";
import { screenRect } from "../screen-rect";
import { installPinch } from "./pinch";
import type { Entry, Saved, TextPosition } from "./store";

const TAP_SLOP_PX = 10;
const FILE_GONE = "옮겼거나 지웠거나, 폴더 권한이 없어졌을 수 있습니다";

export interface ViewHost {
  state: Saved;
  finder: Finder;
  topInset: number;
  dark: () => boolean;
  read: (entry: Entry) => Promise<ArrayBuffer>;
  /** 문서 안의 그림 주소를 화면에 쓸 주소로 바꾼다. 찾지 못하면 null */
  image: (entry: Entry, source: string, wiki: boolean) => Promise<string | null>;
  link: (view: DocumentView, anchor: HTMLAnchorElement) => void;
  openExternal: (url: string) => void;
  toast: (text: string) => void;
  changed: () => void;
  scrolled: (view: DocumentView, top: number) => void;
  tapped: (view: DocumentView) => void;
  pageChanged: (view: DocumentView) => void;
  setZoom: (zoom: number) => void;
}

function decode(data: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return new TextDecoder("euc-kr").decode(data);
  }
}

export class DocumentView {
  readonly element = document.createElement("div");
  readonly pdf: PdfView | null = null;
  readonly ready: Promise<void>;
  private readonly root: ShadowRoot | null = null;
  private readonly body = document.createElement("div");
  private readonly resizeObserver: ResizeObserver | null = null;
  private imageUrls: string[] = [];
  private source: string | null = null;
  private width = 0;
  private destroyed = false;

  constructor(
    readonly entry: Entry,
    private readonly host: ViewHost,
  ) {
    this.element.className = "doc-host";
    if (isPdfPath(entry.name)) {
      const saved = host.state.pdfs[entry.uri];
      this.pdf = new PdfView(
        this.element,
        {
          openExternal: host.openExternal,
          notify: host.toast,
          positionChanged: () => this.rememberPdf(),
          focus: () => undefined,
          stateChanged: () => this.pdf && host.pageChanged(this),
        },
        host.topInset,
      );
      this.ready = this.pdf.load(() => this.read(), saved);
      this.installPdfPinch(this.pdf);
    } else {
      this.root = this.element.attachShadow({ mode: "open" });
      this.root.adoptedStyleSheets = [documentStyleSheet()];
      this.body.className = "doc markdown-body";
      this.body.style.paddingTop = `calc(${host.topInset + 12}px / var(--doc-zoom, 1))`;
      this.root.append(this.body);
      this.ready = this.loadText();
      this.installTextPinch();
      // 접고 펴거나 돌려 폭이 바뀌면 글줄이 다시 나뉘므로 보던 문단으로 되돌린다
      this.resizeObserver = new ResizeObserver(() => {
        if (this.element.clientWidth && this.element.clientWidth !== this.width) this.restore();
      });
      this.resizeObserver.observe(this.element);
    }
    this.element.addEventListener("scroll", () => this.onScroll(), { passive: true });
    this.element.addEventListener("click", (event) => this.onClick(event));
  }

  private async read(): Promise<ArrayBuffer> {
    return this.host.read(this.entry).catch(() => Promise.reject(new Error(FILE_GONE)));
  }

  /* ---------- 마크다운 ---------- */

  private async loadText(): Promise<void> {
    let text: string;
    try {
      text = decode(await this.read());
    } catch (error) {
      if (!this.destroyed && this.source === null) this.showError(String((error as Error).message));
      return;
    }
    if (this.destroyed || text === this.source) return;
    this.source = text;
    await this.paint();
  }

  private showError(detail: string): void {
    const box = document.createElement("div");
    box.className = "load-error";
    const title = document.createElement("h3");
    title.textContent = "파일을 열 수 없습니다";
    const text = document.createElement("p");
    text.textContent = detail;
    box.append(title, text);
    this.body.replaceChildren(box);
  }

  private async paint(): Promise<void> {
    if (this.source === null) return;
    if (this.host.finder.isActiveOn(this.body)) this.host.finder.clear();
    this.releaseImages();
    if (!isMarkdownPath(this.entry.name)) {
      const plain = document.createElement("div");
      plain.style.whiteSpace = "pre-wrap";
      plain.textContent = this.source;
      this.body.replaceChildren(plain);
      this.restore();
      return;
    }
    const rendered = renderMarkdown(this.source);
    this.body.innerHTML = rendered.html;
    upgradeCallouts(this.body);
    this.restore();
    await Promise.all([this.loadImages(), renderMermaid(this.body, rendered.mermaidSources, this.host.dark())]);
    // 그림 높이가 정해지면 아래 내용이 밀리므로 한 번 더 맞춘다
    if (!this.destroyed) this.restore();
  }

  /** 다이어그램은 그릴 때 색이 정해져, 테마를 바꾸면 다시 그려야 한다 */
  themeChanged(): void {
    if (this.body.querySelector(".mermaid-block")) void this.paint();
  }

  private async loadImages(): Promise<void> {
    await Promise.all(
      Array.from(this.body.querySelectorAll("img"), async (image) => {
        const wiki = image.dataset.wikiembed;
        const source = wiki ?? image.getAttribute("src");
        if (!source || (wiki === undefined && /^(https?|data|blob):/i.test(source))) return;
        image.removeAttribute("src");
        const url = await this.host.image(this.entry, source, wiki !== undefined).catch(() => null);
        if (!url) {
          image.replaceWith(Object.assign(document.createElement("span"), { className: "image-missing", textContent: `그림 없음: ${image.alt || source}` }));
          return;
        }
        if (this.destroyed) return URL.revokeObjectURL(url);
        this.imageUrls.push(url);
        image.src = url;
        await image.decode().catch(() => undefined);
      }),
    );
  }

  private releaseImages(): void {
    for (const url of this.imageUrls) URL.revokeObjectURL(url);
    this.imageUrls = [];
  }

  /* ---------- 위치 ---------- */

  private rect(element: Element) {
    return screenRect(element, this.zoom);
  }

  private get zoom(): number {
    return Number.parseFloat(this.element.style.getPropertyValue("--doc-zoom")) || this.host.state.zoom;
  }

  private readTop(): TextPosition | null {
    const line = this.element.getBoundingClientRect().top + this.host.topInset;
    const blocks = this.body.children;
    for (let index = 0; index < blocks.length; index += 1) {
      const rect = this.rect(blocks[index]);
      if (rect.top + rect.height <= line) continue;
      return { block: index, ratio: rect.height ? (line - rect.top) / rect.height : 0 };
    }
    return null;
  }

  private rememberPdf(): void {
    if (!this.pdf) return;
    const { page, count } = this.pdf.pageState;
    this.host.state.pdfs[this.entry.uri] = { ...this.pdf.savedPosition, shown: page, count };
    this.host.changed();
  }

  /** 화면에 다시 놓이거나 폭이 바뀌었을 때 보던 곳으로 되돌린다 */
  restore(): void {
    if (this.pdf) return this.pdf.sync();
    if (!this.element.clientWidth) return;
    this.width = this.element.clientWidth;
    const saved = this.host.state.texts[this.entry.uri];
    const block = saved && this.body.children[saved.block];
    if (!block) return;
    const rect = this.rect(block);
    this.element.scrollTop += rect.top + rect.height * saved.ratio - this.element.getBoundingClientRect().top - this.host.topInset;
  }

  private onScroll(): void {
    if (!this.element.clientWidth) return;
    // 폭이 바뀐 직후의 스크롤은 글줄이 다시 나뉘며 생긴 것이라 위치로 적지 않는다
    if (!this.pdf && this.element.clientWidth === this.width) {
      const top = this.readTop();
      if (top) this.host.state.texts[this.entry.uri] = top;
      this.host.changed();
    }
    this.host.scrolled(this, this.element.scrollTop);
  }

  /* ---------- 누르기와 두 손가락 확대 ---------- */

  private onClick(event: MouseEvent): void {
    const path = event.composedPath();
    const anchor = path.find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement);
    if (anchor) {
      if (this.pdf) return;
      event.preventDefault();
      this.host.link(this, anchor);
      return;
    }
    if (path.some((node) => node instanceof Element && node.matches("button, input, form, summary, .callout-title"))) return;
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed) return;
    this.host.tapped(this);
  }

  private installPdfPinch(pdf: PdfView): void {
    let base = 1;
    let last = { x: 0, y: 0 };
    installPinch(this.element, {
      start: (x, y) => {
        base = pdf.scale;
        last = { x, y };
      },
      move: (factor, x, y) => {
        if (!pdf.pageState.count) return;
        // 벌리면서 옮기면 내용도 손가락을 따라간다
        this.element.scrollLeft -= x - last.x;
        this.element.scrollTop -= y - last.y;
        last = { x, y };
        pdf.zoomTo(base * factor, x, y);
      },
      end: () => {
        const page = this.element.querySelector<HTMLElement>(".pdf-page");
        // 화면보다 작게 오므리면 폭 맞춤으로 돌아간다
        if (page && page.offsetWidth < this.element.clientWidth * 0.9 && pdf.scale < ACTUAL_SIZE) pdf.setFit("auto");
      },
    });
    let tap = { at: 0, x: 0, y: 0 };
    this.element.addEventListener("dblclick", (event) => event.preventDefault());
    this.element.addEventListener("touchend", (event) => {
      const touch = event.changedTouches[0];
      const near = Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) < TAP_SLOP_PX * 2;
      if (event.timeStamp - tap.at < 280 && near && !event.touches.length && pdf.pageState.count) {
        event.preventDefault();
        tap.at = 0;
        if (pdf.fitMode) pdf.zoomTo(pdf.scale * 2, touch.clientX, touch.clientY);
        else pdf.setFit("auto");
        return;
      }
      tap = { at: event.touches.length ? 0 : event.timeStamp, x: touch.clientX, y: touch.clientY };
    });
  }

  private installTextPinch(): void {
    let base = 1;
    let target = 1;
    let anchor: { element: Element; ratio: number } | null = null;
    installPinch(this.element, {
      start: (x, y) => {
        base = target = this.host.state.zoom;
        const hit = this.root?.elementFromPoint(x, y);
        const element = hit && this.body.contains(hit) ? hit : this.body;
        const rect = this.rect(element);
        anchor = { element, ratio: rect.height ? (y - rect.top) / rect.height : 0 };
      },
      move: (factor, _x, y) => {
        target = Math.min(2, Math.max(0.67, base * factor));
        this.element.style.setProperty("--doc-zoom", String(target));
        if (!anchor) return;
        const rect = this.rect(anchor.element);
        this.element.scrollTop += rect.top + rect.height * anchor.ratio - y;
      },
      end: () => {
        this.host.setZoom(target);
        this.element.style.removeProperty("--doc-zoom");
      },
    });
  }

  /* ---------- 찾기·목차·이동 ---------- */

  find(query: string, update: (result: FindResult) => void): void {
    if (this.pdf) void this.pdf.find(query, update);
    else update(this.host.finder.search(this.body, query));
  }

  findStep(delta: number): FindResult {
    return this.pdf ? this.pdf.findStep(delta) : this.host.finder.move(delta);
  }

  clearFind(): void {
    if (this.pdf) this.pdf.clearFind();
    else if (this.host.finder.isActiveOn(this.body)) this.host.finder.clear();
  }

  async outline(): Promise<PdfOutlineItem[]> {
    await this.ready;
    if (this.pdf) return this.pdf.outline();
    return Array.from(this.body.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"), (heading) => ({
      title: (heading.textContent ?? "").trim(),
      depth: Number(heading.tagName[1]) - 1,
      go: () => this.scrollTo(heading),
    }));
  }

  private scrollTo(element: Element): void {
    this.element.scrollTop += this.rect(element).top - this.element.getBoundingClientRect().top - this.host.topInset - 8;
  }

  goToHeading(id: string): void {
    void this.ready.then(() => {
      const page = /^page=(\d+)/.exec(id);
      if (this.pdf) {
        if (page) this.pdf.goToPage(Number(page[1]) - 1);
        return;
      }
      const target = this.root?.getElementById(id) ?? this.root?.getElementById(slugify(id));
      if (target) this.scrollTo(target);
    });
  }

  /** 탭 카드에 넣을 작은 그림 */
  preview(): HTMLElement {
    const box = document.createElement("div");
    box.className = "preview";
    const drawn = this.pdf?.currentCanvas;
    if (this.pdf) {
      if (!drawn?.width) return box;
      const canvas = document.createElement("canvas");
      canvas.width = 360;
      canvas.height = Math.round((360 * drawn.height) / drawn.width);
      canvas.getContext("2d")?.drawImage(drawn, 0, 0, canvas.width, canvas.height);
      box.append(canvas);
      return box;
    }
    const root = box.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [documentStyleSheet()];
    const copy = document.createElement("div");
    copy.className = "doc markdown-body";
    copy.style.cssText = "width:390px;zoom:0.43;padding-top:16px";
    const from = this.host.state.texts[this.entry.uri]?.block ?? 0;
    for (const block of Array.from(this.body.children).slice(from, from + 12)) copy.append(block.cloneNode(true));
    root.append(copy);
    return box;
  }

  reload(): void {
    if (this.pdf) void this.pdf.load(() => this.read());
    else void this.loadText();
  }

  hide(): void {
    this.pdf?.hide();
  }

  destroy(): void {
    this.destroyed = true;
    this.clearFind();
    this.releaseImages();
    this.resizeObserver?.disconnect();
    this.pdf?.destroy();
    this.element.remove();
  }
}
