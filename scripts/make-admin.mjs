// Makes a signed-in member an admin:  npm run admin -- user_xxx
// Uses deployment credentials; no browser can call the function behind it.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const clerkUserId = process.argv[2];
if (!/^user_[A-Za-z0-9]+$/.test(clerkUserId ?? "")) {
  console.error("Usage: npm run admin -- user_xxx   (Clerk dashboard -> Users)");
  process.exit(1);
}
const result = spawnSync("npx", ["convex", "run", "users:setRole", JSON.stringify({ clerkUserId, role: "admin" })], {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  stdio: "inherit",
});
process.exit(result.status ?? 1);
