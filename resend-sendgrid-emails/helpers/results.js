import fs from "fs";

/**
 * Loads results.json (or starts empty) and returns helpers that write it back
 * after every change, so progress survives a crash mid-run.
 */
export function createResultsStore(resultsPath) {
  const results = fs.existsSync(resultsPath)
    ? JSON.parse(fs.readFileSync(resultsPath, "utf8"))
    : {};

  const save = () => fs.writeFileSync(resultsPath, JSON.stringify(results, null, 2));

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
