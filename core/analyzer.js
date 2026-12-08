import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { execFileSync } from "child_process";

import { extractAllMetrics } from "./metricsExtractor.js";
import { extractPhpMetrics } from "./metricsExtractor_php.js";
import { extractVueMetrics } from "./metricsExtractor_vue.js";

import { GRADING_CONFIG } from "../config/gradingConfig.js";

const require = createRequire(import.meta.url);
const MAX_QUALITY_CODE = 100; // The higher the value, the healthier the code.

function clampQuality(value) {
  return Math.max(0, Math.min(MAX_QUALITY_CODE, value));
}

function calcDensityPenalty(violations, volume, minBaseline, penaltyPerUnitAtBaseline) {
  const effectiveVolume = Math.max(volume || 0, minBaseline);
  const scale = minBaseline * penaltyPerUnitAtBaseline;
  return (violations / effectiveVolume) * scale;
}

function buildJscpdIgnorePatterns(category) {
  const ignores = [
    "**/node_modules/**",
    "**/.git/**",
    "**/dist/**",
    "**/build/**",
    "**/.next/**",
    "**/.nuxt/**",
    "**/.output/**",
    "**/coverage/**",
    "**/*.min.js",
    "**/*.min.css",
    "**/vendor/**",
  ];

  if (category === "laravel") {
    ignores.push(
      "**/storage/**",
      "**/bootstrap/cache/**",
      "**/database/migrations/**",
      "**/database/factories/**",
      "**/database/seeders/**",
      "**/config/**",
      "**/tests/**",
    );
  } else if (category === "ci") {
    ignores.push(
      "**/writable/**",
      "**/system/**",
      "**/tests/**",
      "**/app/Config/**",
      "**/app/Database/Migrations/**",
      "**/app/Database/Seeds/**",
      "**/app/Views/errors/**",
      "**/application/cache/**",
      "**/application/logs/**",
      "**/application/third_party/**",
      "**/application/errors/**",
      "**/application/config/**",
      "**/application/views/errors/**",
    );
  }

  return ignores.join(",");
}

function runTrustedJscpd(repoPath, category = "react") {
  try {
    let packageJsonPath;
    try {
      packageJsonPath = require.resolve("jscpd/package.json");
    } catch {
      console.error(
        "[JSCPD Error] Package 'jscpd' belum ter-install di node_modules! Jalankan: npm install jscpd"
      );
      return 0;
    }

    const jscpdPackage = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
    const binPath =
      typeof jscpdPackage.bin === "string"
        ? jscpdPackage.bin
        : jscpdPackage.bin?.jscpd;
    if (!binPath) return 0;

    const cliPath = path.resolve(path.dirname(packageJsonPath), binPath);
    const reportDir = fs.mkdtempSync(path.join(os.tmpdir(), "grader-jscpd-"));
    const reportPath = path.join(reportDir, "jscpd-report.json");

    execFileSync(
      process.execPath,
      [
        cliPath,
        ".",
        "--reporters",
        "json",
        "--output",
        reportDir,
        "--format",
        "php,javascript,typescript,jsx,tsx,vue,markup,css,scss",
        "--min-lines",
        "5",
        "--min-tokens",
        "20",
        "--ignore",
        buildJscpdIgnorePatterns(category),
      ],
      {
        cwd: repoPath,
        stdio: "pipe",
        timeout: 60000,
        windowsHide: true,
      },
    );

    if (fs.existsSync(reportPath)) {
      const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
      const stats = report?.statistics?.total;

      console.log(
        `[JSCPD Debug] Files scanned: ${stats?.sources || 0} | Clones found: ${stats?.clones || 0} | Raw Dup: ${stats?.percentage || 0}%`
      );

      const percentage = stats?.percentage || 0;
      fs.rmSync(reportDir, { recursive: true, force: true });

      return parseFloat(percentage.toFixed(2));
    } else {
      console.warn("[JSCPD Warning] File jscpd-report.json tidak ter-generate.");
    }
  } catch (e) {
    console.error(
      `[JSCPD Crash] Eksekusi gagal:`,
      e.stderr ? e.stderr.toString() : e.message
    );
  }
  return 0;
}

