const SW_PATH = "/sw.js";

export type NotifyUiState = "unsupported" | "ios-install" | "denied" | "off" | "on";

function isIosDevice(): boolean {
  const ua = navigator.userAgent || "";
  const iOS = /iPad|iPhone|iPod/.test(ua);
  const iPadOs = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return iOS || iPadOs;
}

export function isStandaloneDisplay(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia("(display-mode: standalone)").matches || nav.standalone === true;
}

export function notificationsSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    notificationsSupported()
  );
}

export function needsIosHomeScreen(): boolean {
  return isIosDevice() && !isStandaloneDisplay();
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

export async function registerPushWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  return navigator.serviceWorker.register(SW_PATH, { scope: "/" });
}

export async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration(SW_PATH);
  if (!reg) return null;
  return reg.pushManager.getSubscription();
}

export async function readNotifyState(): Promise<NotifyUiState> {
  if (needsIosHomeScreen() && !pushSupported()) return "ios-install";
  if (!notificationsSupported() && !pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  try {
    const sub = await currentPushSubscription();
    if (sub) return "on";
  } catch {
    /* fall through */
  }
  if (needsIosHomeScreen()) return "ios-install";
  if (!pushSupported() && Notification.permission !== "granted") return "unsupported";
  return "off";
}

async function fetchPublicKey(): Promise<string> {
  const res = await fetch("/api/push/public-key", { cache: "no-store" });
  if (!res.ok) throw new Error("Could not load push key");
  const body = (await res.json()) as { publicKey?: string };
  if (!body.publicKey) throw new Error("Missing push key");
  return body.publicKey;
}

export async function subscribeToPush(): Promise<NotifyUiState> {
  if (needsIosHomeScreen() && !pushSupported()) return "ios-install";
  if (!notificationsSupported()) return needsIosHomeScreen() ? "ios-install" : "unsupported";

  const permission = await Notification.requestPermission();
  if (permission === "denied") return "denied";
  if (permission !== "granted") return "off";

  if (!pushSupported()) {
    return needsIosHomeScreen() ? "ios-install" : "off";
  }

  const reg = (await registerPushWorker()) ?? (await navigator.serviceWorker.ready);
  const publicKey = await fetchPublicKey();
  const subscription = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
  });
  const json = subscription.toJSON();
  const res = await fetch("/api/push/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      endpoint: json.endpoint,
      keys: json.keys,
    }),
  });
  if (!res.ok) throw new Error("Could not save subscription");
  return "on";
}

export async function unsubscribeFromPush(): Promise<NotifyUiState> {
  const sub = await currentPushSubscription();
  if (sub) {
    try {
      await fetch("/api/push/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      });
    } catch {
      /* still drop the local subscription */
    }
    try {
      await sub.unsubscribe();
    } catch {
      /* ignore */
    }
  }
  return readNotifyState();
}

export async function hasActivePushSubscription(): Promise<boolean> {
  try {
    return Boolean(await currentPushSubscription());
  } catch {
    return false;
  }
}

export function showForegroundAlert(title: string, body: string, tag: string) {
  if (!notificationsSupported() || Notification.permission !== "granted") return;
  try {
    new Notification(title, {
      body,
      icon: "/icons/icon-192.png",
      tag,
    });
  } catch {
    /* some browsers require a service worker for Notification */
  }
}
