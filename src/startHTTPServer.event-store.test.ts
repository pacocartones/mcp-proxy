import { Server } from "@modelcontextprotocol/server";
import { getRandomPort } from "get-port-please";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type SSEServer, startHTTPServer } from "./startHTTPServer.js";

const jsonHeaders = {
  Accept: "application/json, text/event-stream",
  "Content-Type": "application/json",
};

let httpServer: SSEServer;
let mcpServer: Server;
let sessionId: string;
let url: string;

const log = (data: string) =>
  mcpServer.notification({
    method: "notifications/message",
    params: { data, level: "info" },
  });

const openStream = async (lastEventId?: string) => {
  const controller = new AbortController();
  const response = await fetch(url, {
    headers: {
      Accept: "text/event-stream",
      "mcp-session-id": sessionId,
      ...(lastEventId === undefined ? {} : { "Last-Event-ID": lastEventId }),
    },
    signal: controller.signal,
  });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";

  return {
    drop: () => controller.abort(),
    /** Reads until `data` arrives, and returns the ID of the last event. */
    readUntil: async (data: string) => {
      while (!text.includes(`"${data}"`) || !text.endsWith("\n\n")) {
        const { done, value } = await reader.read();

        if (done) {
          throw new Error(`the stream ended before "${data}":\n${text}`);
        }

        text += value;
      }

      return [...text.matchAll(/^id: (.*)$/gm)].at(-1)![1];
    },
    received: () =>
      [...text.matchAll(/"data":"([^"]*)"/g)].map((match) => match[1]),
    status: response.status,
  };
};

/** Reconnects once the server has noticed that the last stream is gone. */
const reopenStream = (lastEventId: string) =>
  vi.waitFor(async () => {
    const stream = await openStream(lastEventId);

    expect(stream.status).not.toBe(409);

    return stream;
  });

beforeEach(async () => {
  const port = await getRandomPort();

  url = `http://localhost:${port}/mcp`;
  httpServer = await startHTTPServer({
    createServer: async () => {
      mcpServer = new Server(
        { name: "test", version: "1.0.0" },
        { capabilities: { logging: {} } },
      );

      return mcpServer;
    },
    eventStoreMaxEvents: 2,
    port,
  });

  const response = await fetch(url, {
    body: JSON.stringify({
      id: 1,
      jsonrpc: "2.0",
      method: "initialize",
      params: {
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
        protocolVersion: "2025-06-18",
      },
    }),
    headers: jsonHeaders,
    method: "POST",
  });

  await response.text();
  sessionId = response.headers.get("mcp-session-id")!;
});

afterEach(async () => {
  await httpServer.close();
});

it("keeps delivering notifications after a reconnect whose last event was evicted", async () => {
  const first = await openStream();

  await log("seen");

  const lastEventId = await first.readUntil("seen");

  first.drop();

  // One more than the store retains, so `lastEventId` is gone from it.
  await log("missed 1");
  await log("missed 2");
  await log("missed 3");

  const second = await reopenStream(lastEventId);

  expect(second.status).toBe(200);

  await log("live");
  await second.readUntil("live");

  // A fresh stream: there is no replay past an evicted event.
  expect(second.received()).toEqual(["live"]);
});

it("replays what a reconnecting client missed while its last event is retained", async () => {
  const first = await openStream();

  await log("seen");

  const lastEventId = await first.readUntil("seen");

  first.drop();
  await log("missed");

  const second = await reopenStream(lastEventId);

  await log("live");
  await second.readUntil("live");

  expect(second.received()).toEqual(["missed", "live"]);
});

it("refuses an evicted Last-Event-ID of a request that already has its response", async () => {
  const response = await fetch(url, {
    body: JSON.stringify({ id: 2, jsonrpc: "2.0", method: "ping" }),
    headers: {
      ...jsonHeaders,
      // From this version on, the stream starts with an event of its own.
      "mcp-protocol-version": "2025-11-25",
      "mcp-session-id": sessionId,
    },
    method: "POST",
  });
  const [lastEventId] = (await response.text()).match(/(?<=^id: ).*$/gm)!;

  await log("evicts 1");
  await log("evicts 2");

  // Nothing more will come on that stream, so there is nothing to attach to.
  expect((await openStream(lastEventId)).status).toBe(400);
});

it("refuses a Last-Event-ID that is not one of its event IDs", async () => {
  expect((await openStream("not-an-event-id")).status).toBe(400);
});
