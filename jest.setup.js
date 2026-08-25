/**
 * Point runtime-report persistence at a throwaway directory.
 *
 * `resetReportedIncidents()` runs in `beforeEach` across the suite and writes an
 * empty store to disk. Without this redirection it would overwrite the real
 * `.data/` directory, so simply running the tests would delete any incident the
 * developer had filed through the app.
 */
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

process.env.SMART_CITY_DATA_DIR = mkdtempSync(join(tmpdir(), "smart-city-test-"));
