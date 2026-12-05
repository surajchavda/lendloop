// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("setup from a fresh clone", () => {
  it("generates Next.js route types before type checking", () => {
    const { scripts } = JSON.parse(read("package.json"));
    expect(scripts.typecheck).toMatch(/^next typegen && /);
  });

  it("waits for n8n to be ready before running its CLI", () => {
    const script = read("scripts/import-workflows.sh");
    const firstWait = script.search(/^wait_until_ready$/m);
    const firstCli = script.search(/^docker compose exec/m);
    expect(script).toContain("/healthz/readiness");
    expect(firstWait).toBeGreaterThan(-1);
    expect(firstWait).toBeLessThan(firstCli);
  });
});
