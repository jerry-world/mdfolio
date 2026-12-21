// 분할 배치 - 모니터 분할(Full/Half/Quarter)과 영상 벽 사용자 지정(칸 크기 끌기, 빈자리 채우기) 방식
export const PRESET_MODES = ["single", "columns2", "rows2", "columns3", "grid4"] as const;
export type PresetMode = (typeof PRESET_MODES)[number];
export type LayoutMode = PresetMode | "custom";

export const PRESETS: Record<PresetMode, { columns: number; rows: number; label: string }> = {
  single: { columns: 1, rows: 1, label: "1칸" },
  columns2: { columns: 2, rows: 1, label: "좌우 2칸" },
  rows2: { columns: 1, rows: 2, label: "상하 2칸" },
  columns3: { columns: 3, rows: 1, label: "좌우 3칸" },
  grid4: { columns: 2, rows: 2, label: "2×2 4칸" },
};

export const MAX_PANES = 6;
export const MAX_CUSTOM_COLUMNS = 4;
export const MAX_SPAN_ROWS = 4;

export interface CellPosition {
  /** 1부터(CSS grid 줄 번호) */
  column: number;
  row: number;
}

export interface TileSpan {
  columns: number;
  rows: number;
  /** 고정 자리 - 빈자리를 눌러 만든 칸. 없으면 순서대로 첫 빈자리 */
  pin?: CellPosition;
}

export interface Placement {
  column: number;
  row: number;
  columns: number;
  rows: number;
}

export interface Tracks {
  columns: number[];
  rows: number[];
}

export interface LayoutState {
  mode: LayoutMode;
  locked: boolean;
  /** 고정 배치마다 경계선을 끌어 정한 칸 비율(배치마다 따로 기억) */
  tracks: Partial<Record<PresetMode, Tracks>>;
  /** 사용자 지정 배치의 열 수. null 이면 자동(칸 수의 √) */
  customColumns: number | null;
  /** 사용자 지정 배치에서 칸(분할 창 순서)마다 차지하는 크기, 없으면 1×1 */
  spans: TileSpan[];
  /** 사용자 지정 배치에서 경계선을 끌어 정한 열·줄 비율. 열·줄 수가 바뀌면 같은 크기로 돌아간다 */
  customTracks?: Tracks;
}

// 저장된 비율이 지금 열(줄) 수와 맞을 때만 쓰고, 아니면 같은 크기
export function trackRatios(saved: number[] | undefined, count: number): number[] {
  return saved && saved.length === count && saved.every((value) => value > 0) ? saved : Array.from({ length: count }, () => 1);
}

export function isPreset(mode: LayoutMode): mode is PresetMode {
  return mode !== "custom";
}

export function paneCountOf(mode: PresetMode): number {
  return PRESETS[mode].columns * PRESETS[mode].rows;
}

export function defaultTracks(mode: PresetMode): Tracks {
  const { columns, rows } = PRESETS[mode];
  return { columns: Array(columns).fill(1), rows: Array(rows).fill(1) };
}

export function defaultLayout(): LayoutState {
  return { mode: "single", locked: false, tracks: {}, customColumns: null, spans: [] };
}

// 분할 창 수가 바뀌면 그 수에 맞는 배치로 넘어간다. 사용자 지정은 그대로, 2칸은 좌우/상하 중 쓰던 쪽을 지킨다
export function modeForCount(count: number, previous: LayoutMode): LayoutMode {
  if (previous === "custom") return "custom";
  if (count <= 1) return "single";
  if (count === 2) return previous === "rows2" || previous === "grid4" ? "rows2" : "columns2";
  if (count === 3) return "columns3";
  if (count === 4) return "grid4";
  return "custom";
}

export function autoColumns(count: number): number {
  return Math.min(MAX_CUSTOM_COLUMNS, Math.max(1, Math.ceil(Math.sqrt(count))));
}

export function effectiveColumns(customColumns: number | null, count: number): number {
  return customColumns ?? autoColumns(count);
}

// 끄는 항목을 대상 항목 자리로 옮기고 나머지는 밀어낸다
export function moveItemTo<T>(order: T[], moving: T, target: T): T[] {
  const from = order.indexOf(moving);
  const to = order.indexOf(target);
  if (from < 0 || to < 0 || from === to) return order;
  const next = order.filter((item) => item !== moving);
  next.splice(to, 0, moving);
  return next;
}

function validPin(pin: unknown): CellPosition | undefined {
  if (!pin || typeof pin !== "object") return undefined;
  const { column, row } = pin as Partial<CellPosition>;
  return Number.isInteger(column) && Number.isInteger(row) && column! >= 1 && row! >= 1 ? { column: column!, row: row! } : undefined;
}

