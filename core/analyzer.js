import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import { extractAllMetrics } from "./metricsExtractor.js";
import { GRADING_CONFIG } from "../config/gradingConfig.js";

export async function analyzeAndGrade(
  repoPath,
  statusBuild,
  category = "react",
) {
  console.log(`[Analyzer] Mengekstrak metrik AST dan Arsitektur...`);
  const rawMetrics = await extractAllMetrics(repoPath, category);

  const isReact = category === "react" && rawMetrics.technology.react;
  const isVanilla = category === "vanilla" && rawMetrics.technology.vanilla;

  const totalLoc = rawMetrics.totalLoc || 0;

  let duplicationPercent = 0;
  try {
    execSync(`npm run jscpd:grader`, { cwd: repoPath, stdio: "ignore" });
    const jscpdPath = path.join(repoPath, "jscpd-report.json");
    if (fs.existsSync(jscpdPath)) {
      const jscpdData = JSON.parse(fs.readFileSync(jscpdPath, "utf-8"));
      duplicationPercent = Math.round(jscpdData.statistics.total.percentage);
    }
  } catch (e) {
    console.log(`[Analyzer] JSCPD terabaikan atau gagal.`);
  }
  rawMetrics.universal.duplicationPercent = duplicationPercent;

  const uRules = GRADING_CONFIG.universal.rules;

  const dupTol = uRules.duplication?.maxTolerance || 3;
  const dupPen = uRules.duplication?.penaltyPerPercent || 2;
  const dupPenalty = Math.max(0, duplicationPercent - dupTol) * dupPen;

  let compPenalty = 0;
  let sizePenalty = 0;

  const isUniversalFunctionsExist =
    rawMetrics.universal.functions && rawMetrics.universal.functions.length > 0;

  if (isUniversalFunctionsExist) {
    rawMetrics.universal.functions.forEach((f) => {
      const isComplexityExist = f.complexity > uRules.complexity.safeMax;
      const isLocHasMore = f.loc > uRules.functionSize.idealMaxLoc;

      if (isComplexityExist) {
        compPenalty +=
          (f.complexity - uRules.complexity.safeMax) *
          uRules.complexity.penaltyPerPoint;
      }
      if (isLocHasMore) {
        sizePenalty +=
          Math.floor((f.loc - uRules.functionSize.idealMaxLoc) / 10) *
          uRules.functionSize.penaltyPer10Lines;
      }
    });
  }

  const nestingPenalty =
    rawMetrics.universal.nestingViolations *
    uRules.nestingDepth.penaltyPerDepth;

  const archPenalty =
    rawMetrics.universal.circularDependencies *
      uRules.architecture.circularDepPenalty +
    rawMetrics.universal.highCouplingFiles * 2;

  let techPenalty = 0;
  if (isReact) {
    techPenalty =
      rawMetrics.technology.react.godComponents *
      GRADING_CONFIG.technologies.react.rules.riskPenalty;
  } else if (isVanilla) {
    const vRules = GRADING_CONFIG.technologies.vanilla.rules;
    techPenalty =
      rawMetrics.technology.vanilla.inlineHandlers *
        vRules.inlineHandlersPenalty +
      rawMetrics.technology.vanilla.globalPollutions *
        vRules.globalPollutionPenalty +
      rawMetrics.technology.vanilla.domQueriesInLoop *
        vRules.domQueryInLoopPenalty;
  }

  const totalPenalty =
    dupPenalty +
    compPenalty +
    sizePenalty +
    nestingPenalty +
    archPenalty +
    techPenalty;

  const locDivisor = Math.max(1, totalLoc / 100);
  const defectDensity = totalPenalty / locDivisor;

  let finalScore = (100 - defectDensity) / 100;

  finalScore = Math.max(0, finalScore);
  finalScore = parseFloat(finalScore.toFixed(4));

  if (statusBuild === "FAIL") {
    console.log(`[Gate] Build Failed. Skor di-override menjadi 0.`);
    finalScore = 0;
  }

  return { finalScore, rawMetrics };
}
