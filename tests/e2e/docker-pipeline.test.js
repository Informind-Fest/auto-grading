import fs from "fs";
import os from "os";
import path from "path";
import ExcelJS from "exceljs";
import { describe, it, expect, afterEach, beforeAll } from "vitest";
import { runJsBuildStep } from "../../core/executor.js";
import { checkDockerAvailable } from "../../core/dockerRunner.js";
import { analyzeAndGrade } from "../../core/analyzer.js";
import { generateResultExcel } from "../../utils/csvHandler.js";
import { createTempRepoManager } from "../helpers/tempRepo.js";

const { createRepo, cleanupAll } = createTempRepoManager();
const tempFiles = [];

afterEach(() => {
  cleanupAll();
  while (tempFiles.length > 0) {
    const f = tempFiles.pop();
    if (fs.existsSync(f)) fs.rmSync(f, { force: true });
  }
});

describe("E2E — Docker Multi-Node Build & Full Grading Pipeline", () => {
  beforeAll(async () => {
    const dockerStatus = await checkDockerAvailable();
    if (!dockerStatus.available) {
      throw new Error(
        `Docker Desktop harus aktif untuk menjalankan E2E test: ${dockerStatus.error}`,
      );
    }
  });

  it(
    "menjalankan build proyek .nvmrc=18 di container node:18-slim dan menjaga folder host tetap bersih",
    async () => {
      const pkg = {
        name: "e2e-node18-app",
        version: "1.0.0",
        scripts: {
          build:
            "node -e \"if (!process.version.startsWith('v18.')) { console.error('Wrong node:', process.version); process.exit(1); } console.log('Built with', process.version);\"",
        },
      };

      const repo = createRepo("e2e-n18", {
        ".nvmrc": "18\n",
        "package.json": JSON.stringify(pkg, null, 2),
        "src/App.jsx": `export function App() { return <main><h1>Node 18 App</h1></main>; }\n`,
      });

      const buildRes = await runJsBuildStep(repo, pkg, true);
      expect(buildRes.statusBuild).toBe("PASS");
      expect(buildRes.runner).toBe("docker");
      expect(buildRes.nodeUsed).toBe("v18");
      expect(fs.existsSync(path.join(repo, "node_modules"))).toBe(false);

      const gradeRes = await analyzeAndGrade(repo, buildRes.statusBuild, "react");
      expect(gradeRes.finalScore).toBe(100);
    },
    120000,
  );

  it(
    "menjalankan build proyek engines.node >= 22 di container node:22-slim",
    async () => {
      const pkg = {
        name: "e2e-node22-app",
        version: "1.0.0",
        engines: { node: ">=22" },
        scripts: {
          build:
            "node -e \"if (!process.version.startsWith('v22.')) { console.error('Wrong node:', process.version); process.exit(1); } console.log('Built with', process.version);\"",
        },
      };

      const repo = createRepo("e2e-n22", {
        "package.json": JSON.stringify(pkg, null, 2),
        "src/main.js": `export function ok() { return 42; }\n`,
      });

      const buildRes = await runJsBuildStep(repo, pkg, true);
      expect(buildRes.statusBuild).toBe("PASS");
      expect(buildRes.nodeUsed).toBe("v22");
    },
    120000,
  );

  it(
    "melakukan Smart Fallback otomatis (Node 22 -> Node 20) saat peserta tidak mencantumkan versi Node",
    async () => {
      const pkg = {
        name: "e2e-fallback-app",
        version: "1.0.0",
        scripts: {
          build:
            "node -e \"if (process.version.startsWith('v22.')) { console.error('EBADENGINE Unsupported engine for Node 22'); process.exit(1); } if (!process.version.startsWith('v20.')) process.exit(1); console.log('Fallback OK on', process.version);\"",
        },
      };

      const repo = createRepo("e2e-fallback", {
        "package.json": JSON.stringify(pkg, null, 2),
      });

      const buildRes = await runJsBuildStep(repo, pkg, true);
      expect(buildRes.statusBuild).toBe("PASS");
      expect(buildRes.nodeUsed).toBe("v20");
      expect(buildRes.usedFallback).toBe(true);
    },
    120000,
  );

  it(
    "memblokir script peserta yang mencoba memodifikasi direktori host (/src:ro -> EROFS)",
    async () => {
      const pkg = {
        name: "e2e-readonly-check",
        version: "1.0.0",
        engines: { node: "20" },
        scripts: {
          build: "node -e \"require('fs').writeFileSync('/src/hacked.txt', 'pwned')\"",
        },
      };

      const repo = createRepo("e2e-ro", {
        "package.json": JSON.stringify(pkg, null, 2),
      });

      const buildRes = await runJsBuildStep(repo, pkg, true);
      expect(buildRes.statusBuild).toBe("FAIL");
      expect(fs.existsSync(path.join(repo, "hacked.txt"))).toBe(false);
    },
    120000,
  );

  it(
    "menjalankan alur penuh (Docker Build -> Analyze -> Export Excel) termasuk kasus link/repo hilang",
    async () => {
      const pkg = {
        name: "e2e-full-excel",
        version: "1.0.0",
        engines: { node: "20" },
        scripts: { build: "node -e \"console.log('ok')\"" },
      };

      const repo = createRepo("e2e-excel-repo", {
        "package.json": JSON.stringify(pkg, null, 2),
        "index.html": `<!doctype html><html><body><img src="a.png" alt="ok" /></body></html>`,
        "main.js": `export function run() { return 1; }\n`,
      });

      const buildRes = await runJsBuildStep(repo, pkg, true);
      const gradeRes = await analyzeAndGrade(repo, buildRes.statusBuild, "vanilla");
      const missingRes = await analyzeAndGrade(
        path.join(os.tmpdir(), "non-existent-repo-xyz"),
        "FAIL",
        "react",
      );

      expect(missingRes.finalScore).toBe(0);
      expect(missingRes.rawMetrics).toBeNull();

      const outXlsx = path.join(os.tmpdir(), `informind-e2e-${Date.now()}.xlsx`);
      tempFiles.push(outXlsx);

      await generateResultExcel(outXlsx, [
        {
          no: 1,
          teamName: "Tim E2E Bersih",
          timestamp: "2026-12-08 12:00:00",
          category: "vanilla",
          repoUrl: { text: "https://github.com/org/clean", hyperlink: "https://github.com/org/clean" },
          statusBuild: buildRes.statusBuild,
          machineScore: gradeRes.finalScore,
          flag: gradeRes.flags.length > 0 ? gradeRes.flags.join(", ") : "-",
        },
        {
          no: 2,
          teamName: "Tim Link Rusak",
          timestamp: "2026-12-08 12:01:00",
          category: "react",
          repoUrl: { text: "https://github.com/org/broken", hyperlink: "https://github.com/org/broken" },
          statusBuild: "FAIL",
          machineScore: missingRes.finalScore,
          flag: "-",
        },
      ]);

      expect(fs.existsSync(outXlsx)).toBe(true);

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(outXlsx);
      const sheet = wb.worksheets[0];
      expect(sheet.rowCount).toBe(3);
      expect(sheet.getRow(2).getCell(6).value).toBe("PASS");
      expect(sheet.getRow(2).getCell(7).value).toBe(100);
      expect(sheet.getRow(2).getCell(8).value).toBe("-");
      expect(sheet.getRow(3).getCell(6).value).toBe("FAIL");
      expect(sheet.getRow(3).getCell(7).value).toBe(0);
    },
    120000,
  );

  it(
    "mendukung package manager pnpm otomatis via Corepack di dalam container Docker",
    async () => {
      const pkg = {
        name: "e2e-pnpm-app",
        version: "1.0.0",
        engines: { node: "22" },
        scripts: {
          build: "node -e \"console.log('pnpm build ok on', process.version)\"",
        },
      };

      const repo = createRepo("e2e-pnpm", {
        "package.json": JSON.stringify(pkg, null, 2),
        "pnpm-lock.yaml": "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies: {}\n",
      });

      const buildRes = await runJsBuildStep(repo, pkg, true);
      expect(buildRes.statusBuild).toBe("PASS");
      expect(buildRes.envInfo.packageManager.name).toBe("pnpm");
      expect(buildRes.nodeUsed).toBe("v22");
    },
    180000,
  );

  it(
    "mendukung package manager yarn otomatis via Corepack di dalam container Docker",
    async () => {
      const pkg = {
        name: "e2e-yarn-app",
        version: "1.0.0",
        engines: { node: "22" },
        scripts: {
          build: "node -e \"console.log('yarn build ok on', process.version)\"",
        },
      };

      const repo = createRepo("e2e-yarn", {
        "package.json": JSON.stringify(pkg, null, 2),
        "yarn.lock": "# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.\n# yarn lockfile v1\n",
      });

      const buildRes = await runJsBuildStep(repo, pkg, true);
      expect(buildRes.statusBuild).toBe("PASS");
      expect(buildRes.envInfo.packageManager.name).toBe("yarn");
      expect(buildRes.nodeUsed).toBe("v22");
    },
    180000,
  );
});
