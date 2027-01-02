import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, PDFWorker, RenderTask, TextLayer } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { FindResult } from "./find";
import { ACTUAL_SIZE, clampScale, fitScale, MIN_SCALE, type PdfFit, renderScale, type Size, stepScale } from "./pdf-scale";
import { cleanText, findInPage, findPattern, joinPageText, type PageText, type TextSpan } from "./pdf-text";

type Engine = typeof import("pdfjs-dist");
type TextContent = Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;
type Destination = string | unknown[] | null;
type OutlineNode = { title: string; dest: Destination; url: string | null; items: OutlineNode[] };

/** 창 크기·배율이 달라져도 같은 곳을 가리키는 위치 - 쪽 번호(0부터)와 그 쪽 높이에 대한 비율 */
export interface PdfPosition {
  page: number;
  ratio: number;
  fit: PdfFit | null;
  scale: number;
}

export interface PdfOutlineItem {
  title: string;
  depth: number;
  go: () => void;
}

export interface PdfCallbacks {
  openExternal: (url: string) => void;
  notify: (text: string) => void;
  positionChanged: () => void;
  focus: () => void;
  /** 쪽 번호·배율이 바뀌었을 때 - 도구 줄 대신 따로 표시하는 화면용 */
  stateChanged?: () => void;
}

interface PageView {
  index: number;
  element: HTMLDivElement;
  size: Size;
  page: PDFPageProxy | null;
  canvas: HTMLCanvasElement | null;
  /** 지금 그림판이 그려진 배율. 현재 배율과 다르면 늘려 보이다가 다시 그린다 */
  drawnScale: number;
  task: RenderTask | null;
  failed: boolean;
  /** 맞춤일 때 쪽 크기가 달라 따로 정한 배율이 걸려 있는지 */
  ownScale: boolean;
  layers: HTMLElement[];
  textLayer: TextLayer | null;
  marks: HTMLDivElement | null;
}

interface Hit {
  page: number;
  spans: TextSpan[];
}

const PAGE_GAP = 12;
const PADDING = 12;
const REDRAW_DELAY_MS = 140;
const COARSE_POINTER = window.matchMedia("(pointer: coarse)").matches;
// iOS 는 그림판 하나가 16M 픽셀을 넘으면 그리지 못한다
const MAX_CANVAS_PIXELS = COARSE_POINTER ? 16_000_000 : 32_000_000;
const MAX_KEPT_PIXELS = COARSE_POINTER ? 32_000_000 : 60_000_000;
const SIZE_BATCH = 50;
const MAX_HITS = 5000;

let enginePromise: Promise<{ engine: Engine; worker: PDFWorker }> | null = null;

// PDF 를 처음 열 때만 엔진을 불러온다. 맥은 앱 주소가 tauri:// 라 엔진의 자동 워커 생성이 blob 으로 돌아가므로 직접 만들어 넘긴다
function loadEngine() {
  enginePromise ??= import("pdfjs-dist/legacy/build/pdf.min.mjs").then((loaded) => {
    const engine = loaded as unknown as Engine;
    const port = new Worker(workerUrl, { type: "module" });
    return { engine, worker: engine.PDFWorker.create({ port }) };
  });
  enginePromise.catch(() => (enginePromise = null));
  return enginePromise;
}

function assetUrl(directory: string): string {
  return new URL(`/pdfjs/${directory}/`, window.location.href).href;
}

function percentBox(element: HTMLElement, left: number, top: number, width: number, height: number): void {
  element.style.cssText = `left:${left * 100}%;top:${top * 100}%;width:${width * 100}%;height:${height * 100}%`;
}

export class PdfView {
  readonly bar = document.createElement("div");
  private readonly container = document.createElement("div");
  private readonly pageInput = document.createElement("input");
  private readonly pageCount = document.createElement("span");
  private readonly percent = document.createElement("button");
  private readonly fitButtons = new Map<PdfFit, HTMLButtonElement>();
  private readonly resizeObserver: ResizeObserver;
  private document: PDFDocumentProxy | null = null;
  private loadingTask: PDFDocumentLoadingTask | null = null;
  private pendingTask: PDFDocumentLoadingTask | null = null;
  private loadToken = 0;
  private password: string | undefined;
  private pages: PageView[] = [];
  private fit: PdfFit | null = "auto";
  private currentScale = ACTUAL_SIZE;
  private position = { page: 0, ratio: 0 };
  private laidOut = false;
  private spread = false;
  private area: Size = { width: 0, height: 0 };
  private drawTimer: number | undefined;
  private scrollFrame = 0;
  private drawing = false;
  private destroyed = false;
  private texts = new Map<number, Promise<{ content: TextContent; joined: PageText }>>();
  private query = "";
  private hits: Hit[] = [];
  private currentHit = -1;
  private findToken = 0;
  /** 찾은 곳이 아직 그리지 않은 쪽이라, 글자 층이 생기면 그 줄로 옮겨야 하는 상태 */
  private revealPending = false;

