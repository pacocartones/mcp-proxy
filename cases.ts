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
  { args: [...cert, ...key], name: "cert + key", tls: true, urls: ["/mcp"] },
  { args: [...ca, ...cert, ...key], name: "ca + cert + key", tls: true, urls: ["/mcp"] },
  { env: { MCP_PROXY_SSL_CERT: cert[1], MCP_PROXY_SSL_KEY: key[1] }, name: "env cert + key", tls: true, urls: ["/mcp"] },
  { args: ["--sslCert", "", "--sslKey", ""], name: "cert and key empty", urls: ["/mcp"] },
  { args: cert, name: "cert only", tls: true, urls: ["/mcp"] },
  { args: key, name: "key only", tls: true, urls: ["/mcp"] },
  { args: ca, name: "ca only", tls: true, urls: ["/mcp"] },
  { args: [...ca, ...cert], name: "ca + cert", tls: true, urls: ["/mcp"] },
  { args: [...cert, "--sslKey", ""], name: "cert, key empty", tls: true, urls: ["/mcp"] },
  { args: ["--sslCert", "missing.pem", ...key], name: "cert file missing", tls: true, urls: ["/mcp"] },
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
