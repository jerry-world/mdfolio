import { describe, expect, it } from "vitest";
import { defaultLayout, modeForCount, packTiles, restoreLayout } from "./layout";

describe("modeForCount", () => {
  it("follows the pane count for preset layouts", () => {
    expect(modeForCount(1, "columns2")).toBe("single");
    expect(modeForCount(2, "single")).toBe("columns2");
    expect(modeForCount(3, "columns2")).toBe("columns3");
    expect(modeForCount(4, "columns3")).toBe("grid4");
    expect(modeForCount(5, "grid4")).toBe("custom");
  });

  it("keeps the vertical split when going back to two panes", () => {
    expect(modeForCount(2, "rows2")).toBe("rows2");
    expect(modeForCount(2, "grid4")).toBe("rows2");
  });

  it("never leaves the custom layout on its own", () => {
    expect(modeForCount(1, "custom")).toBe("custom");
    expect(modeForCount(3, "custom")).toBe("custom");
  });
});

describe("packTiles", () => {
  it("places 1x1 tiles in reading order", () => {
    const { placements, rows } = packTiles([undefined, undefined, undefined], 2);
    expect(placements.map((placement) => [placement.row, placement.column])).toEqual([
      [1, 1],
      [1, 2],
      [2, 1],
    ]);
    expect(rows).toBe(2);
  });

  it("fills the gap left by a large tile", () => {
    const { placements, rows } = packTiles([{ columns: 2, rows: 2 }, undefined, undefined, undefined], 3);
    expect(placements[0]).toEqual({ column: 1, row: 1, columns: 2, rows: 2 });
    expect(placements[1]).toMatchObject({ column: 3, row: 1 });
    expect(placements[2]).toMatchObject({ column: 3, row: 2 });
    expect(placements[3]).toMatchObject({ column: 1, row: 3 });
    expect(rows).toBe(3);
  });

  it("shrinks tiles wider than the grid", () => {
    expect(packTiles([{ columns: 5, rows: 1 }], 2).placements[0].columns).toBe(2);
  });
});

describe("restoreLayout", () => {
  it("falls back to defaults on broken input", () => {
    expect(restoreLayout(null)).toEqual(defaultLayout());
    expect(restoreLayout({ mode: "weird", customColumns: 99 }).mode).toBe("single");
    expect(restoreLayout({ customColumns: 99 }).customColumns).toBe(4);
  });

  it("drops track ratios that do not match the preset", () => {
    const layout = restoreLayout({ tracks: { columns2: { columns: [1], rows: [1] }, grid4: { columns: [2, 1], rows: [1, 3] } } });
    expect(layout.tracks.columns2).toBeUndefined();
    expect(layout.tracks.grid4).toEqual({ columns: [2, 1], rows: [1, 3] });
  });
});