  constructor(
    private readonly host: HTMLElement,
    private readonly callbacks: PdfCallbacks,
    /** 위쪽 줄이 내용 위에 떠 있으면 그 높이 - 쪽의 시작이 가려지지 않게 한다 */
    private readonly topInset = 0,
    /** 자동 맞춤에서 가로로 긴 쪽은 한 쪽이 다 보이게 한다 */
    private readonly wholeWidePages = false,
  ) {
    host.classList.add("pdf-host");
    this.container.className = "pdf-pages";
    host.append(this.container);
    this.buildBar();
    host.addEventListener("scroll", this.onScroll, { passive: true });
    host.addEventListener("keydown", this.onKeyDown);
    this.container.addEventListener("pointerdown", this.onPointerDown);
    this.resizeObserver = new ResizeObserver(() => this.sync());
    this.resizeObserver.observe(host);
  }

  /** 지금 보는 쪽이 화면에 보이는 배율 */
  get scale(): number {
    const view = this.pages[this.shownPage()];
    return view ? this.scaleOf(view) : this.currentScale;
  }

  get percentText(): string {
    return `${Math.round((this.scale / ACTUAL_SIZE) * 100)}%`;
  }

  /** 지금 보는 쪽(1부터)과 전체 쪽 수. 아직 열지 못했으면 count 가 0 */
  get pageState(): { page: number; count: number } {
    return { page: this.pages.length ? this.shownPage() + 1 : 0, count: this.pages.length };
  }

  /** 지금 쪽을 그려 둔 그림판(작은 미리보기용) */
  get currentCanvas(): HTMLCanvasElement | null {
    return this.pages[this.position.page]?.canvas ?? null;
  }

  get fitMode(): PdfFit | null {
    return this.fit;
  }

  /** 맞춤 크기이거나 그보다 작게 줄였는지 */
  get shrunkToFit(): boolean {
    const view = this.pages[this.position.page];
    return !this.fit && !!view && this.currentScale <= this.fittedScale("auto", view) * 1.01;
  }

  /** 지금 쪽이 폭과 쪽 가운데 어느 쪽에 맞춰져 있는지. 손으로 확대했으면 null */
  get fitted(): "width" | "page" | null {
    const size = this.pages[this.position.page]?.size;
    if (!this.fit) return null;
    return this.fit === "page" || (this.fit === "auto" && this.wholeWidePages && size && size.width > size.height) ? "page" : "width";
  }

  get findQuery(): string {
    return this.query;
  }

  get savedPosition(): PdfPosition {
    return { ...this.position, fit: this.fit, scale: this.currentScale };
  }

  /* ---------- 열기 ---------- */

  async load(read: () => Promise<ArrayBuffer>, restore?: PdfPosition): Promise<void> {
    const token = ++this.loadToken;
    if (restore) {
      this.position = { page: restore.page, ratio: restore.ratio };
      this.fit = restore.fit;
      this.currentScale = clampScale(restore.scale, 0);
    }
    try {
      const [{ engine, worker }, data] = await Promise.all([loadEngine(), read()]);
      if (token !== this.loadToken) return;
      void this.pendingTask?.destroy();
      const task = engine.getDocument({
        data: new Uint8Array(data),
        worker,
        password: this.password,
        cMapUrl: assetUrl("cmaps"),
        standardFontDataUrl: assetUrl("fonts"),
        wasmUrl: assetUrl("wasm"),
        iccUrl: assetUrl("iccs"),
        // 표준 글꼴은 시스템 글꼴로 그린다. 앱에는 기호 글꼴 2개만 들어 있다
        useSystemFonts: true,
        enableXfa: false,
        // 기본값은 CPU 그림판이라 확대·스크롤할 때 끊긴다
        enableHWA: true,
        verbosity: engine.VerbosityLevel.ERRORS,
      });
      this.pendingTask = task;
      task.onPassword = (submit: (password: string) => void, reason: number) => {
        if (token === this.loadToken) this.askPassword(submit, reason === engine.PasswordResponses.INCORRECT_PASSWORD);
      };
      const loaded = await task.promise;
      const first = await loaded.getPage(1);
      if (token !== this.loadToken) return;
      const previous = this.loadingTask;
      this.loadingTask = task;
      this.pendingTask = null;
      this.show(loaded, first);
      void previous?.destroy();
    } catch (error) {
      if (token !== this.loadToken || this.destroyed) return;
      // 다른 프로그램이 쓰는 도중에 읽었을 수 있으므로 이미 보던 내용은 지우지 않는다
      if (this.pages.length) this.callbacks.notify("바뀐 PDF를 읽지 못해 이전 내용을 그대로 둡니다");
      else this.showMessage("파일을 열 수 없습니다", this.describe(error));
    }
  }

