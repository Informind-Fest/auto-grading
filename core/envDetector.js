import fs from "fs";
import path from "path";
import { GRADING_CONFIG } from "../config/gradingConfig.js";

const LTS_ALIASES = {
  "lts/fermium": 14,
  "lts/gallium": 16,
  "lts/hydrogen": 18,
  "lts/iron": 20,
  "lts/jod": 22,
  "lts/krypton": 24,
  "lts/*": 22,
  lts: 22,
  node: 22,
  stable: 22,
  current: 24,
};

// Versi minor/patch representatif untuk image node:<major>-slim terbaru di Docker Hub
const REPRESENTATIVE_SEMVER = {
  14: [14, 21, 3],
  16: [16, 20, 2],
  18: [18, 20, 8],
  19: [19, 9, 0],
  20: [20, 20, 2],
  21: [21, 7, 3],
  22: [22, 16, 0],
  23: [23, 11, 0],
  24: [24, 2, 0],
};

function compareSemver(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function parseVersionTuple(raw) {
  const cleaned = String(raw || "")
    .trim()
    .replace(/^v/i, "")
    .split("-")[0]
    .split("+")[0];

  const parts = cleaned.split(".");
  if (parts.length === 0) return null;

  const parsed = [];
  for (let i = 0; i < 3; i++) {
    const token = parts[i];
    if (token === undefined || token === "" || token === "x" || token === "X" || token === "*") {
      parsed.push(null);
    } else if (/^\d+$/.test(token)) {
      parsed.push(parseInt(token, 10));
    } else {
      return null;
    }
  }
  return parsed;
}

function matchesComparator(candidate, token) {
  const trimmed = token.trim();
  if (!trimmed || trimmed === "*" || trimmed === "x" || trimmed === "X") {
    return true;
  }

  // Operator perbandingan: >=, <=, >, <, =, ^, ~
  const opMatch = trimmed.match(/^(>=|<=|>|<|=|\^|~)?\s*(.+)$/);
  if (!opMatch) return false;

  const op = opMatch[1] || "=";
  const tuple = parseVersionTuple(opMatch[2]);
  if (!tuple || tuple[0] === null) return false;

  const [maj, min, pat] = tuple;

  if (op === ">=") {
    return compareSemver(candidate, [maj, min ?? 0, pat ?? 0]) >= 0;
  }
  if (op === ">") {
    if (min === null) return compareSemver(candidate, [maj + 1, 0, 0]) >= 0;
    if (pat === null) return compareSemver(candidate, [maj, min + 1, 0]) >= 0;
    return compareSemver(candidate, [maj, min, pat]) > 0;
  }
  if (op === "<=") {
    if (min === null) return compareSemver(candidate, [maj + 1, 0, 0]) < 0;
    if (pat === null) return compareSemver(candidate, [maj, min + 1, 0]) < 0;
    return compareSemver(candidate, [maj, min, pat]) <= 0;
  }
  if (op === "<") {
    return compareSemver(candidate, [maj, min ?? 0, pat ?? 0]) < 0;
  }
  if (op === "^") {
    const lower = [maj, min ?? 0, pat ?? 0];
    const upper = maj > 0 ? [maj + 1, 0, 0] : [0, (min ?? 0) + 1, 0];
    return compareSemver(candidate, lower) >= 0 && compareSemver(candidate, upper) < 0;
  }
  if (op === "~") {
    const lower = [maj, min ?? 0, pat ?? 0];
    const upper = min === null ? [maj + 1, 0, 0] : [maj, min + 1, 0];
    return compareSemver(candidate, lower) >= 0 && compareSemver(candidate, upper) < 0;
  }

  // Exact / wildcard ("20", "20.x", "20.11.x", "20.11.0")
  if (min === null) return candidate[0] === maj;
  if (pat === null) return candidate[0] === maj && candidate[1] === min;
  // Untuk exact patch yang dipin (misal "20.11.0"), terima major yang sama selama >= versi tersebut
  return candidate[0] === maj && compareSemver(candidate, [maj, min, pat]) >= 0;
}

function matchesAndClause(candidate, clause) {
  let normalized = clause.trim();
  if (!normalized) return false;

  // Hyphen range: "18 - 20" atau "18.12.0 - 20.10.0"
  const hyphenMatch = normalized.match(/^([^\s]+)\s+-\s+([^\s]+)$/);
  if (hyphenMatch) {
    return (
      matchesComparator(candidate, `>=${hyphenMatch[1]}`) &&
      matchesComparator(candidate, `<=${hyphenMatch[2]}`)
    );
  }

  // Normalisasi spasi setelah operator (misal ">= 18" -> ">=18")
  normalized = normalized.replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1");
  const tokens = normalized.split(/\s+/).filter(Boolean);
  return tokens.every((tok) => matchesComparator(candidate, tok));
}

export function satisfiesNodeRange(major, rangeExpr) {
  const candidate = REPRESENTATIVE_SEMVER[major] || [major, 99, 0];
  const orBranches = String(rangeExpr || "")
    .split("||")
    .map((s) => s.trim())
    .filter(Boolean);

  if (orBranches.length === 0) return false;
  return orBranches.some((branch) => matchesAndClause(candidate, branch));
}

function clampMajor(major) {
  const { minNodeMajor, maxNodeMajor } = GRADING_CONFIG.execution;
  return Math.max(minNodeMajor, Math.min(maxNodeMajor, major));
}

export function resolveNodeMajorFromSpec(spec) {
  const { defaultNodeMajor, supportedNodeMajors } = GRADING_CONFIG.execution;
  const trimmed = String(spec || "").trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  if (LTS_ALIASES[lower] !== undefined) {
    return clampMajor(LTS_ALIASES[lower]);
  }

  // Jika hanya single version eksplisit seperti "v20.11.0", "18", "22.x", "21"
  const simpleMatch = trimmed.match(/^v?(\d+)(?:\.(?:\d+|x|X|\*))?(?:\.(?:\d+|x|X|\*))?$/);
  if (simpleMatch) {
    return clampMajor(parseInt(simpleMatch[1], 10));
  }

  // Range semver (misal ">=18 <21", "^18.18.0 || ^20.9.0", ">=20.19.0")
  // Prioritaskan defaultNodeMajor bila memenuhi range agar hemat pull image
  if (satisfiesNodeRange(defaultNodeMajor, trimmed)) {
    return defaultNodeMajor;
  }

  // Jika default tidak memenuhi, pilih versi LTS didukung tertinggi yang cocok
  const descSupported = [...supportedNodeMajors].sort((a, b) => b - a);
  for (const major of descSupported) {
    if (satisfiesNodeRange(major, trimmed)) {
      return major;
    }
  }

  // Fallback ekstraksi angka major pertama yang ditemukan dalam string
  const anyMajor = trimmed.match(/\b(1[4689]|2[0-4])\b/);
  if (anyMajor) {
    return clampMajor(parseInt(anyMajor[1], 10));
  }

  return null;
}

function readFirstNonEmptyLine(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const lines = fs
    .readFileSync(filePath, "utf-8")
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter(Boolean);
  return lines[0] || null;
}

function readNodeFromToolVersions(repoPath) {
  const toolVersionsPath = path.join(repoPath, ".tool-versions");
  if (!fs.existsSync(toolVersionsPath)) return null;

  const lines = fs.readFileSync(toolVersionsPath, "utf-8").split(/\r?\n/);
  for (const line of lines) {
    const clean = line.replace(/#.*$/, "").trim();
    const match = clean.match(/^nodejs\s+([^\s]+)/i);
    if (match) return match[1];
  }
  return null;
}

function extractDepMajor(versionRange) {
  if (!versionRange || typeof versionRange !== "string") return null;
  const match = versionRange.match(/(\d+)/);
  return match ? parseInt(match[1], 10) : null;
}

function inferNodeFromDependencies(packageData) {
  if (!packageData || typeof packageData !== "object") return null;
  const allDeps = {
    ...packageData.dependencies,
    ...packageData.devDependencies,
  };

  // Legacy CRA / Webpack 4 sering bermasalah dengan OpenSSL 3 pada Node 20/22
  if (allDeps["react-scripts"]) {
    const craMajor = extractDepMajor(allDeps["react-scripts"]);
    if (!craMajor || craMajor <= 5) {
      return { nodeMajor: 18, source: "heuristic (react-scripts)" };
    }
  }

  const webpackMajor = extractDepMajor(allDeps["webpack"]);
  if (webpackMajor && webpackMajor <= 4) {
    return { nodeMajor: 18, source: "heuristic (webpack <=4)" };
  }

  const vueMajor = extractDepMajor(allDeps["vue"]);
  const nuxtMajor = extractDepMajor(allDeps["nuxt"]);
  if ((vueMajor && vueMajor === 2) || (nuxtMajor && nuxtMajor === 2)) {
    return { nodeMajor: 18, source: "heuristic (Vue2/Nuxt2)" };
  }

  const nextMajor = extractDepMajor(allDeps["next"]);
  if (nextMajor && nextMajor <= 13) {
    return { nodeMajor: 18, source: "heuristic (Next.js <=13)" };
  }

  // Tooling modern (Vite 7+, Next 15+, Nuxt 4+, ESLint 10+, Stylelint 17+) optimal di Node 22
  const viteMajor = extractDepMajor(allDeps["vite"]);
  const eslintMajor = extractDepMajor(allDeps["eslint"]);
  const stylelintMajor = extractDepMajor(allDeps["stylelint"]);
  if (
    (viteMajor && viteMajor >= 7) ||
    (nextMajor && nextMajor >= 15) ||
    (nuxtMajor && nuxtMajor >= 4) ||
    (eslintMajor && eslintMajor >= 10) ||
    (stylelintMajor && stylelintMajor >= 17)
  ) {
    return { nodeMajor: 22, source: "heuristic (modern toolchain)" };
  }

  return null;
}

export function detectPackageManager(repoPath, packageData = null) {
  // 1. Cek field standar Corepack `packageManager` di package.json
  const pmField = packageData?.packageManager;
  if (typeof pmField === "string" && pmField.trim()) {
    const match = pmField.trim().match(/^(pnpm|yarn|npm|bun)(?:@([^\s+]+))?/i);
    if (match) {
      const name = match[1].toLowerCase();
      return {
        name: name === "bun" ? "npm" : name,
        rawName: name,
        spec: match[2] ? `${name}@${match[2]}` : null,
        source: "package.json#packageManager",
      };
    }
  }

  // 2. Cek lockfile
  if (fs.existsSync(path.join(repoPath, "pnpm-lock.yaml"))) {
    return { name: "pnpm", rawName: "pnpm", spec: null, source: "pnpm-lock.yaml" };
  }
  if (fs.existsSync(path.join(repoPath, "yarn.lock"))) {
    return { name: "yarn", rawName: "yarn", spec: null, source: "yarn.lock" };
  }
  if (
    fs.existsSync(path.join(repoPath, "bun.lockb")) ||
    fs.existsSync(path.join(repoPath, "bun.lock"))
  ) {
    return { name: "npm", rawName: "bun", spec: null, source: "bun.lock (fallback npm)" };
  }
  if (fs.existsSync(path.join(repoPath, "package-lock.json"))) {
    return { name: "npm", rawName: "npm", spec: null, source: "package-lock.json" };
  }

  return { name: "npm", rawName: "npm", spec: null, source: "default" };
}

export function detectProjectEnvironment(repoPath, packageData = null) {
  const { defaultNodeMajor } = GRADING_CONFIG.execution;
  let pkg = packageData;

  if (!pkg) {
    const pkgPath = path.join(repoPath, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
      } catch {
        pkg = null;
      }
    }
  }

  const packageManager = detectPackageManager(repoPath, pkg);

  // 1. .nvmrc
  const nvmrcSpec = readFirstNonEmptyLine(path.join(repoPath, ".nvmrc"));
  if (nvmrcSpec) {
    const major = resolveNodeMajorFromSpec(nvmrcSpec);
    if (major) {
      return {
        nodeMajor: major,
        rawSpec: nvmrcSpec,
        source: ".nvmrc",
        isExplicit: true,
        packageManager,
      };
    }
  }

  // 2. .node-version
  const nodeVerSpec = readFirstNonEmptyLine(path.join(repoPath, ".node-version"));
  if (nodeVerSpec) {
    const major = resolveNodeMajorFromSpec(nodeVerSpec);
    if (major) {
      return {
        nodeMajor: major,
        rawSpec: nodeVerSpec,
        source: ".node-version",
        isExplicit: true,
        packageManager,
      };
    }
  }

  // 3. .tool-versions (asdf / mise)
  const toolVerSpec = readNodeFromToolVersions(repoPath);
  if (toolVerSpec) {
    const major = resolveNodeMajorFromSpec(toolVerSpec);
    if (major) {
      return {
        nodeMajor: major,
        rawSpec: toolVerSpec,
        source: ".tool-versions",
        isExplicit: true,
        packageManager,
      };
    }
  }

  // 4. package.json#volta.node
  const voltaSpec = pkg?.volta?.node;
  if (typeof voltaSpec === "string" && voltaSpec.trim()) {
    const major = resolveNodeMajorFromSpec(voltaSpec);
    if (major) {
      return {
        nodeMajor: major,
        rawSpec: voltaSpec.trim(),
        source: "package.json#volta.node",
        isExplicit: true,
        packageManager,
      };
    }
  }

  // 5. package.json#engines.node
  const enginesSpec = pkg?.engines?.node;
  if (typeof enginesSpec === "string" && enginesSpec.trim()) {
    const major = resolveNodeMajorFromSpec(enginesSpec);
    if (major) {
      return {
        nodeMajor: major,
        rawSpec: enginesSpec.trim(),
        source: "package.json#engines.node",
        isExplicit: true,
        packageManager,
      };
    }
  }

  // 6. Heuristik dari framework/bundler
  const inferred = inferNodeFromDependencies(pkg);
  if (inferred) {
    return {
      nodeMajor: inferred.nodeMajor,
      rawSpec: null,
      source: inferred.source,
      isExplicit: false,
      packageManager,
    };
  }

  // 7. Default aman
  return {
    nodeMajor: defaultNodeMajor,
    rawSpec: null,
    source: "default",
    isExplicit: false,
    packageManager,
  };
}

export function isLikelyNodeCompatibilityError(errorMessage = "") {
  const msg = String(errorMessage);
  const patterns = [
    /EBADENGINE/i,
    /Unsupported engine/i,
    /not compatible with your version of node/i,
    /requires(?: a)? node(?:\.js)? version/i,
    /node(?:\.js)?\s*(?:version\s*)?(?:>=|>|v?\d+).*required/i,
    /You are (?:using|running) Node/i,
    /expected version.*node/i,
    /ERR_OSSL_EVP_UNSUPPORTED/i,
    /digital envelope routines/i,
    /ERR_REQUIRE_ESM/i,
    /node-gyp/i,
    /prebuild-install/i,
    /primordials is not defined/i,
    /The engine "node" is incompatible/i,
    /Unexpected token\s+['"]?(?:\?\.|\?\?|import|export|class)/i,
    /crypto\.getRandomValues is not a function/i,
    /structuredClone is not defined/i,
    /Object\.hasOwn is not a function/i,
    /ReadableStream is not defined/i,
    /File is not defined/i,
  ];
  return patterns.some((re) => re.test(msg));
}

export function isOpenSslLegacyError(errorMessage = "") {
  return /ERR_OSSL_EVP_UNSUPPORTED|digital envelope routines/i.test(
    String(errorMessage),
  );
}
