// @vitest-environment node
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { portFree } from "../scripts/lib/ports.mjs";
import { issuerFromPublishableKey, parseEnv, readSettings } from "../scripts/lib/setup-env.mjs";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const publishable = (host: string) => `pk_test_${Buffer.from(`${host}$`).toString("base64")}`;
const valid = {
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: publishable("quiet-otter-1.clerk.accounts.dev"),
  CLERK_SECRET_KEY: "sk_test_x",
};

describe("one-command setup", () => {
  it("reads quotes, blanks and trailing comments", () => {
    expect(parseEnv('A="x y"\nB=\nC=anonymous:dev # team: me\n# D=1\nexport E=2')).toEqual({
      A: "x y",
      B: "",
      C: "anonymous:dev",
      E: "2",
    });
  });

  it("derives the Convex issuer from the publishable key", () => {
    expect(issuerFromPublishableKey(valid.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY)).toBe(
      "https://quiet-otter-1.clerk.accounts.dev",
    );
    expect(issuerFromPublishableKey("pk_test_bm9wZQ==")).toBeNull();
    expect(issuerFromPublishableKey("sk_test_x")).toBeNull();
  });

  it("accepts the two keys alone and defaults the rest", () => {
    expect(readSettings(valid)).toMatchObject({ problems: [], needsInit: true, appPort: 3000, n8nPort: 5678 });
    expect(readSettings({ ...valid, CONVEX_DEPLOYMENT: "anonymous:a", N8N_PORT: "5700" })).toMatchObject({
      needsInit: false,
      n8nPort: 5700,
    });
    expect(readSettings(valid).agentMode).toBe(true);
    expect(readSettings({ ...valid, CONVEX_DEPLOYMENT: "anonymous:anonymous-agent" }).agentMode).toBe(true);
    expect(readSettings({ ...valid, CONVEX_DEPLOYMENT: "anonymous:anonymous-mine" }).agentMode).toBe(false);
  });

  it("names what is missing or wrong without echoing a value", () => {
    expect(readSettings({}).problems).toHaveLength(2);
    const { problems } = readSettings({
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "wrong-publishable",
      CLERK_SECRET_KEY: "wrong-private",
      CONVEX_DEPLOYMENT: "dev:cloud-one",
      N8N_PORT: "abc",
    });
    expect(problems).toHaveLength(4);
    expect(problems.join()).not.toMatch(/wrong-|cloud-one/);
  });

  it("sets the issuer before the first push, so it cannot fail for want of it", () => {
    const script = read("scripts/up.mjs");
    const issuer = script.indexOf('"CLERK_JWT_ISSUER_DOMAIN"');
    expect(issuer).toBeGreaterThan(-1);
    expect(issuer).toBeLessThan(script.indexOf('convex(["dev", "--once"])'));
  });

  it("keeps n8n on loopback whatever the port", () => {
    expect(read("docker-compose.yml")).toContain('"127.0.0.1:${N8N_PORT:-5678}:5678"');
  });

  it("sees a port taken on loopback only", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    expect(await portFree(port)).toBe(false);
    await new Promise((resolve) => server.close(resolve));
    expect(await portFree(port)).toBe(true);
  });
});
