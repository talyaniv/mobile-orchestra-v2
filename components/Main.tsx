"use client";

import { useEffect, useRef, useState } from "react";
import Start from "./Start";
import Grid from "./Grid";
import Playing from "./Playing";
import Thanks from "./Thanks";

// "blocked": the cue fired but the browser refused to start audio; a tap resumes it.
type PlayerStatus = "idle" | "ready" | "playing" | "blocked" | "done";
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

function getTrackColors() {
  try {
    const parsed = JSON.parse(process.env.NEXT_PUBLIC_TRACK_COLORS ?? "[]");
    return Array.isArray(parsed) && parsed.length ? parsed : FALLBACK_COLORS;
  } catch {
    return FALLBACK_COLORS;
  }
}

export default function Main() {
  const [playerStatus, setPlayerStatus] = useState<PlayerStatus>("idle");
  const [playTrack, setPlayTrack] = useState("idle");
  const [clientId, setClientId] = useState<string | null>(null);
  // Bumping this re-runs the join effect (used when the server forgot this client).
  const [joinKey, setJoinKey] = useState(0);
  const [bgColor, setBgColor] = useState("#000");
  const [debugError, setDebugError] = useState("");
  const audioPlayer = useRef<HTMLAudioElement | null>(null);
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

  // Keep the screen awake from the Start tap until the track ends. If the phone
  // sleeps while waiting for the cue, the browser throttles polling and timers
  // and this phone starts late or not at all.
  // Wake Lock needs HTTPS (or localhost), so it is a no-op over http://LAN-IP.
  const keepAwake = playerStatus === "ready" || playerStatus === "playing";

  useEffect(() => {
    if (!keepAwake || !("wakeLock" in navigator)) return;

    let sentinel: WakeLockSentinel | null = null;
    let requesting = false;
    let disposed = false;
    // Re-acquire after a release while visible, but with a delay and a cap so a
    // browser that keeps revoking the lock (power saver) can't cause a tight loop.
    const MAX_RELEASE_RETRIES = 3;
    let releaseRetries = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    async function acquire() {
      // The browser drops the lock whenever the page is hidden (and may drop it
      // while visible, e.g. in power-saver mode); re-request in both cases.
      // `requesting` stops overlapping calls from each taking a lock and leaking one.
      if (disposed || requesting || document.visibilityState !== "visible") return;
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
          if (disposed || document.visibilityState !== "visible") return;
          if (releaseRetries >= MAX_RELEASE_RETRIES) return;
          releaseRetries++;
          retryTimer = setTimeout(acquire, 1000);
        });
      } catch (err) {
        console.warn("Screen wake lock unavailable", err);
      } finally {
        requesting = false;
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
      const res = await fetch("/api/join", { method: "POST" });
      const data = (await res.json()) as JoinResponse;

      if (!res.ok) {
        setDebugError("Could not join orchestra");
        return;
      }

      if (cancelled) return;

      setClientId(data.clientId);
      setBgColor(trackColors[data.track - 1] ?? "#000");
      setPlayTrack(`/track-${data.track}.mp3`);
    }

    join().catch((err) => {
      console.error(err);
      setDebugError("Could not join orchestra");
    });

    return () => {
      cancelled = true;
      if (playTimeout.current) clearTimeout(playTimeout.current);
    };
  }, [trackColors, joinKey]);

  // Start (or resume) the performance audio at the position matching the shared
  // start time. Called by the cue timer, and from a tap when playback was blocked.
  async function startPlayback() {
    const audio = audioPlayer.current;
    if (!audio || localPlayAt.current === null) return;

    audio.muted = false;
    // If the cue arrived late (slow network), the timer fired late (throttled tab)
    // or the user had to tap to resume, skip ahead so this phone lines up.
    const lateSec = (Date.now() - localPlayAt.current) / 1000;
    if (Number.isFinite(audio.duration) && lateSec >= audio.duration) {
      setPlayerStatus("done");
      return;
    }
    audio.currentTime = lateSec > 0.03 ? lateSec : 0;
    setPlayerStatus("playing");

    try {
      await audio.play();
      setDebugError("");
    } catch (err) {
      console.error(err);
      // Don't sit in "playing" (stuck UI + wake lock). A tap gives the browser
      // the user gesture it wants; startPlayback then rejoins at the right spot.
      setPlayerStatus("blocked");
      const name = err instanceof DOMException ? err.name : "";
      setDebugError(
        name === "NotAllowedError"
          ? "The browser blocked playback. Tap to join the music."
          : "Audio could not be played on this device."
      );
    }
  }

  async function play() {
    if (!audioPlayer.current || !clientId || playTrack === "idle") {
      return;
    }

    setDebugError("");

    try {
      const audio = audioPlayer.current;

      // Make sure the browser starts loading the source before the unlock attempt.
      audio.load();

      // Original app behavior: start audio from direct user interaction,
      // then immediately pause it so the later programmatic playback is allowed.
      audio.muted = true;
      await audio.play();

      setPlayerStatus("ready");

      setTimeout(() => {
        if (!audioPlayer.current) return;
        audioPlayer.current.pause();
        audioPlayer.current.currentTime = 0;
        audioPlayer.current.muted = false;
      }, 80);

      const res = await fetch("/api/ready", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId }),
      });
      if (res.status === 404) {
        // Stale client ID (session reset): get a fresh one before retrying.
        setClientId(null);
        setJoinKey((k) => k + 1);
        throw new Error("The session was reset. Tap Start to rejoin.");
      }
      if (!res.ok) throw new Error("Could not register with the orchestra. Please tap Start again.");
    } catch (err) {
      console.error(err);
      // Never leave the phone waiting in "ready" for a cue that cannot arrive
      // (it would also hold the screen wake lock indefinitely).
      setPlayerStatus("idle");

      const audioErrorCode = audioPlayer.current?.error?.code;
      if (audioErrorCode) {
        setDebugError(
          `Audio could not be loaded. Make sure public${playTrack} exists and is a browser-playable mp3.`
        );
      } else {
        setDebugError(err instanceof Error ? err.message : "Audio start failed");
      }
    }
  }

  useEffect(() => {
    if (!clientId || playerStatus !== "ready") return;

    let cancelled = false;

    async function poll() {
      if (cancelled || !clientId || hasScheduledPlay.current) return;

      const requestStart = Date.now();

      try {
        const res = await fetch(`/api/state?clientId=${encodeURIComponent(clientId)}`, {
          cache: "no-store",
        });
        const requestEnd = Date.now();
        const data = (await res.json()) as StateResponse;
        // The effect may have been cleaned up (or another poll acted) while awaiting.
        if (cancelled || hasScheduledPlay.current) return;

        if (res.status === 404) {
          // The server no longer knows this client (MC reset, or a dev-server
          // restart wiped in-memory state). No cue will ever come: join again
          // with a fresh client ID and ask the user to tap Start.
          cancelled = true;
          setClientId(null);
          setPlayerStatus("idle");
          setJoinKey((k) => k + 1);
          setDebugError("The session was reset. Tap Start to rejoin.");
          return;
        }
        if (!res.ok) return;

        // Every poll is a clock sample; refine the offset while waiting for the cue.
        const rtt = requestEnd - requestStart;
        const offset = data.serverNow + rtt / 2 - requestEnd;
        if (!bestClockSample.current || rtt <= bestClockSample.current.rtt) {
          bestClockSample.current = { offset, rtt };
        }

        if (data.message === "play" && data.playAt && !hasScheduledPlay.current) {
          hasScheduledPlay.current = true;

          localPlayAt.current = data.playAt - bestClockSample.current.offset;
          const delay = Math.max(0, localPlayAt.current - Date.now());
          playTimeout.current = setTimeout(startPlayback, delay);
        }
      } catch (err) {
        console.error(err);
      }
    }

    poll();
    const interval = setInterval(poll, POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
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
          // must not move the UI. Only react once the MC's cue has fired.
          onPlay={() => {
            if (hasScheduledPlay.current) setPlayerStatus("playing");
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
        <Grid show={playerStatus === "ready"} />
        <Playing show={playerStatus === "playing"} />
        <Thanks show={playerStatus === "done"} />

        {debugError && <div className="debug-error">{debugError}</div>}
      </header>
    </div>
  );
}
