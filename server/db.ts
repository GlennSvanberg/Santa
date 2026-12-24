import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_DURATION_MS, normalizeTeaserMode, type TeaserMode, type TrackerRow } from "./signal.js";

export type SantaDb = {
  getRow: () => TrackerRow;
  start: (durationMs: number, now?: number) => TrackerRow;
  stop: (now?: number) => TrackerRow;
  setTeaserMode: (mode: TeaserMode, now?: number) => TrackerRow;
  close: () => void;
};

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function asTeaserMode(value: unknown): TeaserMode {
  return normalizeTeaserMode(value) ?? "far";
}

function migrateTracker(db: DatabaseSync) {
  const columns = db.prepare("PRAGMA table_info(tracker)").all() as Array<{ name?: string }>;
  const names = new Set(columns.map((col) => col.name));
  if (!names.has("teaser_mode")) {
    db.exec("ALTER TABLE tracker ADD COLUMN teaser_mode TEXT NOT NULL DEFAULT 'far'");
  }
}

export function openDb(dataDir: string): SantaDb {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "santa.db");
  const db = new DatabaseSync(file);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS tracker (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      active INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER,
      duration_ms INTEGER NOT NULL DEFAULT ${DEFAULT_DURATION_MS},
      teaser_mode TEXT NOT NULL DEFAULT 'far',
      updated_at INTEGER NOT NULL
    );
  `);

  migrateTracker(db);

  const existing = db.prepare("SELECT id FROM tracker WHERE id = 1").get();
  if (!existing) {
    db.prepare(
      "INSERT INTO tracker (id, active, started_at, duration_ms, teaser_mode, updated_at) VALUES (1, 0, NULL, ?, 'far', ?)",
    ).run(DEFAULT_DURATION_MS, Date.now());
  }

  const selectStmt = db.prepare(
    "SELECT active, started_at, duration_ms, teaser_mode, updated_at FROM tracker WHERE id = 1",
  );
  const startStmt = db.prepare(
    "UPDATE tracker SET active = 1, started_at = ?, duration_ms = ?, updated_at = ? WHERE id = 1",
  );
  const stopStmt = db.prepare(
    "UPDATE tracker SET active = 0, started_at = NULL, updated_at = ? WHERE id = 1",
  );
  const teaserModeStmt = db.prepare(
    "UPDATE tracker SET teaser_mode = ?, updated_at = ? WHERE id = 1",
  );

  function getRow(): TrackerRow {
    const row = selectStmt.get() as
      | {
          active: number | bigint;
          started_at: number | bigint | null;
          duration_ms: number | bigint;
          teaser_mode: string | null;
          updated_at: number | bigint;
        }
      | undefined;
    if (!row) {
      return {
        active: false,
        startedAt: null,
        durationMs: DEFAULT_DURATION_MS,
        updatedAt: Date.now(),
        teaserMode: "far",
      };
    }
    return {
      active: asNumber(row.active) === 1,
      startedAt: row.started_at == null ? null : asNumber(row.started_at),
      durationMs: asNumber(row.duration_ms, DEFAULT_DURATION_MS),
      updatedAt: asNumber(row.updated_at),
      teaserMode: asTeaserMode(row.teaser_mode),
    };
  }

  return {
    getRow,
    start(durationMs: number, now = Date.now()) {
      startStmt.run(now, durationMs, now);
      return getRow();
    },
    stop(now = Date.now()) {
      stopStmt.run(now);
      return getRow();
    },
    setTeaserMode(mode: TeaserMode, now = Date.now()) {
      teaserModeStmt.run(mode, now);
      return getRow();
    },
    close() {
      db.close();
    },
  };
}
