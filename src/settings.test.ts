import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => store.set(key, value),
  removeItem: (key: string) => store.delete(key),
});
const { DEFAULT_SETTINGS, ignoredFolderList, loadSettings, saveSettings } = await import("./settings");

describe("settings", () => {
  beforeEach(() => store.clear());

  it("returns defaults when nothing or garbage is stored", () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
    store.set("mdfolio.settings", "{not json");
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it("keeps valid values and drops wrong types or unknown choices", () => {
    store.set("mdfolio.settings", JSON.stringify({ autoReload: false, docWidth: "huge", docFont: "serif", codeWrap: "yes" }));
    const settings = loadSettings();
    expect(settings.autoReload).toBe(false);
    expect(settings.docWidth).toBe("normal");
    expect(settings.docFont).toBe("serif");
    expect(settings.codeWrap).toBe(false);
  });

  it("round-trips through save", () => {
    saveSettings({ ...DEFAULT_SETTINGS, mermaid: false });
    expect(loadSettings().mermaid).toBe(false);
  });

  it("splits the ignored folder list", () => {
    expect(ignoredFolderList({ ...DEFAULT_SETTINGS, ignoredFolders: " node_modules, ,dist ,vendor" })).toEqual(["node_modules", "dist", "vendor"]);
  });
});
