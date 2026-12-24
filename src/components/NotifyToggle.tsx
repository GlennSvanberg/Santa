import { useEffect, useState } from "react";
import {
  needsIosHomeScreen,
  readNotifyState,
  subscribeToPush,
  unsubscribeFromPush,
  type NotifyUiState,
} from "../lib/push";

const IOS_NOTE =
  "On iPhone: tap Share → Add to Home Screen, then open Santa Radar there to turn on lock-screen alerts.";

export function NotifyToggle() {
  const [state, setState] = useState<NotifyUiState>("off");
  const [busy, setBusy] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void readNotifyState().then((next) => {
      if (!cancelled) setState(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const onClick = async () => {
    setError(null);
    if (state === "denied" || state === "unsupported") return;

    if (needsIosHomeScreen()) {
      setNoteOpen(true);
    }

    setBusy(true);
    try {
      if (state === "on") {
        setState(await unsubscribeFromPush());
        setNoteOpen(false);
        return;
      }
      const next = await subscribeToPush();
      setState(next);
      if (next === "ios-install") setNoteOpen(true);
    } catch {
      setError("Could not update alerts");
      setState(await readNotifyState());
    } finally {
      setBusy(false);
    }
  };

  let label = "Notify Me";
  if (state === "on") label = "Alerts On";
  if (state === "denied") label = "Alerts Blocked";
  if (state === "unsupported") label = "Alerts Unavailable";

  return (
    <div className="notify-wrap">
      <button
        type="button"
        className={`notify-pill ${state === "on" ? "on" : ""}`}
        onClick={() => void onClick()}
        disabled={busy || state === "denied" || state === "unsupported"}
        aria-pressed={state === "on"}
      >
        {state === "on" ? <span className="notify-dot" aria-hidden="true" /> : <BellIcon />}
        <span>{label}</span>
      </button>
      {noteOpen && (
        <p className="notify-note" role="status">
          {IOS_NOTE}{" "}
          <button type="button" className="notify-dismiss" onClick={() => setNoteOpen(false)}>
            Dismiss
          </button>
        </p>
      )}
      {error && <p className="notify-note">{error}</p>}
    </div>
  );
}

function BellIcon() {
  return (
    <svg className="notify-bell" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path
        d="M8 1.6c.4 0 .7.3.7.7v.4c1.8.4 3.1 2 3.1 3.9v2.1l.9 1.6c.2.3 0 .8-.4.8H3.7c-.4 0-.6-.5-.4-.8l.9-1.6V6.6c0-1.9 1.3-3.5 3.1-3.9v-.4c0-.4.3-.7.7-.7Zm-1.6 11.1h3.2c0 .9-.7 1.6-1.6 1.6s-1.6-.7-1.6-1.6Z"
        fill="currentColor"
      />
    </svg>
  );
}
