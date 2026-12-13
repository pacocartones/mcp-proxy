// Fork-only proof: write the README's proxyServer and tapTransport snippets
// into src/ with the imports a reader adds, so tsc checks them as written.
import fs from "node:fs";

const readme = fs.readFileSync("README.md", "utf8");

const snippet = (heading) => {
  const start = readme.indexOf(`\n${heading}\n`);
  if (start < 0) throw new Error(`heading not found: ${heading}`);
  const match = readme.slice(start).match(/```ts\n([\s\S]*?)```/);
  if (!match) throw new Error(`no ts block after ${heading}`);
  return match[1];
};

fs.writeFileSync(
  "src/readme-snippet-proxyServer.ts",
  [
    'import { Client } from "@modelcontextprotocol/client";',
    'import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";',
    'import { Server } from "@modelcontextprotocol/server";',
    'import { proxyServer } from "./index.js";',
    "",
    snippet("#### `proxyServer`"),
  ].join("\n"),
);

fs.writeFileSync(
  "src/readme-snippet-tapTransport.ts",
  [
    'import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";',
    "",
    snippet("#### `tapTransport`").replace('from "mcp-proxy"', 'from "./index.js"'),
    "void transport; // the README leaves the transport for the reader to use",
  ].join("\n"),
);

for (const file of ["src/readme-snippet-proxyServer.ts", "src/readme-snippet-tapTransport.ts"]) {
  console.log(`--- ${file}\n${fs.readFileSync(file, "utf8")}`);
}
