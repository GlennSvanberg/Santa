import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_DURATION_MS, type TrackerRow } from "./signal.js";

export type SantaDb = {
  getRow: () => TrackerRow;
  start: (durationMs: number, now?: number) => TrackerRow;
  stop: (now?: number) => TrackerRow;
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
      updated_at INTEGER NOT NULL
    );
  `);

  const existing = db.prepare("SELECT id FROM tracker WHERE id = 1").get();
  if (!existing) {
    db.prepare(
      "INSERT INTO tracker (id, active, started_at, duration_ms, updated_at) VALUES (1, 0, NULL, ?, ?)",
    ).run(DEFAULT_DURATION_MS, Date.now());
  }

  const selectStmt = db.prepare(
    "SELECT active, started_at, duration_ms, updated_at FROM tracker WHERE id = 1",
  );
  const startStmt = db.prepare(
    "UPDATE tracker SET active = 1, started_at = ?, duration_ms = ?, updated_at = ? WHERE id = 1",
  );
  const stopStmt = db.prepare(
    "UPDATE tracker SET active = 0, started_at = NULL, updated_at = ? WHERE id = 1",
  );

  function getRow(): TrackerRow {
    const row = selectStmt.get() as
      | {
          active: number | bigint;
          started_at: number | bigint | null;
          duration_ms: number | bigint;
          updated_at: number | bigint;
        }
      | undefined;
    if (!row) {
      return {
        active: false,
        startedAt: null,
        durationMs: DEFAULT_DURATION_MS,
        updatedAt: Date.now(),
      };
    }
    return {
      active: asNumber(row.active) === 1,
      startedAt: row.started_at == null ? null : asNumber(row.started_at),
      durationMs: asNumber(row.duration_ms, DEFAULT_DURATION_MS),
      updatedAt: asNumber(row.updated_at),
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
    close() {
      db.close();
    },
  };
}
