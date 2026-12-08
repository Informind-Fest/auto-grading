import fs from "fs";
import path from "path";
import { globSync } from "glob";
import { parse as parseSfc } from "@vue/compiler-sfc";
import {
  analyzeHtml,
  analyzeCss,
  analyzeJsComplexity,
  analyzeWithBabel,
  analyzeArchitecture,
} from "./metricsExtractor.js";
import { GRADING_CONFIG } from "../config/gradingConfig.js";

function stripSimpleJsComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

function resolveScriptExt(lang) {
  if (lang === "ts") return ".ts";
  if (lang === "tsx") return ".tsx";
  if (lang === "jsx") return ".jsx";
  return ".js";
}

function countVForMissingKey(templateCode) {
  const noComments = templateCode.replace(/<!--[\s\S]*?-->/g, "");
  // Tangkap tag pembuka secara aman walau ada tanda ">" di dalam string atribut (misal v-if="a > b")
  const tags = noComments.match(/<[a-zA-Z][\w:-]*(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?>/g) || [];
  let violations = 0;

  for (const tag of tags) {
    const hasVFor = /\bv-for\s*=/i.test(tag);
    const hasKey = /(?::key|v-bind:key)\s*=/i.test(tag);
    if (hasVFor && !hasKey) {
      violations++;
    }
  }
  return violations;
}

export async function extractVueMetrics(repoPath) {
  console.log(`\n[Extractor] Memindai repositori VUE/NUXT...`);

  const rawData = {
    totalLoc: 0,
    volume: {
      codeFiles: 0,
      uiFiles: 0,
      vueComponents: 0,
    },
    universal: {
      functions: [],
      nestingViolations: 0,
      circularDependencies: 0,
      highCouplingFiles: 0,
      deadCodeCandidates: 0,
      webQualityIssues: 0,
    },
    technology: {
      vue: {
        godComponents: 0,
        vForMissingKey: 0,
        directDomAccess: 0,
      },
    },
  };

  const vueRules = GRADING_CONFIG.technologies.vue.rules;
  const maxCoupling = GRADING_CONFIG.universal.rules.architecture.maxCoupling;

  const ignorePatterns = [
    "**/node_modules/**",
    "**/dist/**",
    "**/build/**",
    "**/.nuxt/**",
    "**/.output/**",
    "**/coverage/**",
    "**/public/**",
    "**/*.config.*",
    "**/*.min.js",
    "**/*.min.css",
    "**/*.d.ts",
  ];

  const files = globSync("**/*.{vue,js,jsx,ts,tsx,html,css,scss}", {
    cwd: repoPath,
    ignore: ignorePatterns,
    absolute: true,
  });

  files.forEach((file) => {
    const ext = path.extname(file);
    const sourceCode = fs.readFileSync(file, "utf-8");
    const loc = sourceCode.split("\n").length;

    rawData.totalLoc += loc;

    const isVueFile = ext === ".vue";
    if (isVueFile) {
      rawData.volume.vueComponents++;
      rawData.volume.codeFiles++;
      rawData.volume.uiFiles++;
      try {
        const { descriptor, errors } = parseSfc(sourceCode, {
          filename: file,
        });

        if (errors.length > 0 && !descriptor.template && !descriptor.script && !descriptor.scriptSetup) {
          console.log(`[Warning] Vue SFC Parser gagal membedah: ${path.basename(file)}`);
          return;
        }

        const templateCode = descriptor.template?.content || "";

        // check <template> (Web Quality & v-for without :key)
        if (templateCode) {
          const htmlIssues = analyzeHtml(templateCode);
          rawData.universal.webQualityIssues +=
            htmlIssues.missingAlt + htmlIssues.duplicateIds;

          rawData.technology.vue.vForMissingKey +=
            countVForMissingKey(templateCode);
        }

        // check <style> (Web Quality CSS !important)
        if (descriptor.styles && descriptor.styles.length > 0) {
          descriptor.styles.forEach((styleBlock) => {
            const cssIssues = analyzeCss(styleBlock.content || "");
            rawData.universal.webQualityIssues += cssIssues.cssImportantCount;
          });
        }

        // check <script> and <script setup>
        const scriptBlocks = [];
        if (descriptor.script?.content) {
          scriptBlocks.push({
            content: descriptor.script.content,
            ext: resolveScriptExt(descriptor.script.lang),
            isSetup: false,
          });
        }
        if (descriptor.scriptSetup?.content) {
          scriptBlocks.push({
            content: descriptor.scriptSetup.content,
            ext: resolveScriptExt(descriptor.scriptSetup.lang),
            isSetup: true,
          });
        }

        let combinedScript = "";

        scriptBlocks.forEach((block) => {
          combinedScript += `\n${block.content}`;

          // Complexity & Function Size
          const extractedFuncs = analyzeJsComplexity(
            block.content,
            block.ext,
            path.basename(file),
          );
          rawData.universal.functions.push(...extractedFuncs);

          // Nesting & Dead Code
          const babelMetrics = analyzeWithBabel(block.content, block.ext, {
            isScriptSetup: block.isSetup,
            templateCode,
          });
          rawData.universal.nestingViolations += babelMetrics.nestingViolations;
          rawData.universal.deadCodeCandidates += babelMetrics.deadCodeCandidates;
        });

        // check Vue architecture in component level
        if (combinedScript.trim().length > 0) {
          const cleanScript = stripSimpleJsComments(combinedScript);

          const importsCount = (cleanScript.match(/^\s*import\s+(?!type\s)/gm) || []).length;
          if (importsCount > maxCoupling) {
            rawData.universal.highCouplingFiles++;
          }

          const reactivityMatches =
            cleanScript.match(
              /\b(ref|shallowRef|reactive|shallowReactive|computed|watch|watchEffect|watchPostEffect|watchSyncEffect|onMounted|onUpdated|onUnmounted|onBeforeMount|onBeforeUnmount|provide|inject|use[A-Z][a-zA-Z0-9_]*)\s*\(/g,
            ) || [];

          const thresholds = vueRules.godComponentThresholds;
          if (
            loc > thresholds.minLoc &&
            importsCount >= thresholds.minImports &&
            reactivityMatches.length >= thresholds.minReactivityCalls
          ) {
            rawData.technology.vue.godComponents++;
          }

          const directDomMatches =
            cleanScript.match(
              /\bdocument\.(querySelector|querySelectorAll|getElementById|getElementsByClassName|getElementsByTagName)\s*\(/g,
            ) || [];
          rawData.technology.vue.directDomAccess += directDomMatches.length;
        }
      } catch (error) {
        console.log(`[Warning] Vue Parser gagal membedah: ${path.basename(file)}`);
      }
      return;
    }

    if (ext === ".html") {
      rawData.volume.uiFiles++;
      const htmlIssues = analyzeHtml(sourceCode);
      rawData.universal.webQualityIssues +=
        htmlIssues.missingAlt + htmlIssues.duplicateIds;
    } else if (ext === ".css" || ext === ".scss") {
      rawData.volume.uiFiles++;
      const cssIssues = analyzeCss(sourceCode);
      rawData.universal.webQualityIssues += cssIssues.cssImportantCount;
    } else if ([".js", ".jsx", ".ts", ".tsx"].includes(ext)) {
      rawData.volume.codeFiles++;
      const extractedFuncs = analyzeJsComplexity(
        sourceCode,
        ext,
        path.basename(file),
      );
      rawData.universal.functions.push(...extractedFuncs);

      const babelMetrics = analyzeWithBabel(sourceCode, ext);
      rawData.universal.nestingViolations += babelMetrics.nestingViolations;
      rawData.universal.deadCodeCandidates += babelMetrics.deadCodeCandidates;
    }
  });

  const archData = await analyzeArchitecture(repoPath);
  rawData.universal.circularDependencies += archData.circularDependencies;
  rawData.universal.highCouplingFiles += archData.highCouplingFiles;

  return rawData;
}