import { describe, it, expect } from "vitest";
import { calculateScoreFromMetrics } from "../../core/analyzer.js";

function makeFuncs(total, badCount, badComp = 8, badLoc = 50) {
  return Array.from({ length: total }, (_, i) => ({
    name: `fn_${i}`,
    complexity: i < badCount ? badComp : 2,
    loc: i < badCount ? badLoc : 15,
  }));
}

describe("Scoring Engine — Defect Density + Minimum Baseline", () => {
  it("menghasilkan penalti identik dengan satuan config pada proyek kecil (<= baseline)", () => {
    const metrics = {
      volume: { codeFiles: 6, uiFiles: 3, controllerFiles: 2, viewFiles: 2 },
      universal: {
        duplicationPercent: 0,
        functions: makeFuncs(6, 0),
        nestingViolations: 5,     // 5 * 8 = -40 -> q=60 -> 6.00 / 10
        circularDependencies: 1,  // -20
        highCouplingFiles: 2,     // 2 * 10 = -20 -> arch q=60 -> 9.00 / 15
        webQualityIssues: 5,      // 5 * 5 = -25 -> q=75 -> 7.50 / 10
        deadCodeCandidates: 5,    // 5 * 4 = -20 -> q=80 -> 4.00 / 5
      },
      technology: {
        laravel: {
          fatControllers: 1,       // 1 * 25 = -25
          bladeLogicViolations: 1, // 1 * 35 = -35 -> tech q=40 -> 6.00 / 15
        },
      },
    };

    const res = calculateScoreFromMetrics(metrics, "PASS", "laravel");
    expect(res.scoreBreakdown).toEqual({
      duplication: 20,
      complexity: 15,
      functionSize: 10,
      nestingDepth: 6,
      architecture: 9,
      webQuality: 7.5,
      deadCode: 4,
      technology: 6,
    });
    expect(res.finalScore).toBe(77.5);
    expect(res.flags).toEqual([]);
  });

  it("bersifat adil: proyek besar yang 90% bersih mengalahkan proyek kecil yang 40% berantakan", () => {
    const smallMessy = {
      volume: { codeFiles: 4, uiFiles: 4, reactComponents: 4 },
      universal: {
        duplicationPercent: 2,
        functions: makeFuncs(10, 4, 8, 55),
        nestingViolations: 5,
        circularDependencies: 0,
        highCouplingFiles: 2,
        webQualityIssues: 5,
        deadCodeCandidates: 5,
      },
      technology: { react: { godComponents: 1 } },
    };

    const largeClean = {
      volume: { codeFiles: 30, uiFiles: 30, controllerFiles: 12, viewFiles: 15 },
      universal: {
        duplicationPercent: 2,
        functions: makeFuncs(100, 10, 8, 55),
        nestingViolations: 13,
        circularDependencies: 0,
        highCouplingFiles: 2,
        webQualityIssues: 20,
        deadCodeCandidates: 10,
      },
      technology: { laravel: { fatControllers: 1, bladeLogicViolations: 1 } },
    };

    const resSmall = calculateScoreFromMetrics(smallMessy, "PASS", "react");
    const resLarge = calculateScoreFromMetrics(largeClean, "PASS", "laravel");

    expect(resSmall.scoreBreakdown.complexity).toBe(8.7);
    expect(resLarge.scoreBreakdown.complexity).toBe(13.43);
    expect(resLarge.scoreBreakdown.nestingDepth).toBe(8.96);
    expect(resLarge.scoreBreakdown.webQuality).toBe(8.33);
    expect(resLarge.finalScore).toBeGreaterThan(resSmall.finalScore);
  });

  it("menjaga scale invariance: rasio defect yang sama menghasilkan skor sama lintas ukuran proyek", () => {
    const smallVue = {
      volume: { codeFiles: 10, uiFiles: 5, vueComponents: 4 },
      universal: {
        duplicationPercent: 0,
        functions: makeFuncs(10, 4, 8, 60),
        nestingViolations: 5,
        circularDependencies: 0,
        highCouplingFiles: 2,
        webQualityIssues: 5,
        deadCodeCandidates: 5,
      },
      technology: { vue: { godComponents: 1, vForMissingKey: 1, directDomAccess: 0 } },
    };

    const largeVue = {
      volume: { codeFiles: 50, uiFiles: 25, vueComponents: 20 },
      universal: {
        duplicationPercent: 0,
        functions: makeFuncs(100, 40, 8, 60),
        nestingViolations: 50,
        circularDependencies: 0,
        highCouplingFiles: 10,
        webQualityIssues: 25,
        deadCodeCandidates: 25,
      },
      technology: { vue: { godComponents: 5, vForMissingKey: 5, directDomAccess: 0 } },
    };

    const r1 = calculateScoreFromMetrics(smallVue, "PASS", "vue");
    const r2 = calculateScoreFromMetrics(largeVue, "PASS", "vue");
    expect(r1.finalScore).toBe(r2.finalScore);
  });

  it("mengaktifkan flag HIGH_DUP hanya jika duplikasi > 35% dan menjaga Circular Dependency tetap tegas", () => {
    const borderMetrics = {
      volume: { codeFiles: 100, uiFiles: 10 },
      universal: {
        duplicationPercent: 35,
        functions: [],
        nestingViolations: 0,
        circularDependencies: 2, // selalu -40 meski 100 file -> q=60 -> 9/15
        highCouplingFiles: 0,
        webQualityIssues: 0,
        deadCodeCandidates: 0,
      },
      technology: { react: { godComponents: 0 } },
    };

    const rBorder = calculateScoreFromMetrics(borderMetrics, "PASS", "react");
    expect(rBorder.flags).toEqual([]);
    expect(rBorder.scoreBreakdown.architecture).toBe(9);

    const severeMetrics = structuredClone(borderMetrics);
    severeMetrics.universal.duplicationPercent = 35.1;
    const rSevere = calculateScoreFromMetrics(severeMetrics, "PASS", "react");
    expect(rSevere.flags).toEqual(["HIGH_DUP"]);
  });

  it("meng-override skor akhir menjadi 0 jika statusBuild === FAIL (System Hard-Gate)", () => {
    const perfectMetrics = {
      volume: { codeFiles: 10, uiFiles: 5, controllerFiles: 4, viewFiles: 3 },
      universal: {
        duplicationPercent: 0,
        functions: [],
        nestingViolations: 0,
        circularDependencies: 0,
        highCouplingFiles: 0,
        webQualityIssues: 0,
        deadCodeCandidates: 0,
      },
      technology: { ci: { fatControllers: 0, viewLogicViolations: 0 } },
    };

    expect(calculateScoreFromMetrics(perfectMetrics, "FAIL", "ci").finalScore).toBe(0);
    expect(calculateScoreFromMetrics(perfectMetrics, "FAIL", "laravel").finalScore).toBe(0);
    expect(calculateScoreFromMetrics(perfectMetrics, "FAIL", "react").finalScore).toBe(0);
  });
});
