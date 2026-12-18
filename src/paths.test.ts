import { describe, expect, it } from "vitest";
import { basename, dirname, isExternalUrl, isMarkdownPath, resolvePath } from "./paths";

describe("resolvePath", () => {
  it("resolves posix relative paths", () => {
    expect(resolvePath("/Users/me/docs", "sub/a.md")).toBe("/Users/me/docs/sub/a.md");
    expect(resolvePath("/Users/me/docs/sub", "../a.md")).toBe("/Users/me/docs/a.md");
    expect(resolvePath("/Users/me/docs", "./images/x.png")).toBe("/Users/me/docs/images/x.png");
    expect(resolvePath("/Users/me", "/etc/hosts")).toBe("/etc/hosts");
  });

  it("does not climb above the root", () => {
    expect(resolvePath("/a", "../../../b.md")).toBe("/b.md");
  });

  it("resolves windows paths with backslashes", () => {
    expect(resolvePath("C:\\Users\\me\\docs", "sub/a.md")).toBe("C:\\Users\\me\\docs\\sub\\a.md");
    expect(resolvePath("C:\\Users\\me\\docs\\sub", "..\\a.md")).toBe("C:\\Users\\me\\docs\\a.md");
    expect(resolvePath("C:\\x", "D:\\other\\b.md")).toBe("D:\\other\\b.md");
  });
});

describe("path helpers", () => {
  it("splits directory and file name on both separators", () => {
    expect(dirname("/a/b/c.md")).toBe("/a/b");
    expect(basename("/a/b/c.md")).toBe("c.md");
    expect(dirname("C:\\a\\b.md")).toBe("C:\\a");
    expect(basename("C:\\a\\b.md")).toBe("b.md");
  });

  it("detects markdown files and external urls", () => {
    expect(isMarkdownPath("/x/README.MD")).toBe(true);
    expect(isMarkdownPath("/x/a.png")).toBe(false);
    expect(isExternalUrl("https://example.com")).toBe(true);
    expect(isExternalUrl("mailto:a@b.c")).toBe(true);
    expect(isExternalUrl("C:\\a.md")).toBe(false);
    expect(isExternalUrl("file:///a.md")).toBe(false);
    expect(isExternalUrl("sub/a.md")).toBe(false);
  });
});
