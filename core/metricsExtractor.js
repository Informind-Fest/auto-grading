import fs from "fs";
import path from "path";
import { globSync } from "glob";
import escomplex from "typhonjs-escomplex";
import madge from "madge";
import * as esbuild from "esbuild";

import { parse } from "@babel/parser";
import traverseModule from "@babel/traverse";

const traverse =
  typeof traverseModule === "function"
    ? traverseModule
    : traverseModule.default;

import { GRADING_CONFIG } from "../config/gradingConfig.js";

const BABEL_CONTROL_FLOW_TYPES = new Set([
  "IfStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
  "SwitchStatement",
]);

function isVuePropsMacroBinding(binding) {
  const pathNode = binding.path?.node;
  if (!pathNode || pathNode.type !== "VariableDeclarator" || !pathNode.init) {
    return false;
  }
  const init = pathNode.init;
  if (init.type !== "CallExpression" || init.callee?.type !== "Identifier") {
    return false;
  }
  const calleeName = init.callee.name;
  if (calleeName === "defineProps") return true;
  if (
    calleeName === "withDefaults" &&
    init.arguments?.[0]?.type === "CallExpression"
  ) {
    return init.arguments[0].callee?.name === "defineProps";
  }
  return false;
}

function toKebabCase(str) {
  return str.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

function isUsedInTemplate(name, templateCode) {
  if (!templateCode) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\b${escaped}\\b`).test(templateCode)) return true;

  const kebab = toKebabCase(name);
  if (kebab !== name) {
    const kebabEscaped = kebab.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${kebabEscaped}\\b`).test(templateCode)) return true;
  }
  return false;
}

