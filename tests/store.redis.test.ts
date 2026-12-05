import { beforeEach, describe, expect, it, vi } from "vitest";

// Minimal in-memory stand-in for the @upstash/redis commands the store uses.
class FakeRedis {
  data = new Map<string, unknown>();
  sets = new Map<string, Set<string>>();

  static instance: FakeRedis;
  static fromEnv() {
    FakeRedis.instance = new FakeRedis();
    return FakeRedis.instance;
  }

  async get<T>(key: string) {
    return (this.data.get(key) as T) ?? null;
  }
  async set(key: string, value: unknown) {
    this.data.set(key, structuredClone(value));
    return "OK";
  }
  async incr(key: string) {
    const next = ((this.data.get(key) as number) ?? 0) + 1;
    this.data.set(key, next);
    return next;
  }
  async sadd(key: string, member: string) {
    if (!this.sets.has(key)) this.sets.set(key, new Set());
    this.sets.get(key)!.add(member);
    return 1;
  }
  async smembers(key: string) {
    return [...(this.sets.get(key) ?? [])];
  }
  async del(...keys: string[]) {
    for (const key of keys) {
      this.data.delete(key);
      this.sets.delete(key);
    }
    return keys.length;
  }
}

vi.mock("@upstash/redis", () => ({ Redis: FakeRedis }));

let store: typeof import("@/lib/store").store;

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.invalid");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "token");
  ({ store } = await import("@/lib/store"));
});

describe("redis store", () => {
  it("is selected when the Upstash env vars are set", () => {
    expect(FakeRedis.instance).toBeInstanceOf(FakeRedis);
  });

  it("assigns tracks round-robin via the atomic counter", async () => {
    const tracks = [];
    for (let i = 0; i < 7; i++) tracks.push((await store.join(`c${i}`)).track);
    expect(tracks).toEqual([1, 2, 3, 4, 5, 6, 1]);
  });

  it("gives concurrent joins distinct tracks", async () => {
    const clients = await Promise.all(["a", "b", "c", "d", "e", "f"].map((id) => store.join(id)));
    expect(new Set(clients.map((c) => c.track)).size).toBe(6);
  });

  it("does not touch the shared state on join (no lost start cue)", async () => {
    await store.start(999);
    await store.join("late-joiner");
    expect((await store.getState()).playAt).toBe(999);
  });

  it("returns the existing record when the same client joins twice", async () => {
    const first = await store.join("same");
    expect(await store.join("same")).toEqual(first);
    expect((await store.join("next")).track).toBe(2);
  });

  it("reset deletes clients and restarts track assignment", async () => {
    await store.join("a");
    await store.join("b");
    await store.start(1);
    await store.reset();

    expect(await store.getClient("a")).toBeNull();
    expect((await store.getState()).playAt).toBeNull();
    expect((await store.join("c")).track).toBe(1);
  });
});
