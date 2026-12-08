import { describe, it, expect, afterEach } from "vitest";
import { analyzeAndGrade } from "../../core/analyzer.js";
import { createTempRepoManager } from "../helpers/tempRepo.js";

const { createRepo, cleanupAll } = createTempRepoManager();
afterEach(() => cleanupAll());

describe("Integration — Vanilla JS Grader", () => {
  it("memberikan skor 100 untuk Vanilla JS modular (ES Module tidak dianggap global pollution)", async () => {
    const repo = createRepo("vanilla-clean", {
      "index.html": `<!doctype html>
<html lang="id">
  <body>
    <img src="hero.png" alt="Hero Banner" />
    <button id="submit-btn">Kirim</button>
    <script type="module" src="js/main.js"></script>
  </body>
</html>`,
      "css/style.css": `.btn { padding: 10px 16px; }`,
      "js/main.js": `
export const API_ENDPOINT = "/api/v1";

export function greetUser(name) {
  return \`Halo, \${name}\`;
}
`,
    });

    const { finalScore, rawMetrics } = await analyzeAndGrade(repo, "PASS", "vanilla");

    expect(rawMetrics.technology.vanilla.inlineEvents).toBe(0);
    expect(rawMetrics.technology.vanilla.inlineStyles).toBe(0);
    expect(rawMetrics.technology.vanilla.globalPollutions).toBe(0);
    expect(rawMetrics.technology.vanilla.domQueriesInLoop).toBe(0);
    expect(rawMetrics.universal.webQualityIssues).toBe(0);
    expect(finalScore).toBe(100);
  });

  it("mendeteksi inline event, inline style, global variable pollution, dan DOM query di dalam loop", async () => {
    const repo = createRepo("vanilla-dirty", {
      "index.html": `<!doctype html>
<html>
  <body>
    <img src="no-alt.png" />
    <button onclick="handleClick()" style="color: red;">Klik</button>
    <div style="margin: 10px;" onmouseover="hoverMe()">Box</div>
  </body>
</html>`,
      "script.js": `
var globalCounter = 0;

function renderItems(items) {
  for (let i = 0; i < items.length; i++) {
    const list = document.querySelector("#list");
    if (list) globalCounter += i;
  }
  return globalCounter;
}
renderItems([1, 2, 3]);
`,
    });

    const { finalScore, rawMetrics, scoreBreakdown } = await analyzeAndGrade(repo, "PASS", "vanilla");

    expect(rawMetrics.technology.vanilla.inlineEvents).toBe(2);
    expect(rawMetrics.technology.vanilla.inlineStyles).toBe(2);
    expect(rawMetrics.technology.vanilla.globalPollutions).toBe(1);
    expect(rawMetrics.technology.vanilla.domQueriesInLoop).toBe(1);
    expect(rawMetrics.universal.webQualityIssues).toBe(1);
    expect(scoreBreakdown.technology).toBeLessThan(10);
    expect(scoreBreakdown.webQuality).toBeLessThan(10);
    expect(finalScore).toBeLessThan(92);
  });
});
