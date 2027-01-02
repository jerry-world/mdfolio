import { describe, expect, it } from "vitest";
import { parseState, timeAgo, withRecent } from "./store";

const entry = (uri: string) => ({ uri, name: `${uri}.md` });

describe("저장한 상태", () => {
  it("비었거나 깨진 값이면 처음 상태로 시작한다", () => {
    for (const raw of [null, "", "{", "null", "[]", '{"tabs":3,"texts":[]}']) expect(parseState(raw)).toMatchObject({ tabs: [], current: [null, null], zoom: 1, texts: {} });
  });
  it("닫힌 문서를 가리키는 칸은 비운다", () => {
    const state = parseState(JSON.stringify({ tabs: [entry("a")], current: ["b", "a"], focus: 1, split: true }));
    expect(state).toMatchObject({ current: ["a", null], focus: 0, split: false });
  });
  it("2칸 상태를 그대로 되살린다", () => {
    const state = parseState(JSON.stringify({ tabs: [entry("a"), entry("b")], current: ["a", "b"], focus: 1, split: true }));
    expect(state).toMatchObject({ current: ["a", "b"], focus: 1, split: true });
  });
});

it("다시 연 문서는 최근 목록 맨 위로 옮긴다", () => {
  const list = withRecent(withRecent(withRecent([], entry("a"), 1), entry("b"), 2), entry("a"), 3);
  expect(list.map(({ uri, at }) => [uri, at])).toEqual([["a", 3], ["b", 2]]);
});

it("연 시각을 읽기 쉽게 적는다", () => {
  const now = new Date(2027, 0, 2, 10, 0).getTime();
  const at = (...parts: [number, number, number, number, number]) => timeAgo(new Date(...parts).getTime(), now);
  expect([at(2027, 0, 2, 10, 0), at(2027, 0, 2, 9, 30), at(2027, 0, 2, 7, 0), at(2027, 0, 1, 23, 0), at(2026, 11, 30, 9, 0), at(2026, 11, 20, 9, 0)]).toEqual(["방금 전", "30분 전", "3시간 전", "어제", "3일 전", "2026년 12월 20일"]);
});
