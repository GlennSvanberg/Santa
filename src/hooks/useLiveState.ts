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
  location: "north_pole",
};

const SSE_STALE_MS = 3000;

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
    let staleWatchTimer: number | null = null;
    let lastEventAt = Date.now();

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
        if (es?.readyState === EventSource.OPEN && Date.now() - lastEventAt <= SSE_STALE_MS) {
          setConnectedVia("sse");
        } else {
          setConnectedVia("poll");
        }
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

    const onSseState = (data: LiveState) => {
      lastEventAt = Date.now();
      apply(data);
      setConnectedVia("sse");
      stopPoll();
    };

    const checkSseStale = () => {
      if (closed || es?.readyState !== EventSource.OPEN) return;
      if (Date.now() - lastEventAt > SSE_STALE_MS) startPoll();
    };

    const connect = () => {
      if (closed) return;
      es?.close();
      es = new EventSource("/api/stream");
      lastEventAt = Date.now();
      es.addEventListener("state", (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data) as LiveState;
          onSseState(data);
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

    void poll();
    connect();
    staleWatchTimer = window.setInterval(checkSseStale, 500);

    const onVisible = () => {
      if (document.visibilityState === "visible") void poll();
    };
    const onOnline = () => void poll();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);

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
      if (staleWatchTimer != null) window.clearInterval(staleWatchTimer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
      cancelAnimationFrame(raf);
    };
  }, []);

  return { server, signal, connectedVia };
}