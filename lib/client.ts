// Pure client-side helpers used by components/Main.tsx (kept here so they can be
// unit-tested without a browser).

export const FALLBACK_COLORS = ["#FF1744", "#D500F9", "#3D5AFE", "#00B0FF", "#00C853", "#FFD600"];

// Parse NEXT_PUBLIC_TRACK_COLORS (a JSON array); fall back on anything invalid.
export function parseTrackColors(raw: string | undefined): string[] {
  try {
    const parsed = JSON.parse(raw ?? "[]");
    return Array.isArray(parsed) && parsed.length ? parsed : FALLBACK_COLORS;
  } catch {
    return FALLBACK_COLORS;
  }
}

export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

// True only when the server explicitly says it doesn't know this client (MC
// reset / restart). Other 404s (proxy, deploy rollover) are treated as transient.
export async function isUnknownClient(res: Response): Promise<boolean> {
  if (res.status !== 404) return false;
  try {
    const body = await res.clone().json();
    return body?.error === "Unknown clientId";
  } catch {
    return false;
  }
}

export type ClockSample = { offset: number; rtt: number };

// Estimate (server time - local time) from one request, assuming the server
// read its clock halfway through the round trip.
export function clockSample(requestStart: number, requestEnd: number, serverNow: number): ClockSample {
  const rtt = requestEnd - requestStart;
  return { offset: serverNow + rtt / 2 - requestEnd, rtt };
}

// The sample with the lowest round-trip time has the smallest error bound.
export function betterClockSample(current: ClockSample | null, next: ClockSample): ClockSample {
  return !current || next.rtt <= current.rtt ? next : current;
}

// How far (in seconds, never negative) local time `now` is past the local start time.
export function lateSeconds(localPlayAt: number, now: number): number {
  return Math.max(0, (now - localPlayAt) / 1000);
}
