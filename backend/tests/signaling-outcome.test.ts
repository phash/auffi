import { describe, it, expect, afterEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import WebSocket from "ws";
import websocketPlugin from "@fastify/websocket";
import { registerSignaling } from "../src/signaling.js";
import { SessionStore } from "../src/codes.js";
import { openDb, applyMigrations, defaultMigrationsDir, type Db } from "../src/db.js";
import { CodeOutcomeTracker } from "../src/tracking/code_outcome.js";
import { waitFor, watchFrames } from "./support/ws-watch.js";

interface Row {
  joined_at: number | null;
  confirmed_at: number | null;
  connected_at: number | null;
  connection_type: string | null;
  media_failure: string | null;
  end_reason: string | null;
  rejoins: number;
  last_viewer_left_at: number | null;
  ended_at: number | null;
}

interface Harness {
  app: FastifyInstance;
  url: string;
  store: SessionStore;
  db: Db;
}

let h: Harness | null = null;
const sockets: WebSocket[] = [];

async function start(ttlMs = 60_000): Promise<Harness> {
  const db = openDb(":memory:");
  applyMigrations(db, defaultMigrationsDir());
  const outcomes = new CodeOutcomeTracker(db);
  const store = new SessionStore({ ttlMs, onCodeCreated: (s) => outcomes.created(s) });
  store.setOnSessionRemoved((s) => outcomes.ended(s));
  const app = Fastify({ logger: false });
  await app.register(websocketPlugin, {
    options: {
      maxPayload: 65_536,
      verifyClient(_info: unknown, cb: (result: boolean) => void) {
        cb(true);
      },
    },
  });
  registerSignaling(
    app,
    store,
    { windowMs: 60_000, max: 100 },
    new Map(),
    undefined,
    { windowMs: 60_000, max: 100 },
    new Map(),
    undefined,
    undefined,
    undefined,
    null,
    undefined,
    undefined,
    outcomes,
  );
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  if (typeof addr === "string" || !addr) throw new Error("no address");
  h = { app, url: `ws://127.0.0.1:${addr.port}/signal`, store, db };
  return h;
}

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  if (h) {
    await h.app.close();
    h.db.close();
    h = null;
  }
});

async function open(url: string): Promise<WebSocket> {
  const ws = new WebSocket(url);
  sockets.push(ws);
  await new Promise((r) => ws.once("open", r));
  return ws;
}

function recv(ws: WebSocket): Promise<any> {
  return new Promise((resolve) => ws.once("message", (d) => resolve(JSON.parse(d.toString()))));
}

function row(db: Db): Row {
  return db
    .prepare(
      `SELECT joined_at, confirmed_at, connected_at, connection_type, media_failure,
              end_reason, rejoins, last_viewer_left_at, ended_at FROM code_events`,
    )
    .get() as Row;
}

async function sharerWithCode(url: string): Promise<{ sharer: WebSocket; code: string }> {
  const sharer = await open(url);
  sharer.send(JSON.stringify({ type: "register", role: "sharer" }));
  const { code } = await recv(sharer);
  return { sharer, code };
}

async function joinedViewer(url: string, sharer: WebSocket, code: string): Promise<WebSocket> {
  const viewer = await open(url);
  viewer.send(JSON.stringify({ type: "join", role: "viewer", code }));
  await recv(sharer); // peer-joined
  return viewer;
}

async function confirmedPair(
  url: string,
): Promise<{ sharer: WebSocket; viewer: WebSocket; code: string; confirmed: any }> {
  const { sharer, code } = await sharerWithCode(url);
  const viewer = await joinedViewer(url, sharer, code);
  sharer.send(JSON.stringify({ type: "confirm", accepted: true }));
  const confirmed = await recv(viewer);
  return { sharer, viewer, code, confirmed };
}

const closed = (ws: WebSocket): Promise<void> =>
  new Promise((r) => {
    if (ws.readyState === WebSocket.CLOSED) return r();
    ws.once("close", () => r());
  });

