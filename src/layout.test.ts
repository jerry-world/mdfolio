import { describe, expect, it } from "vitest";
import { autoColumns, closeGap, defaultLayout, effectiveColumns, emptyCells, insertRowBelow, modeForCount, moveItemTo, packTiles, restoreLayout, trackRatios } from "./layout";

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

describe("pinned tiles and empty cells", () => {
  it("leaves the bottom-right cell empty for three panes in two columns", () => {
    const { placements, rows } = packTiles([undefined, undefined, undefined], 2);
    expect(emptyCells(placements, rows, 2)).toEqual([{ column: 2, row: 2 }]);
  });

  it("puts a pinned pane exactly on the chosen cell even when earlier cells are free", () => {
    const { placements, rows } = packTiles([undefined, { columns: 1, rows: 1, pin: { column: 2, row: 2 } }], 2);
    expect(placements[1]).toEqual({ column: 2, row: 2, columns: 1, rows: 1 });
    expect(placements[0]).toMatchObject({ column: 1, row: 1 });
    expect(emptyCells(placements, rows, 2)).toEqual([
      { column: 2, row: 1 },
      { column: 1, row: 2 },
    ]);
  });

  it("falls back to reading order when the pin is outside the grid", () => {
    const { placements } = packTiles([{ columns: 1, rows: 1, pin: { column: 5, row: 1 } }], 2);
    expect(placements[0]).toMatchObject({ column: 1, row: 1 });
  });

  it("keeps valid pins when restoring", () => {
    const layout = restoreLayout({ mode: "custom", spans: [{ columns: 1, rows: 1, pin: { column: 2, row: 2 } }, { pin: { column: "x" } }] });
    expect(layout.spans[0].pin).toEqual({ column: 2, row: 2 });
    expect(layout.spans[1].pin).toBeUndefined();
  });
});

describe("dynamic custom grid", () => {
  it("grows the column count with the square root of the pane count", () => {
    expect([1, 2, 3, 4, 5, 6].map(autoColumns)).toEqual([1, 2, 2, 2, 3, 3]);
    expect(effectiveColumns(null, 5)).toBe(3);
    expect(effectiveColumns(2, 5)).toBe(2);
  });

  it("moves the dragged item into the target slot and shifts the rest", () => {
    expect(moveItemTo(["a", "b", "c", "d"], "a", "c")).toEqual(["b", "c", "a", "d"]);
    expect(moveItemTo(["a", "b", "c", "d"], "d", "b")).toEqual(["a", "d", "b", "c"]);
    expect(moveItemTo(["a", "b"], "a", "a")).toEqual(["a", "b"]);
  });

  it("restores the automatic column count as null", () => {
    expect(restoreLayout({ customColumns: null }).customColumns).toBeNull();
    expect(defaultLayout().customColumns).toBeNull();
  });
});

describe("custom tracks", () => {
  it("uses saved ratios only when the track count matches", () => {
    expect(trackRatios([2, 1], 2)).toEqual([2, 1]);
    expect(trackRatios([2, 1], 3)).toEqual([1, 1, 1]);
    expect(trackRatios(undefined, 2)).toEqual([1, 1]);
    expect(trackRatios([0, 1], 2)).toEqual([1, 1]);
  });

  it("restores valid custom tracks and drops broken ones", () => {
    expect(restoreLayout({ customTracks: { columns: [300, 500], rows: [400] } }).customTracks).toEqual({ columns: [300, 500], rows: [400] });
    expect(restoreLayout({ customTracks: { columns: [300, -1], rows: [400] } }).customTracks).toBeUndefined();
    expect(restoreLayout({ customTracks: "x" }).customTracks).toBeUndefined();
  });
});

describe("closeGap", () => {
  const tile = (column: number, row: number, columns = 1, rows = 1) => ({ column, row, columns, rows });

  it("gives the whole area to the last pane", () => {
    expect(closeGap([tile(1, 1), tile(2, 1)], 1)).toEqual({ columns: 1, spans: [{ columns: 1, rows: 1, pin: { column: 1, row: 1 } }] });
    expect(closeGap([tile(1, 1), tile(2, 1)], 0)).toEqual({ columns: 1, spans: [{ columns: 1, rows: 1, pin: { column: 1, row: 1 } }] });
  });

  it("drops the closed column and keeps the others side by side", () => {
    const result = closeGap([tile(1, 1), tile(2, 1), tile(3, 1)], 1);
    expect(result.columns).toBe(2);
    expect(result.spans.map((span) => span.pin?.column)).toEqual([1, 2]);
  });

  it("lets the neighbour fill the hole without leaving empty cells in any single close of a 2x2", () => {
    const grid = [tile(1, 1), tile(2, 1), tile(1, 2), tile(2, 2)];
    for (const removed of grid.keys()) {
      const { columns, spans } = closeGap(grid, removed);
      const packed = packTiles(spans, columns);
      expect(emptyCells(packed.placements, packed.rows, columns)).toEqual([]);
    }
  });

  it("closes a tall pane by widening both panes beside it", () => {
    const { columns, spans } = closeGap([tile(1, 1, 1, 2), tile(2, 1), tile(2, 2)], 0);
    expect(columns).toBe(1);
    expect(spans.map((span) => span.pin?.row)).toEqual([1, 2]);
  });
});

describe("insertRowBelow", () => {
  const filled = (placements: Parameters<typeof insertRowBelow>[0], target: number, columns: number) => {
    const { spans, newSpan } = insertRowBelow(placements, target);
    const packed = packTiles([...spans, newSpan], columns);
    return { ...packed, empty: emptyCells(packed.placements, packed.rows, columns) };
  };
  const tile = (column: number, row: number, columns = 1, rows = 1) => ({ column, row, columns, rows });

  it("stretches the neighbouring column so no empty cell is left", () => {
    const result = filled([tile(1, 1), tile(2, 1)], 1, 2);
    expect(result.placements).toEqual([tile(1, 1, 1, 2), tile(2, 1), tile(2, 2)]);
    expect(result.empty).toEqual([]);
  });

  it("pushes the tiles below down and keeps the grid full", () => {
    const result = filled([tile(1, 1), tile(2, 1), tile(1, 2), tile(2, 2)], 0, 2);
    expect(result.placements).toEqual([tile(1, 1), tile(2, 1, 1, 2), tile(1, 3), tile(2, 3), tile(1, 2)]);
    expect(result.empty).toEqual([]);
  });

  it("gives the new tile the width of a wide target", () => {
    expect(insertRowBelow([tile(1, 1, 2)], 0).newSpan).toEqual({ columns: 2, rows: 1, pin: { column: 1, row: 2 } });
  });
});
