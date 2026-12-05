"use client";

import { useEffect, useRef, useState } from "react";
import Start from "./Start";
import Grid from "./Grid";
import Playing from "./Playing";
import Thanks from "./Thanks";

// "connecting": Start tapped; unlocking audio and registering (shows the grid).
// "ready":      registered, polling for the MC's cue (shows the grid).
// "blocked":    the cue fired but audio isn't playing; a tap retries / rejoins.
type PlayerStatus = "idle" | "connecting" | "ready" | "playing" | "blocked" | "done";
type JoinResponse = { clientId: string; track: number; serverNow: number };
type StateResponse = {
  clientId: string;
  track: number;
  ready: boolean;
  serverNow: number;
  playAt: number | null;
  message: "play" | null;
};

const POLL_MS = Number(process.env.NEXT_PUBLIC_POLL_MS ?? 500);
const FALLBACK_COLORS = ["#FF1744", "#D500F9", "#3D5AFE", "#00B0FF", "#00C853", "#FFD600"];
// Seek corrections smaller than this aren't worth an audible jump.
const SYNC_TOLERANCE_SEC = 0.05;
// Give up on the Start tap's steps after this long so a stalled audio buffer or
// request can't freeze the Start button. (Buffering continues in the background,
// so the next tap picks up where it left off.)
const UNLOCK_TIMEOUT_MS = 10_000;
const READY_TIMEOUT_MS = 10_000;
// Same for the cue's play(): a stalled network must end in a retry prompt.
const PLAY_TIMEOUT_MS = 10_000;
// Used when a "blocked" phone's track length is unknown (audio never loaded):
// after this long the performance is surely over, so release the screen.
const FALLBACK_TRACK_MS = 15 * 60_000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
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

// One join per page load. React StrictMode (dev) runs effects twice; sharing the
// in-flight request stops that from registering two clients / using two tracks.
let pendingJoin: Promise<JoinResponse> | null = null;

function joinOnce(): Promise<JoinResponse> {
  if (pendingJoin) return pendingJoin;
  const request = fetch("/api/join", { method: "POST" }).then((res) => {
    if (!res.ok) throw new Error(`join failed: ${res.status}`);
    return res.json() as Promise<JoinResponse>;
  });
  pendingJoin = request;
  request.catch(() => {
    // Allow a later retry, but never clear a newer request.
    if (pendingJoin === request) pendingJoin = null;
  });
  return request;
}

// True only when the server explicitly says it doesn't know this client (MC
// reset / restart). Other 404s (proxy, deploy rollover) are treated as transient.
async function isUnknownClient(res: Response): Promise<boolean> {
  if (res.status !== 404) return false;
  try {
    const body = await res.clone().json();
    return body?.error === "Unknown clientId";
  } catch {
    return false;
  }
}

function getTrackColors() {
  try {
    const parsed = JSON.parse(process.env.NEXT_PUBLIC_TRACK_COLORS ?? "[]");
    return Array.isArray(parsed) && parsed.length ? parsed : FALLBACK_COLORS;
  } catch {
    return FALLBACK_COLORS;
  }
}

// The server no longer knows this client ID (MC reset, or a dev-server restart
// wiped in-memory state), so no cue can ever arrive. A reload is the simplest
// way to get a fresh client ID and a clean state; the user taps Start again.
const REJOIN_FLAG = "mobile-orchestra:rejoined";
const REJOIN_COUNT_KEY = "mobile-orchestra:rejoin-count";
// Consecutive reloads without ever successfully registering mean the server
// can't keep track of this phone (e.g. in-memory store spread over several
// serverless instances): stop reloading instead of looping forever. The count
// resets on the first successful /api/state poll (proof the server keeps this
// client across requests), so real MC resets never use it up.
const MAX_CONSECUTIVE_REJOINS = 3;

// Returns false (and doesn't reload) when reloads are looping.
function rejoinWithFreshSession(): boolean {
  try {
    const count = Number(sessionStorage.getItem(REJOIN_COUNT_KEY) ?? 0);
    if (count >= MAX_CONSECUTIVE_REJOINS) return false;
    sessionStorage.setItem(REJOIN_COUNT_KEY, String(count + 1));
    // Flag survives the reload so the new page can explain what happened.
    sessionStorage.setItem(REJOIN_FLAG, "1");
  } catch {
    // Storage unavailable (private mode quirks); reload without the message.
  }
  window.location.reload();
  return true;
}

