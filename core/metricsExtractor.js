import fs from "fs";
import path from "path";
import { globSync } from "glob";
import escomplex from "typhonjs-escomplex";
import madge from "madge";
import * as esbuild from "esbuild";

import { GRADING_CONFIG } from "../config/gradingConfig.js";

const FILES_TO_READ = "src/**/*.{js,jsx,ts,tsx,html}";

/**
 * ENGINE 1: AST & Syntax Crawler
 * Mengekstrak metrik Universal (Complexity, Function Size) & Tech-Specific (React/Vanilla)
 */
function analyzeSyntaxAndTech(repoPath, category) {
  const rawData = {
    totalLoc: 0,
    universal: {
      functions: [], // { name, loc, complexity }
      deadCodeCandidates: 0,
      estimatedNestingViolations: 0,
    },
    react: {
      godComponents: 0,
    },
    vanilla: {
      inlineHandlers: 0,
      globalPollutions: 0,
      domQueriesInLoop: 0,
    },
  };

  let files = globSync(FILES_TO_READ, {
    cwd: repoPath,
    ignore: ["**/node_modules/**", "**/dist/**", "**/build/**", "**/*.min.js"],
    absolute: true,
  });
  
  const isFilesEmpty = files.length === 0;

  if (isFilesEmpty) {
    files = globSync("**/*.{js,jsx,ts,tsx,html}", {
      cwd: repoPath,
      ignore: [
        "**/node_modules/**",
        "**/dist/**",
        "**/build/**",
        "**/*.config.*",
      ],
      absolute: true,
    });
  }

  files.forEach((file) => {
    const ext = path.extname(file);
    const sourceCode = fs.readFileSync(file, "utf-8");
    const loc = sourceCode.split("\n").length;

    rawData.totalLoc += loc;

    const isVanilla = category === "vanilla";
    const isReact = category === "react";
    const isHtml = ext === ".html";
    const isJsOrTs = [".js", ".jsx", ".ts", ".tsx"].includes(ext);

    // --- A. VANILLA JS HTML SCANNER ---
    if (isVanilla && isHtml) {
      const inlineMatches = sourceCode.match(/(\bonclick=|\bstyle=)/gi);
      if (inlineMatches) rawData.vanilla.inlineHandlers += inlineMatches.length;
      return;
    }

    if (isJsOrTs) {
      // 1. Tech-Specific: React God Component Analyzer
      if (isReact) {
        const importsCount = (sourceCode.match(/^import\s/gm) || []).length;
        const hooksCount = (
          sourceCode.match(/\buse[A-Z][a-zA-Z0-9_]*\b/g) || []
        ).length;
        const thresholds =
          GRADING_CONFIG.technologies.react.rules.godComponentThresholds;

        if (
          loc > thresholds.minLoc &&
          importsCount >= thresholds.minDependencies &&
          hooksCount >= thresholds.minHooks
        ) {
          rawData.react.godComponents++;
        }
      }

      // 2. Tech-Specific: Vanilla JS Bad Practices
      if (isVanilla) {
        const isGlobalVar = /^(var|let|const)\s+[a-zA-Z0-9_]+\s*=/m.test(
          sourceCode,
        );
        const isDomQueryInLoop =
          /(for|while)\s*\(.*\)[\s\S]*?(getElementById|querySelector)/.test(
            sourceCode,
          );

        // Deteksi var/let global (di luar function) - Aproksimasi kasar via regex
        if (isGlobalVar) rawData.vanilla.globalPollutions++;

        // Deteksi DOM query di dalam loop (for/while)
        if (isDomQueryInLoop) {
          rawData.vanilla.domQueriesInLoop++;
        }
      }

      // 3. Universal: AST Parsing untuk Complexity & Function Size
      try {
        let codeToParse = sourceCode;

        if (ext === ".ts" || ext === ".tsx" || ext === ".jsx") {
          const transformResult = esbuild.transformSync(sourceCode, {
            loader: ext === ".tsx" ? "tsx" : ext === ".ts" ? "ts" : "jsx",
            target: "es2020",
            format: "esm",
          });
          codeToParse = transformResult.code;
        }

        const report = escomplex.analyzeModule(codeToParse);
        report.methods.forEach((method) => {
          rawData.universal.functions.push({
            name: method.name,
            complexity: method.cyclomatic,
            loc: method.sloc.physical,
          });
        });
      } catch (error) {
        // Fallback jika parser gagal (misal file berisi syntax error fatal)
        // Kita catat file ini sebagai 1 fungsi besar sebagai penalti natural
        rawData.universal.functions.push({
          name: "unparsed_module",
          complexity: 5,
          loc: loc,
        });
      }

      // 4. Universal: Estimasi Nesting Depth (Pendeteksian kurung kurawal bersarang)
      const maxDepthRule = GRADING_CONFIG.universal.rules.nestingDepth.maxDepth;
      let currentDepth = 0;
      let maxDepthInFile = 0;

      for (let char of sourceCode) {
        if (char === "{") currentDepth++;
        if (char === "}") currentDepth--;
        if (currentDepth > maxDepthInFile) maxDepthInFile = currentDepth;
      }

      // Asumsi: Class/Function/If dasar memakan 2 depth. Lebih dari itu = nesting kotor
      if (maxDepthInFile > maxDepthRule + 2) {
        rawData.universal.estimatedNestingViolations +=
          maxDepthInFile - (maxDepthRule + 2);
      }
    }
  });

  return rawData;
}

/**
 * ENGINE 2: Architecture & Coupling Scanner
 * Mengekstrak dependency graph untuk mencari Circular Dependency
 */
async function analyzeArchitecture(repoPath) {
  const rawArch = {
    circularDependencies: 0,
    highCouplingFiles: 0,
  };

  try {
    const res = await madge(repoPath, {
      excludeRegExp: [/^node_modules\//, /^dist\//, /^build\//],
      fileExtensions: ["js", "jsx", "ts", "tsx"],
    });

    // Hitung Circular Dependency murni
    const circular = res.circular();
    rawArch.circularDependencies = circular.length;

    // Hitung file dengan coupling terlalu tinggi
    const obj = res.obj();
    const maxDep = GRADING_CONFIG.universal.rules.architecture.maxCoupling;

    for (const file in obj) {
      if (obj[file].length > maxDep) {
        rawArch.highCouplingFiles++;
      }
    }
  } catch (error) {
    console.log(`[Warning] Madge gagal membaca arsitektur: ${error.message}`);
  }

  return rawArch;
}

/**
 * MAIN ORCHESTRATOR
 * Menggabungkan semua data mentah untuk dikirim ke Scoring Engine
 */
export async function extractAllMetrics(repoPath, category) {
  console.log(
    `\n[Extractor] Memindai repositori (${category.toUpperCase()})...`,
  );

  const syntaxData = analyzeSyntaxAndTech(repoPath, category);
  const archData = await analyzeArchitecture(repoPath);

  return {
    totalLoc: syntaxData.totalLoc,
    universal: {
      functions: syntaxData.universal.functions,
      nestingViolations: syntaxData.universal.estimatedNestingViolations,
      circularDependencies: archData.circularDependencies,
      highCouplingFiles: archData.highCouplingFiles,
      deadCodeCandidates: 0, // Akan diisi jika kita mengaktifkan depcheck
    },
    technology: {
      react: syntaxData.react,
      vanilla: syntaxData.vanilla,
    },
  };
}