function clampSpan(span: TileSpan | undefined, columns: number): TileSpan {
  const clamped: TileSpan = {
    columns: Math.min(columns, Math.max(1, Math.round(span?.columns ?? 1))),
    rows: Math.min(MAX_SPAN_ROWS, Math.max(1, Math.round(span?.rows ?? 1))),
  };
  const pin = validPin(span?.pin);
  if (pin) clamped.pin = pin;
  return clamped;
}

// 고정 자리(pin)가 있는 칸을 먼저 놓고, 나머지는 순서대로 앞에서부터 들어갈 수 있는 첫 빈자리에 놓는다(빈칸 채우기).
// 칸 폭은 열 수를 넘지 않게 줄이고, 고정 자리가 열 밖이거나 겹치면 그 칸은 순서대로 놓는다
export function packTiles(spans: (TileSpan | undefined)[], columns: number): { placements: Placement[]; rows: number } {
  const taken: boolean[][] = [];
  let rows = 0;
  const isFree = (row: number, column: number, span: TileSpan) => {
    if (column + span.columns > columns) return false;
    for (let r = row; r < row + span.rows; r += 1) {
      for (let c = column; c < column + span.columns; c += 1) if (taken[r]?.[c]) return false;
    }
    return true;
  };
  const take = (row: number, column: number, span: TileSpan): Placement => {
    for (let r = row; r < row + span.rows; r += 1) {
      taken[r] ??= [];
      for (let c = column; c < column + span.columns; c += 1) taken[r][c] = true;
    }
    rows = Math.max(rows, row + span.rows);
    return { column: column + 1, row: row + 1, columns: span.columns, rows: span.rows };
  };
  const clamped = spans.map((raw) => clampSpan(raw, columns));
  const placements: (Placement | undefined)[] = clamped.map((span) => {
    if (!span.pin) return undefined;
    const row = span.pin.row - 1;
    const column = span.pin.column - 1;
    return isFree(row, column, span) ? take(row, column, span) : undefined;
  });
  clamped.forEach((span, index) => {
    if (placements[index]) return;
    for (let row = 0; !placements[index]; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        if (isFree(row, column, span)) {
          placements[index] = take(row, column, span);
          break;
        }
      }
    }
  });
  return { placements: placements as Placement[], rows: Math.max(rows, 1) };
}

// 격자 안(쓰인 행까지)에서 어떤 칸도 차지하지 않은 자리
export function emptyCells(placements: Placement[], rows: number, columns: number): CellPosition[] {
  const empty: CellPosition[] = [];
  for (let row = 1; row <= rows; row += 1) {
    for (let column = 1; column <= columns; column += 1) {
      const covered = placements.some(
        (placement) =>
          column >= placement.column &&
          column < placement.column + placement.columns &&
          row >= placement.row &&
          row < placement.row + placement.rows,
      );
      if (!covered) empty.push({ column, row });
    }
  }
  return empty;
}

function positiveNumbers(value: unknown, length: number): number[] | null {
  if (!Array.isArray(value) || value.length !== length) return null;
  return value.every((item) => typeof item === "number" && item > 0) ? (value as number[]) : null;
}

// 저장된 세션 값을 믿지 않고 하나씩 검사해 되살린다
export function restoreLayout(raw: unknown): LayoutState {
  const layout = defaultLayout();
  if (!raw || typeof raw !== "object") return layout;
  const source = raw as Partial<LayoutState>;
  if (source.mode === "custom" || PRESET_MODES.includes(source.mode as PresetMode)) layout.mode = source.mode!;
  layout.locked = source.locked === true;
  for (const mode of PRESET_MODES) {
    const saved = source.tracks?.[mode];
    const columns = positiveNumbers(saved?.columns, PRESETS[mode].columns);
    const rows = positiveNumbers(saved?.rows, PRESETS[mode].rows);
    if (columns && rows) layout.tracks[mode] = { columns, rows };
  }
  if (typeof source.customColumns === "number") {
    layout.customColumns = Math.min(MAX_CUSTOM_COLUMNS, Math.max(1, Math.round(source.customColumns)));
  }
  const savedCustom = source.customTracks;
  if (savedCustom && Array.isArray(savedCustom.columns) && Array.isArray(savedCustom.rows)) {
    const columns = positiveNumbers(savedCustom.columns, savedCustom.columns.length);
    const rows = positiveNumbers(savedCustom.rows, savedCustom.rows.length);
    if (columns && rows) layout.customTracks = { columns, rows };
  }
  if (Array.isArray(source.spans)) layout.spans = source.spans.map((span) => clampSpan(span, MAX_CUSTOM_COLUMNS));
  return layout;
}
