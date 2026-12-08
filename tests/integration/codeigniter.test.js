import { describe, it, expect, afterEach } from "vitest";
import { analyzeAndGrade } from "../../core/analyzer.js";
import { validatePhpSyntax } from "../../core/metricsExtractor_php.js";
import { createTempRepoManager, generateLines } from "../helpers/tempRepo.js";

const { createRepo, cleanupAll } = createTempRepoManager();
afterEach(() => cleanupAll());

describe("Integration — CodeIgniter 4 Grader", () => {
  it("memberikan skor 100 untuk proyek CI4 bersih (view rendering normal tidak kena false positive)", async () => {
    const repo = createRepo("ci4-clean", {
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
      "public/css/app.css": `.card { padding: 16px; }`,
      "writable/cache/junk.php": `<?php if (1) { if (2) { if (3) { if (4) { echo 1; } } } }`,
      "app/Config/App.php": `<?php namespace Config; class App { public function x() { if (1) { if (2) { if (3) { if (4) {} } } } } }`,
    });

    expect(validatePhpSyntax(repo, "ci").valid).toBe(true);
    const { finalScore, rawMetrics } = await analyzeAndGrade(repo, "PASS", "ci");

    expect(rawMetrics.technology.ci.variant).toBe("ci4");
    expect(rawMetrics.technology.ci.fatControllers).toBe(0);
    expect(rawMetrics.technology.ci.viewLogicViolations).toBe(0);
    expect(rawMetrics.universal.nestingViolations).toBe(0);
    expect(rawMetrics.universal.webQualityIssues).toBe(0);
    expect(finalScore).toBe(100);
  });

  it("mendeteksi Fat Controller, View Logic Violation (DB/func/heavy logic), dead code, dan Web Quality di CI4", async () => {
    const fatBody = generateLines(55, (i) => `        $total += ${i};`);
    const repo = createRepo("ci4-dirty", {
      spark: "#!/usr/bin/env php\n<?php",
      "app/Controllers/OrderController.php": `<?php
namespace App\\Controllers;

use App\\Services\\UnusedInvoiceService;

class OrderController {
    public function checkout() {
        $total = 0;
${fatBody}
        return $total;
    }
}
`,
      "app/Views/orders/db_in_view.php": `
<?php $rows = db_connect()->query('SELECT * FROM orders')->getResult(); ?>
<img src="order.png" />
`,
      "app/Views/orders/func_in_view.php": `
<?php function calcTax($amount) { return $amount * 0.11; } ?>
<p><?= esc(calcTax(100)) ?></p>
`,
      "app/Views/orders/heavy_logic_view.php": `
<?php
$a = 1; $b = 2; $c = 3; $d = 4; $e = 5; $f = 6;
$g = $a + $b + $c + $d + $e + $f;
?>
<p><?= esc($g) ?></p>
`,
      "public/css/custom.css": `.btn { color: blue !important; }`,
      "public/css/bootstrap.min.css": `.b { color: red !important; }`,
    });

    const { finalScore, rawMetrics } = await analyzeAndGrade(repo, "PASS", "ci");

    expect(rawMetrics.technology.ci.fatControllers).toBe(1);
    expect(rawMetrics.technology.ci.viewLogicViolations).toBe(3);
    expect(rawMetrics.universal.deadCodeCandidates).toBe(1);
    expect(rawMetrics.universal.webQualityIssues).toBe(2);
    expect(finalScore).toBeLessThan(85);
  });

  it("menggagalkan Hard Gate (skor 0) jika file PHP CI4 memiliki fatal syntax error", async () => {
    const repo = createRepo("ci4-broken", {
      spark: "#!/usr/bin/env php\n<?php",
      "app/Controllers/Home.php": "<?php class Home { public function index( { echo 1; } }",
    });

    expect(validatePhpSyntax(repo, "ci").valid).toBe(false);
    const { finalScore } = await analyzeAndGrade(repo, "FAIL", "ci");
    expect(finalScore).toBe(0);
  });
});

describe("Integration — CodeIgniter 3 Grader", () => {
  it("mengabaikan core system/ (termasuk di jscpd & syntax check), mendeteksi coupling $this->load-> dan DB di View", async () => {
    const dupChunk = generateLines(10, (i) => `        $v${i} = ${i} * 2 + 1;`);
    const loadCalls = generateLines(13, (i) => `        $this->load->model('Model_${i}');`);
    const fatBody = generateLines(54, (i) => `        $acc += ${i};`);

    const repo = createRepo("ci3-full", {
      // Core system/ dan cache/ HARUS diabaikan sepenuhnya
      "system/core/CodeIgniter.php": `<?php
class CI_Core {
    public function coreMethod($x) {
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
<?php $users = $this->db->get('users')->result(); ?>
<img src="avatar.png" alt="Avatar" />
`,
    });

    expect(validatePhpSyntax(repo, "ci").valid).toBe(true);
    const { finalScore, rawMetrics } = await analyzeAndGrade(repo, "PASS", "ci");

    expect(rawMetrics.technology.ci.variant).toBe("ci3");
    expect(rawMetrics.technology.ci.fatControllers).toBe(1);
    expect(rawMetrics.technology.ci.viewLogicViolations).toBe(1);
    expect(rawMetrics.universal.highCouplingFiles).toBe(1);
    expect(rawMetrics.universal.nestingViolations).toBe(0);
    expect(rawMetrics.universal.duplicationPercent).toBe(0);
    expect(finalScore).toBeLessThan(95);
  });
});