export function calculateScoreFromMetrics(
  rawMetrics,
  statusBuild,
  category = "react",
) {
  const uRules = GRADING_CONFIG.universal.rules;
  const uWeights = GRADING_CONFIG.universal.weights;
  const volume = rawMetrics.volume || {};

  const isReact = category === "react" && Boolean(rawMetrics.technology?.react);
  const isVue = category === "vue" && Boolean(rawMetrics.technology?.vue);
  const isLaravel = category === "laravel" && Boolean(rawMetrics.technology?.laravel);
  const isCi = category === "ci" && Boolean(rawMetrics.technology?.ci);
  const isVanilla = category === "vanilla" && Boolean(rawMetrics.technology?.vanilla);

  // 1. DUPLICATION (20 Poin) — berbasis persentase duplikasi
  const duplicationPercent = rawMetrics.universal.duplicationPercent || 0;
  const dupTol = uRules.duplication.maxTolerance;
  const dupPen = uRules.duplication.penaltyPerPercent;

  const qDup = clampQuality(
    MAX_QUALITY_CODE - Math.max(0, duplicationPercent - dupTol) * dupPen,
  );
  const scoreDup = (qDup / MAX_QUALITY_CODE) * uWeights.duplication;

  const flags = [];
  if (duplicationPercent > uRules.duplication.severeThreshold) {
    flags.push("HIGH_DUP");
  }

  // 2. COMPLEXITY (15 Poin) & 3. FUNCTION SIZE (10 Poin) — Defect Density per fungsi
  const functions = rawMetrics.universal.functions || [];
  let badCompCount = 0;
  let compExcess = 0;
  let badSizeCount = 0;
  let sizeExcess = 0;

  functions.forEach((f) => {
    if (f.complexity > uRules.complexity.safeMax) {
      badCompCount++;
      compExcess += f.complexity - uRules.complexity.safeMax;
    }
    if (f.loc > uRules.functionSize.idealMaxLoc) {
      badSizeCount++;
      sizeExcess += Math.floor(
        (f.loc - uRules.functionSize.idealMaxLoc) /
          uRules.functionSize.excessBlockSize,
      );
    }
  });

  const effectiveCompFuncs = Math.max(
    functions.length,
    uRules.complexity.minBaselineFuncs,
  );
  const compBadRatio = badCompCount / effectiveCompFuncs;
  const compAvgExcess = compExcess / effectiveCompFuncs;
  const qComp = clampQuality(
    MAX_QUALITY_CODE -
      compBadRatio * uRules.complexity.ratioPenaltyScale -
      compAvgExcess * uRules.complexity.avgExcessScale,
  );
  const scoreComp = (qComp / MAX_QUALITY_CODE) * uWeights.complexity;

  const effectiveSizeFuncs = Math.max(
    functions.length,
    uRules.functionSize.minBaselineFuncs,
  );
  const sizeBadRatio = badSizeCount / effectiveSizeFuncs;
  const sizeAvgExcess = sizeExcess / effectiveSizeFuncs;
  const qSize = clampQuality(
    MAX_QUALITY_CODE -
      sizeBadRatio * uRules.functionSize.ratioPenaltyScale -
      sizeAvgExcess * uRules.functionSize.avgExcessScale,
  );
  const scoreSize = (qSize / MAX_QUALITY_CODE) * uWeights.functionSize;

  // 4. NESTING DEPTH (10 Poin) — Defect Density per fungsi
  const nestingPen = calcDensityPenalty(
    rawMetrics.universal.nestingViolations || 0,
    functions.length,
    uRules.nestingDepth.minBaselineFuncs,
    uRules.nestingDepth.penaltyPerUnit,
  );
  const qNesting = clampQuality(MAX_QUALITY_CODE - nestingPen);
  const scoreNesting = (qNesting / MAX_QUALITY_CODE) * uWeights.nestingDepth;

  // 5. ARCHITECTURE & COUPLING (15 Poin) — Hybrid (Circular tegas + High Coupling density)
  const circularPen =
    (rawMetrics.universal.circularDependencies || 0) *
    uRules.architecture.circularDepPenalty;
  const couplingPen = calcDensityPenalty(
    rawMetrics.universal.highCouplingFiles || 0,
    volume.codeFiles,
    uRules.architecture.minBaselineFiles,
    uRules.architecture.highCouplingPenaltyPerUnit,
  );
  const qArch = clampQuality(MAX_QUALITY_CODE - circularPen - couplingPen);
  const scoreArch = (qArch / MAX_QUALITY_CODE) * uWeights.architecture;

  // 6. WEB QUALITY (10 Poin) — Defect Density per file UI/CSS
  const webPen = calcDensityPenalty(
    rawMetrics.universal.webQualityIssues || 0,
    volume.uiFiles,
    uRules.webQuality.minBaselineUiFiles,
    uRules.webQuality.penaltyPerUnit,
  );
  const qWeb = clampQuality(MAX_QUALITY_CODE - webPen);
  const scoreWeb = (qWeb / MAX_QUALITY_CODE) * uWeights.webQuality;

  // 7. DEAD CODE (5 Poin) — Defect Density per file kode
  const deadCodePen = calcDensityPenalty(
    rawMetrics.universal.deadCodeCandidates || 0,
    volume.codeFiles,
    uRules.deadCode.minBaselineFiles,
    uRules.deadCode.penaltyPerUnit,
  );
  const qDeadCode = clampQuality(MAX_QUALITY_CODE - deadCodePen);
  const scoreDeadCode = (qDeadCode / MAX_QUALITY_CODE) * uWeights.deadCode;

  // 8. TECHNOLOGY-SPECIFIC (15 Poin) — Defect Density per unit teknologi
  let techPen = 0;
  if (isReact) {
    const rRules = GRADING_CONFIG.technologies.react.rules;
    const compUnits = volume.reactComponents || volume.codeFiles;
    techPen = calcDensityPenalty(
      rawMetrics.technology.react.godComponents || 0,
      compUnits,
      rRules.minBaselineComponents,
      rRules.riskPenalty,
    );
  } else if (isVue) {
    const vueRules = GRADING_CONFIG.technologies.vue.rules;
    const vueUnits = volume.vueComponents || volume.codeFiles;
    techPen =
      calcDensityPenalty(
        rawMetrics.technology.vue.godComponents || 0,
        vueUnits,
        vueRules.minBaselineComponents,
        vueRules.godComponentPenalty,
      ) +
      calcDensityPenalty(
        rawMetrics.technology.vue.vForMissingKey || 0,
        vueUnits,
        vueRules.minBaselineComponents,
        vueRules.vForMissingKeyPenalty,
      ) +
      calcDensityPenalty(
        rawMetrics.technology.vue.directDomAccess || 0,
        vueUnits,
        vueRules.minBaselineComponents,
        vueRules.directDomPenalty,
      );
  } else if (isVanilla) {
    const vRules = GRADING_CONFIG.technologies.vanilla.rules;
    techPen =
      calcDensityPenalty(
        rawMetrics.technology.vanilla.inlineEvents || 0,
        volume.htmlFiles,
        vRules.minBaselineHtmlFiles,
        vRules.inlineEventPenalty,
      ) +
      calcDensityPenalty(
        rawMetrics.technology.vanilla.inlineStyles || 0,
        volume.htmlFiles,
        vRules.minBaselineHtmlFiles,
        vRules.inlineStylePenalty,
      ) +
      calcDensityPenalty(
        rawMetrics.technology.vanilla.globalPollutions || 0,
        volume.jsFiles,
        vRules.minBaselineJsFiles,
        vRules.globalPollutionPenalty,
      ) +
      calcDensityPenalty(
        rawMetrics.technology.vanilla.domQueriesInLoop || 0,
        volume.jsFiles,
        vRules.minBaselineJsFiles,
        vRules.domQueryInLoopPenalty,
      );
  } else if (isLaravel) {
    const lRules = GRADING_CONFIG.technologies.laravel.rules;
    techPen =
      calcDensityPenalty(
        rawMetrics.technology.laravel.fatControllers || 0,
        volume.controllerFiles,
        lRules.minBaselineControllers,
        lRules.fatControllerPenalty,
      ) +
      calcDensityPenalty(
        rawMetrics.technology.laravel.bladeLogicViolations || 0,
        volume.viewFiles,
        lRules.minBaselineViews,
        lRules.bladeLogicPenalty,
      );
  } else if (isCi) {
    const ciRules = GRADING_CONFIG.technologies.ci.rules;
    techPen =
      calcDensityPenalty(
        rawMetrics.technology.ci.fatControllers || 0,
        volume.controllerFiles,
        ciRules.minBaselineControllers,
        ciRules.fatControllerPenalty,
      ) +
      calcDensityPenalty(
        rawMetrics.technology.ci.viewLogicViolations || 0,
        volume.viewFiles,
        ciRules.minBaselineViews,
        ciRules.viewLogicPenalty,
      );
  }

  const qTech = clampQuality(MAX_QUALITY_CODE - techPen);
  const scoreTech =
    (qTech / MAX_QUALITY_CODE) *
    GRADING_CONFIG.technologies.technologySpecificWeight;

  // --- FINAL AGGREGATION ---
  const scoreBreakdown = {
    duplication: parseFloat(scoreDup.toFixed(2)),
    complexity: parseFloat(scoreComp.toFixed(2)),
    functionSize: parseFloat(scoreSize.toFixed(2)),
    nestingDepth: parseFloat(scoreNesting.toFixed(2)),
    architecture: parseFloat(scoreArch.toFixed(2)),
    webQuality: parseFloat(scoreWeb.toFixed(2)),
    deadCode: parseFloat(scoreDeadCode.toFixed(2)),
    technology: parseFloat(scoreTech.toFixed(2)),
  };

  let finalScore =
    scoreDup +
    scoreComp +
    scoreSize +
    scoreNesting +
    scoreArch +
    scoreWeb +
    scoreDeadCode +
    scoreTech;
  finalScore = parseFloat(finalScore.toFixed(2));

  if (statusBuild === "FAIL") {
    console.log(`[Gate] Build/Validation Failed. Skor di-override menjadi 0.`);
    finalScore = 0;
  }

  return { finalScore, scoreBreakdown, flags };
}

