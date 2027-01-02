import { describe, expect, it } from "vitest";
import { countDocuments, filesIn, findByPath, findWikilink, folderAt, relativeTo, searchByName, visibleItems, type FolderNode } from "./tree";

const file = (name: string): FolderNode => ({ name, uri: `content://${name}` });
const tree: FolderNode[] = [
  file("목차.md"),
  file("10장.md"),
  file("2장.md"),
  { name: "그림", children: [file("지도.png")] },
  { name: "여행", children: [file("계획.md"), file("표.pdf"), { name: "자료", children: [file("목차.md"), file("사진.jpg")] }] },
];
const files = filesIn(tree);

describe("폴더 목록", () => {
  it("폴더를 먼저, 숫자는 크기 순서로 놓고 그림만 있는 폴더는 뺀다", () => {
    expect(visibleItems(tree).map((node) => node.name)).toEqual(["여행", "2장.md", "10장.md", "목차.md"]);
    expect(countDocuments(tree)).toBe(6);
  });
  it("하위 폴더를 찾고 없어진 폴더는 null", () => {
    expect(folderAt(tree, ["여행", "자료"])?.length).toBe(2);
    expect(folderAt(tree, ["여행", "없음"])).toBeNull();
  });
  it("이름으로 하위 폴더까지 찾는다", () => {
    expect(searchByName(tree, "목차").map((found) => found.path)).toEqual(["목차.md", "여행/자료/목차.md"]);
    expect(searchByName(tree, "지도")).toEqual([]);
  });
});

describe("문서 안의 링크", () => {
  it("상대 경로를 연 폴더 기준으로 바꾼다", () => {
    expect(relativeTo("여행/계획.md", "자료/사진.jpg")).toBe("여행/자료/사진.jpg");
    expect(relativeTo("여행/계획.md", "../그림/지도.png")).toBe("그림/지도.png");
    expect(relativeTo("목차.md", "./여행/계획.md")).toBe("여행/계획.md");
    expect(relativeTo("여행/자료/목차.md", "../../../밖.md")).toBe("밖.md");
  });
  it("풀어 쓴 자모로 된 이름도 찾는다", () => {
    expect(findByPath([{ node: file("x"), path: "여행/계획.md".normalize("NFD") }], "여행/계획.md")).toBeDefined();
  });
  it("위키 링크는 가까운 폴더의 문서를 고른다", () => {
    expect(findWikilink(files, "여행/자료/목차.md", "목차")?.path).toBe("여행/자료/목차.md");
    expect(findWikilink(files, "2장.md", "목차")?.path).toBe("목차.md");
    expect(findWikilink(files, "2장.md", "표.pdf")?.path).toBe("여행/표.pdf");
    expect(findWikilink(files, "2장.md", "여행/계획")?.path).toBe("여행/계획.md");
    expect(findWikilink(files, "2장.md", "획")).toBeUndefined();
  });
});
