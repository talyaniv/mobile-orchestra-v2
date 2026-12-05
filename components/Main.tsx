"use client";

import { useEffect, useRef, useState } from "react";
import Start from "./Start";
import Grid from "./Grid";
import Playing from "./Playing";
import Thanks from "./Thanks";

type PlayerStatus = "idle" | "ready" | "playing" | "done";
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
  const [bgColor, setBgColor] = useState("#000");
  const [debugError, setDebugError] = useState("");
  const audioPlayer = useRef<HTMLAudioElement | null>(null);
  const hasScheduledPlay = useRef(false);
  const playTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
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
    let disposed = false;

    async function acquire() {
      // The browser drops the lock whenever the page is hidden; re-request on return.
      if (document.visibilityState !== "visible" || (sentinel && !sentinel.released)) return;
      try {
        const lock = await navigator.wakeLock.request("screen");
        if (disposed) {
          lock.release().catch(() => {});
        } else {
          sentinel = lock;
        }
      } catch (err) {
        console.warn("Screen wake lock unavailable", err);
      }
    }

    acquire();
    document.addEventListener("visibilitychange", acquire);

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", acquire);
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
  }, [trackColors]);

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

      await fetch("/api/ready", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId }),
      });
    } catch (err) {
      console.error(err);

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

        if (!res.ok) return;

        // Every poll is a clock sample; refine the offset while waiting for the cue.
        const rtt = requestEnd - requestStart;
        const offset = data.serverNow + rtt / 2 - requestEnd;
        if (!bestClockSample.current || rtt <= bestClockSample.current.rtt) {
          bestClockSample.current = { offset, rtt };
        }

        if (data.message === "play" && data.playAt && !hasScheduledPlay.current) {
          hasScheduledPlay.current = true;

          const localPlayAt = data.playAt - bestClockSample.current.offset;
          const delay = Math.max(0, localPlayAt - Date.now());

          playTimeout.current = setTimeout(async () => {
            const audio = audioPlayer.current;
            if (!audio) return;
            audio.muted = false;
            // If the cue arrived late (slow network) or the timer fired late
            // (throttled tab), skip ahead so this phone still lines up with the rest.
            const lateMs = Date.now() - localPlayAt;
            audio.currentTime = lateMs > 30 ? lateMs / 1000 : 0;
            setPlayerStatus("playing");
            await audio.play();
          }, delay);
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
        <Grid show={playerStatus === "ready"} />
        <Playing show={playerStatus === "playing"} />
        <Thanks show={playerStatus === "done"} />

        {debugError && <div className="debug-error">{debugError}</div>}
      </header>
    </div>
  );
}
