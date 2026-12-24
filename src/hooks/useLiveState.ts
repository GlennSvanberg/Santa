import { useEffect, useRef, useState } from "react";
import { interpolateSignal } from "../lib/status";
import type { LiveState } from "../lib/types";

const EMPTY: LiveState = {
  active: false,
  teaser: false,
  signal: 0,
  phase: "scanning",
  label: "SCANNING...",
  startedAt: null,
  durationMs: 60_000,
  elapsedMs: 0,
  remainingMs: 0,
  serverTime: Date.now(),
  connected: 0,
  teaserStartedAt: null,
  teaserDurationMs: 0,
  teaserPeak: 0,
  teaserFadeMs: 0,
  nextTeaserAt: null,
};

export function useLiveState() {
  const [server, setServer] = useState<LiveState>(EMPTY);
  const [signal, setSignal] = useState(0);
  const [connectedVia, setConnectedVia] = useState<"sse" | "poll" | "idle">("idle");
  const offsetRef = useRef(0);
  const serverRef = useRef(server);
  serverRef.current = server;

  useEffect(() => {
    let closed = false;
    let es: EventSource | null = null;
    let pollTimer: number | null = null;
    let retryTimer: number | null = null;

    const apply = (next: LiveState) => {
      if (closed) return;
      offsetRef.current = next.serverTime - Date.now();
      setServer(next);
    };

    const poll = async () => {
      try {
        const res = await fetch("/api/state", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as LiveState;
        apply(data);
        setConnectedVia("poll");
      } catch {
        /* keep last known state */
      }
    };

    const startPoll = () => {
      if (pollTimer != null) return;
      void poll();
      pollTimer = window.setInterval(() => void poll(), 1000);
    };

    const stopPoll = () => {
      if (pollTimer != null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const connect = () => {
      if (closed) return;
      es = new EventSource("/api/stream");
      es.addEventListener("state", (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data) as LiveState;
          apply(data);
          setConnectedVia("sse");
          stopPoll();
        } catch {
          /* ignore malformed */
        }
      });
      es.onerror = () => {
        es?.close();
        es = null;
        startPoll();
        if (retryTimer == null) {
          retryTimer = window.setTimeout(() => {
            retryTimer = null;
            connect();
          }, 2500);
        }
      };
    };

    connect();

    let raf = 0;
    const loop = () => {
      const current = serverRef.current;
      setSignal(interpolateSignal(current, Date.now(), offsetRef.current));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      closed = true;
      es?.close();
      stopPoll();
      if (retryTimer != null) window.clearTimeout(retryTimer);
      cancelAnimationFrame(raf);
    };
  }, []);

  return { server, signal, connectedVia };
}
