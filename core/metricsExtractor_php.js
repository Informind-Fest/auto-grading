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
  /(?:^|\/)(?:bootstrap|tailwind|fontawesome|font-awesome|animate|normalize|reset|slick|swiper|select2|datatables|adminlte|jquery|popper|chart|apexcharts|sweetalert|alpine)[^/]*\.(?:css|scss|js)$/i;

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

const CI4_PHP_IGNORES = [
  "**/vendor/**",
  "**/node_modules/**",
  "**/writable/**",
  "**/system/**",
  "**/tests/**",
  "**/app/Config/**",
  "**/app/Database/Migrations/**",
  "**/app/Database/Seeds/**",
  "**/app/Views/errors/**",
  "**/public/index.php",
  "**/spark",
];

const CI3_PHP_IGNORES = [
  "**/system/**",
  "**/vendor/**",
  "**/node_modules/**",
  "**/application/config/**",
  "**/application/cache/**",
  "**/application/logs/**",
  "**/application/third_party/**",
  "**/application/errors/**",
  "**/application/views/errors/**",
  "index.php",
];

// Pola akses DB / Model langsung di dalam View CodeIgniter (pelanggaran MVC)
const CI_VIEW_DB_OR_MODEL_PATTERN =
  /\$this->db->|\bdb_connect\s*\(|Database::connect\s*\(|\$this->load->model\s*\(|\bmodel\s*\(\s*['"][^'"]+['"]|\bnew\s+(?:\\?[A-Za-z_\\]*Model\b|PDO\b|mysqli\b)|\bmysqli_(?:connect|query|prepare)\s*\(|\bmysql_query\s*\(/i;

// Helper tampilan standar CI3/CI4 yang wajar dipakai di View
const CI_VIEW_SAFE_CALL_NAMES = new Set([
  "esc",
  "htmlspecialchars",
  "htmlentities",
  "base_url",
  "site_url",
  "current_url",
  "url_to",
  "route_to",
  "anchor",
  "lang",
  "csrf_field",
  "csrf_token",
  "csrf_hash",
  "old",
  "set_value",
  "set_select",
  "set_checkbox",
  "set_radio",
  "form_open",
  "form_close",
  "number_format",
  "date",
  "strtotime",
  "nl2br",
  "count",
  "empty",
  "isset",
  "trim",
  "strtolower",
  "strtoupper",
  "ucfirst",
  "ucwords",
  "substr",
  "strlen",
  "json_encode",
  "extend",
  "section",
  "endSection",
  "renderSection",
  "include",
  "view",
  "view_cell",
  "render",
]);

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

function stripAllPhpComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1")
    .replace(/^\s*#(?!\[).*$/gm, "");
}

export function detectCodeIgniterVariant(repoPath) {
  if (
    fs.existsSync(path.join(repoPath, "spark")) ||
    fs.existsSync(path.join(repoPath, "app", "Controllers")) ||
    fs.existsSync(path.join(repoPath, "app", "Config", "App.php"))
  ) {
    return "ci4";
  }
  if (
    fs.existsSync(path.join(repoPath, "application", "controllers")) ||
    fs.existsSync(path.join(repoPath, "system", "core", "CodeIgniter.php"))
  ) {
    return "ci3";
  }
  return "ci4";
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
    if (
      !classNode.loc?.start ||
      !classNode.loc?.end ||
      !Array.isArray(classNode.body)
    ) {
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

function getCallIdentifierName(callNode) {
  const what = callNode?.what;
  if (!what) return "";
  if (what.kind === "name") return (what.name || "").split("\\").pop();
  if (what.kind === "propertylookup" && what.offset?.kind === "identifier") {
    return what.offset.name || "";
  }
  return "";
}

function isSafeViewExpressionStatement(exprNode) {
  if (!exprNode) return true;
  if (exprNode.kind === "call") {
    const callName = getCallIdentifierName(exprNode);
    if (CI_VIEW_SAFE_CALL_NAMES.has(callName)) return true;
  }
  return false;
}

function hasCiViewLogicViolation(sourceCode, fileName, maxViewPhpStatements = 6) {
  // 1. Cek semua blok PHP (<?php ... ?> & <?= ... ?>) untuk akses DB / Model langsung
  const phpBlocks = sourceCode.match(/<\?(?:php|=)[\s\S]*?(?:\?>|$)/gi) || [];
  for (const block of phpBlocks) {
    const cleanBlock = stripAllPhpComments(block);
    if (CI_VIEW_DB_OR_MODEL_PATTERN.test(cleanBlock)) {
      return true;
    }
  }

  // 2. Cek deklarasi class/function di dalam View melalui AST
  try {
    const ast = parser.parseCode(sourceCode, fileName);
    let hasClassOrFuncDecl = false;
    walkPhpAst(ast, (node) => {
      if (node.kind === "class" || node.kind === "function") {
        hasClassOrFuncDecl = true;
      }
    });
    if (hasClassOrFuncDecl) return true;
  } catch {
    // Syntax error ditangani oleh validatePhpSyntax
  }

  // 3. Cek blok <?php ... ?> tunggal yang memuat banyak logika prosedural non-rendering
  const fullPhpBlocks = sourceCode.match(/<\?php\b[\s\S]*?(?:\?>|$)/gi) || [];
  for (const block of fullPhpBlocks) {
    try {
      const wrapped = block.endsWith("?>") ? block : `${block}\n?>`;
      const blockAst = parser.parseCode(wrapped, fileName);
      let proceduralStatements = 0;

      walkPhpAst(blockAst, (node) => {
        if (node.kind === "assign" || node.kind === "assignref") {
          proceduralStatements++;
        } else if (node.kind === "expressionstatement") {
          const expr = node.expression;
          if (
            expr &&
            expr.kind !== "assign" &&
            expr.kind !== "assignref" &&
            !isSafeViewExpressionStatement(expr)
          ) {
            proceduralStatements++;
          }
        } else if (
          node.kind === "try" ||
          node.kind === "throw" ||
          node.kind === "global" ||
          node.kind === "include"
        ) {
          proceduralStatements++;
        }
      });

      if (proceduralStatements > maxViewPhpStatements) {
        return true;
      }
    } catch {
      // Blok parsial seperti "<?php if ($ok): ?>" atau "<?php endif; ?>" wajar gagal parse terpisah
    }
  }

  return false;
}

function countCi3DependencyLoads(sourceCode) {
  const clean = stripAllPhpComments(sourceCode);
  const matches =
    clean.match(
      /\$this->load->(?:model|library|helper|driver|database|config)\s*\(/gi,
    ) || [];
  return matches.length;
}

export function validatePhpSyntax(repoPath, framework = "laravel", extraIgnores = []) {
  const baseIgnores = [
    "**/vendor/**",
    "**/node_modules/**",
    "**/storage/**",
    "**/bootstrap/cache/**",
  ];

  if (framework === "laravel") {
    baseIgnores.push("**/*.blade.php");
  } else if (framework === "ci") {
    const variant = detectCodeIgniterVariant(repoPath);
    if (variant === "ci3") {
      baseIgnores.push(
        "**/system/**",
        "**/application/cache/**",
        "**/application/logs/**",
        "**/application/third_party/**",
        "**/application/errors/**",
        "**/application/views/errors/**",
      );
    } else {
      baseIgnores.push(
        "**/writable/**",
        "**/system/**",
        "**/tests/**",
        "**/app/Views/errors/**",
        "**/spark",
      );
    }
  }

  const phpFiles = globSync("**/*.php", {
    cwd: repoPath,
    ignore: [...baseIgnores, ...extraIgnores],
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

export async function extractPhpMetrics(repoPath, framework = "laravel") {
  const isCi = framework === "ci";
  const ciVariant = isCi ? detectCodeIgniterVariant(repoPath) : null;

  console.log(
    isCi
      ? `\n[Extractor] Memindai repositori PHP/CodeIgniter (${ciVariant.toUpperCase()})...`
      : `\n[Extractor] Memindai repositori PHP/Laravel...`,
  );

  const rawData = {
    totalLoc: 0,
    volume: {
      codeFiles: 0,
      uiFiles: 0,
      controllerFiles: 0,
      viewFiles: 0,
    },
    universal: {
      functions: [],
      nestingViolations: 0,
      circularDependencies: 0,
      highCouplingFiles: 0,
      deadCodeCandidates: 0,
      webQualityIssues: 0,
    },
    technology: isCi
      ? {
          ci: {
            variant: ciVariant,
            fatControllers: 0,
            viewLogicViolations: 0,
          },
        }
      : {
          laravel: {
            fatControllers: 0,
            bladeLogicViolations: 0,
          },
        },
  };

  const techRules = isCi
    ? GRADING_CONFIG.technologies.ci.rules
    : GRADING_CONFIG.technologies.laravel.rules;
  const maxDepthRule = GRADING_CONFIG.universal.rules.nestingDepth.maxDepth;
  const maxCoupling = GRADING_CONFIG.universal.rules.architecture.maxCoupling;

  const phpIgnores = isCi
    ? ciVariant === "ci3"
      ? CI3_PHP_IGNORES
      : CI4_PHP_IGNORES
    : LARAVEL_PHP_IGNORES;

  const phpFiles = globSync("**/*.php", {
    cwd: repoPath,
    ignore: phpIgnores,
    absolute: true,
  });

  phpFiles.forEach((file) => {
    const relPath = path.relative(repoPath, file).replace(/\\/g, "/");
    const lowerRelPath = relPath.toLowerCase();

    const isController = isCi
      ? ciVariant === "ci3"
        ? lowerRelPath.startsWith("application/controllers/")
        : lowerRelPath.startsWith("app/controllers/")
      : lowerRelPath.includes("app/http/controllers/");

    const isView = isCi
      ? ciVariant === "ci3"
        ? lowerRelPath.startsWith("application/views/")
        : lowerRelPath.startsWith("app/views/")
      : lowerRelPath.endsWith(".blade.php");

    const sourceCode = fs.readFileSync(file, "utf-8");
    const loc = sourceCode.split("\n").length;
    rawData.totalLoc += loc;

    if (isView) {
      rawData.volume.viewFiles++;
      rawData.volume.uiFiles++;

      if (isCi) {
        if (
          hasCiViewLogicViolation(
            sourceCode,
            path.basename(file),
            techRules.maxViewPhpStatements,
          )
        ) {
          rawData.technology.ci.viewLogicViolations++;
        }
      } else {
        const uncommentedBlade = sourceCode.replace(/\{\{--[\s\S]*?--\}\}/g, "");
        if (/@php\b|<\?php\b/i.test(uncommentedBlade)) {
          rawData.technology.laravel.bladeLogicViolations++;
        }
      }

      const htmlIssues = analyzeHtml(sourceCode);
      rawData.universal.webQualityIssues +=
        htmlIssues.missingAlt + htmlIssues.duplicateIds;

      return;
    }

    rawData.volume.codeFiles++;
    if (isController) {
      rawData.volume.controllerFiles++;
    }

    try {
      const ast = parser.parseCode(sourceCode, path.basename(file));

      let useStatementsCount = 0;
      let includeStatementsCount = 0;

      walkPhpAst(ast, (node, depth, isElseIf) => {
        if (node.kind === "useitem") useStatementsCount++;
        if (node.kind === "include") includeStatementsCount++;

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
            funcLoc > techRules.fatControllerMaxLoc
          ) {
            if (isCi) {
              rawData.technology.ci.fatControllers++;
            } else {
              rawData.technology.laravel.fatControllers++;
            }
          }
        }
      });

      const dependencyCount =
        useStatementsCount +
        includeStatementsCount +
        (isCi && ciVariant === "ci3" ? countCi3DependencyLoads(sourceCode) : 0);

      if (dependencyCount > maxCoupling) {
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
  const cssGlob = isCi
    ? "{resources,public/css,public/assets,assets,css}/**/*.{css,scss}"
    : "{resources,public/css}/**/*.{css,scss}";

  const cssFiles = globSync(cssGlob, {
    cwd: repoPath,
    ignore: [
      "**/vendor/**",
      "**/node_modules/**",
      "**/storage/**",
      "**/writable/**",
      "**/system/**",
      "**/*.min.css",
    ],
    absolute: true,
  });

  cssFiles.forEach((file) => {
    const normalizedPath = file.replace(/\\/g, "/");
    if (VENDOR_ASSET_PATTERN.test(normalizedPath)) return;

    const sourceCode = fs.readFileSync(file, "utf-8");
    rawData.totalLoc += sourceCode.split("\n").length;
    rawData.volume.uiFiles++;

    const cssIssues = analyzeCss(sourceCode);
    rawData.universal.webQualityIssues += cssIssues.cssImportantCount;
  });

  // Scan JS/TS custom (Monolith frontend code)
  const jsGlob = isCi
    ? "{resources/js,public/js,public/assets,assets/js,js}/**/*.{js,jsx,ts,tsx}"
    : "resources/js/**/*.{js,jsx,ts,tsx}";

  const jsFiles = globSync(jsGlob, {
    cwd: repoPath,
    ignore: [
      "**/vendor/**",
      "**/node_modules/**",
      "**/writable/**",
      "**/system/**",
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
  });

  return rawData;
}
