import fs from "fs";
import path from "path";
import { globSync } from "glob";
import { Engine } from "php-parser";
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

const CONTROL_FLOW_TYPES = [
  "if",
  "for",
  "foreach",
  "while",
  "do",
  "switch",
  "catch",
  "case",
];

function walkPhpAst(node, visitor, depth = 0) {
  const astExists = !node || typeof node !== "object";

  if (astExists) return;

  const isNodeArray = Array.isArray(node);
  if (isNodeArray) {
    node.forEach((child) => walkPhpAst(child, visitor, depth));
    return;
  }

  const nextDepth = CONTROL_FLOW_TYPES.includes(node.kind) ? depth + 1 : depth;
  visitor(node, nextDepth);

  for (const key in node) {
    if (key !== "loc" && typeof node[key] === "object") {
      walkPhpAst(node[key], visitor, nextDepth);
    }
  }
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

  const phpIngnores = [
    "**/vendor/**",
    "**/node_modules/**",
    "**/storage/**",
    "**/bootstrap/cache/**",
  ];

  const phpFiles = globSync("**/*.php", {
    cwd: repoPath,
    ignore: phpIngnores,
    absolute: true,
  });

  phpFiles.forEach((file) => {
    const isController = file
      .replace(/\\/g, "/")
      .includes("app/Http/Controllers");
    const isBlade = file.endsWith(".blade.php");
    const sourceCode = fs.readFileSync(file, "utf-8");
    const loc = sourceCode.split("\n").length;
    rawData.totalLoc += loc;

    if (isBlade) {
      if (/@php\b|<\?php\b/i.test(sourceCode)) {
        rawData.technology.laravel.bladeLogicViolations++;
      }

      return;
    }

    try {
      const ast = parser.parseCode(sourceCode);

      let useStatementsCount = 0;

      walkPhpAst(ast, (node, depth) => {
        if (node.kind === "useitem") useStatementsCount++;

        if (CONTROL_FLOW_TYPES.includes(node.kind) && depth > maxDepthRule) {
          rawData.universal.nestingViolations++;
        }

        if (node.kind === "function" || node.kind === "method") {
          let funcLoc = 1;
          if (node.loc) funcLoc = node.loc.end.line - node.loc.start.line + 1;

          let complexity = 1;
          walkPhpAst(node.body, (innerNode) => {
            if (
              CONTROL_FLOW_TYPES.includes(innerNode.kind) ||
              (innerNode.kind === "bin" &&
                (innerNode.type === "&&" || innerNode.type === "||"))
            ) {
              complexity++;
            }
          });

          rawData.universal.functions.push({
            name: node.name?.name || "anonymous",
            complexity: complexity,
            loc: funcLoc,
          });

          if (isController && funcLoc > lRules.fatControllerMaxLoc) {
            rawData.technology.laravel.fatControllers++;
          }
        }
      });

      if (useStatementsCount > maxCoupling) {
        rawData.universal.highCouplingFiles++;
      }

    } catch (e) {
      console.log(
        `[Warning] PHP Parser gagal membedah: ${path.basename(file)}`,
      );
    }
  });

  return rawData;
}
