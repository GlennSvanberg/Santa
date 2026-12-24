import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { RadarScope } from "../components/RadarScope";
import { SantaLocationPill } from "../components/SantaLocationPill";
import { formatClock, interpolateSignal, statusFor } from "../lib/status";
import type { LiveState, SantaLocation } from "../lib/types";

const PRESETS = [
  { label: "30 s", ms: 30_000 },
  { label: "60 s", ms: 60_000 },
  { label: "120 s", ms: 120_000 },
  { label: "180 s", ms: 180_000 },
];

type TeaserMode = "far" | "close" | "high" | "extra_high";

type AdminStatus = LiveState & {
  updatedAt?: number;
  setupError?: string | null;
  pushSubscribers?: number;
  teaserMode?: TeaserMode;
};

const TEASER_MODES: Array<{ mode: TeaserMode; label: string }> = [
  { mode: "far", label: "Far (0–19%)" },
  { mode: "close", label: "Closer (0–45%)" },
  { mode: "high", label: "High (30–60%)" },
  { mode: "extra_high", label: "Extra High (50–80%)" },
];

const SANTA_LOCATIONS: Array<{ location: SantaLocation; label: string }> = [
  { location: "north_pole", label: "North Pole" },
  { location: "human_world", label: "Human World" },
];

