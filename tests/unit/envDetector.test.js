import { describe, it, expect, afterEach } from "vitest";
import {
  detectProjectEnvironment,
  resolveNodeMajorFromSpec,
  satisfiesNodeRange,
  isLikelyNodeCompatibilityError,
  isOpenSslLegacyError,
} from "../../core/envDetector.js";
import { createTempRepoManager } from "../helpers/tempRepo.js";

const { createRepo, cleanupAll } = createTempRepoManager();
afterEach(() => cleanupAll());

describe("envDetector — Semver & LTS Resolver", () => {
  it("mengenali angka versi sederhana dan alias LTS", () => {
    expect(resolveNodeMajorFromSpec("20")).toBe(20);
    expect(resolveNodeMajorFromSpec("v18.19.1")).toBe(18);
    expect(resolveNodeMajorFromSpec("lts/iron")).toBe(20);
    expect(resolveNodeMajorFromSpec("lts/jod")).toBe(22);
    expect(resolveNodeMajorFromSpec("lts/hydrogen")).toBe(18);
    expect(resolveNodeMajorFromSpec("lts/krypton")).toBe(24);
  });

  it("memetakan range semver kompleks ke versi Node Docker yang sesuai", () => {
    expect(resolveNodeMajorFromSpec(">=18")).toBe(22); // prioritaskan defaultNodeMajor (22) bila cocok
    expect(resolveNodeMajorFromSpec(">=18 <21")).toBe(20);
    expect(resolveNodeMajorFromSpec("^18.18.0 || ^20.9.0")).toBe(20);
    expect(resolveNodeMajorFromSpec("16.x")).toBe(16);
    expect(resolveNodeMajorFromSpec("18 - 20")).toBe(20);
    expect(resolveNodeMajorFromSpec(">=24")).toBe(24);

    expect(satisfiesNodeRange(20, ">=20.19.0")).toBe(true);
    expect(satisfiesNodeRange(18, ">=20.19.0")).toBe(false);
  });
});

describe("envDetector — Prioritas Deteksi Environment", () => {
  it("memprioritaskan .nvmrc di atas engines.node", () => {
    const repo = createRepo("nvmrc", {
      ".nvmrc": "# versi proyek\nv18.20.4\n",
      "package.json": JSON.stringify({ engines: { node: ">=22" } }),
    });

    const env = detectProjectEnvironment(repo);
    expect(env.nodeMajor).toBe(18);
    expect(env.source).toBe(".nvmrc");
    expect(env.isExplicit).toBe(true);
  });

  it("mendeteksi .node-version, .tool-versions, volta.node, dan engines.node", () => {
    const rNodeVer = createRepo("nodever", {
      ".node-version": "20.15.0\n",
      "package.json": JSON.stringify({}),
    });
    const rToolVer = createRepo("toolver", {
      ".tool-versions": "python 3.12.0\nnodejs 16.20.2\n",
      "package.json": JSON.stringify({}),
    });
    const rVolta = createRepo("volta", {
      "package.json": JSON.stringify({ volta: { node: "20.11.1" } }),
    });
    const rEngines = createRepo("engines", {
      "package.json": JSON.stringify({ engines: { node: ">=18 <21" } }),
    });

    expect(detectProjectEnvironment(rNodeVer)).toMatchObject({
      nodeMajor: 20,
      source: ".node-version",
      isExplicit: true,
    });
    expect(detectProjectEnvironment(rToolVer)).toMatchObject({
      nodeMajor: 16,
      source: ".tool-versions",
      isExplicit: true,
    });
    expect(detectProjectEnvironment(rVolta)).toMatchObject({
      nodeMajor: 20,
      source: "package.json#volta.node",
      isExplicit: true,
    });
    expect(detectProjectEnvironment(rEngines)).toMatchObject({
      nodeMajor: 20,
      source: "package.json#engines.node",
      isExplicit: true,
    });
  });

  it("menggunakan heuristik framework dan default bila tidak ada file versi eksplisit", () => {
    const rCra = createRepo("cra", {
      "package.json": JSON.stringify({
        dependencies: { react: "^18.0.0", "react-scripts": "5.0.1" },
      }),
    });
    const rNext15 = createRepo("next15", {
      "package.json": JSON.stringify({ dependencies: { next: "^15.1.0" } }),
    });
    const rDefault = createRepo("default", {
      "package.json": JSON.stringify({ dependencies: { lodash: "^4.17.21" } }),
    });

    expect(detectProjectEnvironment(rCra)).toMatchObject({
      nodeMajor: 18,
      isExplicit: false,
    });
    expect(detectProjectEnvironment(rNext15)).toMatchObject({
      nodeMajor: 22,
      isExplicit: false,
    });
    expect(detectProjectEnvironment(rDefault)).toMatchObject({
      nodeMajor: 22,
      source: "default",
      isExplicit: false,
    });
  });

  it("mendeteksi package manager (pnpm, yarn, npm) dari field packageManager dan lockfile", () => {
    const rPnpm = createRepo("pnpm", {
      "package.json": JSON.stringify({ name: "a" }),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    });
    const rYarn = createRepo("yarn", {
      "package.json": JSON.stringify({ packageManager: "yarn@4.5.0" }),
    });
    const rNpm = createRepo("npm", {
      "package.json": JSON.stringify({ name: "c" }),
      "package-lock.json": "{}",
    });

    expect(detectProjectEnvironment(rPnpm).packageManager.name).toBe("pnpm");
    expect(detectProjectEnvironment(rYarn).packageManager.name).toBe("yarn");
    expect(detectProjectEnvironment(rNpm).packageManager.name).toBe("npm");
  });
});

describe("envDetector — Klasifikasi Error Kompatibilitas (Smart Fallback)", () => {
  it("mengenali error ketidakcocokan versi Node dan OpenSSL 3", () => {
    expect(
      isLikelyNodeCompatibilityError("npm error EBADENGINE Unsupported engine { node: '>=20' }"),
    ).toBe(true);
    expect(
      isLikelyNodeCompatibilityError(
        "You are using Node.js 18.20.0. Vite requires Node.js version 20.19+ or 22.12+.",
      ),
    ).toBe(true);
    expect(
      isOpenSslLegacyError(
        "Error: error:0308010C:digital envelope routines::unsupported (ERR_OSSL_EVP_UNSUPPORTED)",
      ),
    ).toBe(true);
  });

  it("tidak memicu fallback untuk error kode TypeScript / bug peserta biasa", () => {
    expect(
      isLikelyNodeCompatibilityError(
        "src/App.tsx(12,5): error TS2322: Type 'number' is not assignable to type 'string'.",
      ),
    ).toBe(false);
  });
});