export async function analyzeAndGrade(
  repoPath,
  statusBuild,
  category = "react",
) {
  if (!repoPath || !fs.existsSync(repoPath)) {
    console.log(
      `[Gate] Direktori repositori tidak ditemukan. Skor di-override menjadi 0.`,
    );
    return { finalScore: 0, rawMetrics: null, scoreBreakdown: null, flags: [] };
  }

  console.log(`[Analyzer] Mengekstrak metrik AST dan Arsitektur...`);
  let rawMetrics;

  const isLaravelCategory = category === "laravel";
  const isCiCategory = category === "ci";
  const isVueCategory = category === "vue";

  if (isLaravelCategory) {
    rawMetrics = await extractPhpMetrics(repoPath, "laravel");
  } else if (isCiCategory) {
    rawMetrics = await extractPhpMetrics(repoPath, "ci");
  } else if (isVueCategory) {
    rawMetrics = await extractVueMetrics(repoPath);
  } else {
    rawMetrics = await extractAllMetrics(repoPath, category);
  }

  const duplicationPercent = runTrustedJscpd(repoPath, category);
  rawMetrics.universal.duplicationPercent = duplicationPercent;

  const { finalScore, scoreBreakdown, flags } = calculateScoreFromMetrics(
    rawMetrics,
    statusBuild,
    category,
  );
  rawMetrics.flags = flags;

  return { finalScore, rawMetrics, scoreBreakdown, flags };
}
