import { beforeEach, describe, expect, it } from "vitest";
import { freshMemoryModules } from "./helpers";

let store: typeof import("@/lib/store").store;

beforeEach(async () => {
  await freshMemoryModules();
  ({ store } = await import("@/lib/store"));
});

describe("memory store", () => {
  it("assigns tracks round-robin 1..6", async () => {
    const tracks = [];
    for (let i = 0; i < 8; i++) tracks.push((await store.join(`c${i}`)).track);
    expect(tracks).toEqual([1, 2, 3, 4, 5, 6, 1, 2]);
  });

  it("returns the existing record when the same client joins twice", async () => {
    const first = await store.join("same");
    const second = await store.join("same");
    expect(second).toEqual(first);
    expect((await store.join("next")).track).toBe(2); // no slot was used up
  });

  it("marks a client ready with a timestamp", async () => {
    await store.join("a");
    const before = Date.now();
    const ready = await store.ready("a");
    expect(ready).toMatchObject({ clientId: "a", ready: true });
    expect(ready!.readyAt).toBeGreaterThanOrEqual(before);
    expect(await store.getClient("a")).toEqual(ready);
  });

  it("returns null for unknown clients", async () => {
    expect(await store.ready("ghost")).toBeNull();
    expect(await store.getClient("ghost")).toBeNull();
  });

  it("records the start cue", async () => {
    const state = await store.start(123_456);
    expect(state.playAt).toBe(123_456);
    expect((await store.getState()).playAt).toBe(123_456);
  });

  it("reset forgets clients, the cue, and restarts track assignment", async () => {
    await store.join("a");
    await store.join("b");
    await store.start(1);
    await store.reset();

    expect(await store.getClient("a")).toBeNull();
    expect((await store.getState()).playAt).toBeNull();
    expect((await store.join("c")).track).toBe(1);
  });
});
