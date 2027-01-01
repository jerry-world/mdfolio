import { describe, expect, it } from "vitest";
import { cleanText, findInPage, findPattern, joinPageText } from "./pdf-text";

const find = (pieces: [string, boolean?][], query: string) =>
  findInPage(joinPageText(pieces.map(([str, hasEOL = false]) => ({ str, hasEOL }))), findPattern(query)!);

describe("PDF 글자 찾기", () => {
  it("대소문자를 가리지 않고 한 조각 안의 위치를 돌려준다", () => {
    expect(find([["Hello PDF pdf"]], "pdf")).toEqual([[{ piece: 0, start: 6, end: 9 }], [{ piece: 0, start: 10, end: 13 }]]);
  });

  it("여러 조각과 줄바꿈에 걸친 낱말을 찾는다", () => {
    expect(find([["안전"], ["관", true], ["리 규정"]], "안전관리")).toEqual([
      [
        { piece: 0, start: 0, end: 2 },
        { piece: 1, start: 0, end: 1 },
        { piece: 2, start: 0, end: 1 },
      ],
    ]);
  });

  it("자모로 풀린 한글을 찾고 원래 위치로 돌려준다", () => {
    const decomposed = "가 한글".normalize("NFD");
    const [[span]] = find([[decomposed]], "한글");
    expect(decomposed.slice(span.start, span.end).normalize("NFC")).toBe("한글");
  });

  it("검색어의 공백은 줄바꿈이나 빠진 공백과도 맞는다", () => {
    expect(find([["작업 계획", true], ["서"]], "작업계획")).toEqual([]);
    expect(find([["작업계획"]], "작업 계획")).toHaveLength(1);
    expect(find([["작업", true], ["계획"]], "작업 계획")).toHaveLength(1);
  });

  it("공백 대신 들어 있는 제어 문자를 공백으로 바꾼다", () => {
    expect(cleanText("5장\u0001안전\u0000관리")).toBe("5장 안전 관리");
  });

  it("정규식 기호를 글자 그대로 찾는다", () => {
    expect(find([["a.b (c-d) [e]/f"]], "(c-d) [e]/f")).toHaveLength(1);
    expect(find([["axb"]], "a.b")).toEqual([]);
    expect(findPattern("   ")).toBeNull();
  });

  it("이모지처럼 두 칸을 쓰는 글자 뒤에서도 위치가 맞는다", () => {
    expect(find([["😀표"]], "표")).toEqual([[{ piece: 0, start: 2, end: 3 }]]);
  });
});
