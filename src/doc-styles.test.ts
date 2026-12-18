import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("CSSStyleSheet", class { replaceSync() {} });
const { buildDocumentCss, DOC_THEMES, resolveColorScheme, scopeToShadow } = await import("./doc-styles");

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

describe("resolveColorScheme", () => {
  const css = "a{color:black}@media (prefers-color-scheme: dark){a{color:white}.x{y:1}}b{c:d}";

  it("keeps only the light rules for the light theme", () => {
    expect(resolveColorScheme(css, "light")).toBe("a{color:black}b{c:d}");
  });

  it("unwraps the dark rules for the dark theme so they always apply", () => {
    expect(resolveColorScheme(css, "dark")).toBe("a{color:black}a{color:white}.x{y:1}b{c:d}");
  });
});

describe("document themes", () => {
  it("builds css for every theme in both schemes without media queries for color scheme", () => {
    for (const theme of Object.keys(DOC_THEMES) as (keyof typeof DOC_THEMES)[]) {
      for (const scheme of ["light", "dark"] as const) {
        const css = buildDocumentCss(scheme, theme);
        expect(css.length).toBeGreaterThan(1000);
        expect(css).not.toMatch(/prefers-color-scheme/);
        expect(css).not.toMatch(/(^|[\s,}])body\s*\{/);
      }
    }
  });

  it("converts sakura rem units to px", () => {
    expect(buildDocumentCss("light", "sakura")).not.toMatch(/\drem\b/);
  });
});
