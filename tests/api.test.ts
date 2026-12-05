import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshMemoryModules, jsonRequest } from "./helpers";

type Routes = {
  join: typeof import("@/app/api/join/route");
  ready: typeof import("@/app/api/ready/route");
  state: typeof import("@/app/api/state/route");
  start: typeof import("@/app/api/start/route");
  reset: typeof import("@/app/api/reset/route");
};
let api: Routes;

beforeEach(async () => {
  await freshMemoryModules();
  vi.stubEnv("ORCHESTRA_PASS", "secret");
  api = {
    join: await import("@/app/api/join/route"),
    ready: await import("@/app/api/ready/route"),
    state: await import("@/app/api/state/route"),
    start: await import("@/app/api/start/route"),
    reset: await import("@/app/api/reset/route"),
  };
});

afterEach(() => {
  vi.useRealTimers();
});

const req = (url: string, body?: unknown, method = "POST") =>
  new NextRequest(jsonRequest(url, body, method));

async function join() {
  const res = await api.join.POST();
  return (await res.json()) as { clientId: string; track: number };
}
const ready = (clientId: string) => api.ready.POST(req("/api/ready", { clientId }));
const state = (clientId?: string) =>
  api.state.GET(
    new NextRequest(`http://localhost/api/state${clientId ? `?clientId=${clientId}` : ""}`)
  );
const start = (pass: unknown) => api.start.POST(req("/api/start", { pass }));

describe("POST /api/join", () => {
  it("returns a new clientId and round-robin tracks", async () => {
    const a = await join();
    const b = await join();
    expect(a.clientId).not.toBe(b.clientId);
    expect([a.track, b.track]).toEqual([1, 2]);
  });
});

describe("POST /api/ready", () => {
  it("marks a joined client ready", async () => {
    const { clientId } = await join();
    const res = await ready(clientId);
    expect(res.status).toBe(200);
    expect((await (await state(clientId)).json()).ready).toBe(true);
  });

  it("400s without a clientId", async () => {
    expect((await api.ready.POST(req("/api/ready", {}))).status).toBe(400);
  });

  it("404s with 'Unknown clientId' for unknown clients (the client relies on this text)", async () => {
    const res = await ready("ghost");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Unknown clientId" });
  });
});

describe("GET /api/state", () => {
  it("400s without a clientId", async () => {
    expect((await state()).status).toBe(400);
  });

  it("404s with 'Unknown clientId' for unknown clients", async () => {
    const res = await state("ghost");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Unknown clientId" });
  });

  it("has no cue before the MC starts", async () => {
    const { clientId } = await join();
    await ready(clientId);
    const body = await (await state(clientId)).json();
    expect(body).toMatchObject({ playAt: null, message: null });
    expect(typeof body.serverNow).toBe("number");
  });

  it("delivers the cue to clients that were ready before it was issued", async () => {
    const { clientId } = await join();
    await ready(clientId);
    const { playAt } = await (await start("secret")).json();

    expect(await (await state(clientId)).json()).toMatchObject({ playAt, message: "play" });
  });

  it("does not deliver the cue to clients that never tapped Start", async () => {
    const { clientId } = await join();
    await start("secret");
    expect(await (await state(clientId)).json()).toMatchObject({ playAt: null, message: null });
  });

  it("does not replay an earlier performance's cue to a client that became ready later", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    await start("secret"); // playAt = 1_003_000

    vi.setSystemTime(1_010_000); // long after that performance started
    const { clientId } = await join();
    await ready(clientId);
    expect(await (await state(clientId)).json()).toMatchObject({ playAt: null, message: null });
  });

  it("still delivers a cue to clients that become ready during the countdown", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    const { playAt } = await (await start("secret")).json();

    vi.setSystemTime(1_001_000); // before playAt
    const { clientId } = await join();
    await ready(clientId);
    expect(await (await state(clientId)).json()).toMatchObject({ playAt, message: "play" });
  });
});

describe("POST /api/start", () => {
  it("schedules playback 3s in the future by default", async () => {
    const res = await start("secret");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.playAt - body.serverNow).toBe(3000);
  });

  it("rejects a wrong password", async () => {
    expect((await start("nope")).status).toBe(401);
  });

  it("rejects a null JSON body with 401 instead of crashing", async () => {
    const res = await api.start.POST(
      new NextRequest("http://localhost/api/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "null",
      })
    );
    expect(res.status).toBe(401);
  });

  it("accepts the password from a form post", async () => {
    const form = new FormData();
    form.set("pass", "secret");
    const res = await api.start.POST(
      new NextRequest("http://localhost/api/start", { method: "POST", body: form })
    );
    expect(res.status).toBe(200);
  });
});

describe("POST /api/reset", () => {
  it("rejects a wrong password", async () => {
    expect((await api.reset.POST(req("/api/reset", { pass: "nope" }))).status).toBe(401);
  });

  it("forgets clients so they get 'Unknown clientId' and must rejoin", async () => {
    const { clientId } = await join();
    await ready(clientId);
    const res = await api.reset.POST(req("/api/reset", { pass: "secret" }));
    expect(res.status).toBe(200);
    expect((await state(clientId)).status).toBe(404);
    expect((await join()).track).toBe(1);
  });
});

describe("default password", () => {
  it("is 1234 when ORCHESTRA_PASS is not set", async () => {
    await freshMemoryModules();
    vi.stubEnv("ORCHESTRA_PASS", "");
    const startRoute = await import("@/app/api/start/route");
    const res = await startRoute.POST(req("/api/start", { pass: "1234" }));
    expect(res.status).toBe(200);
  });
});
