import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { execFileSync } from "child_process";
import { extractAllMetrics } from "./metricsExtractor.js";
import { GRADING_CONFIG } from "../config/gradingConfig.js";

const MAX_QUALITY_CODE = 100; // The higher the value, the healthier the code.
const GRADER_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function runTrustedJscpd(repoPath) {
  try {
    const packageJsonPath = path.join(
      GRADER_ROOT,
      "node_modules",
      "jscpd",
      "package.json",
    );
    if (!fs.existsSync(packageJsonPath)) return 0;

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
        repoPath,
        "--reporters",
        "json",
        "--output",
        reportDir,
        "--pattern",
        "**/*.{js,jsx,ts,tsx,html,css}",
        "--ignore",
        "**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/*.min.js",
      ],
      { cwd: GRADER_ROOT, stdio: "ignore", timeout: 60000, windowsHide: true },
    );

    if (fs.existsSync(reportPath)) {
      const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
      const percentage = report?.statistics?.total?.percentage || 0;
      fs.rmSync(reportDir, { recursive: true, force: true });
      return Math.round(percentage);
    }
  } catch (e) {
    console.log(`[Analyzer] Trusted JSCPD terabaikan/gagal.`);
  }
  return 0;
}

export async function analyzeAndGrade(
  repoPath,
  statusBuild,
  category = "react",
) {
  console.log(`[Analyzer] Mengekstrak metrik AST dan Arsitektur...`);
  const rawMetrics = await extractAllMetrics(repoPath, category);

  const isReact = category === "react" && rawMetrics.technology.react;
  const isVanilla = category === "vanilla" && rawMetrics.technology.vanilla;

  let duplicationPercent = runTrustedJscpd(repoPath);
  rawMetrics.universal.duplicationPercent = duplicationPercent;

  const uRules = GRADING_CONFIG.universal.rules;
  const uWeights = GRADING_CONFIG.universal.weights;

  // DUPLICATION (20 Point)
  const dupTol = uRules.duplication.maxTolerance;
  const dupPen = uRules.duplication.penaltyPerPercent;

  let qDup =
    MAX_QUALITY_CODE - Math.max(0, duplicationPercent - dupTol) * dupPen;
  qDup = Math.max(0, Math.min(MAX_QUALITY_CODE, qDup));

  const scoreDup = (qDup / MAX_QUALITY_CODE) * uWeights.duplication;

  // COMPLEXITY (25 Point) & FUNCTION SIZE (10 Point)
  let totalFuncs = rawMetrics.universal.functions.length || 1;
  let badCompCount = 0;
  let compExcess = 0;
  let badSizeCount = 0;
  let sizeExcess = 0;

  rawMetrics.universal.functions.forEach((f) => {
    if (f.complexity > uRules.complexity.safeMax) {
      badCompCount++;
      compExcess += f.complexity - uRules.complexity.safeMax;
    }
    if (f.loc > uRules.functionSize.idealMaxLoc) {
      badSizeCount++;
      sizeExcess += Math.floor((f.loc - uRules.functionSize.idealMaxLoc) / uRules.functionSize.excessBlockSize);
    }
  });

  let compRatioPenalty = (badCompCount / totalFuncs) * uRules.complexity.ratioPenaltyMax;
  let qComp =
    MAX_QUALITY_CODE -
    compRatioPenalty -
    compExcess * uRules.complexity.penaltyPerPoint;
  qComp = Math.max(0, Math.min(MAX_QUALITY_CODE, qComp));

  const scoreComp = (qComp / MAX_QUALITY_CODE) * uWeights.complexity;

  let sizeRatioPenalty = (badSizeCount / totalFuncs) * uRules.functionSize.ratioPenaltyMax;
  let qSize =
    MAX_QUALITY_CODE -
    sizeRatioPenalty -
    sizeExcess * uRules.functionSize.penaltyPer10Lines;
  qSize = Math.max(0, Math.min(MAX_QUALITY_CODE, qSize));

  const scoreSize = (qSize / MAX_QUALITY_CODE) * uWeights.functionSize;

  // NESTING DEPTH (10 Point)
  let nestingPen =
    rawMetrics.universal.nestingViolations *
    uRules.nestingDepth.penaltyPerDepth;
  let qNesting = MAX_QUALITY_CODE - nestingPen;
  qNesting = Math.max(0, Math.min(MAX_QUALITY_CODE, qNesting));

  const scoreNesting = (qNesting / MAX_QUALITY_CODE) * uWeights.nestingDepth;

  // ARCHITECTURE (10 Point)
  let archPen =
    rawMetrics.universal.circularDependencies *
      uRules.architecture.circularDepPenalty +
    rawMetrics.universal.highCouplingFiles * 2;
  let qArch = MAX_QUALITY_CODE - archPen;
  qArch = Math.max(0, Math.min(MAX_QUALITY_CODE, qArch));

  const scoreArch = (qArch / MAX_QUALITY_CODE) * uWeights.architecture;

  // WEB QUALITY & DEAD CODE
  const webIssues = rawMetrics.universal.webQualityIssues || 0;
  let qWeb = MAX_QUALITY_CODE - webIssues * uRules.webQuality.penaltyPerIssue;
  qWeb = Math.max(0, Math.min(MAX_QUALITY_CODE, qWeb));

  const scoreWeb = (qWeb / MAX_QUALITY_CODE) * uWeights.webQuality;

  const deadCodeCount = rawMetrics.universal.deadCodeCandidates || 0;
  let qDeadCode =
    MAX_QUALITY_CODE - deadCodeCount * uRules.deadCode.penaltyPerItem;
  qDeadCode = Math.max(0, Math.min(MAX_QUALITY_CODE, qDeadCode));

  const scoreDeadCode = (qDeadCode / MAX_QUALITY_CODE) * uWeights.deadCode;

  // TECHNOLOGY-SPECIFIC (10 Point)
  let techPen = 0;
  if (isReact) {
    techPen =
      rawMetrics.technology.react.godComponents *
      GRADING_CONFIG.technologies.react.rules.riskPenalty;
  } else if (isVanilla) {
    const vRules = GRADING_CONFIG.technologies.vanilla.rules;
    techPen =
      rawMetrics.technology.vanilla.inlineEvents * vRules.inlineEventPenalty +
      rawMetrics.technology.vanilla.inlineStyles * vRules.inlineStylePenalty +
      rawMetrics.technology.vanilla.globalPollutions *
        vRules.globalPollutionPenalty +
      rawMetrics.technology.vanilla.domQueriesInLoop *
        vRules.domQueryInLoopPenalty;
  }
  let qTech = MAX_QUALITY_CODE - techPen;
  qTech = Math.max(0, Math.min(MAX_QUALITY_CODE, qTech));

  const scoreTech = (qTech / MAX_QUALITY_CODE) * GRADING_CONFIG.technologies.technologySpecificWeight;

  // --- FINAL AGGREGATION ---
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
    console.log(`[Gate] Build Failed. Skor di-override menjadi 0.`);
    finalScore = 0;
  }

  return { finalScore, rawMetrics };
}
