import { describe, it, expect, afterEach } from "vitest";
import {
  analyzeHtml,
  analyzeCss,
  analyzeWithBabel,
} from "../../core/metricsExtractor.js";
import { detectPhpFramework, validateGitHubUrl } from "../../core/executor.js";
import { detectCodeIgniterVariant } from "../../core/metricsExtractor_php.js";
import { createTempRepoManager } from "../helpers/tempRepo.js";

const { createRepo, cleanupAll } = createTempRepoManager();
afterEach(() => cleanupAll());

describe("Static Rules — HTML & CSS Analyzer", () => {
  it("mengabaikan komentar HTML/Blade, data-id, :id, dan ekspresi PHP/Blade dengan operator >", () => {
    const html = `
      <!-- <img src="commented.png"> -->
      {{-- <img src="blade-commented.png"> --}}
      <div data-id="same" :id="item.id"></div>
      <div data-id="same" :id="item.id"></div>
      <div id="hero"></div>
      <div id="hero"></div>
      <img src="<?= base_url('ok.png') ?>" alt="<?= $a > $b ? 'x' : 'y' ?>" />
      <img src="ok2.png" alt="{{ $a > $b ? 'x' : 'y' }}" />
      <img src="no-alt.png" />
    `;

    const res = analyzeHtml(html);
    expect(res.missingAlt).toBe(1);
    expect(res.duplicateIds).toBe(1);
  });

  it("menghitung !important dan mengabaikan komentar CSS", () => {
    const css = `
      /* .ignored { color: red !important; } */
      .btn { padding: 8px !important; color: #fff !important; }
    `;
    expect(analyzeCss(css).cssImportantCount).toBe(2);
  });
});

describe("Static Rules — Babel AST (Nesting Depth, Dead Code, TypeScript)", () => {
  it("tidak menghitung rantai datar else-if sebagai nesting", () => {
    const code = `
      function classify(x) {
        if (x === 1) return "a";
        else if (x === 2) return "b";
        else if (x === 3) return "c";
        else if (x === 4) return "d";
        else if (x === 5) return "e";
        return "z";
      }
    `;
    expect(analyzeWithBabel(code, ".js").nestingViolations).toBe(0);
  });

  it("mengizinkan nesting hingga level 3 dan menghukum mulai level 4 (termasuk for..of)", () => {
    const depth3 = `
      function ok(a, list, c) {
        if (a) {
          for (const item of list) {
            if (c) console.log(item);
          }
        }
      }
    `;
    const depth4 = `
      function bad(a, list, c, d) {
        if (a) {
          for (const item of list) {
            if (c) {
              if (d) console.log(item);
            }
          }
        }
      }
    `;

    expect(analyzeWithBabel(depth3, ".js").nestingViolations).toBe(0);
    expect(analyzeWithBabel(depth4, ".js").nestingViolations).toBe(1);
  });

  it("mendeteksi variabel lokal tidak terpakai di dalam export function tanpa menghitung ganda", () => {
    const code = `
      export function processData(input) {
        const deadLocal = 123;
        return input * 2;
      }
    `;
    expect(analyzeWithBabel(code, ".js").deadCodeCandidates).toBe(1);
  });

  it("mem-parse generic arrow function pada file .ts murni tanpa bentrok plugin JSX", () => {
    const tsCode = `
      export const identity = <T>(val: T): T => {
        if (val) return val;
        return val;
      };
    `;
    const res = analyzeWithBabel(tsCode, ".ts");
    expect(res.nestingViolations).toBe(0);
    expect(res.deadCodeCandidates).toBe(0);
  });
});

describe("Static Rules — Deteksi Framework PHP (Laravel vs CI4 vs CI3)", () => {
  it("membedakan Laravel, CI4 (dengan/tanpa spark), CI3, dan repo JS secara akurat", () => {
    const laravel = createRepo("laravel", {
      "composer.json": JSON.stringify({ require: { "laravel/framework": "^11.0" } }),
      artisan: "#!/usr/bin/env php\n<?php",
    });
    const ci4 = createRepo("ci4", {
      "composer.json": JSON.stringify({ require: { "codeigniter4/framework": "^4.5" } }),
      spark: "#!/usr/bin/env php\n<?php",
      "app/Controllers/Home.php": "<?php namespace App\\Controllers; class Home {}",
    });
    const ci4NoSpark = createRepo("ci4-nospark", {
      "app/Config/App.php": "<?php namespace Config; class App {}",
      "app/Controllers/Home.php": "<?php namespace App\\Controllers; class Home {}",
    });
    const ci3 = createRepo("ci3", {
      "system/core/CodeIgniter.php": "<?php // core",
      "application/controllers/Welcome.php": "<?php class Welcome {}",
    });
    const js = createRepo("js", {
      "package.json": JSON.stringify({ dependencies: { react: "^19.0.0" } }),
    });

    expect(detectPhpFramework(laravel)).toBe("laravel");
    expect(detectPhpFramework(ci4)).toBe("ci");
    expect(detectCodeIgniterVariant(ci4)).toBe("ci4");
    expect(detectPhpFramework(ci4NoSpark)).toBe("ci");
    expect(detectCodeIgniterVariant(ci4NoSpark)).toBe("ci4");
    expect(detectPhpFramework(ci3)).toBe("ci");
    expect(detectCodeIgniterVariant(ci3)).toBe("ci3");
    expect(detectPhpFramework(js)).toBeNull();
  });
});

describe("Static Rules — Validasi URL GitHub (Input Peserta)", () => {
  it("menerima URL repository GitHub HTTPS yang valid (dengan/tanpa .git atau trailing slash)", () => {
    expect(validateGitHubUrl("https://github.com/Informind-Fest/boilerplate-laravel")).toBe(
      "https://github.com/Informind-Fest/boilerplate-laravel",
    );
    expect(validateGitHubUrl("https://github.com/Informind-Fest/app.git")).toBe(
      "https://github.com/Informind-Fest/app.git",
    );
    expect(validateGitHubUrl("https://github.com/Informind-Fest/app/")).toBe(
      "https://github.com/Informind-Fest/app",
    );
    expect(validateGitHubUrl("https://www.github.com/Informind-Fest/app")).toBe(
      "https://www.github.com/Informind-Fest/app",
    );
  });

  it("menolak URL non-HTTPS, bukan GitHub, link profil, link /tree/main, query param, dan credential", () => {
    expect(() => validateGitHubUrl("http://github.com/user/repo")).toThrow();
    expect(() => validateGitHubUrl("https://gitlab.com/user/repo")).toThrow();
    expect(() => validateGitHubUrl("https://github.com/only-username")).toThrow();
    expect(() => validateGitHubUrl("https://github.com/user/repo/tree/main")).toThrow();
    expect(() => validateGitHubUrl("https://github.com/user/repo?tab=readme-ov-file")).toThrow();
    expect(() => validateGitHubUrl("https://user:secret@github.com/user/repo")).toThrow();
    expect(() => validateGitHubUrl("bukan-url-sama-sekali")).toThrow();
  });
});
