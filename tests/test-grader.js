import assert from "assert";
import fs from "fs";
import os from "os";
import path from "path";
import { analyzeAndGrade, calculateScoreFromMetrics } from "../core/analyzer.js";
import { detectPhpFramework } from "../core/executor.js";
import {
  detectCodeIgniterVariant,
  validatePhpSyntax,
} from "../core/metricsExtractor_php.js";

function createTempRepo(prefix, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `informind-${prefix}-`));
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf-8");
  }
  return dir;
}

function generateLines(count, lineTemplate) {
  return Array.from({ length: count }, (_, i) => lineTemplate(i + 1)).join("\n");
}

const tempDirs = [];

async function runTests() {
  try {
    console.log("====================================================");
    console.log("  INFORMIND-GRADER — 6-STACK VERIFICATION SUITE");
    console.log("====================================================\n");

    // ------------------------------------------------------------------
    // 1. FRAMEWORK DETECTION (Laravel vs CI4 vs CI3 vs JS)
    // ------------------------------------------------------------------
    {
      const laravelRepo = createTempRepo("detect-laravel", {
        "composer.json": JSON.stringify({ require: { "laravel/framework": "^11.0" } }),
        artisan: "#!/usr/bin/env php\n<?php",
      });
      const ci4Repo = createTempRepo("detect-ci4", {
        "composer.json": JSON.stringify({ require: { "codeigniter4/framework": "^4.5" } }),
        spark: "#!/usr/bin/env php\n<?php",
        "app/Controllers/Home.php": "<?php namespace App\\Controllers; class Home {}",
      });
      const ci4NoSparkRepo = createTempRepo("detect-ci4-nospark", {
        "app/Config/App.php": "<?php namespace Config; class App {}",
        "app/Controllers/Home.php": "<?php namespace App\\Controllers; class Home {}",
      });
      const ci3Repo = createTempRepo("detect-ci3", {
        "system/core/CodeIgniter.php": "<?php // core",
        "application/controllers/Welcome.php": "<?php class Welcome {}",
      });
      const jsRepo = createTempRepo("detect-js", {
        "package.json": JSON.stringify({ dependencies: { react: "^19.0.0" } }),
      });
      tempDirs.push(laravelRepo, ci4Repo, ci4NoSparkRepo, ci3Repo, jsRepo);

      assert.strictEqual(detectPhpFramework(laravelRepo), "laravel");
      assert.strictEqual(detectPhpFramework(ci4Repo), "ci");
      assert.strictEqual(detectCodeIgniterVariant(ci4Repo), "ci4");
      assert.strictEqual(detectPhpFramework(ci4NoSparkRepo), "ci");
      assert.strictEqual(detectCodeIgniterVariant(ci4NoSparkRepo), "ci4");
      assert.strictEqual(detectPhpFramework(ci3Repo), "ci");
      assert.strictEqual(detectCodeIgniterVariant(ci3Repo), "ci3");
      assert.strictEqual(detectPhpFramework(jsRepo), null);
      console.log("[PASS] 1. PHP Framework Auto-Detection (Laravel vs CI4 vs CI3 vs JS)");
    }

    // ------------------------------------------------------------------
    // 2. CODEIGNITER 4 — CLEAN vs VIOLATING
    // ------------------------------------------------------------------
    {
      const cleanCi4 = createTempRepo("ci4-clean", {
        spark: "#!/usr/bin/env php\n<?php",
        "composer.json": JSON.stringify({ require: { "codeigniter4/framework": "^4.5" } }),
        "app/Controllers/ProductController.php": `<?php
namespace App\\Controllers;

use App\\Models\\ProductModel;

class ProductController extends BaseController {
    public function index() {
        $model = new ProductModel();
        return view('products/index', ['products' => $model->findAll()]);
    }
}
`,
        "app/Models/ProductModel.php": `<?php
namespace App\\Models;

class ProductModel {
    public function findAll(): array {
        return [['id' => 1, 'name' => 'Laptop', 'active' => true]];
    }
}
`,
        "app/Views/products/index.php": `<?= $this->extend('layouts/main') ?>
<?= $this->section('content') ?>
<h1><?= esc($title ?? 'Produk') ?></h1>
<?php foreach ($products as $item): ?>
  <?php if ($item['active']): ?>
    <article>
      <img src="<?= base_url('img/p.png') ?>" alt="<?= esc($item['name']) ?>" />
      <p><?= esc($item['name']) ?></p>
    </article>
  <?php endif; ?>
<?php endforeach; ?>
<?= $this->endSection() ?>
`,
        "public/css/app.css": `.card { padding: 16px; border-radius: 8px; }`,
        // Folder boilerplate yang HARUS di-ignore
        "writable/cache/junk.php": `<?php if (true) { if (true) { if (true) { if (true) { echo 1; } } } }`,
        "app/Config/App.php": `<?php namespace Config; class App { public function bad() { if (1) { if (2) { if (3) { if (4) {} } } } } }`,
      });
      tempDirs.push(cleanCi4);

      const syntax = validatePhpSyntax(cleanCi4, "ci");
      assert.strictEqual(syntax.valid, true, `Clean CI4 syntax failed: ${JSON.stringify(syntax.errors)}`);

      const res = await analyzeAndGrade(cleanCi4, "PASS", "ci");
      assert.strictEqual(res.rawMetrics.technology.ci.variant, "ci4");
      assert.strictEqual(res.rawMetrics.technology.ci.fatControllers, 0);
      assert.strictEqual(res.rawMetrics.technology.ci.viewLogicViolations, 0);
      assert.strictEqual(res.rawMetrics.universal.nestingViolations, 0, "writable/ and app/Config/ must be ignored");
      assert.strictEqual(res.rawMetrics.universal.webQualityIssues, 0);
      assert.strictEqual(res.rawMetrics.universal.deadCodeCandidates, 0);
      assert.strictEqual(res.finalScore, 100, `Clean CI4 should score 100, got ${res.finalScore}`);
      console.log(`[PASS] 2a. Clean CodeIgniter 4 (score=${res.finalScore})`);
    }

    {
      const fatMethodBody = generateLines(55, (i) => `        $total += ${i};`);
      const dirtyCi4 = createTempRepo("ci4-dirty", {
        spark: "#!/usr/bin/env php\n<?php",
        "app/Controllers/OrderController.php": `<?php
namespace App\\Controllers;

use App\\Services\\UnusedInvoiceService;

class OrderController {
    public function checkout() {
        $total = 0;
${fatMethodBody}
        return $total;
    }
}
`,
        "app/Views/orders/db_in_view.php": `
<?php $rows = db_connect()->query('SELECT * FROM orders')->getResult(); ?>
<img src="order.png" />
`,
        "app/Views/orders/func_in_view.php": `
<?php
function calcTax($amount) { return $amount * 0.11; }
?>
<p><?= esc(calcTax(100)) ?></p>
`,
        "app/Views/orders/heavy_logic_view.php": `
<?php
$a = 1;
$b = 2;
$c = 3;
$d = 4;
$e = 5;
$f = 6;
$g = $a + $b + $c + $d + $e + $f;
?>
<p><?= esc($g) ?></p>
`,
        "public/css/custom.css": `.btn { color: blue !important; }`,
        "public/css/bootstrap.min.css": `.b { color: red !important; margin: 0 !important; }`,
      });
      tempDirs.push(dirtyCi4);

      const res = await analyzeAndGrade(dirtyCi4, "PASS", "ci");
      assert.strictEqual(res.rawMetrics.technology.ci.fatControllers, 1, "Expected 1 fatController");
      assert.strictEqual(res.rawMetrics.technology.ci.viewLogicViolations, 3, "Expected 3 viewLogicViolations (DB, func decl, heavy logic)");
      assert.strictEqual(res.rawMetrics.universal.deadCodeCandidates, 1, "Expected 1 unused use import");
      assert.strictEqual(res.rawMetrics.universal.webQualityIssues, 2, "Expected 2 webQuality (1 missingAlt + 1 !important, bootstrap ignored)");
      assert.ok(res.finalScore < 85, `Dirty CI4 score should be penalized significantly, got ${res.finalScore}`);
      console.log(`[PASS] 2b. Dirty CodeIgniter 4 (fatCtrl=${res.rawMetrics.technology.ci.fatControllers}, viewLogic=${res.rawMetrics.technology.ci.viewLogicViolations}, score=${res.finalScore})`);
    }

    // ------------------------------------------------------------------
    // 3. CODEIGNITER 3 — SYSTEM IGNORE, COUPLING $this->load->, VIEW LOGIC
    // ------------------------------------------------------------------
    {
      const dupChunk = generateLines(10, (i) => `        $v${i} = ${i} * 2 + 1;`);
      const loadCalls = generateLines(13, (i) => `        $this->load->model('Model_${i}');`);
      const fatBody = generateLines(54, (i) => `        $acc += ${i};`);

      const ci3Repo = createTempRepo("ci3-full", {
        // Core framework CI3 — HARUS 100% DI-IGNORE oleh parser, syntax check, & jscpd!
        "system/core/CodeIgniter.php": `<?php
class CI_Core {
    public function brokenCore($x) {
        if ($x) { if ($x) { if ($x) { if ($x) { if ($x) {} } } } }
${dupChunk}
${dupChunk}
    }
}
`,
        "application/cache/cached.php": `<?php broken syntax {{{`,
        "application/third_party/lib.php": `<?php if (1) { if (2) { if (3) { if (4) {} } } }`,
        "application/controllers/Dashboard.php": `<?php
class Dashboard extends CI_Controller {
    public function __construct() {
        parent::__construct();
${loadCalls}
    }

    public function index() {
        $acc = 0;
${fatBody}
        $this->load->view('dashboard/clean', ['acc' => $acc]);
    }
}
`,
        "application/views/dashboard/clean.php": `
<?php $this->load->view('partials/header'); ?>
<h1><?= htmlspecialchars($title ?? 'Dashboard') ?></h1>
<?php foreach ($items ?? [] as $item): ?>
  <p><?= htmlspecialchars($item) ?></p>
<?php endforeach; ?>
`,
        "application/views/dashboard/dirty.php": `
<?php
$users = $this->db->get('users')->result();
?>
<img src="avatar.png" alt="Avatar" />
`,
      });
      tempDirs.push(ci3Repo);

      const syntax = validatePhpSyntax(ci3Repo, "ci");
      assert.strictEqual(syntax.valid, true, "CI3 syntax check must ignore application/cache and system/");

      const res = await analyzeAndGrade(ci3Repo, "PASS", "ci");
      assert.strictEqual(res.rawMetrics.technology.ci.variant, "ci3");
      assert.strictEqual(res.rawMetrics.technology.ci.fatControllers, 1, "Expected 1 fatController in CI3");
      assert.strictEqual(res.rawMetrics.technology.ci.viewLogicViolations, 1, "Expected 1 viewLogicViolation (clean view ok, dirty $this->db-> caught)");
      assert.strictEqual(res.rawMetrics.universal.highCouplingFiles, 1, "Expected 1 highCouplingFile from 13x $this->load->model()");
      assert.strictEqual(res.rawMetrics.universal.nestingViolations, 0, "system/ and third_party/ nesting must be ignored");
      assert.strictEqual(res.rawMetrics.universal.duplicationPercent, 0, "system/ duplication must be ignored by jscpd");
      console.log(`[PASS] 3. CodeIgniter 3 (variant=ci3, fatCtrl=1, viewLogic=1, highCoupling=1, systemIgnored=true, score=${res.finalScore})`);
    }

    // ------------------------------------------------------------------
    // 4. CI BROKEN SYNTAX HARD GATE
    // ------------------------------------------------------------------
    {
      const brokenCi4 = createTempRepo("ci4-broken", {
        spark: "#!/usr/bin/env php\n<?php",
        "app/Controllers/Home.php": "<?php class Home { public function index( { echo 1; } }",
      });
      tempDirs.push(brokenCi4);

      const syntax = validatePhpSyntax(brokenCi4, "ci");
      assert.strictEqual(syntax.valid, false, "Broken CI4 PHP must fail syntax gate");
      const res = await analyzeAndGrade(brokenCi4, "FAIL", "ci");
      assert.strictEqual(res.finalScore, 0);
      console.log("[PASS] 4. CodeIgniter Broken PHP Syntax Hard Gate (valid=false, score=0)");
    }

    // ------------------------------------------------------------------
    // 5. ALL 6 CLEAN STACKS FAIRNESS PARITY (React, Vue, Vanilla, Laravel, CI4, CI3)
    // ------------------------------------------------------------------
    {
      const cleanReact = createTempRepo("clean-react", {
        "app/page.tsx": `export default function Home() { return <main><h1>Hello</h1></main>; }`,
        "app/globals.css": `body { margin: 0; font-family: sans-serif; }`,
      });
      const cleanVue = createTempRepo("clean-vue", {
        "src/App.vue": `
<template>
  <main>
    <img src="logo.png" alt="Logo" />
    <ul><li v-for="item in items" :key="item.id">{{ item.name }}</li></ul>
  </main>
</template>
<script setup lang="ts">
import { ref } from "vue";
const props = defineProps<{ title: string }>();
const items = ref([{ id: 1, name: "Item 1" }]);
</script>
<style scoped>
main { padding: 16px; }
</style>
`,
      });
      const cleanVanilla = createTempRepo("clean-vanilla", {
        "index.html": `<!doctype html><html><body><img src="hero.png" alt="Hero"><script type="module" src="main.js"></script></body></html>`,
        "style.css": `body { color: #222; }`,
        "main.js": `export function greet(name) { return "Hi " + name; }`,
      });
      const cleanLaravel = createTempRepo("clean-laravel", {
        artisan: "#!/usr/bin/env php\n<?php",
        "app/Http/Controllers/HomeController.php": `<?php
namespace App\\Http\\Controllers;
class HomeController {
    public function index() { return view('welcome'); }
}
`,
        "resources/views/welcome.blade.php": `<main><img src="logo.png" alt="Logo" /><h1>{{ $title }}</h1></main>`,
        "resources/css/app.css": `main { padding: 12px; }`,
      });
      const cleanCi3 = createTempRepo("clean-ci3", {
        "system/core/CodeIgniter.php": "<?php // core",
        "application/controllers/Home.php": `<?php
class Home extends CI_Controller {
    public function index() { $this->load->view('home'); }
}
`,
        "application/views/home.php": `<main><img src="logo.png" alt="Logo" /><h1><?= htmlspecialchars($title) ?></h1></main>`,
      });
      tempDirs.push(cleanReact, cleanVue, cleanVanilla, cleanLaravel, cleanCi3);

      const stacks = [
        ["React/Next", cleanReact, "react"],
        ["Vue/Nuxt", cleanVue, "vue"],
        ["Vanilla JS", cleanVanilla, "vanilla"],
        ["Laravel", cleanLaravel, "laravel"],
        ["CodeIgniter 3", cleanCi3, "ci"],
      ];

      const summary = [];
      for (const [label, dir, cat] of stacks) {
        const res = await analyzeAndGrade(dir, "PASS", cat);
        assert.strictEqual(res.finalScore, 100, `Clean ${label} should score 100, got ${res.finalScore}`);
        summary.push(`${label}=${res.finalScore}`);
      }
      console.log(`[PASS] 5. Clean Parity across all stacks (${summary.join(", ")})`);
    }

    // ------------------------------------------------------------------
    // 6. DEFECT DENSITY & HIGH_DUP FLAG CHECK FOR CI
    // ------------------------------------------------------------------
    {
      const ciSmall = calculateScoreFromMetrics(
        {
          volume: { codeFiles: 4, uiFiles: 3, controllerFiles: 4, viewFiles: 3 },
          universal: {
            duplicationPercent: 38,
            functions: [],
            nestingViolations: 0,
            circularDependencies: 0,
            highCouplingFiles: 0,
            webQualityIssues: 0,
            deadCodeCandidates: 0,
          },
          technology: { ci: { fatControllers: 1, viewLogicViolations: 1 } },
        },
        "PASS",
        "ci",
      );
      const ciLarge = calculateScoreFromMetrics(
        {
          volume: { codeFiles: 20, uiFiles: 15, controllerFiles: 16, viewFiles: 12 },
          universal: {
            duplicationPercent: 38,
            functions: [],
            nestingViolations: 0,
            circularDependencies: 0,
            highCouplingFiles: 0,
            webQualityIssues: 0,
            deadCodeCandidates: 0,
          },
          technology: { ci: { fatControllers: 4, viewLogicViolations: 4 } },
        },
        "PASS",
        "ci",
      );

      assert.deepStrictEqual(ciSmall.flags, ["HIGH_DUP"]);
      assert.strictEqual(ciSmall.scoreBreakdown.technology, 6);
      assert.strictEqual(ciLarge.scoreBreakdown.technology, 6, "Identical CI defect density (25% fatCtrl, 33% viewLogic) must yield equal tech score");
      console.log("[PASS] 6. CodeIgniter Defect Density Scale Invariance & HIGH_DUP Flag");
    }

    console.log("\n====================================================");
    console.log("  ALL 6-STACK VERIFICATION TESTS PASSED!");
    console.log("====================================================\n");
  } finally {
    for (const d of tempDirs) {
      if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
    }
  }
}

runTests().catch((err) => {
  console.error("\nTEST FAILED:", err);
  process.exit(1);
});
