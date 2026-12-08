import fs from "fs";
import os from "os";
import path from "path";

/**
 * Factory pembuat repositori sementara di folder Temp OS dengan auto-cleanup.
 * Cocok dipakai bersama `afterEach(() => cleanupAll())` di Vitest.
 */
export function createTempRepoManager() {
  const createdDirs = [];

  function createRepo(prefix, files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `informind-${prefix}-`));
    createdDirs.push(dir);

    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = path.join(dir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, "utf-8");
    }

    return dir;
  }

  function cleanupAll() {
    while (createdDirs.length > 0) {
      const dir = createdDirs.pop();
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }

  return { createRepo, cleanupAll };
}

/**
 * Helper untuk membuat baris kode berulang (misal simulasi Fat Controller / God Component).
 */
export function generateLines(count, lineTemplate) {
  return Array.from({ length: count }, (_, i) => lineTemplate(i + 1)).join("\n");
}
