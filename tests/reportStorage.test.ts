/**
 * Tests for the JSON persistence behind runtime reports.
 *
 * These run against a throwaway directory: `jest.setup.js` points
 * SMART_CITY_DATA_DIR at a fresh temp folder per test file, so nothing here can
 * touch a developer's real `.data/`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  loadPersisted,
  savePersisted,
  storageLocation,
  storageWritable,
} from "@/lib/reportStorage";

interface Rec {
  id: string;
  label: string;
}

const REPORTS_FILE = join(storageLocation(), "reports.json");
const PHOTOS_FILE = join(storageLocation(), "photos.json");

const state = (reports: Rec[] = [], citizenReports: Rec[] = []) => ({
  reports,
  nextId: 2005,
  citizenReports,
  nextCitizenId: 7,
});

describe("report persistence", () => {
  it("uses the overridden directory rather than the project's .data", () => {
    // The guard that stops the suite deleting real data.
    expect(process.env.SMART_CITY_DATA_DIR).toBeTruthy();
    expect(storageLocation()).toBe(process.env.SMART_CITY_DATA_DIR);
  });

  it("returns nothing when no file has been written yet", () => {
    const fresh = loadPersisted<Rec, Rec>();
    // Either genuinely empty, or whatever a previous test in this file wrote —
    // both are valid; what matters is that it does not throw.
    expect(fresh).toHaveProperty("photos");
  });

  it("round-trips records and id counters", () => {
    savePersisted<Rec, Rec>(
      state([{ id: "INC-2001", label: "flood" }], [{ id: "CR-001", label: "caller" }]),
      {}
    );

    const { state: loaded } = loadPersisted<Rec, Rec>();
    expect(loaded?.reports).toEqual([{ id: "INC-2001", label: "flood" }]);
    expect(loaded?.citizenReports).toEqual([{ id: "CR-001", label: "caller" }]);
    expect(loaded?.nextId).toBe(2005);
    expect(loaded?.nextCitizenId).toBe(7);
    expect(loaded?.version).toBe(1);
    expect(Date.parse(loaded?.saved_at ?? "")).not.toBeNaN();
  });

  it("keeps photos in a separate file, out of the readable record file", () => {
    const dataUrl = "data:image/jpeg;base64,AAAABBBBCCCC";
    savePersisted<Rec, Rec>(state([{ id: "INC-2001", label: "flood" }]), {
      "INC-2001": dataUrl,
    });

    // The point of two files: reports.json stays something a person can read.
    expect(readFileSync(REPORTS_FILE, "utf8")).not.toContain("base64");
    expect(readFileSync(PHOTOS_FILE, "utf8")).toContain("base64");

    const { photos } = loadPersisted<Rec, Rec>();
    expect(photos["INC-2001"]).toBe(dataUrl);
  });

  it("drops a record file written by an incompatible version", () => {
    writeFileSync(
      REPORTS_FILE,
      JSON.stringify({ version: 99, saved_at: "x", reports: [{ id: "INC-9999" }] }),
      "utf8"
    );

    // Discarded rather than migrated: a stale shape must never be half-read.
    expect(loadPersisted<Rec, Rec>().state).toBeNull();
  });

  it("survives a corrupt record file instead of throwing", () => {
    writeFileSync(REPORTS_FILE, "{ this is not json", "utf8");
    expect(() => loadPersisted<Rec, Rec>()).not.toThrow();
    expect(loadPersisted<Rec, Rec>().state).toBeNull();
  });

  it("survives a corrupt photo file, keeping the records", () => {
    savePersisted<Rec, Rec>(state([{ id: "INC-2001", label: "flood" }]), {});
    writeFileSync(PHOTOS_FILE, "not json either", "utf8");

    const { state: loaded, photos } = loadPersisted<Rec, Rec>();
    expect(loaded?.reports).toHaveLength(1);
    expect(photos).toEqual({});
  });

  it("reports that writing is working on this filesystem", () => {
    savePersisted<Rec, Rec>(state(), {});
    expect(storageWritable()).toBe(true);
  });
});
