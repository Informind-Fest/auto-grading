import fs from "fs";
import path from "path";
import { globSync } from "glob";
import { Engine } from "php-parser";
import {
  analyzeHtml,
  analyzeCss,
  analyzeJsComplexity,
  analyzeWithBabel,
} from "./metricsExtractor.js";
import { GRADING_CONFIG } from "../config/gradingConfig.js";

const parser = new Engine({
  parser: {
    extractDoc: false,
    php7: true,
    php8: true,
  },
  ast: {
    withPositions: true,
  },
});

const NESTING_CONTROL_FLOW_TYPES = new Set([
  "if",
  "for",
  "foreach",
  "while",
  "do",
  "switch",
  "catch",
]);

const COMPLEXITY_CONTROL_FLOW_TYPES = new Set([
  "if",
  "for",
  "foreach",
  "while",
  "do",
  "case",
  "catch",
  "retif",
  "matcharm",
]);

const FUNCTION_BOUNDARY_TYPES = new Set([
  "function",
  "method",
  "closure",
  "arrowfunc",
]);

const VENDOR_ASSET_PATTERN =
  /(?:^|\/)(?:bootstrap|tailwind|fontawesome|font-awesome|animate|normalize|reset|slick|swiper|select2|datatables|adminlte|jquery)[^/]*\.(?:css|scss|js)$/i;

