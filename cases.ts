import { spawn } from "node:child_process";
import http from "node:http";
import https from "node:https";

const cert = ["--sslCert", "src/fixtures/certs/server-cert.pem"];
const key = ["--sslKey", "src/fixtures/certs/server-key.pem"];
const ca = ["--sslCa", "src/fixtures/certs/ca-cert.pem"];
type Case = {
  args?: string[];
  env?: Record<string, string>;
  name: string;
  tls?: boolean;
  urls: string[];
};
const cases: Case[] = [
  { name: "defaults", urls: ["/mcp", "/sse"] },
  { args: ["--streamEndpoint", "/api"], name: "stream /api", urls: ["/api", "/sse"] },
  { args: ["--sseEndpoint", "/events"], name: "sse /events", urls: ["/mcp", "/events"] },
  { args: ["--streamEndpoint", "/a/b/"], name: "stream /a/b/", urls: ["/a/b/"] },
  { args: ["--streamEndpoint", "/"], name: "stream /", urls: ["/"] },
  { args: ["--streamEndpoint", "/caf%C3%A9"], name: "stream percent-encoded", urls: ["/caf%C3%A9"] },
  { args: ["--server", "stream", "--endpoint", "/x"], name: "--server stream --endpoint /x", urls: ["/x"] },
  { args: ["--endpoint", "x"], name: "--endpoint x without --server (ignored)", urls: ["/mcp", "/sse"] },
  { args: ["--server", "stream", "--sseEndpoint", "events"], name: "--server stream, unused --sseEndpoint events", urls: ["/mcp"] },
  { args: ["--server", "sse", "--streamEndpoint", "api"], name: "--server sse, unused --streamEndpoint api", urls: ["/sse"] },
  { args: ["--streamEndpoint", ""], name: "stream empty (off)", urls: ["/mcp", "/sse"] },
  { args: ["--server", "stream", "--endpoint", ""], name: "--server stream --endpoint empty", urls: ["/mcp", "/sse"] },
  { env: { MCP_PROXY_STREAM_ENDPOINT: "/env" }, name: "env stream /env", urls: ["/env"] },
  { env: { MCP_PROXY_STREAM_ENDPOINT: "env" }, name: "env stream env", urls: ["/env", "/sse"] },
  { args: ["--streamEndpoint", "api"], name: "stream api", urls: ["/api", "/sse"] },
  { args: ["--sseEndpoint", "events"], name: "sse events", urls: ["/events", "/mcp"] },
  { args: ["--server", "sse", "--endpoint", "x"], name: "--server sse --endpoint x", urls: ["/x"] },
  { args: ["--streamEndpoint", "/api?v=1"], name: "stream with a query", urls: ["/api?v=1", "/api"] },
  { args: ["--streamEndpoint", "/café"], name: "stream not encoded", urls: ["/café"] },
  { args: ["--streamEndpoint", "/a b"], name: "stream with a space", urls: ["/a%20b"] },
  { args: ["--streamEndpoint", "//api"], name: "stream //api", urls: ["//api", "/api"] },
  { args: ["--streamEndpoint", "//"], name: "stream //", urls: ["//"] },
  { args: ["--streamEndpoint", "http://localhost/mcp"], name: "stream full URL", urls: ["/mcp"] },
  { args: ["--streamEndpoint", "C:/Program Files/Git/api"], name: "stream rewritten by Git Bash", urls: ["/api"] },
  { args: ["--streamEndpoint", "/a", "--streamEndpoint", "/b"], name: "stream given twice", urls: ["/a", "/b"] },
  { args: ["--sseEndpoint", "mcp"], name: "sse mcp, the stream default", urls: ["/mcp"] },
  { args: ["--sseEndpoint", "/mcp"], name: "sse /mcp, the stream default", urls: ["/mcp"] },
  { args: ["--streamEndpoint", "/a/../b"], name: "stream with dots", urls: ["/b"] },
];

const request = (port: number, tls: boolean | undefined, path: string) =>
  new Promise<string>((resolve) => {
    const sse = path === "/sse" || path === "/events" || path === "/x-sse";
    const req = (tls ? https : http).request(
      {
        headers: {
          Accept: sse ? "text/event-stream" : "application/json, text/event-stream",
          "Content-Type": "application/json",
        },
        host: "127.0.0.1",
        method: sse ? "GET" : "POST",
        path: encodeURI(decodeURI(path)),
        port,
        rejectUnauthorized: false,
      },
      (res) => {
        resolve(String(res.statusCode));
        res.destroy();
      },
    );
    req.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
    if (!sse) {
      req.write(JSON.stringify({
        id: 1, jsonrpc: "2.0", method: "initialize",
        params: { capabilities: {}, clientInfo: { name: "t", version: "1" }, protocolVersion: "2025-06-18" },
      }));
    }
    req.end();
  });

const run = async ({ args = [], env = {}, name, tls, urls }: Case, port: number) => {
  const proc = spawn(
    process.execPath,
    ["--import", "tsx", "src/bin/mcp-proxy.ts", "--host", "127.0.0.1", "--port", String(port), ...args,
      "--", process.execPath, "--import", "tsx", "src/fixtures/simple-stdio-server.ts"],
    { env: { ...process.env, ...env }, stdio: "pipe" },
  );
  let out = "";
  let err = "";
  let exit: null | number | undefined;
  proc.stdout.on("data", (d) => (out += d));
  proc.stderr.on("data", (d) => (err += d));
  const closed = new Promise<void>((r) => proc.on("close", (code) => { exit = code; r(); }));
  for (let i = 0; i < 300 && exit === undefined; i++) {
    const up = await new Promise<boolean>((r) => {
      const s = http.get({ host: "127.0.0.1", path: "/ping", port }, (res) => { res.resume(); r(true); });
      s.on("error", (e: NodeJS.ErrnoException) => r(e.code !== "ECONNREFUSED"));
    });
    if (up) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (exit !== undefined) {
    const line = err.split("\n").find((l) => /error/i.test(l)) ?? err.split("\n")[0];
    return `${name}\texit ${exit}: ${line.trim()}`;
  }
  const answers: string[] = [];
  for (const url of urls) answers.push(`${url} ${await request(port, tls, url)}`);
  const logged = err.trim() ? `; stderr: ${err.trim().split("\n")[0]}` : "; stderr empty";
  proc.kill("SIGKILL");
  await closed;
  return `${name}\tstarted; ${answers.join(", ")}${logged}`;
};

const results: string[] = [];
let next = 0;
await Promise.all(
  Array.from({ length: 4 }, async () => {
    while (next < cases.length) {
      const i = next++;
      results[i] = await run(cases[i], 21000 + i);
    }
  }),
);
console.log(results.join("\n"));
process.exit(0);
