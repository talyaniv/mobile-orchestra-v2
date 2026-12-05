import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FALLBACK_COLORS,
  betterClockSample,
  clockSample,
  isUnknownClient,
  lateSeconds,
  parseTrackColors,
  withTimeout,
} from "@/lib/client";

describe("parseTrackColors", () => {
  it("parses a JSON array of colors", () => {
    expect(parseTrackColors('["#111", "#222"]')).toEqual(["#111", "#222"]);
  });

  it.each([undefined, "", "not json", "[]", '{"a":1}', '"#fff"'])(
    "falls back on %j",
    (raw) => {
      expect(parseTrackColors(raw)).toEqual(FALLBACK_COLORS);
    }
  );
});

describe("withTimeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves with the promise's value when it settles in time", async () => {
    await expect(withTimeout(Promise.resolve(42), 1000, "late")).resolves.toBe(42);
  });

  it("passes through the promise's rejection", async () => {
    await expect(withTimeout(Promise.reject(new Error("boom")), 1000, "late")).rejects.toThrow("boom");
  });

  it("rejects with the given message when the promise is too slow", async () => {
    vi.useFakeTimers();
    const never = new Promise<never>(() => {});
    const result = withTimeout(never, 1000, "too slow");
    vi.advanceTimersByTime(1000);
    await expect(result).rejects.toThrow("too slow");
  });

  it("does not time out after the promise has resolved", async () => {
    vi.useFakeTimers();
    const result = withTimeout(Promise.resolve("ok"), 1000, "too slow");
    await expect(result).resolves.toBe("ok");
    vi.advanceTimersByTime(5000); // the cleared timer must not fire
  });
});

describe("isUnknownClient", () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  it("is true only for a 404 saying the clientId is unknown", async () => {
    expect(await isUnknownClient(json(404, { error: "Unknown clientId" }))).toBe(true);
  });

  it("is false for other 404s (proxy pages, other errors)", async () => {
    expect(await isUnknownClient(new Response("<html>Not found</html>", { status: 404 }))).toBe(false);
    expect(await isUnknownClient(json(404, { error: "Something else" }))).toBe(false);
  });

  it("is false for non-404 responses", async () => {
    expect(await isUnknownClient(json(200, { error: "Unknown clientId" }))).toBe(false);
    expect(await isUnknownClient(json(500, { error: "Unknown clientId" }))).toBe(false);
  });

  it("leaves the response body readable", async () => {
    const res = json(404, { error: "Unknown clientId" });
    await isUnknownClient(res);
    await expect(res.json()).resolves.toEqual({ error: "Unknown clientId" });
  });
});

describe("clock sync", () => {
  it("estimates the offset assuming the server read its clock mid-trip", () => {
    // Local request 1000 -> 1100 (rtt 100); server said 5050 at the midpoint (local 1050).
    expect(clockSample(1000, 1100, 5050)).toEqual({ offset: 4000, rtt: 100 });
  });

  it("handles a server clock behind the local clock", () => {
    expect(clockSample(1000, 1020, 510)).toEqual({ offset: -500, rtt: 20 });
  });

  it("keeps the sample with the lowest round-trip time", () => {
    const fast = { offset: 10, rtt: 20 };
    const slow = { offset: 99, rtt: 300 };
    expect(betterClockSample(null, slow)).toBe(slow);
    expect(betterClockSample(slow, fast)).toBe(fast);
    expect(betterClockSample(fast, slow)).toBe(fast);
  });

  it("prefers the newer sample on equal round-trip times", () => {
    const older = { offset: 1, rtt: 50 };
    const newer = { offset: 2, rtt: 50 };
    expect(betterClockSample(older, newer)).toBe(newer);
  });
});

describe("lateSeconds", () => {
  it("is how far past the start time we are, in seconds", () => {
    expect(lateSeconds(10_000, 12_500)).toBe(2.5);
  });

  it("is never negative before the start time", () => {
    expect(lateSeconds(10_000, 9_000)).toBe(0);
  });
});
