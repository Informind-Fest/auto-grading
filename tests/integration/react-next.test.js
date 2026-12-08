import { describe, it, expect, afterEach } from "vitest";
import { analyzeAndGrade } from "../../core/analyzer.js";
import { createTempRepoManager, generateLines } from "../helpers/tempRepo.js";

const { createRepo, cleanupAll } = createTempRepoManager();
afterEach(() => cleanupAll());

describe("Integration — React & Next.js Grader", () => {
  it("memberikan skor 100 untuk proyek Next.js App Router bersih (mengabaikan folder .next)", async () => {
    const repo = createRepo("next-clean", {
      "app/page.tsx": `
        export default function HomePage() {
          return (
            <main>
              <h1>Informind Fest</h1>
            </main>
          );
        }
      `,
      "app/globals.css": `body { margin: 0; font-family: sans-serif; }`,
      // Hasil build .next HARUS di-ignore (tidak boleh menularkan nesting / duplikasi)
      ".next/server/app-chunk.js": `
        function generated() {
          if (a) { if (b) { if (c) { if (d) { if (e) { console.log(1); } } } } }
        }
      `,
    });

    const { finalScore, rawMetrics, flags } = await analyzeAndGrade(repo, "PASS", "react");

    expect(rawMetrics.universal.nestingViolations).toBe(0);
    expect(rawMetrics.universal.webQualityIssues).toBe(0);
    expect(rawMetrics.technology.react.godComponents).toBe(0);
    expect(flags).toEqual([]);
    expect(finalScore).toBe(100);
  });

  it("mendeteksi God Component, Circular Dependency, nesting dalam, CSS !important, dan dead code", async () => {
    const manyImports = generateLines(11, (i) => `import { helper${i} } from "./helpers/h${i}";`);
    const manyHooks = generateLines(6, (i) => `  const [state${i}, setState${i}] = useState(${i});`);
    const fillerLines = generateLines(240, (i) => `  // detail baris komponen ${i}`);

    const files = {
      "src/components/MegaDashboard.jsx": `
import React, { useState } from "react";
${manyImports}
export function MegaDashboard({ flag }) {
${manyHooks}
  const deadVar = "tidak dipakai";
  if (flag) {
    if (state1 > 0) {
      if (state2 > 0) {
        if (state3 > 0) {
          setState1(1);
        }
      }
    }
  }
${fillerLines}
  return <div>{state1}{state2}{state3}{state4}{state5}{state6}{helper1()}</div>;
}
`,
      // Circular dependency: modA <-> modB
      "src/utils/modA.js": `import { b } from "./modB.js"; export const a = () => b() + 1;`,
      "src/utils/modB.js": `import { a } from "./modA.js"; export const b = () => a() + 1;`,
      "src/styles/app.css": `.hero { color: red !important; padding: 8px !important; }`,
    };

    for (let i = 1; i <= 11; i++) {
      files[`src/components/helpers/h${i}.js`] = `export function helper${i}() { return ${i}; }`;
    }

    const repo = createRepo("react-dirty", files);
    const { finalScore, rawMetrics, scoreBreakdown } = await analyzeAndGrade(repo, "PASS", "react");

    expect(rawMetrics.technology.react.godComponents).toBe(1);
    expect(rawMetrics.universal.circularDependencies).toBeGreaterThanOrEqual(1);
    expect(rawMetrics.universal.nestingViolations).toBeGreaterThanOrEqual(1);
    expect(rawMetrics.universal.webQualityIssues).toBe(2);
    expect(rawMetrics.universal.deadCodeCandidates).toBeGreaterThanOrEqual(1);
    expect(scoreBreakdown.technology).toBeLessThan(15);
    expect(scoreBreakdown.architecture).toBeLessThan(15);
    expect(scoreBreakdown.webQuality).toBeLessThan(10);
    expect(finalScore).toBeLessThan(92);
  });

  it("memicu flag HIGH_DUP jika duplikasi kode lintas file melebihi 35%", async () => {
    const copyPasteBlock = generateLines(25, (i) => `  const line${i} = value * ${i} + ${i + 2};`);
    const repo = createRepo("react-high-dup", {
      "src/a.js": `export function calcA(value) {\n${copyPasteBlock}\n  return line25;\n}\n`,
      "src/b.js": `export function calcB(value) {\n${copyPasteBlock}\n  return line25;\n}\n`,
    });

    const { rawMetrics, flags } = await analyzeAndGrade(repo, "PASS", "react");
    expect(rawMetrics.universal.duplicationPercent).toBeGreaterThan(35);
    expect(flags).toContain("HIGH_DUP");
  });

  it("mendeteksi Cyclomatic Complexity tinggi (> 5) dan Function Size panjang (> 40 LOC) di JS/TS", async () => {
    const longBody = generateLines(46, (i) => `  total += input + ${i};`);
    const repo = createRepo("react-complexity-size", {
      "src/logic/pricing.ts": `
export function calculateComplexPrice(type: string, qty: number, member: boolean, coupon: boolean, rush: boolean) {
  let price = 0;
  if (type === "a" && qty > 10) price = 100;
  else if (type === "b" || coupon) price = 80;
  else if (type === "c" && member) price = 60;
  else if (type === "d" || rush) price = 120;

  switch (type) {
    case "a": price += 5; break;
    case "b": price += 10; break;
    case "c": price += 15; break;
    default: price += 1;
  }
  return member ? price * 0.9 : price;
}

export function veryLongFunction(input: number) {
  let total = 0;
${longBody}
  return total;
}
`,
    });

    const { rawMetrics, scoreBreakdown, finalScore } = await analyzeAndGrade(
      repo,
      "PASS",
      "react",
    );

    const complexFn = rawMetrics.universal.functions.find((f) => f.complexity > 5);
    const longFn = rawMetrics.universal.functions.find((f) => f.loc > 40);

    expect(complexFn).toBeDefined();
    expect(longFn).toBeDefined();
    expect(scoreBreakdown.complexity).toBeLessThan(15);
    expect(scoreBreakdown.functionSize).toBeLessThan(10);
    expect(finalScore).toBeLessThan(100);
  });
});
