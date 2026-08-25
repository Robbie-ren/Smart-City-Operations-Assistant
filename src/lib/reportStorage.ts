/**
 * Disk persistence for runtime reports, using JSON files — no database.
 *
 * Without this the store is process memory, which means a server restart loses
 * every incident filed through either report form. That is fine for a smoke
 * test and confusing for anyone actually using the app: the incident survives a
 * page refresh, then vanishes the next time the server is restarted, which
 * looks like data loss rather than a design limit.
 *
 * Two files, so the record file stays readable:
 *
 *   .data/reports.json   the records — incidents filed at runtime and citizen
 *                        complaints, without any image data
 *   .data/photos.json    { "INC-2002": "data:image/jpeg;base64,..." }
 *
 * Writes are atomic (temp file, then rename) so a process killed mid-write
 * cannot leave a half-written file that fails to parse on the next start.
 *
 * On a read-only filesystem — Vercel's, notably — every write fails. That is
 * caught, reported once, and the store carries on in memory exactly as it did
 * before. Persistence is a local-development convenience, not a promise the
 * deployed app can keep.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Overridable so the test suite can point at a scratch directory. Without that
 * escape hatch, `resetReportedIncidents()` in a unit test would persist an
 * empty store over whatever the developer had actually filed — tests would
 * silently delete real data every time they ran.
 */
const DATA_DIR = process.env.SMART_CITY_DATA_DIR ?? join(process.cwd(), ".data");
const REPORTS_FILE = join(DATA_DIR, "reports.json");
const PHOTOS_FILE = join(DATA_DIR, "photos.json");

/** Bumped if the record shape ever changes; a mismatch is discarded, not migrated. */
const SCHEMA_VERSION = 1;

export interface PersistedShape<R, C> {
  version: number;
  saved_at: string;
  reports: R[];
  nextId: number;
  citizenReports: C[];
  nextCitizenId: number;
}

/** Photos keyed by the id of the record that owns them. */
export type PhotoMap = Record<string, string>;

let writable = true;
let warned = false;

function reportUnwritable(err: unknown): void {
  writable = false;
  if (warned) return;
  warned = true;
  console.warn(
    `[reportStorage] Cannot write ${DATA_DIR} (${(err as Error).message}). ` +
      "Reports will be kept in memory only and lost when this server stops."
  );
}

function writeAtomic(path: string, contents: string): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, contents, "utf8");
  renameSync(temp, path);
}

function readJson<T>(path: string): T | null {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (err) {
    // A corrupt file must not take the whole app down. Starting empty is the
    // right failure: the seed data is intact and only runtime reports are lost.
    console.warn(`[reportStorage] Ignoring unreadable ${path}: ${(err as Error).message}`);
    return null;
  }
}

export function loadPersisted<R, C>(): {
  state: PersistedShape<R, C> | null;
  photos: PhotoMap;
} {
  const state = readJson<PersistedShape<R, C>>(REPORTS_FILE);

  if (state && state.version !== SCHEMA_VERSION) {
    console.warn(
      `[reportStorage] ${REPORTS_FILE} is version ${state.version}, expected ${SCHEMA_VERSION}. Starting empty.`
    );
    return { state: null, photos: {} };
  }

  return { state, photos: readJson<PhotoMap>(PHOTOS_FILE) ?? {} };
}

export function savePersisted<R, C>(
  state: Omit<PersistedShape<R, C>, "version" | "saved_at">,
  photos: PhotoMap
): void {
  if (!writable) return;

  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });

    const payload: PersistedShape<R, C> = {
      version: SCHEMA_VERSION,
      saved_at: new Date().toISOString(),
      ...state,
    };

    writeAtomic(REPORTS_FILE, `${JSON.stringify(payload, null, 2)}\n`);
    // Photos are written separately and unformatted: one long base64 string per
    // key gains nothing from indentation and the file is not meant to be read.
    writeAtomic(PHOTOS_FILE, JSON.stringify(photos));
  } catch (err) {
    reportUnwritable(err);
  }
}

/** Whether persistence is actually working, for the UI to be honest about it. */
export function storageWritable(): boolean {
  return writable;
}

export function storageLocation(): string {
  return DATA_DIR;
}
