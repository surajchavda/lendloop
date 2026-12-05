// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VIEWER_PATH, buildViewer, listDiagrams } from "../scripts/build-diagram-viewer.mjs";

// PlantUML writes every label as <text textLength=... lengthAdjust="spacing">,
// with the width measured for the text as written. Browsers collapse a run of
// spaces to one, so the measured width no longer matches the drawn text, and
// Safari (WebKit) then scatters the letters ("C  o (the security..."). Keep
// labels to single spaces. Neither check needs PlantUML installed.
const SOURCES = join(process.cwd(), "docs", "diagrams");
const RENDERS = join(process.cwd(), "docs", "diagrams-svg");
const files = (dir: string, ext: string) => readdirSync(dir).filter((f) => f.endsWith(ext)).sort();

describe("diagrams", () => {
  it("has a rendered SVG for every PlantUML source and no others", () => {
    const sources = files(SOURCES, ".puml").map((f) => f.replace(/\.puml$/, ""));
    const renders = files(RENDERS, ".svg").map((f) => f.replace(/\.svg$/, ""));
    expect(sources.length).toBeGreaterThan(0);
    expect(renders).toEqual(sources);
  });

  it("sources have no run of spaces or tabs inside a line", () => {
    const bad: string[] = [];
    for (const f of [...files(SOURCES, ".puml"), ...files(SOURCES, ".iuml")]) {
      readFileSync(join(SOURCES, f), "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/^\s*'/.test(line)) return; // PlantUML comment
          if (/\S[ \t]*(\t| {2})[ \t]*\S/.test(line)) bad.push(`${f}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(bad).toEqual([]);
  });

  it("rendered labels have no run of whitespace", () => {
    const bad: string[] = [];
    for (const f of files(RENDERS, ".svg")) {
      const svg = readFileSync(join(RENDERS, f), "utf8");
      for (const [, text] of svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)) {
        if (/\s{2}|\t/.test(text)) bad.push(`${f}: "${text}"`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe("diagram viewer (docs/diagrams.html)", () => {
  it("matches what scripts/build-diagram-viewer.mjs writes", () => {
    expect(readFileSync(VIEWER_PATH, "utf8"), "run npm run diagrams:viewer").toBe(buildViewer());
  });

  it("lists every rendered diagram, loaded from its own file", () => {
    const html = readFileSync(VIEWER_PATH, "utf8");
    const ids = listDiagrams().map((d) => d.id);
    expect(ids).toEqual(files(RENDERS, ".svg").map((f) => f.replace(/\.svg$/, "")));
    for (const id of ids) expect(html).toContain(`<option value="${id}">`);
  });

  it("opens every link in a new tab", () => {
    const links = [...readFileSync(VIEWER_PATH, "utf8").matchAll(/<a\b[^>]*>/g)].map((m) => m[0]);
    expect(links.length).toBeGreaterThan(0);
    for (const a of links) {
      expect(a, a).toContain('target="_blank"');
      expect(a, a).toContain('rel="noopener"');
    }
  });

  it("loads nothing from outside the repo", () => {
    const html = readFileSync(VIEWER_PATH, "utf8");
    expect(html).not.toMatch(/(src|href)\s*=\s*["']?(https?:)?\/\//i);
    expect(html).not.toMatch(/\bimport\s*\(|<link\b/i);
  });
});
