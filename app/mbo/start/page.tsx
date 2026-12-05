"use client";

import { FormEvent, useRef, useState } from "react";

export default function StartPage() {
  const [pass, setPass] = useState("");
  const [message, setMessage] = useState("");
  // Disables both buttons while a request is in flight so a double click
  // can't send two start cues (or a start racing a reset).
  // The ref is the real guard (set synchronously, so two submits in the same
  // frame can't both pass); the state only drives the disabled attribute.
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);

  async function send(endpoint: "/api/start" | "/api/reset", okMessage: string, errorMessage: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage("");

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pass }),
      });
      setMessage(res.ok ? okMessage : errorMessage);
    } catch (err) {
      console.error(err);
      setMessage(`${errorMessage} (network)`);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    send("/api/start", "ok", "error");
  }

  return (
    <div className="mc-page">
      <form method="POST" onSubmit={submit}>
        <div>
          pass:{" "}
          <input
            name="pass"
            type="password"
            autoComplete="current-password"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
          />
        </div>
        <button type="submit" disabled={busy}>
          ok
        </button>
        <button type="button" disabled={busy} onClick={() => send("/api/reset", "reset", "reset error")}>
          reset
        </button>
      </form>
      {message && <div>{message}</div>}
    </div>
  );
}