function resetRejoinCount() {
  try {
    sessionStorage.removeItem(REJOIN_COUNT_KEY);
  } catch {
    // ignore
  }
}

const LOST_CONNECTION_MESSAGE =
  "Can't stay connected to the orchestra. Please reload the page in a moment.";

export default function Main() {
  const [playerStatus, setPlayerStatus] = useState<PlayerStatus>("idle");
  const [playTrack, setPlayTrack] = useState("idle");
  const [clientId, setClientId] = useState<string | null>(null);
  const [bgColor, setBgColor] = useState("#000");
  const [debugError, setDebugError] = useState("");
  const audioPlayer = useRef<HTMLAudioElement | null>(null);
  // True while the Start tap is unlocking audio / registering; blocks double taps.
  const unlocking = useRef(false);
  const unlockTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  // True while startPlayback runs; blocks double taps on the retry button.
  const starting = useRef(false);
  // Set before we pause because the track is over; the async pause event clears
  // it, so onPause doesn't mistake our pause for an interruption.
  const pausingAtEnd = useRef(false);
  // True once the MC's cue has been received (there is one cue per page load;
  // a second performance means reloading / rescanning the QR code).
  const hasScheduledPlay = useRef(false);
  const playTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Local-clock time the performance started, so late starts can seek to match.
  const localPlayAt = useRef<number | null>(null);
  // Best clock-offset estimate (server time - local time) seen so far. The sample
  // with the lowest round-trip time is the most accurate, so keep that one.
  const bestClockSample = useRef<{ offset: number; rtt: number } | null>(null);
  const trackColors = useRef(getTrackColors()).current;

  // Dev-only shortcut for testing screens without a full performance:
  // /?preview=ready | playing | done
  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    const preview = new URLSearchParams(window.location.search).get("preview");
    if (preview === "ready" || preview === "playing" || preview === "done") {
      setPlayerStatus(preview);
    }
  }, []);

  // After a session-reset reload, tell the user why they're back at Start.
  useEffect(() => {
    try {
      if (sessionStorage.getItem(REJOIN_FLAG)) {
        sessionStorage.removeItem(REJOIN_FLAG);
        setDebugError("The session was reset. Tap Start to rejoin.");
      }
    } catch {
      // Storage unavailable; nothing to show.
    }
  }, []);

  // Clear pending timers on unmount.
  useEffect(() => {
    return () => {
      if (playTimeout.current) clearTimeout(playTimeout.current);
      if (unlockTimeout.current) clearTimeout(unlockTimeout.current);
    };
  }, []);

  // Keep the screen awake from the Start tap until the track ends. If the phone
  // sleeps while waiting for the cue, the browser throttles polling and timers
  // and this phone starts late or not at all. "blocked" too: the user must still
  // see the tap prompt (it expires when the track would have ended, see below).
  // Wake Lock needs HTTPS (or localhost), so it is a no-op over http://LAN-IP.
  const keepAwake =
    playerStatus === "connecting" ||
    playerStatus === "ready" ||
    playerStatus === "playing" ||
    playerStatus === "blocked";

  useEffect(() => {
    if (!keepAwake || !("wakeLock" in navigator)) return;

    let sentinel: WakeLockSentinel | null = null;
    let requesting = false;
    // Set when acquire() is called while a request is in flight, so we re-check
    // once it settles instead of silently dropping the call.
    let reacquireAfterRequest = false;
    let disposed = false;
    // Re-acquire after a release while visible, but with a delay and a cap so a
    // browser that keeps revoking the lock (power saver) can't cause a tight loop.
    const MAX_RELEASE_RETRIES = 3;
    let releaseRetries = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    async function acquire() {
      if (disposed) return;
      if (requesting) {
        reacquireAfterRequest = true;
        return;
      }
      if (document.visibilityState !== "visible") return;
      if (sentinel && !sentinel.released) return;

      requesting = true;
      try {
        const lock = await navigator.wakeLock.request("screen");
        if (disposed) {
          lock.release().catch(() => {});
          return;
        }
        sentinel = lock;
        lock.addEventListener("release", () => {
          // Hidden-page releases are handled by visibilitychange.
          if (disposed || document.visibilityState !== "visible") return;
          if (releaseRetries >= MAX_RELEASE_RETRIES) return;
          releaseRetries++;
          retryTimer = setTimeout(acquire, 1000);
        });
      } catch (err) {
        console.warn("Screen wake lock unavailable", err);
      } finally {
        requesting = false;
        if (reacquireAfterRequest) {
          reacquireAfterRequest = false;
          acquire();
        }
      }
    }

    function onVisibilityChange() {
      releaseRetries = 0;
      acquire();
    }

    acquire();
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      sentinel?.release().catch(() => {});
    };
  }, [keepAwake]);

  useEffect(() => {
    let cancelled = false;

    async function join() {
      const data = await joinOnce();
      if (cancelled) return;

      setClientId(data.clientId);
      setBgColor(trackColors[data.track - 1] ?? "#000");
      setPlayTrack(`/track-${data.track}.mp3`);
    }

    join().catch((err) => {
      if (cancelled) return;
      console.error(err);
      setDebugError("Could not join orchestra. Please reload the page.");
    });

    return () => {
      cancelled = true;
      // Forget the cached join on a real unmount so a later remount joins afresh.
      // Deferred: StrictMode's immediate re-run must still reuse the same request.
      setTimeout(() => {
        pendingJoin = null;
      }, 0);
    };
  }, [trackColors]);

  // A "blocked" phone that nobody taps would otherwise hold the wake lock
  // forever: once the track would have ended, move on to Thanks.
  useEffect(() => {
    if (playerStatus !== "blocked" || localPlayAt.current === null) return;
    const duration = audioPlayer.current?.duration;
    const trackMs = duration && Number.isFinite(duration) ? duration * 1000 : FALLBACK_TRACK_MS;
    const endsIn = localPlayAt.current + trackMs - Date.now();
    const timer = setTimeout(() => {
      setDebugError("");
      setPlayerStatus("done");
    }, Math.max(0, endsIn));
    return () => clearTimeout(timer);
  }, [playerStatus]);

  // Stop at the end of the performance (late start / play after the end).
  function finishPerformance(audio: HTMLAudioElement) {
    if (!audio.paused) {
      pausingAtEnd.current = true;
      audio.pause();
    }
    setDebugError("");
    setPlayerStatus("done");
  }

  function cancelUnlockPause() {
    if (unlockTimeout.current) {
      clearTimeout(unlockTimeout.current);
      unlockTimeout.current = null;
    }
  }

  // After a failed load (e.g. network drop) the element won't fetch again by
  // itself. Only then reload the source: calling load() otherwise would throw
  // away what has already buffered and restart the download from zero.
  function reloadSourceIfFailed(audio: HTMLAudioElement) {
    if (
      audio.error ||
      audio.networkState === HTMLMediaElement.NETWORK_EMPTY ||
      audio.networkState === HTMLMediaElement.NETWORK_NO_SOURCE
    ) {
      audio.load();
    }
  }

  // Start (or resume) the performance audio at the position matching the shared
  // start time. Called by the cue timer, and from a tap when playback was blocked.
  async function startPlayback() {
    const audio = audioPlayer.current;
    if (!audio || localPlayAt.current === null || starting.current) return;
    starting.current = true;
    try {
      await startPlaybackInner(audio, localPlayAt.current);
    } finally {
      starting.current = false;
    }
  }

  async function startPlaybackInner(audio: HTMLAudioElement, playAt: number) {
    const lateSec = () => Math.max(0, (Date.now() - playAt) / 1000);

    // The Start tap's delayed pause must not hit the real performance.
    cancelUnlockPause();
    audio.muted = false;
    reloadSourceIfFailed(audio);

    // If the cue arrived late (slow network), the timer fired late (throttled tab)
    // or the user had to tap to resume, skip ahead so this phone lines up.
    const hasMetadata = audio.readyState >= HTMLMediaElement.HAVE_METADATA;
    if (hasMetadata) {
      if (Number.isFinite(audio.duration) && lateSec() >= audio.duration) {
        setDebugError("");
        setPlayerStatus("done");
        return;
      }
      audio.currentTime = lateSec() > SYNC_TOLERANCE_SEC ? lateSec() : 0;
    }

    try {
      await withTimeout(audio.play(), PLAY_TIMEOUT_MS, "play() timed out");
    } catch (err) {
      console.error(err);
      // Always offer a retry: browsers report network failures with the same
      // codes as bad files, so nothing here is reliably permanent. The tap also
      // gives the browser the user gesture it may want, and reloads the source.
      setPlayerStatus("blocked");
      if (err instanceof DOMException && err.name === "NotAllowedError") {
        setDebugError("The browser blocked playback. Tap to join the music.");
      } else if (audio.error) {
        setDebugError(`Audio could not be loaded (public${playTrack}). Tap to try again.`);
      } else {
        setDebugError("Playback was interrupted. Tap to try again.");
      }
      return;
    }

    // Metadata may only have arrived now: if the track is already over, stop
    // instead of seeking past the end.
    if (Number.isFinite(audio.duration) && lateSec() >= audio.duration) {
      finishPerformance(audio);
      return;
    }

    // Seeking before metadata loads can be ignored (notably on iOS); correct now.
    if (Math.abs(audio.currentTime - lateSec()) > SYNC_TOLERANCE_SEC) {
      audio.currentTime = lateSec();
    }
    setDebugError("");
    setPlayerStatus("playing");
  }

  async function play() {
    const audio = audioPlayer.current;
    if (!audio || !clientId || playTrack === "idle" || unlocking.current) {
      return;
    }

    unlocking.current = true;
    setDebugError("");
    // Immediate feedback (grid): the unlock below may wait for audio to buffer.
    setPlayerStatus("connecting");

    try {
      // Make sure the browser is loading the source, without restarting a
      // download that a previous (timed-out) tap already started.
      reloadSourceIfFailed(audio);

      // Original app behavior: start audio from direct user interaction,
      // then immediately pause it so the later programmatic playback is allowed.
      audio.muted = true;
      await withTimeout(
        audio.play(),
        UNLOCK_TIMEOUT_MS,
        "The audio is still loading. Please tap Start again in a moment."
      );

      cancelUnlockPause();
      unlockTimeout.current = setTimeout(() => {
        unlockTimeout.current = null;
        if (!audioPlayer.current) return;
        audioPlayer.current.pause();
        audioPlayer.current.currentTime = 0;
        audioPlayer.current.muted = false;
      }, 80);

      let res: Response;
      try {
        res = await fetch("/api/ready", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clientId }),
          // AbortSignal.timeout is missing on older iOS (<16); skip the timeout there.
          signal:
            typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(READY_TIMEOUT_MS) : undefined,
        });
      } catch {
        throw new Error("Could not reach the orchestra. Please tap Start again.");
      }
      if (await isUnknownClient(res)) {
        if (rejoinWithFreshSession()) return;
        throw new Error(LOST_CONNECTION_MESSAGE);
      }
      if (!res.ok) throw new Error("Could not register with the orchestra. Please tap Start again.");

      // Only wait for the cue once the server knows this phone is ready.
      setPlayerStatus("ready");
    } catch (err) {
      console.error(err);
      cancelUnlockPause();
      audio.pause();
      if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) audio.currentTime = 0;
      audio.muted = false;
      setPlayerStatus("idle");

      if (audio.error?.code) {
        setDebugError(
          `Audio could not be loaded. Make sure public${playTrack} exists and is a browser-playable mp3.`
        );
      } else {
        setDebugError(err instanceof Error ? err.message : "Audio start failed");
      }
    } finally {
      unlocking.current = false;
    }
  }

  // Poll for the MC's cue while ready. Polling stops once the cue arrives.
  useEffect(() => {
    if (!clientId || playerStatus !== "ready" || hasScheduledPlay.current) return;

    let cancelled = false;
    let nextPoll: ReturnType<typeof setTimeout> | null = null;

    // Polls are chained (next one scheduled after the previous finishes) so slow
    // networks never pile up overlapping requests.
    async function poll() {
      if (cancelled || !clientId || hasScheduledPlay.current) return;

      const requestStart = Date.now();

      try {
        const res = await fetch(`/api/state?clientId=${encodeURIComponent(clientId)}`, {
          cache: "no-store",
        });
        const requestEnd = Date.now();
        if (cancelled) return;

        if (await isUnknownClient(res)) {
          // Waiting for a cue that can never come: rejoin. If reloads are
          // looping, give up and release the grid + wake lock instead.
          cancelled = true;
          if (!rejoinWithFreshSession()) {
            setPlayerStatus("idle");
            setDebugError(LOST_CONNECTION_MESSAGE);
          }
          return;
        }
        if (cancelled || !res.ok) return;

        const data = (await res.json()) as StateResponse;
        resetRejoinCount();
        if (cancelled || hasScheduledPlay.current) return;

        // Every poll is a clock sample; refine the offset while waiting for the cue.
        const rtt = requestEnd - requestStart;
        const offset = data.serverNow + rtt / 2 - requestEnd;
        if (!bestClockSample.current || rtt <= bestClockSample.current.rtt) {
          bestClockSample.current = { offset, rtt };
        }

        if (data.message === "play" && data.playAt) {
          hasScheduledPlay.current = true;
          localPlayAt.current = data.playAt - bestClockSample.current.offset;
          const delay = Math.max(0, localPlayAt.current - Date.now());
          playTimeout.current = setTimeout(startPlayback, delay);
        }
      } catch (err) {
        console.error(err);
      } finally {
        if (!cancelled && !hasScheduledPlay.current) {
          nextPoll = setTimeout(poll, POLL_MS);
        }
      }
    }

    poll();

    return () => {
      cancelled = true;
      if (nextPoll) clearTimeout(nextPoll);
    };
    // startPlayback reads refs plus playTrack (used only in an error message and
    // fixed once joined), so omitting it from deps can't cause a stale start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId, playerStatus]);

  return (
    <div className="App">
      <header className="App-header" style={{ backgroundColor: bgColor }}>
        <audio
          style={{ display: "none" }}
          ref={audioPlayer}
          preload="auto"
          src={playTrack === "idle" ? undefined : playTrack}
          title={playTrack}
          // The Start tap does a muted play/pause to unlock audio; those events
          // must not move the UI. Only react once the performance has started.
          onPlay={() => {
            // Playback started outside startPlayback (lock screen / OS media
            // controls) after the cue: sync position and update the UI.
            const audio = audioPlayer.current;
            if (!audio || !hasScheduledPlay.current || starting.current) return;
            if (localPlayAt.current !== null) {
              const lateSec = Math.max(0, (Date.now() - localPlayAt.current) / 1000);
              if (Number.isFinite(audio.duration) && lateSec >= audio.duration) {
                // Played (e.g. from the lock screen) after the piece ended.
                finishPerformance(audio);
                return;
              }
              if (Math.abs(audio.currentTime - lateSec) > SYNC_TOLERANCE_SEC) {
                audio.currentTime = lateSec;
              }
            }
            setDebugError("");
            setPlayerStatus("playing");
          }}
          onPause={() => {
            // Paused mid-track by something else (phone call, Bluetooth drop,
            // lock-screen pause): offer a tap to rejoin in sync. Decided from refs
            // and the audio element, not the rendered status, which can lag behind
            // when the pause lands right as playback starts.
            if (pausingAtEnd.current) {
              pausingAtEnd.current = false;
              return;
            }
            const audio = audioPlayer.current;
            if (!audio || audio.ended || !hasScheduledPlay.current || starting.current) return;
            if (localPlayAt.current === null || Date.now() < localPlayAt.current) return;
            setPlayerStatus("blocked");
            setDebugError("Playback was paused. Tap to rejoin the music.");
          }}
          onEnded={() => {
            if (hasScheduledPlay.current) setPlayerStatus("done");
          }}
        >
          <p>
            Your browser does not support the <code>audio</code> element.
          </p>
        </audio>

        <Start show={playerStatus === "idle"} callback={play} />
        <Start show={playerStatus === "blocked"} callback={startPlayback} />
        <Grid show={playerStatus === "ready" || playerStatus === "connecting"} />
        <Playing show={playerStatus === "playing"} />
        <Thanks show={playerStatus === "done"} />

        {debugError && <div className="debug-error">{debugError}</div>}
      </header>
    </div>
  );
}