  private describe(error: unknown): string {
    const name = (error as { name?: string } | null)?.name;
    if (name === "InvalidPDFException") return "PDF 파일이 아니거나 손상되었습니다";
    return String((error as { message?: string } | null)?.message ?? error);
  }

  private showMessage(title: string, detail: string, extra?: HTMLElement): void {
    const box = document.createElement("div");
    box.className = "pdf-message";
    const heading = document.createElement("h3");
    heading.textContent = title;
    const text = document.createElement("p");
    text.textContent = detail;
    box.append(heading, text);
    if (extra) box.append(extra);
    this.container.replaceChildren(box);
    this.updateBar();
  }

  private askPassword(submit: (password: string) => void, wrong: boolean): void {
    this.releasePages();
    const form = document.createElement("form");
    const input = document.createElement("input");
    input.type = "password";
    input.placeholder = "비밀번호";
    input.autocomplete = "off";
    const button = document.createElement("button");
    button.textContent = "열기";
    form.append(input, button);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!input.value) return;
      this.password = input.value;
      button.disabled = true;
      submit(input.value);
    });
    this.showMessage("암호로 보호된 PDF", wrong ? "비밀번호가 맞지 않습니다" : "비밀번호를 입력하세요", form);
    input.focus();
  }

  private releasePages(): void {
    for (const view of this.pages) this.release(view);
    this.pages = [];
    this.laidOut = false;
    this.updateBar();
  }

  private show(loaded: PDFDocumentProxy, first: PDFPageProxy): void {
    this.releasePages();
    this.texts.clear();
    this.hits = [];
    this.currentHit = -1;
    this.document = loaded;
    const size = this.sizeOf(first);
    this.pages = Array.from({ length: loaded.numPages }, (_, index) => {
      const element = document.createElement("div");
      element.className = "pdf-page";
      const view: PageView = { index, element, size, page: null, canvas: null, drawnScale: 0, task: null, failed: false, ownScale: false, layers: [], textLayer: null, marks: null };
      this.applySize(view, size);
      return view;
    });
    this.container.replaceChildren(...this.pages.map((view) => view.element));
    this.pageCount.textContent = `/ ${loaded.numPages}`;
    this.pageInput.max = String(loaded.numPages);
    this.position.page = Math.min(this.position.page, loaded.numPages - 1);
    this.sync();
    void this.measureRest(loaded);
  }

  private sizeOf(page: PDFPageProxy): Size {
    const { width, height } = page.getViewport({ scale: 1 });
    return { width, height };
  }

  private applySize(view: PageView, size: Size): void {
    view.size = size;
    view.element.style.setProperty("--page-width", String(size.width));
    view.element.style.setProperty("--page-height", String(size.height));
  }

  // 첫 쪽 크기로 먼저 보여 주고, 크기가 다른 쪽은 읽는 대로 고친다
  private async measureRest(loaded: PDFDocumentProxy): Promise<void> {
    for (let start = 0; start < loaded.numPages; start += SIZE_BATCH) {
      const batch = this.pages.slice(start, start + SIZE_BATCH);
      const sizes = await Promise.all(batch.map((view) => loaded.getPage(view.index + 1).then((page) => this.sizeOf(page)).catch(() => null)));
      if (this.document !== loaded || this.destroyed) return;
      let changed = false;
      sizes.forEach((size, index) => {
        if (!size || (size.width === batch[index].size.width && size.height === batch[index].size.height)) return;
        this.applySize(batch[index], size);
        changed = true;
      });
      if (changed) this.sync();
    }
  }

  /* ---------- 배치와 배율 ---------- */

  /** 칸 크기가 바뀌거나 탭이 다시 보일 때 - 맞춤 배율을 다시 계산하고 보던 자리로 돌아간다 */
  sync(): void {
    if (!this.pages.length || !this.host.clientWidth) return;
    if (this.spread) this.position.page -= this.position.page % 2;
    const width = this.host.clientWidth - PADDING * 2;
    this.area = { width: this.spread ? (width - PAGE_GAP) / 2 : width, height: this.host.clientHeight - this.topInset - PAGE_GAP * 2 };
    if (this.fit) this.currentScale = this.scaleOf(this.pages[this.position.page]);
    this.applyScale();
    this.laidOut = true;
    this.scrollToPosition();
    this.updateBar();
    this.scheduleDraw(0);
  }

  // 맞춤일 때는 쪽마다 따로 맞춘다 - 세로 문서에 가로 쪽이 섞여 있어도 옆으로 넘치지 않는다
  private scaleOf(view: PageView): number {
    return this.fit ? this.fittedScale(this.fit, view) : this.currentScale;
  }

  private fittedScale(fit: PdfFit, view: PageView): number {
    const scale = fitScale(fit, view.size, this.area);
    // 휴대폰을 눕혀 발표 자료를 볼 때처럼, 가로로 긴 쪽은 폭에 맞추면 아래가 화면 밖으로 나간다
    const whole = fit === "auto" && this.wholeWidePages && view.size.width > view.size.height;
    return whole ? Math.min(scale, fitScale("page", view.size, this.area)) : scale;
  }

  private applyScale(): void {
    this.container.style.setProperty("--total-scale-factor", String(this.currentScale));
    for (const view of this.pages) {
      const scale = this.scaleOf(view);
      const own = scale !== this.currentScale;
      if (own) view.element.style.setProperty("--total-scale-factor", String(scale));
      else if (view.ownScale) view.element.style.removeProperty("--total-scale-factor");
      view.ownScale = own;
    }
  }

  setFit(fit: PdfFit): void {
    this.fit = fit;
    this.sync();
    this.callbacks.positionChanged();
  }

  /** 책처럼 두 쪽을 나란히 놓는다 */
  setSpread(spread: boolean): void {
    if (this.spread === spread) return;
    this.spread = spread;
    this.container.classList.toggle("spread", spread);
    if (spread) this.position.page -= this.position.page % 2;
    this.sync();
  }

  step(direction: number): void {
    const rect = this.host.getBoundingClientRect();
    this.zoomTo(stepScale(this.scale, direction), rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  /** (x, y) 에 있는 내용이 그 자리에 남게 배율을 바꾼다. 그림은 늘려 두었다가 멈추면 선명하게 다시 그린다 */
  zoomTo(scale: number, x: number, y: number): void {
    if (!this.laidOut) return;
    const view = this.pageAt(y - this.host.getBoundingClientRect().top + this.host.scrollTop);
    const before = view.element.getBoundingClientRect();
    const ratioX = (x - before.left) / before.width;
    const ratioY = (y - before.top) / before.height;
    this.container.classList.add("zooming");
    this.fit = null;
    this.currentScale = clampScale(scale, Math.min(MIN_SCALE, fitScale("page", view.size, this.area)));
    this.applyScale();
    const after = view.element.getBoundingClientRect();
    this.host.scrollLeft += after.left + after.width * ratioX - x;
    this.host.scrollTop += after.top + after.height * ratioY - y;
    this.readPosition();
    this.updateBar();
    this.scheduleDraw(REDRAW_DELAY_MS);
    this.callbacks.positionChanged();
  }

  private pageAt(offset: number): PageView {
    let low = 0;
    let high = this.pages.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.pages[middle].element.offsetTop <= offset) low = middle;
      else high = middle - 1;
    }
    return this.pages[this.spread ? low - (low % 2) : low];
  }

  private readPosition(): void {
    const top = this.host.scrollTop + this.topInset + PAGE_GAP;
    const view = this.pageAt(top);
    this.position = { page: view.index, ratio: (top - view.element.offsetTop) / view.element.offsetHeight };
  }

  private scrollToPosition(): void {
    const view = this.pages[this.position.page];
    if (!view) return;
    const { offsetTop, offsetLeft, offsetHeight } = view.element;
    const partner = this.spread ? this.pages[view.index + 1]?.element : undefined;
    const offsetWidth = partner ? partner.offsetLeft + partner.offsetWidth - offsetLeft : view.element.offsetWidth;
    const width = this.host.clientWidth;
    this.host.scrollTop = offsetTop + this.position.ratio * offsetHeight - this.topInset - PAGE_GAP;
    // 더 넓은 쪽이 섞여 있으면 좁은 쪽이 화면 밖에 놓이므로 지금 쪽에 맞춰 옆 위치를 잡는다
    this.host.scrollLeft =
      offsetWidth <= width ? offsetLeft - (width - offsetWidth) / 2 : Math.max(offsetLeft - PADDING, Math.min(offsetLeft + offsetWidth + PADDING - width, this.host.scrollLeft));
  }

  private onScroll = (): void => {
    if (!this.laidOut || !this.host.clientWidth) return;
    this.scrollFrame ||= requestAnimationFrame(() => {
      this.scrollFrame = 0;
      if (!this.laidOut || !this.host.clientWidth) return;
      this.readPosition();
      this.updateBar();
      this.scheduleDraw(0);
      this.callbacks.positionChanged();
    });
  };

  /* ---------- 쪽 그리기 ---------- */

  private scheduleDraw(delay: number): void {
    window.clearTimeout(this.drawTimer);
    // 확대하며 자리를 맞추면 스크롤 이벤트도 오는데, 그때마다 그리면 핀치가 끊긴다
    const wait = this.container.classList.contains("zooming") ? REDRAW_DELAY_MS : delay;
    this.drawTimer = window.setTimeout(() => {
      this.drawTimer = undefined;
      this.container.classList.remove("zooming");
      void this.draw();
    }, wait);
  }

  private visibleRange(): [number, number] {
    const top = this.host.scrollTop;
    const last = this.pageAt(top + this.host.clientHeight).index;
    return [this.pageAt(top).index, this.spread ? Math.min(last + 1, this.pages.length - 1) : last];
  }

  private nextToDraw(): PageView | undefined {
    const [first, last] = this.visibleRange();
    const order: number[] = [];
    for (let index = first; index <= last; index += 1) order.push(index);
    order.push(last + 1, first - 1);
    return order.map((index) => this.pages[index]).find((view) => view && !view.failed && view.drawnScale !== this.scaleOf(view));
  }

  // 보이는 쪽부터 한 번에 하나씩 그린다. 그리는 동안 스크롤하거나 확대하면 다음 차례를 다시 고른다
  private async draw(): Promise<void> {
    const [first, last] = this.pages.length && this.host.clientWidth ? this.visibleRange() : [0, -1];
    for (const view of this.pages) if (view.task && (view.index < first - 1 || view.index > last + 1)) view.task.cancel();
    if (this.drawing) return;
    this.drawing = true;
    try {
      while (!this.destroyed && this.document && this.host.clientWidth) {
        const view = this.nextToDraw();
        if (!view) break;
        await this.drawPage(view, this.document);
        // 확대하는 중이면 지나가는 배율마다 그리지 않고 멈춘 뒤의 예약에 맡긴다
        if (this.drawTimer !== undefined) break;
      }
    } finally {
      this.drawing = false;
    }
    this.evict();
  }

  private async drawPage(view: PageView, owner: PDFDocumentProxy): Promise<void> {
    const scale = this.scaleOf(view);
    try {
      const page = (view.page ??= await owner.getPage(view.index + 1));
      const viewport = page.getViewport({ scale: renderScale(view.size, scale, window.devicePixelRatio || 1, MAX_CANVAS_PIXELS) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      view.task = page.render({ canvas, viewport });
      await view.task.promise;
      if (this.document !== owner) return;
      if (view.canvas) {
        view.canvas.replaceWith(canvas);
        view.canvas.width = view.canvas.height = 0;
      } else view.element.prepend(canvas);
      view.canvas = canvas;
      view.drawnScale = scale;
      if (!view.layers.length) await this.addLayers(view, page, owner);
    } catch (error) {
      if (this.document !== owner) return;
      // 취소된 쪽은 다음 차례에 다시 그리고, 깨진 쪽은 건너뛰어 나머지를 계속 본다
      if ((error as { name?: string } | null)?.name !== "RenderingCancelledException") view.failed = true;
    } finally {
      view.task = null;
    }
  }

  private pageText(index: number): Promise<{ content: TextContent; joined: PageText }> {
    let text = this.texts.get(index);
    if (!text) {
      text = this.document!.getPage(index + 1)
        .then((page) => page.getTextContent())
        .then((content) => {
          const pieces = content.items.filter((item) => "str" in item);
          for (const piece of pieces) piece.str = cleanText(piece.str);
          return { content, joined: joinPageText(pieces) };
        });
      this.texts.set(index, text);
      text.catch(() => this.texts.delete(index));
    }
    return text;
  }

  private async addLayers(view: PageView, page: PDFPageProxy, owner: PDFDocumentProxy): Promise<void> {
    const { engine } = await loadEngine();
    const [{ content }, annotations] = await Promise.all([this.pageText(view.index), page.getAnnotations({ intent: "display" }).catch(() => [])]);
    if (this.document !== owner || this.destroyed) return;
    const text = document.createElement("div");
    text.className = "pdf-text";
    view.element.append(text);
    view.layers = [text];
    view.textLayer = new engine.TextLayer({ textContentSource: content, container: text, viewport: page.getViewport({ scale: this.scaleOf(view) }) });
    await view.textLayer.render();
    const end = document.createElement("div");
    end.className = "pdf-text-end";
    text.append(end);

    const viewport = page.getViewport({ scale: 1 });
    const links = document.createElement("div");
    links.className = "pdf-links";
    for (const annotation of annotations) {
      if (annotation.subtype !== "Link" || !(annotation.url || annotation.dest || annotation.action)) continue;
      const [left, top] = viewport.convertToViewportPoint(annotation.rect[0], annotation.rect[1]);
      const [right, bottom] = viewport.convertToViewportPoint(annotation.rect[2], annotation.rect[3]);
      const link = document.createElement("a");
      percentBox(link, Math.min(left, right) / viewport.width, Math.min(top, bottom) / viewport.height, Math.abs(right - left) / viewport.width, Math.abs(bottom - top) / viewport.height);
      if (annotation.url) link.title = annotation.url;
      link.addEventListener("click", () => {
        if (annotation.url) this.callbacks.openExternal(annotation.url);
        else if (annotation.dest) void this.goToDestination(annotation.dest);
        else this.runNamedAction(annotation.action);
      });
      links.append(link);
    }
    view.element.append(links);
    view.layers.push(links);
    this.drawMarks(view);
  }

  private runNamedAction(action: string): void {
    const targets: Record<string, number> = { NextPage: this.position.page + 1, PrevPage: this.position.page - 1, FirstPage: 0, LastPage: this.pages.length - 1 };
    if (action in targets) this.goToPage(targets[action]);
  }

  private release(view: PageView): void {
    view.task?.cancel();
    view.textLayer?.cancel();
    view.textLayer = null;
    for (const layer of view.layers) layer.remove();
    view.layers = [];
    view.marks?.remove();
    view.marks = null;
    if (view.canvas) {
      // WebKit 은 떼어 낸 그림판의 메모리를 늦게 돌려주므로 크기를 0 으로 만든다
      view.canvas.width = view.canvas.height = 0;
      view.canvas.remove();
      view.canvas = null;
    }
    view.drawnScale = 0;
    if (!view.task) view.page?.cleanup();
  }

  // 지나간 쪽은 멀리 있는 것부터 비운다. 숨은 탭은 보던 쪽만 남긴다
  private evict(): void {
    if (!this.pages.length) return;
    const hidden = !this.host.clientWidth;
    const [first, last] = hidden ? [this.position.page, this.position.page] : this.visibleRange();
    const distance = (view: PageView) => Math.max(first - view.index, view.index - last, 0);
    const drawn = this.pages.filter((view) => view.canvas).sort((left, right) => distance(left) - distance(right));
    let pixels = 0;
    for (const view of drawn) {
      pixels += view.canvas!.width * view.canvas!.height;
      if (distance(view) > 1 && (hidden || pixels > MAX_KEPT_PIXELS)) this.release(view);
    }
  }

  /** 탭이 가려질 때 */
  hide(): void {
    for (const view of this.pages) view.task?.cancel();
    window.clearTimeout(this.drawTimer);
    this.evict();
  }

  /* ---------- 이동 ---------- */

  goToPage(index: number, ratio = 0): void {
    if (!this.pages.length) return;
    const page = Math.max(0, Math.min(this.pages.length - 1, index));
    this.position = { page: this.spread ? page - (page % 2) : page, ratio };
    this.scrollToPosition();
    this.updateBar();
    this.scheduleDraw(0);
    this.callbacks.positionChanged();
  }

  async goToDestination(destination: Destination): Promise<void> {
    const owner = this.document;
    if (!owner) return;
    try {
      const explicit = typeof destination === "string" ? await owner.getDestination(destination) : destination;
      if (!Array.isArray(explicit)) throw new Error("no destination");
      const [target, kind, ...values] = explicit as [unknown, { name?: string } | undefined, ...(number | null)[]];
      const index = typeof target === "number" ? target : await owner.getPageIndex(target as Parameters<PDFDocumentProxy["getPageIndex"]>[0]);
      const page = await owner.getPage(index + 1);
      if (this.document !== owner) return;
      const top = kind?.name === "XYZ" ? values[1] : kind?.name === "FitH" || kind?.name === "FitBH" ? values[0] : kind?.name === "FitR" ? values[3] : null;
      const viewport = page.getViewport({ scale: 1 });
      const ratio = typeof top === "number" ? viewport.convertToViewportPoint(0, top)[1] / viewport.height : 0;
      this.goToPage(index, Math.max(0, Math.min(1, ratio)));
    } catch {
      this.callbacks.notify("이동할 위치를 찾을 수 없습니다");
    }
  }

  async outline(): Promise<PdfOutlineItem[]> {
    const nodes = ((await this.document?.getOutline().catch(() => null)) ?? []) as OutlineNode[];
    const items: PdfOutlineItem[] = [];
    const visit = (list: OutlineNode[], depth: number) => {
      for (const node of list) {
        items.push({ title: node.title, depth, go: () => (node.url ? this.callbacks.openExternal(node.url) : void this.goToDestination(node.dest)) });
        visit(node.items, depth + 1);
      }
    };
    visit(nodes, 0);
    return items;
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.target !== this.host) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    // 옆으로 넘치게 확대한 동안에는 방향키로 옆을 볼 수 있어야 한다
    if ((this.pages[this.position.page]?.element.offsetWidth ?? 0) > this.host.clientWidth) return;
    event.preventDefault();
    this.goToPage(this.position.page + (event.key === "ArrowRight" ? 1 : -1));
  };

  /* ---------- 글자 선택 ---------- */

  // 글자 사이 빈 곳을 지날 때 브라우저가 쪽 끝까지 선택해 버리므로, 선택이 끝나는 글자 바로 뒤에 선택되지 않는 막을 둔다
  private onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || !(event.target as Element).closest(".pdf-text")) return;
    let previous: Range | null = null;
    const layers = this.pages.flatMap((view) => view.layers.filter((layer) => layer.classList.contains("pdf-text")));
    for (const layer of layers) layer.classList.add("selecting");
    const follow = () => {
      const selection = document.getSelection();
      if (!selection?.rangeCount) return;
      const range = selection.getRangeAt(0);
      if (!this.container.contains(range.commonAncestorContainer)) return;
      const backward =
        previous !== null &&
        (range.compareBoundaryPoints(Range.END_TO_END, previous) === 0 || range.compareBoundaryPoints(Range.START_TO_END, previous) === 0);
      const node = backward ? range.startContainer : range.endContainer;
      const span = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(".pdf-text > span");
      const end = span?.parentElement?.querySelector<HTMLElement>(":scope > .pdf-text-end");
      if (span && end) span.parentElement!.insertBefore(end, backward ? span : span.nextSibling);
      previous = range.cloneRange();
    };
    const release = () => {
      document.removeEventListener("selectionchange", follow);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      for (const layer of layers) {
        layer.classList.remove("selecting");
        const end = layer.querySelector(":scope > .pdf-text-end");
        if (end) layer.append(end);
      }
    };
    document.addEventListener("selectionchange", follow);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
  };

  /* ---------- 찾기 ---------- */

  /** 그리지 않은 쪽까지 모두 찾는다. 쪽을 읽는 대로 update 로 개수를 알린다 */
  async find(query: string, update: (result: FindResult) => void, keepView = false): Promise<void> {
    const token = ++this.findToken;
    const owner = this.document;
    this.query = query;
    this.hits = [];
    this.currentHit = -1;
    this.redrawMarks();
    const pattern = findPattern(query);
    update(this.findResult());
    if (!pattern || !owner) return;
    const from = this.position.page;
    for (let index = 0; index < this.pages.length && this.hits.length < MAX_HITS; index += 1) {
      const text = await this.pageText(index).catch(() => null);
      if (token !== this.findToken || this.document !== owner) return;
      if (!text) continue;
      const found = findInPage(text.joined, pattern);
      for (const spans of found) this.hits.push({ page: index, spans });
      if (!found.length) continue;
      if (this.currentHit < 0 && index >= from) this.selectHit(this.hits.length - found.length, keepView);
      else this.drawMarks(this.pages[index]);
      update(this.findResult());
    }
    if (this.currentHit < 0 && this.hits.length) this.selectHit(0, keepView);
    update(this.findResult());
  }

  findStep(delta: number): FindResult {
    const count = this.hits.length;
    if (count) this.selectHit((((this.currentHit + delta) % count) + count) % count);
    return this.findResult();
  }

  clearFind(): void {
    this.findToken += 1;
    this.query = "";
    this.hits = [];
    this.currentHit = -1;
    this.redrawMarks();
  }

  private findResult(): FindResult {
    return { count: this.hits.length, current: this.currentHit + 1 };
  }

  private selectHit(index: number, keepView = false): void {
    const previous = this.hits[this.currentHit];
    this.currentHit = index;
    const view = this.pages[this.hits[index].page];
    if (previous && previous.page !== view.index) this.drawMarks(this.pages[previous.page]);
    this.revealPending = !keepView;
    this.drawMarks(view);
    if (keepView) return;
    if (!this.revealCurrent(view)) this.goToPage(view.index);
  }

  // 아직 그리지 않은 쪽이면 쪽으로 먼저 옮기고, 글자 층이 생긴 뒤 drawMarks 에서 정확한 줄로 맞춘다
  private revealCurrent(view: PageView): boolean {
    const mark = view.marks?.querySelector<HTMLElement>(".current");
    if (!mark) return false;
    this.revealPending = false;
    const area = this.host.getBoundingClientRect();
    const rect = mark.getBoundingClientRect();
    if (rect.top < area.top + 20 || rect.bottom > area.bottom - 20) this.host.scrollTop += rect.top - area.top - area.height / 2;
    if (rect.left < area.left || rect.right > area.right) this.host.scrollLeft += rect.left - area.left - area.width / 2;
    return true;
  }

  private redrawMarks(): void {
    for (const view of this.pages) if (view.marks || view.textLayer) this.drawMarks(view);
  }

  private drawMarks(view: PageView): void {
    const pending = this.revealPending && this.hits[this.currentHit]?.page === view.index;
    view.marks?.remove();
    view.marks = null;
    if (!view.textLayer || !view.layers.length) return;
    const own = this.hits.map((hit, index) => ({ hit, index })).filter(({ hit }) => hit.page === view.index);
    if (!own.length) return;
    const nodes = view.textLayer.textDivs;
    const area = view.element.getBoundingClientRect();
    if (!area.width) return;
    const marks = document.createElement("div");
    marks.className = "pdf-marks";
    const range = document.createRange();
    for (const { hit, index } of own) {
      for (const span of hit.spans) {
        const text = nodes[span.piece]?.firstChild;
        if (!text) continue;
        const length = text.textContent?.length ?? 0;
        range.setStart(text, Math.min(span.start, length));
        range.setEnd(text, Math.min(span.end, length));
        const rect = range.getBoundingClientRect();
        const mark = document.createElement("div");
        mark.className = `pdf-mark${index === this.currentHit ? " current" : ""}`;
        percentBox(mark, (rect.left - area.left) / area.width, (rect.top - area.top) / area.height, rect.width / area.width, rect.height / area.height);
        marks.append(mark);
      }
    }
    view.element.insertBefore(marks, view.layers[0]);
    view.marks = marks;
    if (pending) this.revealCurrent(view);
  }

  /* ---------- 도구 줄 ---------- */

  private buildBar(): void {
    this.bar.className = "pdf-bar";
    this.bar.hidden = true;
    const button = (label: string, tip: string, action: () => void, wide = false) => {
      const element = document.createElement("button");
      element.textContent = label;
      element.dataset.tip = tip;
      element.setAttribute("aria-label", tip);
      if (wide) element.classList.add("pdf-wide");
      element.addEventListener("click", () => {
        action();
        this.callbacks.focus();
      });
      return element;
    };
    const separator = () => {
      const element = document.createElement("span");
      element.className = "pdf-separator";
      return element;
    };
    this.pageInput.inputMode = "numeric";
    this.pageInput.setAttribute("aria-label", "쪽 번호");
    this.pageInput.addEventListener("focus", () => this.pageInput.select());
    this.pageInput.addEventListener("blur", () => this.updateBar());
    this.pageInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.callbacks.focus();
      if (event.key !== "Enter") return;
      const number = Number.parseInt(this.pageInput.value, 10);
      if (Number.isFinite(number)) this.goToPage(number - 1);
      this.callbacks.focus();
    });
    Object.assign(this.percent, { className: "pdf-percent" });
    this.percent.dataset.tip = "기본 크기로";
    this.percent.addEventListener("click", () => {
      this.setFit("auto");
      this.callbacks.focus();
    });
    const fits: [PdfFit, string][] = [
      ["width", "폭 맞춤"],
      ["page", "쪽 맞춤"],
    ];
    for (const [fit, label] of fits) this.fitButtons.set(fit, button(label, fit === "width" ? "쪽 폭을 칸에 맞춤" : "한 쪽이 다 보이게 맞춤", () => this.setFit(this.fit === fit ? "auto" : fit), true));
    this.bar.append(
      button("‹", "이전 쪽", () => this.goToPage(this.position.ratio > 0.02 ? this.position.page : this.position.page - 1)),
      this.pageInput,
      this.pageCount,
      button("›", "다음 쪽", () => this.goToPage(this.position.page + 1)),
      separator(),
      button("−", "축소", () => this.step(-1)),
      this.percent,
      button("+", "확대", () => this.step(1)),
      ...this.fitButtons.values(),
    );
  }

  private updateBar(): void {
    if (document.activeElement !== this.pageInput) this.pageInput.value = this.pages.length ? String(this.shownPage() + 1) : "";
    this.percent.textContent = this.percentText;
    this.bar.classList.toggle("empty", !this.pages.length);
    for (const [fit, button] of this.fitButtons) button.setAttribute("aria-pressed", String(this.fit === fit));
    this.callbacks.stateChanged?.();
  }

  // 위쪽에 앞 쪽 끝이 조금 걸쳐 있으면 화면을 더 많이 차지한 쪽을 지금 쪽으로 보여 준다
  private shownPage(): number {
    return this.laidOut && this.host.clientWidth ? this.pageAt(this.host.scrollTop + this.host.clientHeight * 0.4).index : this.position.page;
  }

  destroy(): void {
    this.destroyed = true;
    this.loadToken += 1;
    this.findToken += 1;
    window.clearTimeout(this.drawTimer);
    cancelAnimationFrame(this.scrollFrame);
    this.resizeObserver.disconnect();
    this.releasePages();
    this.document = null;
    this.bar.remove();
    void this.pendingTask?.destroy();
    void this.loadingTask?.destroy();
  }
}
