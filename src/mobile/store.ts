import type { PdfPosition } from "../pdf";
import { parseZoom } from "../zoom";

export type ThemeMode = "auto" | "light" | "dark";

export interface Entry {
  uri: string;
  name: string;
  /** 폴더에서 열었으면 그 폴더 주소와 그 안의 위치 - 상대 경로 그림·링크를 찾는 데 쓴다 */
  root?: string;
  path?: string;
}

/** 글자 크기·화면 폭이 달라져도 같은 줄을 가리키게, 맨 위에 걸친 문단 번호와 그 안의 비율로 적는다 */
export interface TextPosition {
  block: number;
  ratio: number;
}

export interface Saved {
  tabs: Entry[];
  current: [string | null, string | null];
  focus: 0 | 1;
  split: boolean;
  spread: boolean;
  folders: { uri: string; name: string }[];
  recents: (Entry & { at: number })[];
  texts: Record<string, TextPosition>;
  /** shown 은 화면에 표시한 쪽 번호(1부터) - 맨 위에 걸친 쪽과 다를 수 있다 */
  pdfs: Record<string, PdfPosition & { shown: number; count: number }>;
  theme: ThemeMode;
  zoom: number;
}

const KEY = "pagefolio.state";
const MAX_RECENTS = 30;

const empty = (): Saved => ({ tabs: [], current: [null, null], focus: 0, split: false, spread: false, folders: [], recents: [], texts: {}, pdfs: {}, theme: "auto", zoom: 1 });

const isEntry = (value: unknown): value is Entry => typeof (value as Entry | null)?.uri === "string" && typeof (value as Entry).name === "string";
const record = <T>(value: unknown): Record<string, T> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, T>) : {});

export function parseState(raw: string | null): Saved {
  const state = empty();
  let saved: Partial<Saved> = {};
  try {
    saved = JSON.parse(raw ?? "{}") ?? {};
  } catch {
    return state;
  }
  const entries = <T extends Entry>(list: unknown) => (Array.isArray(list) ? (list.filter(isEntry) as T[]) : []);
  state.tabs = entries(saved.tabs);
  state.folders = entries(saved.folders);
  state.recents = entries(saved.recents);
  const known = new Set(state.tabs.map((tab) => tab.uri));
  const [first, second] = (Array.isArray(saved.current) ? saved.current : []).map((uri) => (typeof uri === "string" && known.has(uri) ? uri : null));
  state.current = [first ?? null, second === first ? null : (second ?? null)];
  state.split = saved.split === true && state.current[0] !== null && state.current[1] !== null;
  state.focus = state.split && saved.focus === 1 ? 1 : 0;
  if (!state.split) state.current = [state.current[saved.focus === 1 ? 1 : 0] ?? state.current[0], null];
  state.spread = saved.spread === true;
  state.texts = record(saved.texts);
  state.pdfs = record(saved.pdfs);
  if (saved.theme === "light" || saved.theme === "dark") state.theme = saved.theme;
  state.zoom = parseZoom(typeof saved.zoom === "number" ? String(saved.zoom) : null, null);
  return state;
}

export function loadState(): Saved {
  return parseState(localStorage.getItem(KEY));
}

export function saveState(state: Saved): void {
  const kept = new Set([...state.tabs, ...state.recents].map((entry) => entry.uri));
  const keep = <T>(positions: Record<string, T>) => Object.fromEntries(Object.entries(positions).filter(([uri]) => kept.has(uri)));
  state.texts = keep(state.texts);
  state.pdfs = keep(state.pdfs);
  localStorage.setItem(KEY, JSON.stringify(state));
}

export function withRecent(recents: Saved["recents"], entry: Entry, at: number): Saved["recents"] {
  return [{ ...entry, at }, ...recents.filter((recent) => recent.uri !== entry.uri)].slice(0, MAX_RECENTS);
}

export function timeAgo(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "방금 전";
  if (minutes < 60) return `${minutes}분 전`;
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days < 1) return `${Math.floor(minutes / 60)}시간 전`;
  if (days === 1) return "어제";
  if (days < 7) return `${days}일 전`;
  const date = new Date(at);
  const day = `${date.getMonth() + 1}월 ${date.getDate()}일`;
  return date.getFullYear() === new Date(now).getFullYear() ? day : `${date.getFullYear()}년 ${day}`;
}