export function AdminPage() {
  const [password, setPassword] = useState("");
  const [authed, setAuthed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [durationMs, setDurationMs] = useState(60_000);
  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [now, setNow] = useState(Date.now());
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const teaserMode: TeaserMode =
    status?.teaserMode === "extra_high"
      ? "extra_high"
      : status?.teaserMode === "high"
        ? "high"
        : status?.teaserMode === "close"
          ? "close"
          : "far";
  const santaLocation: SantaLocation = status?.location === "human_world" ? "human_world" : "north_pole";

  const refresh = useCallback(async () => {
    const res = await fetch("/api/admin/status", { credentials: "include", cache: "no-store" });
    if (res.status === 401) {
      setAuthed(false);
      setStatus(null);
      return;
    }
    if (res.status === 503) {
      const body = (await res.json()) as { error?: string };
      setError(body.error || "Admin is not configured.");
      setAuthed(false);
      return;
    }
    if (!res.ok) return;
    const data = (await res.json()) as AdminStatus;
    setStatus(data);
    setAuthed(true);
    setError(null);
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const sessionRes = await fetch("/api/admin/session", { credentials: "include", cache: "no-store" });
        const session = (await sessionRes.json()) as { authenticated?: boolean; setupError?: string | null };
        if (session.setupError) {
          setError(session.setupError);
          setAuthed(false);
          return;
        }
        if (session.authenticated) await refresh();
      } catch {
        setError("Network error");
      }
    })();
  }, [refresh]);

  useEffect(() => {
    if (!authed) return;
    const id = window.setInterval(() => {
      void refresh();
      setNow(Date.now());
    }, 400);
    return () => window.clearInterval(id);
  }, [authed, refresh]);

  const liveSignal = useMemo(() => {
    if (!status) return 0;
    return interpolateSignal(status, now, status.serverTime - now);
  }, [status, now]);

  const copy = statusFor(Boolean(status?.active), Boolean(status?.teaser) || (!status?.active && liveSignal >= 8), liveSignal);

  const onLogin = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(body.error || "Could not sign in");
        return;
      }
      setPassword("");
      await refresh();
    } catch {
      setError("Network error");
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/start", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ durationMs }),
      });
      if (res.status === 401) setAuthed(false);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/stop", { method: "POST", credentials: "include" });
      if (res.status === 401) setAuthed(false);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    await fetch("/api/admin/logout", { method: "POST", credentials: "include" });
    setAuthed(false);
    setStatus(null);
  };

  const setStandbySignal = async (mode: TeaserMode) => {
    if (mode === teaserMode) return;
    setBusy(true);
    try {
      const res = await fetch("/api/admin/teaser-mode", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      if (res.status === 401) setAuthed(false);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const setSantaLocation = async (location: SantaLocation) => {
    if (location === santaLocation) return;
    setBusy(true);
    try {
      const res = await fetch("/api/admin/location", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ location }),
      });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.ok) {
        const data = (await res.json()) as AdminStatus;
        setStatus(data);
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const sendTestAlert = async () => {
    setTestBusy(true);
    setTestResult(null);
    try {
      const res = await fetch("/api/admin/test-push", { method: "POST", credentials: "include" });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      const body = (await res.json()) as { sent?: number; error?: string };
      if (!res.ok) {
        setTestResult(body.error || "Could not send test alert");
        return;
      }
      const n = body.sent ?? 0;
      setTestResult(`Sent to ${n} device(s)`);
      await refresh();
    } catch {
      setTestResult("Could not send test alert");
    } finally {
      setTestBusy(false);
    }
  };

  if (!authed) {
    return (
      <div className="admin-shell">
        <form className="admin-card" onSubmit={(e) => void onLogin(e)}>
          <p className="eyebrow">NORTH POLE LAB</p>
          <h1>Admin Login</h1>
          <p className="admin-lead">Santa Radar · MODEL NP-2026</p>
          <label className="admin-label" htmlFor="password">
            Password
          </label>
          <input
            id="password"
            className="admin-input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          {error && <p className="admin-error">{error}</p>}
          <button className="hw-btn admin-submit" type="submit" disabled={busy}>
            Sign In
          </button>
        </form>
      </div>
    );
  }

  const elapsed =
    status?.active && status.startedAt != null ? Math.max(0, now + (status.serverTime - now) - status.startedAt) : 0;
  const remaining = status?.active ? Math.max(0, (status.durationMs ?? 0) - elapsed) : 0;
  const modeLabel = status?.active
    ? "ACTIVE RAMP"
    : teaserMode === "extra_high"
      ? "Standby · Extra High (50–80%)"
      : teaserMode === "high"
        ? "Standby · High (30–60%)"
        : teaserMode === "close"
          ? "Standby · Closer (0–45%)"
          : "Standby · Far (0–19%)";
  const idleHint =
    teaserMode === "extra_high"
      ? "Idle — extra high standby signal"
      : teaserMode === "high"
        ? "Idle — high standby signal"
        : status?.teaser
          ? "Idle — occasional teaser blip right now"
          : "Idle — next teaser soon";
  const previewAlert = liveSignal >= 65;

  return (
    <div className="admin-shell">
      <div className="admin-panel">
        <header className="admin-top">
          <div>
            <p className="eyebrow">NORTH POLE LAB</p>
            <h1>Admin Panel</h1>
          </div>
          <button type="button" className="text-btn" onClick={() => void logout()}>
            Sign Out
          </button>
        </header>

        <p className={`mode-pill ${status?.active ? "live" : ""}`}>{modeLabel}</p>
        {!status?.active && <p className="idle-hint">{idleHint}</p>}

        <section className={`preview-card ${previewAlert ? "alert-upper" : ""}`}>
          <p className="preview-kicker">Kids' screen right now</p>
          {status && <SantaLocationPill location={status.location} className="preview-location" />}
          <div className="preview-radar">
            <RadarScope signal={liveSignal} active={Boolean(status?.active)} teaser={Boolean(status?.teaser)} />
          </div>
          <p className="preview-pct">{Math.round(liveSignal)}%</p>
          <p className="status-label compact">{copy.label}</p>
          <p className="status-detail">{copy.detail}</p>
          <dl className="preview-stats">
            <div>
              <dt>Elapsed</dt>
              <dd>{status?.active ? formatClock(elapsed) : "0:00"}</dd>
            </div>
            <div>
              <dt>Left</dt>
              <dd>{status?.active ? (remaining <= 0 ? "HOLDING" : formatClock(remaining)) : "—"}</dd>
            </div>
            <div>
              <dt>Connected devices</dt>
              <dd>{status?.connected ?? 0}</dd>
            </div>
          </dl>
          <p className="alerts-line">Alerts: {status?.pushSubscribers ?? 0} device(s)</p>
          <button
            type="button"
            className="test-alert-btn"
            onClick={() => void sendTestAlert()}
            disabled={testBusy || (status?.pushSubscribers ?? 0) === 0}
          >
            Send Test Alert
          </button>
          {testResult && <p className="alerts-result">{testResult}</p>}
        </section>

        <section className="admin-controls">
          <p className="admin-label">Santa location</p>
          <div className="preset-row two">
            {SANTA_LOCATIONS.map((option) => (
              <button
                key={option.location}
                type="button"
                className={`preset ${santaLocation === option.location ? "selected" : ""}`}
                onClick={() => void setSantaLocation(option.location)}
                disabled={busy}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p className="admin-label ramp-label">Standby signal</p>
          <div className="preset-row four">
            {TEASER_MODES.map((option) => (
              <button
                key={option.mode}
                type="button"
                className={`preset ${teaserMode === option.mode ? "selected" : ""}`}
                onClick={() => void setStandbySignal(option.mode)}
                disabled={busy}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p className="standby-help">Alerts still fire only on real START (&gt;20%)</p>
          <p className="admin-label ramp-label">Ramp duration</p>
          <div className="preset-row">
            {PRESETS.map((p) => (
              <button
                key={p.ms}
                type="button"
                className={`preset ${durationMs === p.ms ? "selected" : ""}`}
                onClick={() => setDurationMs(p.ms)}
                disabled={Boolean(status?.active)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <button type="button" className="hw-btn start-btn" onClick={() => void start()} disabled={busy || Boolean(status?.active)}>
            Start
          </button>
          <button type="button" className="hw-btn stop-btn" onClick={() => void stop()} disabled={busy || !status?.active}>
            Stop
          </button>
        </section>
      </div>
    </div>
  );
}