describe("ad-hoc outcome recording", () => {
  it("records every stage of a connected session", async () => {
    const { url, db } = await start();
    const { sharer, viewer, confirmed } = await confirmedPair(url);
    expect(confirmed).toEqual({ type: "peer-confirmed", mediaReport: true });

    viewer.send(JSON.stringify({ type: "media-report", result: "connected", connectionType: "p2p" }));
    await watchFrames(viewer).settle();
    let r = row(db);
    expect(r.joined_at).not.toBeNull();
    expect(r.confirmed_at).not.toBeNull();
    expect(r.connected_at).not.toBeNull();
    expect(r.connection_type).toBe("p2p");

    viewer.close();
    await waitFor(() => row(db).last_viewer_left_at !== null, "viewer left");
    sharer.close();
    await waitFor(() => row(db).ended_at !== null, "session ended");
    r = row(db);
    expect(r.end_reason).toBeNull();
  });

  it("records a decline", async () => {
    const { url, db } = await start();
    const { sharer, code } = await sharerWithCode(url);
    await joinedViewer(url, sharer, code);
    sharer.send(JSON.stringify({ type: "confirm", accepted: false }));
    await waitFor(() => row(db).ended_at !== null, "session ended");
    expect(row(db).end_reason).toBe("declined");
  });

  it("records a viewer leaving before confirm", async () => {
    const { url, db } = await start();
    const { sharer, code } = await sharerWithCode(url);
    const viewer = await joinedViewer(url, sharer, code);
    viewer.close();
    await waitFor(() => row(db).end_reason !== null, "end reason");
    expect(row(db).end_reason).toBe("viewer-left");
  });

  it("records the sharer leaving while a viewer waits", async () => {
    const { url, db } = await start();
    const { sharer, code } = await sharerWithCode(url);
    const viewer = await joinedViewer(url, sharer, code);
    sharer.close();
    await closed(viewer);
    await waitFor(() => row(db).ended_at !== null, "session ended");
    expect(row(db).end_reason).toBe("sharer-left");
  });

  it("records a code expiring under a waiting viewer", async () => {
    const { url, db, store } = await start(200);
    const { sharer, code } = await sharerWithCode(url);
    const viewer = await joinedViewer(url, sharer, code);
    await new Promise((r) => setTimeout(r, 250));
    store.sweepExpired(Date.now());
    await closed(viewer);
    expect(row(db).end_reason).toBe("expired");
    expect(row(db).ended_at).not.toBeNull();
  });

  it("counts a rejoin inside the reconnect grace", async () => {
    const { url, db } = await start();
    const { sharer, viewer, code } = await confirmedPair(url);
    viewer.close();
    await waitFor(() => row(db).last_viewer_left_at !== null, "viewer left");
    await joinedViewer(url, sharer, code);
    await waitFor(() => row(db).rejoins === 1, "rejoin");
  });

  it("records a viewer-reported failure", async () => {
    const { url, db } = await start();
    const { viewer } = await confirmedPair(url);
    viewer.send(JSON.stringify({ type: "media-report", result: "failed", reason: "ice-failed" }));
    await watchFrames(viewer).settle();
    expect(row(db).media_failure).toBe("ice-failed");
  });
});

describe("media-report is dropped silently when it does not belong", () => {
  async function expectSilentlyDropped(ws: WebSocket, frame: unknown, db: Db): Promise<void> {
    const before = row(db);
    const w = watchFrames(ws);
    ws.send(JSON.stringify(frame));
    expect(await w.settle()).toEqual([]);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(row(db)).toEqual(before);
  }

  it("before the sharer confirmed", async () => {
    const { url, db } = await start();
    const { sharer, code } = await sharerWithCode(url);
    const viewer = await joinedViewer(url, sharer, code);
    await expectSilentlyDropped(
      viewer,
      { type: "media-report", result: "connected", connectionType: "p2p" },
      db,
    );
  });

  it("from the sharer", async () => {
    const { url, db } = await start();
    const { sharer } = await confirmedPair(url);
    await expectSilentlyDropped(
      sharer,
      { type: "media-report", result: "connected", connectionType: "p2p" },
      db,
    );
  });

  it("with an unknown connection type", async () => {
    const { url, db } = await start();
    const { viewer } = await confirmedPair(url);
    await expectSilentlyDropped(
      viewer,
      { type: "media-report", result: "connected", connectionType: "tcp" },
      db,
    );
  });

  it("with an unknown result", async () => {
    const { url, db } = await start();
    const { viewer } = await confirmedPair(url);
    await expectSilentlyDropped(viewer, { type: "media-report", result: "bogus" }, db);
  });

  it("with an unknown failure reason", async () => {
    const { url, db } = await start();
    const { viewer } = await confirmedPair(url);
    await expectSilentlyDropped(
      viewer,
      { type: "media-report", result: "failed", reason: "meteor" },
      db,
    );
  });
});

describe("a broken outcome table", () => {
  it("does not disturb mint, join or confirm", async () => {
    const { url, db } = await start();
    db.exec("DROP TABLE code_events");
    const { confirmed } = await confirmedPair(url);
    expect(confirmed.type).toBe("peer-confirmed");
  });
});
