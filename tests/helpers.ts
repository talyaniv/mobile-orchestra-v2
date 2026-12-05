import { vi } from "vitest";

// Import a fresh copy of lib/store (and anything importing it) using the
// in-memory store, with its global state wiped.
export async function freshMemoryModules() {
  vi.resetModules();
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
  globalThis.__mobileOrchestraMemory = undefined;
}

export function jsonRequest(url: string, body: unknown, method = "POST") {
  return new Request(`http://localhost${url}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
