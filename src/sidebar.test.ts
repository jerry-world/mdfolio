import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "Mac OS X" });
const { fuzzyScore } = await import("./sidebar");

describe("fuzzyScore", () => {
  it("matches characters in order and rejects missing ones", () => {
    expect(fuzzyScore("ftr", "feature-tour.md")).not.toBeNull();
    expect(fuzzyScore("xyz", "feature-tour.md")).toBeNull();
    expect(fuzzyScore("tour feature", "feature-tour.md")).toBeNull();
  });

  it("ranks consecutive and word-start matches higher", () => {
    const exact = fuzzyScore("tour", "samples/feature-tour.md")!;
    const scattered = fuzzyScore("tour", "samples/the-other-useful-readme.md")!;
    expect(exact).toBeGreaterThan(scattered);
  });

  it("matches korean file names", () => {
    expect(fuzzyScore("재고", "core/core-재고실사.md")).not.toBeNull();
  });
});
