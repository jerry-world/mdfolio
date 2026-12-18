import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("CSSStyleSheet", class { replaceSync() {} });
const { scopeToShadow } = await import("./doc-styles");

describe("scopeToShadow", () => {
  it("maps document-level selectors onto the shadow host and doc wrapper", () => {
    expect(scopeToShadow(":root{--a:1}")).toBe(":host{--a:1}");
    expect(scopeToShadow("body{color:red}")).toBe(".doc{color:red}");
    expect(scopeToShadow("html{x:1}\nbody > p{y:2}")).toBe(":host{x:1}\n.doc > p{y:2}");
  });

  it("leaves table body and other words containing body alone", () => {
    expect(scopeToShadow("tbody tr{a:1}")).toBe("tbody tr{a:1}");
    expect(scopeToShadow(".somebody{a:1}")).toBe(".somebody{a:1}");
  });
});
