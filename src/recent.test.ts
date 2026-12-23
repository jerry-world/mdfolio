import { describe, expect, it } from "vitest";
import { MAX_RECENT_FILES, parseRecent, withRecent } from "./recent";

describe("recent files", () => {
  it("moves a reopened file to the front without duplicating it", () => {
    expect(withRecent(["/a.md", "/b.md", "/c.md"], "/c.md")).toEqual(["/c.md", "/a.md", "/b.md"]);
  });

  it("drops the oldest file past the limit", () => {
    const full = Array.from({ length: MAX_RECENT_FILES }, (_, index) => `/${index}.md`);
    const next = withRecent(full, "/new.md");
    expect(next).toHaveLength(MAX_RECENT_FILES);
    expect(next[0]).toBe("/new.md");
    expect(next).not.toContain(full[MAX_RECENT_FILES - 1]);
  });

  it("ignores broken stored values", () => {
    expect(parseRecent(null)).toEqual([]);
    expect(parseRecent("{broken")).toEqual([]);
    expect(parseRecent('["/a.md", 3, null]')).toEqual(["/a.md"]);
  });
});