export function analyzeHtml(sourceCode) {
  const noComments = sourceCode
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\{\{--[\s\S]*?--\}\}/g, "");
  const safeMarkup = noComments
    .replace(/<\?(?:php|=)[\s\S]*?\?>/gi, "__EXPR__")
    .replace(/\{\{[\s\S]*?\}\}/g, "__EXPR__")
    .replace(/\{!![\s\S]*?!!\}/g, "__EXPR__");

  const imageTags = safeMarkup.match(/<img\b[^>]*>/gi) || [];
  const missingAlt = imageTags.filter((tag) => !/\balt\s*=/i.test(tag)).length;
  const ids = [...safeMarkup.matchAll(/(?<![:\w-])id\s*=\s*(["'])(.*?)\1/gi)]
    .map((match) => match[2].trim())
    .filter((id) => id && !id.includes("__EXPR__"));

  const counts = new Map();
  for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
  
  let duplicateIds = 0;
  
  for (const count of counts.values()) duplicateIds += Math.max(0, count - 1);
  
  return { missingAlt, duplicateIds };
}

export function analyzeCss(sourceCode) {
  const withoutComments = sourceCode.replace(/\/\*[\s\S]*?\*\//g, "");
  const cssImportantCount = (withoutComments.match(/!\s*important\b/gi) || [])
    .length;

  return { cssImportantCount };
}

export function analyzeJsComplexity(sourceCode, ext, fileName = "unknown") {
  const functions = [];

  try {
    const isJS = ext === ".jsx";
    const isTS = ext === ".ts" || ext === ".tsx";
    const isJSorTS = isJS || isTS;

    let codeToParse = sourceCode;

    if (isJSorTS) {
      const transformResult = esbuild.transformSync(sourceCode, {
        loader: ext === ".tsx" ? "tsx" : ext === ".ts" ? "ts" : "jsx",
        target: "es2020",
        format: "esm",
      });

      codeToParse = transformResult.code;
    }

    const report = escomplex.analyzeModule(codeToParse);
    report.methods.forEach((method) => {
      functions.push({
        name: method.name,
        complexity: method.cyclomatic,
        loc: method.sloc.physical,
      });
    });
  } catch (error) {
    console.log(`[Warning] Parser gagal membedah file: ${fileName}`);
  }

  return functions;
}

export function analyzeWithBabel(sourceCode, ext, options = {}) {
  let nestingViolations = 0;
  let deadCodeCandidates = 0;
  const maxDepthRule = GRADING_CONFIG.universal.rules.nestingDepth.maxDepth;
  const { isScriptSetup = false, templateCode = null } = options;

  try {
    const plugins = [];
    if (ext === ".jsx" || ext === ".tsx" || ext === ".js") plugins.push("jsx");
    if (ext === ".ts" || ext === ".tsx") plugins.push("typescript");

    const ast = parse(sourceCode, {
      sourceType: "unambiguous",
      plugins: plugins,
      errorRecovery: false,
    });

    const visitedScopes = new Set();

    traverse(ast, {
      Scopable(babelPath) {
        if (visitedScopes.has(babelPath.scope)) return;
        visitedScopes.add(babelPath.scope);

        const isProgramScope = babelPath.isProgram();
        const bindings = Object.entries(babelPath.scope.bindings);

        for (const [name, binding] of bindings) {
          if (
            !binding.referenced &&
            binding.referencePaths.length === 0 &&
            !name.startsWith("_")
          ) {
            let isExported = false;
            if (isProgramScope) {
              let curr = binding.path;
              while (curr) {
                if (curr.isExportDeclaration && curr.isExportDeclaration()) {
                  isExported = true;
                  break;
                }
                curr = curr.parentPath;
              }
            }

            const usedInVueTemplate =
              isProgramScope &&
              isScriptSetup &&
              (isUsedInTemplate(name, templateCode) ||
                isVuePropsMacroBinding(binding));

            if (!isExported && !usedInVueTemplate) deadCodeCandidates++;
          }
        }
      },

      enter(babelPath) {
        const nodeType = babelPath.node.type;
        if (BABEL_CONTROL_FLOW_TYPES.has(nodeType)) {
          const isElseIf =
            nodeType === "IfStatement" &&
            babelPath.parentPath?.node?.type === "IfStatement" &&
            babelPath.parentPath.node.alternate === babelPath.node;

          if (isElseIf) return;

          let depth = 1;
          let child = babelPath;
          let curr = babelPath.parentPath;
          while (curr) {
            const currType = curr.node.type;
            const childIsElseIfOfCurr =
              currType === "IfStatement" &&
              child.node.type === "IfStatement" &&
              curr.node.alternate === child.node;

            if (BABEL_CONTROL_FLOW_TYPES.has(currType) && !childIsElseIfOfCurr) {
              depth++;
            }
            child = curr;
            curr = curr.parentPath;
          }
          if (depth > maxDepthRule) {
            nestingViolations++;
          }
        }
      },
    });
  } catch (e) {
    // Abaikan jika Babel gagal parse (Misal syntax error fatal)
  }
  return { nestingViolations, deadCodeCandidates };
}

function analyzeSyntaxAndTech(repoPath, category) {
  const rawData = {
    totalLoc: 0,
    volume: {
      codeFiles: 0,
      uiFiles: 0,
      reactComponents: 0,
      htmlFiles: 0,
      jsFiles: 0,
    },
    universal: {
      functions: [],
      deadCodeCandidates: 0,
      estimatedNestingViolations: 0,
      webQualityIssues: 0, // <--- Metrik Baru
    },
    react: {
      godComponents: 0,
    },
    vanilla: {
      inlineEvents: 0,
      inlineStyles: 0,
      globalPollutions: 0,
      domQueriesInLoop: 0,
    },
  };

  const ignorePatterns = [
    "**/node_modules/**",
    "**/dist/**",
    "**/build/**",
    "**/.next/**",
    "**/.nuxt/**",
    "**/.output/**",
    "**/coverage/**",
    "**/*.config.*",
    "**/*.min.js",
    "**/*.min.css",
    "**/*.d.ts",
  ];
  if (category !== "vanilla") {
    ignorePatterns.push("**/public/**");
  }

  const files = globSync("**/*.{js,jsx,ts,tsx,html,css,scss}", {
    cwd: repoPath,
    ignore: ignorePatterns,
    absolute: true,
  });

  files.forEach((file) => {
    const ext = path.extname(file);
    const sourceCode = fs.readFileSync(file, "utf-8");
    const loc = sourceCode.split("\n").length;

    rawData.totalLoc += loc;

    const isVanilla = category === "vanilla";
    const isReact = category === "react";
    const isHtml = ext === ".html";
    const isCss = ext === ".css" || ext === ".scss";
    const isJsOrTs = [".js", ".jsx", ".ts", ".tsx"].includes(ext);

    // --- A. WEB QUALITY SENSOR AKTIF ---
    if (isHtml) {
      rawData.volume.uiFiles++;
      rawData.volume.htmlFiles++;
      const htmlIssues = analyzeHtml(sourceCode);
      rawData.universal.webQualityIssues +=
        htmlIssues.missingAlt + htmlIssues.duplicateIds;
    }
    if (isCss) {
      rawData.volume.uiFiles++;
      const cssIssues = analyzeCss(sourceCode);
      rawData.universal.webQualityIssues += cssIssues.cssImportantCount;
    }

    if (isVanilla && isHtml) {
      const eventMatches = sourceCode.match(/\bon[a-z]+=/gi);
      if (eventMatches) rawData.vanilla.inlineEvents += eventMatches.length;

      const styleMatches = sourceCode.match(/\bstyle=/gi);
      if (styleMatches) rawData.vanilla.inlineStyles += styleMatches.length;
    }

    if (isJsOrTs) {
      rawData.volume.codeFiles++;
      rawData.volume.jsFiles++;

      if (isReact) {
        const isReactComponentFile =
          ext === ".jsx" ||
          ext === ".tsx" ||
          /\buse[A-Z][a-zA-Z0-9_]*\b/.test(sourceCode) ||
          /<[A-Z][a-zA-Z0-9_]*/.test(sourceCode);
        if (isReactComponentFile) {
          rawData.volume.reactComponents++;
        }

        const importsCount = (sourceCode.match(/^\s*import\s+(?!type\s)/gm) || []).length;
        const hooksCount = (
          sourceCode.match(/\buse[A-Z][a-zA-Z0-9_]*\b/g) || []
        ).length;
        const thresholds =
          GRADING_CONFIG.technologies.react.rules.godComponentThresholds;

        if (
          loc > thresholds.minLoc &&
          importsCount >= thresholds.minImports &&
          hooksCount >= thresholds.minHooks
        ) {
          rawData.react.godComponents++;
        }
      }

      if (isVanilla) {
        const isEsModule = /^\s*(import|export)\b/m.test(sourceCode);
        const isGlobalVar =
          !isEsModule &&
          /^(var|let|const)\s+[a-zA-Z0-9_]+\s*=/m.test(sourceCode);
        const isDomQueryInLoop =
          /(for|while)\s*\(.*\)[\s\S]*?(getElementById|querySelector)/.test(
            sourceCode,
          );

        if (isGlobalVar) rawData.vanilla.globalPollutions++;
        if (isDomQueryInLoop) rawData.vanilla.domQueriesInLoop++;
      }

      const extractedFuncs = analyzeJsComplexity(
        sourceCode,
        ext,
        path.basename(file),
      );
      rawData.universal.functions.push(...extractedFuncs);

      // --- B. PENGGUNAAN AST BABEL UNTUK NESTING & DEAD CODE ---
      const babelMetrics = analyzeWithBabel(sourceCode, ext);
      rawData.universal.estimatedNestingViolations += babelMetrics.nestingViolations;
      rawData.universal.deadCodeCandidates += babelMetrics.deadCodeCandidates;
    }
  });

  return rawData;
}

export async function analyzeArchitecture(repoPath) {
  const rawArch = {
    circularDependencies: 0,
    highCouplingFiles: 0,
  };

  try {
    const res = await madge(repoPath, {
      excludeRegExp: [
        /^node_modules\//,
        /^dist\//,
        /^build\//,
        /^\.next\//,
        /^\.nuxt\//,
        /^\.output\//,
        /^coverage\//,
        /^public\//,
      ],
      fileExtensions: ["js", "jsx", "ts", "tsx"],
    });

    const circular = res.circular();
    rawArch.circularDependencies = circular.length;

    const obj = res.obj();
    const maxDep = GRADING_CONFIG.universal.rules.architecture.maxCoupling;
    for (const file in obj) {
      if (obj[file].length > maxDep) rawArch.highCouplingFiles++;
    }
  } catch (error) {
    console.log(`[Warning] Madge gagal membaca arsitektur: ${error.message}`);
  }

  return rawArch;
}

export async function extractAllMetrics(repoPath, category) {
  console.log(
    `\n[Extractor] Memindai repositori (${category.toUpperCase()})...`,
  );
  const syntaxData = analyzeSyntaxAndTech(repoPath, category);
  const archData = await analyzeArchitecture(repoPath);

  return {
    totalLoc: syntaxData.totalLoc,
    volume: syntaxData.volume,
    universal: {
      functions: syntaxData.universal.functions,
      nestingViolations: syntaxData.universal.estimatedNestingViolations,
      circularDependencies: archData.circularDependencies,
      highCouplingFiles: archData.highCouplingFiles,
      deadCodeCandidates: syntaxData.universal.deadCodeCandidates, // Telah di-update
      webQualityIssues: syntaxData.universal.webQualityIssues, // Telah di-update
    },
    technology: {
      react: syntaxData.react,
      vanilla: syntaxData.vanilla,
    },
  };
}
