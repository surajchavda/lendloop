// Authoring helper, not needed to run the app.
//
// The JavaScript of every n8n Code node lives in n8n/code/*.js so it can be
// read, reviewed and diffed like normal code. This script copies it into the
// workflow JSON files in n8n/workflows/, which are what n8n imports.
// Shared snippets are inlined where a file says:  // @include <file>
//
//   npm run n8n:build
//
// test/n8n-workflows.test.ts fails if the JSON and the sources drift apart.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "n8n");

export function loadCode(file) {
  const source = readFileSync(join(root, "code", file), "utf8");
  return source
    .replace(/^\/\/ @include (\S+)$/gm, (_, name) =>
      readFileSync(join(root, "code", name), "utf8").trimEnd(),
    )
    .trimEnd();
}

// Code node name -> source file, per workflow.
export const CODE_NODES = {
  "request-notification.json": {
    "Verify signature": "verify-signature.js",
    "Send notification (mock)": "send-notification.js",
  },
  "overdue-reminders.json": {
    "Fetch overdue loans (signed)": "fetch-overdue.js",
    "Send reminder (mock)": "send-reminder.js",
    "Write reminder status back (signed)": "write-back.js",
  },
  "error-handler.json": {
    "Report failure to Convex (signed)": "report-error.js",
  },
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [file, nodes] of Object.entries(CODE_NODES)) {
    const path = join(root, "workflows", file);
    const workflow = JSON.parse(readFileSync(path, "utf8"));
    for (const [nodeName, codeFile] of Object.entries(nodes)) {
      const node = workflow.nodes.find((n) => n.name === nodeName);
      if (!node) throw new Error(`${file}: no node named "${nodeName}"`);
      node.parameters.jsCode = loadCode(codeFile);
    }
    writeFileSync(path, JSON.stringify(workflow, null, 2) + "\n");
    console.log(`updated ${file}`);
  }
}