const LARAVEL_PHP_IGNORES = [
  "**/vendor/**",
  "**/node_modules/**",
  "**/storage/**",
  "**/bootstrap/cache/**",
  "**/database/migrations/**",
  "**/database/factories/**",
  "**/database/seeders/**",
  "**/config/**",
  "**/tests/**",
  "**/public/index.php",
];

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripRegularPhpComments(code) {
  // Hapus komentar single-line (//, #) dan block comment biasa (/* ... */),
  // tapi pertahankan PHPDoc (/** ... */) agar type-hint @var/@param/@return tidak dianggap dead code.
  return code
    .replace(/\/\*(?!\*)[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1")
    .replace(/^\s*#(?!\[).*$/gm, "");
}

function walkPhpAst(node, visitor, depth = 0, isElseIf = false) {
  if (!node || typeof node !== "object") return;

  if (Array.isArray(node)) {
    node.forEach((child) => walkPhpAst(child, visitor, depth, false));
    return;
  }

  const addsDepth = NESTING_CONTROL_FLOW_TYPES.has(node.kind) && !isElseIf;
  const nextDepth = addsDepth ? depth + 1 : depth;
  visitor(node, nextDepth, isElseIf);

  for (const key in node) {
    if (key === "loc" || typeof node[key] !== "object" || node[key] === null) {
      continue;
    }
    if (
      node.kind === "if" &&
      key === "alternate" &&
      node.alternate?.kind === "if"
    ) {
      walkPhpAst(node.alternate, visitor, nextDepth, true);
    } else {
      walkPhpAst(node[key], visitor, nextDepth, false);
    }
  }
}

function calculatePhpFunctionComplexity(bodyNode) {
  let complexity = 1;

  function walkBody(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(walkBody);
      return;
    }
    // Jangan campurkan kompleksitas fungsi/closure bersarang ke fungsi luar
    if (FUNCTION_BOUNDARY_TYPES.has(node.kind)) {
      return;
    }

    if (
      COMPLEXITY_CONTROL_FLOW_TYPES.has(node.kind) ||
      (node.kind === "bin" &&
        ["&&", "||", "and", "or", "??"].includes(node.type))
    ) {
      complexity++;
    }

    for (const key in node) {
      if (key !== "loc" && typeof node[key] === "object" && node[key] !== null) {
        walkBody(node[key]);
      }
    }
  }

  walkBody(bodyNode);
  return complexity;
}

function countPhpDeadCode(ast, sourceCode) {
  let deadCode = 0;

  // 1. Unused `use` imports
  const useGroups = [];
  const importedNames = [];
  const classNodes = [];

  walkPhpAst(ast, (node) => {
    if (node.kind === "usegroup") {
      useGroups.push(node);
      if (Array.isArray(node.items)) {
        for (const item of node.items) {
          if (item.kind !== "useitem") continue;
          const rawName = item.alias?.name || item.name || "";
          const localName = rawName.split("\\").pop();
          if (localName && !localName.startsWith("_")) {
            importedNames.push(localName);
          }
        }
      }
    } else if (node.kind === "class") {
      classNodes.push(node);
    }
  });

  if (importedNames.length > 0) {
    const chars = sourceCode.split("");
    for (const group of useGroups) {
      if (group.loc?.start && group.loc?.end) {
        const start = group.loc.start.offset;
        const end = group.loc.end.offset;
        for (let i = start; i < end && i < chars.length; i++) {
          chars[i] = " ";
        }
      }
    }
    const searchableCode = stripRegularPhpComments(chars.join(""));

    for (const name of importedNames) {
      const pattern = new RegExp(`\\b${escapeRegExp(name)}\\b`);
      if (!pattern.test(searchableCode)) {
        deadCode++;
      }
    }
  }

  // 2. Unused private methods inside classes
  for (const classNode of classNodes) {
    if (!classNode.loc?.start || !classNode.loc?.end || !Array.isArray(classNode.body)) {
      continue;
    }
    const classStart = classNode.loc.start.offset;
    const classEnd = classNode.loc.end.offset;
    const classSource = stripRegularPhpComments(
      sourceCode.slice(classStart, classEnd),
    );

    for (const member of classNode.body) {
      if (member.kind !== "method" || member.visibility !== "private") continue;
      const methodName = member.name?.name;
      if (!methodName || methodName.startsWith("_")) continue;

      const occurrences =
        classSource.match(new RegExp(`\\b${escapeRegExp(methodName)}\\b`, "g")) ||
        [];
      // 1 kemunculan adalah deklarasi method itu sendiri; jika <= 1 berarti tidak pernah dipanggil
      if (occurrences.length <= 1) {
        deadCode++;
      }
    }
  }

  return deadCode;
}

export function validatePhpSyntax(repoPath, extraIgnores = []) {
  const ignores = [
    "**/vendor/**",
    "**/node_modules/**",
    "**/storage/**",
    "**/bootstrap/cache/**",
    "**/*.blade.php",
    ...extraIgnores,
  ];

  const phpFiles = globSync("**/*.php", {
    cwd: repoPath,
    ignore: ignores,
    absolute: true,
  });

  const errors = [];
  for (const file of phpFiles) {
    try {
      const sourceCode = fs.readFileSync(file, "utf-8");
      parser.parseCode(sourceCode, path.basename(file));
    } catch (err) {
      errors.push({
        file: path.relative(repoPath, file),
        message: err.message,
      });
    }
  }

  return {
    valid: phpFiles.length > 0 && errors.length === 0,
    scannedFiles: phpFiles.length,
    errors,
  };
}

export async function extractPhpMetrics(repoPath) {
  console.log(`\n[Extractor] Memindai repositori PHP/Laravel...`);

  const rawData = {
    totalLoc: 0,
    universal: {
      functions: [],
      nestingViolations: 0,
      circularDependencies: 0,
      highCouplingFiles: 0,
      deadCodeCandidates: 0,
      webQualityIssues: 0,
    },
    technology: {
      laravel: {
        fatControllers: 0,
        bladeLogicViolations: 0,
      },
    },
  };

  const lRules = GRADING_CONFIG.technologies.laravel.rules;
  const maxDepthRule = GRADING_CONFIG.universal.rules.nestingDepth.maxDepth;
  const maxCoupling = GRADING_CONFIG.universal.rules.architecture.maxCoupling;

  const phpFiles = globSync("**/*.php", {
    cwd: repoPath,
    ignore: LARAVEL_PHP_IGNORES,
    absolute: true,
  });

  phpFiles.forEach((file) => {
    const normalizedPath = file.replace(/\\/g, "/");
    const isController = normalizedPath.includes("app/Http/Controllers");
    const isBlade = normalizedPath.endsWith(".blade.php");
    const sourceCode = fs.readFileSync(file, "utf-8");
    const loc = sourceCode.split("\n").length;
    rawData.totalLoc += loc;

    if (isBlade) {
      const uncommentedBlade = sourceCode.replace(/\{\{--[\s\S]*?--\}\}/g, "");
      if (/@php\b|<\?php\b/i.test(uncommentedBlade)) {
        rawData.technology.laravel.bladeLogicViolations++;
      }

      const htmlIssues = analyzeHtml(sourceCode);
      rawData.universal.webQualityIssues +=
        htmlIssues.missingAlt + htmlIssues.duplicateIds;

      return;
    }

    try {
      const ast = parser.parseCode(sourceCode, path.basename(file));

      let useStatementsCount = 0;

      walkPhpAst(ast, (node, depth, isElseIf) => {
        if (node.kind === "useitem") useStatementsCount++;

        if (
          NESTING_CONTROL_FLOW_TYPES.has(node.kind) &&
          !isElseIf &&
          depth > maxDepthRule
        ) {
          rawData.universal.nestingViolations++;
        }

        if (
          node.kind === "function" ||
          node.kind === "method" ||
          node.kind === "closure"
        ) {
          let funcLoc = 1;
          if (node.loc) funcLoc = node.loc.end.line - node.loc.start.line + 1;

          const complexity = calculatePhpFunctionComplexity(node.body);

          rawData.universal.functions.push({
            name: node.name?.name || "anonymous",
            complexity: complexity,
            loc: funcLoc,
          });

          if (
            isController &&
            node.kind === "method" &&
            funcLoc > lRules.fatControllerMaxLoc
          ) {
            rawData.technology.laravel.fatControllers++;
          }
        }
      });

      if (useStatementsCount > maxCoupling) {
        rawData.universal.highCouplingFiles++;
      }

      rawData.universal.deadCodeCandidates += countPhpDeadCode(ast, sourceCode);
    } catch (e) {
      console.log(
        `[Warning] PHP Parser gagal membedah: ${path.basename(file)}`,
      );
    }
  });

  // Scan CSS/SCSS custom (Web Quality)
  const cssFiles = globSync("{resources,public/css}/**/*.{css,scss}", {
    cwd: repoPath,
    ignore: [
      "**/vendor/**",
      "**/node_modules/**",
      "**/storage/**",
      "**/*.min.css",
    ],
    absolute: true,
  });

  cssFiles.forEach((file) => {
    const normalizedPath = file.replace(/\\/g, "/");
    if (VENDOR_ASSET_PATTERN.test(normalizedPath)) return;

    const sourceCode = fs.readFileSync(file, "utf-8");
    rawData.totalLoc += sourceCode.split("\n").length;

    const cssIssues = analyzeCss(sourceCode);
    rawData.universal.webQualityIssues += cssIssues.cssImportantCount;
  });

  // Scan JS/TS custom di resources/js (Monolith frontend code)
  const jsFiles = globSync("resources/js/**/*.{js,jsx,ts,tsx}", {
    cwd: repoPath,
    ignore: [
      "**/vendor/**",
      "**/node_modules/**",
      "**/*.min.js",
      "**/*.d.ts",
      "**/bootstrap.js",
    ],
    absolute: true,
  });

  jsFiles.forEach((file) => {
    const normalizedPath = file.replace(/\\/g, "/");
    if (VENDOR_ASSET_PATTERN.test(normalizedPath)) return;

    const ext = path.extname(file);
    const sourceCode = fs.readFileSync(file, "utf-8");
    rawData.totalLoc += sourceCode.split("\n").length;

    const extractedFuncs = analyzeJsComplexity(
      sourceCode,
      ext,
      path.basename(file),
    );
    rawData.universal.functions.push(...extractedFuncs);

    const babelMetrics = analyzeWithBabel(sourceCode, ext);
    rawData.universal.nestingViolations += babelMetrics.nestingViolations;
    rawData.universal.deadCodeCandidates += babelMetrics.deadCodeCandidates;
  });

  return rawData;
}
