import { describe, it, expect, afterEach } from "vitest";
import { analyzeAndGrade } from "../../core/analyzer.js";
import { validatePhpSyntax } from "../../core/metricsExtractor_php.js";
import { createTempRepoManager, generateLines } from "../helpers/tempRepo.js";

const { createRepo, cleanupAll } = createTempRepoManager();
afterEach(() => cleanupAll());

describe("Integration — Laravel (PHP Monolith) Grader", () => {
  it("memberikan skor 100 untuk proyek Laravel bersih (PHP 8.x, Blade bersih, migrations diabaikan)", async () => {
    const repo = createRepo("laravel-clean", {
      artisan: "#!/usr/bin/env php\n<?php",
      "composer.json": JSON.stringify({ require: { "laravel/framework": "^11.0" } }),
      "app/Http/Controllers/HomeController.php": `<?php
namespace App\\Http\\Controllers;

use App\\Models\\User;

class HomeController {
    public function index(User $user) {
        if ($user->role === 'admin') {
            return 'admin';
        } elseif ($user->role === 'editor') {
            return 'editor';
        } elseif ($user->role === 'author') {
            return 'author';
        } elseif ($user->role === 'member') {
            return 'member';
        }
        return 'guest';
    }
}
`,
      "resources/views/welcome.blade.php": `
{{-- @php $komentarHarusDiabaikan = true; @endphp --}}
<main>
  <img src="logo.png" alt="{{ $title }}" />
  <h1>{{ $title }}</h1>
</main>
`,
      "resources/css/app.css": `main { padding: 16px; }`,
      "database/migrations/2026_01_01_create_users.php": `<?php
class CreateUsers {
    public function up() {
        if (true) { if (true) { if (true) { if (true) { if (true) {} } } } }
    }
}
`,
    });

    expect(validatePhpSyntax(repo, "laravel").valid).toBe(true);
    const { finalScore, rawMetrics } = await analyzeAndGrade(repo, "PASS", "laravel");

    expect(rawMetrics.universal.nestingViolations).toBe(0);
    expect(rawMetrics.universal.deadCodeCandidates).toBe(0);
    expect(rawMetrics.universal.webQualityIssues).toBe(0);
    expect(rawMetrics.technology.laravel.fatControllers).toBe(0);
    expect(rawMetrics.technology.laravel.bladeLogicViolations).toBe(0);
    expect(finalScore).toBe(100);
  });

  it("mendeteksi Fat Controller, Blade @php, Web Quality, PHP dead code, nesting level 4, dan resources/js", async () => {
    const fatBody = generateLines(55, (i) => `        $sum += ${i};`);
    const repo = createRepo("laravel-dirty", {
      artisan: "#!/usr/bin/env php\n<?php",
      "app/Http/Controllers/UserController.php": `<?php
namespace App\\Http\\Controllers;

use App\\Models\\User;
use App\\Services\\UnusedService;
use App\\DTO\\DocOnlyDto;

/**
 * @property DocOnlyDto $dto
 */
class UserController {
    public function store(User $user) {
        $sum = 0;
${fatBody}
        if ($user->a) {
            if ($user->b) {
                if ($user->c) {
                    if ($user->d) {
                        return $sum;
                    }
                }
            }
        }
        return $this->usedHelper($sum);
    }

    private function usedHelper($val) {
        return $val;
    }

    private function unusedPrivateMethod() {
        return 999;
    }
}
`,
      "resources/views/profile.blade.php": `
@php $heavy = 123; @endphp
<div id="card"></div>
<div id="card"></div>
<img src="avatar.png" />
`,
      "resources/css/app.css": `.btn { margin: 0 !important; }`,
      "public/css/bootstrap.min.css": `.ignored { color: red !important; }`,
      "resources/js/app.js": `
export function boot(flag) {
  const unusedJsLocal = 10;
  return flag ? 1 : 0;
}
`,
    });

    const { finalScore, rawMetrics, scoreBreakdown } = await analyzeAndGrade(repo, "PASS", "laravel");

    expect(rawMetrics.technology.laravel.fatControllers).toBe(1);
    expect(rawMetrics.technology.laravel.bladeLogicViolations).toBe(1);
    expect(rawMetrics.universal.nestingViolations).toBe(1);
    expect(rawMetrics.universal.deadCodeCandidates).toBe(3); // UnusedService + unusedPrivateMethod + unusedJsLocal
    expect(rawMetrics.universal.webQualityIssues).toBe(3);   // 1 missingAlt + 1 duplicateId + 1 !important
    expect(scoreBreakdown.technology).toBeLessThan(10);
    expect(scoreBreakdown.webQuality).toBeLessThan(10);
    expect(scoreBreakdown.deadCode).toBeLessThan(5);
    expect(finalScore).toBeLessThan(90);
  });

  it("menggagalkan Hard Gate (skor 0) bila terdapat fatal PHP syntax error", async () => {
    const repo = createRepo("laravel-broken-syntax", {
      artisan: "#!/usr/bin/env php\n<?php",
      "app/Http/Controllers/BrokenController.php": `<?php
class BrokenController {
    public function index( {
        echo "syntax error";
    }
}
`,
    });

    const syntax = validatePhpSyntax(repo, "laravel");
    expect(syntax.valid).toBe(false);
    expect(syntax.errors.length).toBeGreaterThan(0);

    const { finalScore } = await analyzeAndGrade(repo, "FAIL", "laravel");
    expect(finalScore).toBe(0);
  });

  it("mendeteksi Cyclomatic Complexity tinggi (> 5) dan Function Size panjang (> 40 LOC) di PHP", async () => {
    const longServiceBody = generateLines(46, (i) => `        $total += $base + ${i};`);
    const repo = createRepo("laravel-complexity-size", {
      artisan: "#!/usr/bin/env php\n<?php",
      "app/Services/DiscountService.php": `<?php
namespace App\\Services;

class DiscountService {
    public function evaluate($tier, $qty, $vip, $promo) {
        $score = 0;
        if ($tier === 'gold' && $qty > 5) {
            $score += 30;
        } elseif ($tier === 'silver' || $vip) {
            $score += 20;
        } elseif ($tier === 'bronze' && $promo) {
            $score += 10;
        }

        switch ($tier) {
            case 'gold': $score += 5; break;
            case 'silver': $score += 3; break;
            case 'bronze': $score += 1; break;
        }

        return $vip ? $score * 2 : $score;
    }

    public function buildDetailedSummary($base) {
        $total = 0;
${longServiceBody}
        return $total;
    }
}
`,
    });

    const { rawMetrics, scoreBreakdown, finalScore } = await analyzeAndGrade(
      repo,
      "PASS",
      "laravel",
    );

    const complexMethod = rawMetrics.universal.functions.find(
      (f) => f.name === "evaluate" && f.complexity > 5,
    );
    const longMethod = rawMetrics.universal.functions.find(
      (f) => f.name === "buildDetailedSummary" && f.loc > 40,
    );

    expect(complexMethod).toBeDefined();
    expect(longMethod).toBeDefined();
    expect(scoreBreakdown.complexity).toBeLessThan(15);
    expect(scoreBreakdown.functionSize).toBeLessThan(10);
    expect(finalScore).toBeLessThan(100);
  });
});
