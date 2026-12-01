// Storage guard (M4-09): the process-wide verdict "may we still write save data?" for the free Neon database. The daily
// maintenance job measures the database and feeds `update`; writers ask `assertWritable` (room checkpoints) or read `level`
// (REST: contract creation and solo checkpoint uploads answer 507 STORAGE_FULL; /readyz reports it).
//
// Fail-open before the first measurement and when a measurement fails: a database we cannot measure is handled by the
// outage policy (StorageLink), not by pretending it is full. Reads, leases, accounts and Solo play are never refused here:
// Solo saves are local first (the browser keeps its own checkpoint), so a refused upload only delays cloud sync.
// Hot-path cost: one string comparison, no I/O.

import {
  MIB,
  NEON_FREE_STORAGE_LIMIT_BYTES,
  storageLevelFor,
  storageThresholds,
  type StorageLevel,
  type StorageThresholds,
} from "@moon-cleanup/db";

/** Typed refusal of a write because the database is near its limit. `code` is the REST error code of the same condition. */
export class StorageFullError extends Error {
  readonly code = "STORAGE_FULL";
  readonly level: StorageLevel;
  constructor(level: StorageLevel) {
    super("storage is full: new writes are paused");
    this.name = "StorageFullError";
    this.level = level;
  }
}

export function isStorageFullError(error: unknown): error is StorageFullError {
  return error instanceof StorageFullError;
}

export interface StorageGuardOptions {
  /** Storage limit of the database plan in bytes (default Neon Free, 512 MiB). */
  readonly limitBytes?: number;
  /** Called when the level changes (log / alert). */
  readonly onChange?: (level: StorageLevel, info: { usedBytes: number; previous: StorageLevel }) => void;
}

/** Narrow port the room store depends on (a test double needs only this). */
export interface WriteGate {
  assertWritable(): void;
}

export class StorageGuard implements WriteGate {
  readonly thresholds: StorageThresholds;
  private _level: StorageLevel = "ok";
  private _usedBytes = 0;
  private readonly onChange: StorageGuardOptions["onChange"];
  /** Writes refused since boot (ops). */
  refusals = 0;

  constructor(options: StorageGuardOptions = {}) {
    this.thresholds = storageThresholds(options.limitBytes ?? NEON_FREE_STORAGE_LIMIT_BYTES);
    this.onChange = options.onChange;
  }

  get level(): StorageLevel {
    return this._level;
  }

  /** Last measured database size in bytes (0 before the first measurement). */
  get usedBytes(): number {
    return this._usedBytes;
  }

  /** True when new writes must be refused (`full` and `emergency`). */
  get refusesWrites(): boolean {
    return this._level === "full" || this._level === "emergency";
  }

  /** Records a measurement and returns the resulting level. */
  update(usedBytes: number): StorageLevel {
    this._usedBytes = Math.max(0, usedBytes);
    const previous = this._level;
    this._level = storageLevelFor(this._usedBytes, this.thresholds);
    if (this._level !== previous) this.onChange?.(this._level, { usedBytes: this._usedBytes, previous });
    return this._level;
  }

  /** Throws `StorageFullError` (and counts it) when writes are refused. Never throws otherwise. */
  assertWritable(): void {
    if (!this.refusesWrites) return;
    this.refusals++;
    throw new StorageFullError(this._level);
  }

  /** Human text for logs: `412.0 MiB (full)`. */
  describe(): string {
    return `${(this._usedBytes / MIB).toFixed(1)} MiB (${this._level})`;
  }
}
