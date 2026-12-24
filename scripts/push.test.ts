import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "../server/db.ts";
import { computeSignal } from "../server/signal.ts";
import {
  ALERT_SIGNAL_THRESHOLD,
  loadVapidKeys,
  maybeNotifyRamp,
  openPushStore,
  shouldNotifyRamp,
  validatePushSubscription,
} from "../server/push.ts";
import { DEFAULTS } from "../server/teaser.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "santa-push-"));
}

function rampAt(startedAt: number, durationMs: number, signalTarget: "below" | "above") {
  const row = { active: true, startedAt, durationMs, updatedAt: startedAt };
  // Search a timestamp whose live ramp signal sits on the requested side of 20%.
  for (let elapsed = 0; elapsed <= durationMs; elapsed += 50) {
    const now = startedAt + elapsed;
    const signal = computeSignal(row, now);
    if (signalTarget === "below" && signal > 0 && signal <= ALERT_SIGNAL_THRESHOLD) {
      return { row, now, signal };
    }
    if (signalTarget === "above" && signal > ALERT_SIGNAL_THRESHOLD && signal < 100) {
      return { row, now, signal };
    }
  }
  throw new Error(`could not find ${signalTarget}-threshold ramp sample`);
}

async function main() {
  assert(DEFAULTS.peakMin === 11, `peakMin should be 11, got ${DEFAULTS.peakMin}`);
  assert(DEFAULTS.peakMax === 19, `peakMax should be 19, got ${DEFAULTS.peakMax}`);
  assert(DEFAULTS.peakMax <= 19, "teaser peakMax must stay <= 19");
  assert(ALERT_SIGNAL_THRESHOLD === 20, "alert threshold is 20%");

  const vapidDir = tempDir();
  const first = loadVapidKeys(vapidDir, {});
  assert(first.publicKey.length > 20, "generated public key");
  assert(first.privateKey.length > 20, "generated private key");
  assert(first.subject === "mailto:admin@santa.glennsvanberg.se", `default subject, got ${first.subject}`);
  const vapidFile = path.join(vapidDir, "vapid.json");
  assert(fs.existsSync(vapidFile), "vapid.json persisted");
  const mode = fs.statSync(vapidFile).mode & 0o777;
  assert(mode === 0o600, `vapid.json mode 0600, got ${mode.toString(8)}`);
  const stored = JSON.parse(fs.readFileSync(vapidFile, "utf8")) as { publicKey: string; privateKey: string };
  assert(stored.publicKey === first.publicKey, "stored public key matches");
  assert(stored.privateKey === first.privateKey, "stored private key matches");
  const second = loadVapidKeys(vapidDir, {});
  assert(second.publicKey === first.publicKey, "reload keeps public key");
  assert(second.privateKey === first.privateKey, "reload keeps private key");
  const fromEnv = loadVapidKeys(vapidDir, {
    VAPID_PUBLIC_KEY: "env-public-key-value-aaaaaaaaaaaaaaaa",
    VAPID_PRIVATE_KEY: "env-private-key-value-bbbbbbbbbbbbbbbb",
    VAPID_SUBJECT: "mailto:ops@example.com",
  });
  assert(fromEnv.publicKey === "env-public-key-value-aaaaaaaaaaaaaaaa", "env public key wins");
  assert(fromEnv.privateKey === "env-private-key-value-bbbbbbbbbbbbbbbb", "env private key wins");
  assert(fromEnv.subject === "mailto:ops@example.com", "env subject wins");
  fs.rmSync(vapidDir, { recursive: true, force: true });

  const dataDir = tempDir();
  const tracker = openDb(dataDir);
  tracker.start(60_000, 1_700_000_000_000);
  tracker.close();

  const store = openPushStore(dataDir);
  assert(store.countSubscriptions() === 0, "fresh db has no subscribers");
  store.upsertSubscription({
    endpoint: "https://push.example/sub-1",
    p256dh: "p256dh-one",
    auth: "auth-one",
    userAgent: "TestAgent/1.0",
  });
  assert(store.countSubscriptions() === 1, "upsert inserts");
  store.upsertSubscription({
    endpoint: "https://push.example/sub-1",
    p256dh: "p256dh-two",
    auth: "auth-two",
    userAgent: "TestAgent/2.0",
  });
  const listed = store.listSubscriptions();
  assert(listed.length === 1, "upsert replaces same endpoint");
  assert(listed[0]?.keys.p256dh === "p256dh-two", "upsert updates p256dh");
  assert(listed[0]?.keys.auth === "auth-two", "upsert updates auth");
  store.upsertSubscription({
    endpoint: "https://push.example/sub-2",
    p256dh: "p256dh-b",
    auth: "auth-b",
  });
  assert(store.countSubscriptions() === 2, "second subscriber");
  assert(store.removeSubscription("https://push.example/sub-1") === true, "delete existing");
  assert(store.countSubscriptions() === 1, "one remains after delete");
  assert(store.removeSubscription("https://push.example/missing") === false, "delete missing is false");
  store.close();

  const reopened = openPushStore(dataDir);
  assert(reopened.countSubscriptions() === 1, "subscriptions survive reopen");
  assert(reopened.getNotifiedStartedAt() == null, "notified_started_at starts empty");
  reopened.setNotifiedStartedAt(1_700_000_000_000);
  reopened.close();
  const afterMeta = openPushStore(dataDir);
  assert(afterMeta.getNotifiedStartedAt() === 1_700_000_000_000, "notified_started_at survives reopen");
  afterMeta.close();
  fs.rmSync(dataDir, { recursive: true, force: true });

  const startedAt = 5_000_000;
  const below = rampAt(startedAt, 10_000, "below");
  const above = rampAt(startedAt, 10_000, "above");
  assert(below.signal <= 20, `below sample ${below.signal}`);
  assert(above.signal > 20, `above sample ${above.signal}`);

  assert(
    shouldNotifyRamp(below.row, below.now, null) === false,
    "does not fire when active && signal <= 20",
  );
  assert(
    shouldNotifyRamp(above.row, above.now, null) === true,
    "fires when active && signal > 20 and not yet notified",
  );
  assert(
    shouldNotifyRamp(above.row, above.now, startedAt) === false,
    "does not fire twice for the same startedAt",
  );
  assert(
    shouldNotifyRamp({ active: false, startedAt: null, durationMs: 10_000, updatedAt: startedAt }, above.now, null) ===
      false,
    "does not fire on idle teasers",
  );
  assert(
    shouldNotifyRamp(
      { active: true, startedAt: startedAt + 50_000, durationMs: 10_000, updatedAt: startedAt + 50_000 },
      startedAt + 50_000 + 4_000,
      startedAt,
    ) === true,
    "resets on new startedAt",
  );

  const notifyDir = tempDir();
  const notifyStore = openPushStore(notifyDir);
  let sends = 0;
  const send = async () => {
    sends += 1;
    return { sent: 0, removed: 0, total: 0 };
  };
  const firstNotify = await maybeNotifyRamp(notifyStore, above.row, above.now, send);
  assert(firstNotify === true, "maybeNotifyRamp fires once");
  assert(notifyStore.getNotifiedStartedAt() === startedAt, "persists notified_started_at before/at send");
  const secondNotify = await maybeNotifyRamp(notifyStore, above.row, above.now, send);
  assert(secondNotify === false, "maybeNotifyRamp does not fire again");
  const idleNotify = await maybeNotifyRamp(
    notifyStore,
    { active: false, startedAt: null, durationMs: 10_000, updatedAt: startedAt },
    above.now,
    send,
  );
  assert(idleNotify === false, "maybeNotifyRamp ignores idle");
  const belowNotify = await maybeNotifyRamp(notifyStore, below.row, below.now, send);
  assert(belowNotify === false, "maybeNotifyRamp ignores signal <= 20");
  assert(sends === 1, `send called once, got ${sends}`);
  notifyStore.close();
  fs.rmSync(notifyDir, { recursive: true, force: true });

  const good = validatePushSubscription({
    endpoint: "https://fcm.googleapis.com/fcm/send/abc",
    keys: { p256dh: "abcd", auth: "efgh" },
  });
  assert(good.ok === true, "valid subscription accepted");
  const httpEndpoint = validatePushSubscription({
    endpoint: "http://insecure.example/push",
    keys: { p256dh: "abcd", auth: "efgh" },
  });
  assert(httpEndpoint.ok === false, "http endpoint rejected");
  const missingKeys = validatePushSubscription({ endpoint: "https://push.example/x" });
  assert(missingKeys.ok === false, "missing keys rejected");
  const huge = validatePushSubscription({
    endpoint: `https://push.example/${"a".repeat(3000)}`,
    keys: { p256dh: "abcd", auth: "efgh" },
  });
  assert(huge.ok === false, "overlong endpoint rejected");

  console.log("push tests ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
