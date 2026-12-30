import fs from "fs";

/**
 * Loads results.json (or starts empty) and returns helpers that write it back
 * after every change, so progress survives a crash mid-run.
 */
export function createResultsStore(resultsPath) {
  const results = fs.existsSync(resultsPath)
    ? JSON.parse(fs.readFileSync(resultsPath, "utf8"))
    : {};

  // Write to a temp file then rename it over results.json. The rename replaces the file in one
  // step, so an interrupted write can never leave results.json empty or half-written.
  const tempPath = `${resultsPath}.tmp`;
  const save = () => {
    fs.writeFileSync(tempPath, JSON.stringify(results, null, 2));
    fs.renameSync(tempPath, resultsPath);
  };

  return {
    get: (key) => results[key],
    record: (key, entry) => {
      results[key] = { ...entry, at: new Date().toISOString() };
      save();
    },
    remove: (key) => {
      if (!(key in results)) return;
      delete results[key];
      save();
    },
  };
}
