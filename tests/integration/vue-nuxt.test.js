import { describe, it, expect, afterEach } from "vitest";
import { analyzeAndGrade } from "../../core/analyzer.js";
import { createTempRepoManager, generateLines } from "../helpers/tempRepo.js";

const { createRepo, cleanupAll } = createTempRepoManager();
afterEach(() => cleanupAll());

describe("Integration — Vue 3 & Nuxt Grader", () => {
  it("memberikan skor 100 untuk Vue 3 <script setup lang='ts'> bersih (defineProps tidak dianggap dead code)", async () => {
    const repo = createRepo("vue-clean", {
      "src/App.vue": `
<template>
  <main>
    <img src="logo.png" :alt="title" />
    <ul>
      <li v-for="item in items" :key="item.id">{{ item.name }}</li>
    </ul>
  </main>
</template>

<script setup lang="ts">
import { ref } from "vue";
const props = defineProps<{ title: string }>();
const items = ref([{ id: 1, name: "Clean Vue" }]);
</script>

<style scoped>
main { padding: 16px; }
</style>
`,
    });

    const { finalScore, rawMetrics } = await analyzeAndGrade(repo, "PASS", "vue");

    expect(rawMetrics.universal.deadCodeCandidates).toBe(0);
    expect(rawMetrics.universal.webQualityIssues).toBe(0);
    expect(rawMetrics.technology.vue.godComponents).toBe(0);
    expect(rawMetrics.technology.vue.vForMissingKey).toBe(0);
    expect(rawMetrics.technology.vue.directDomAccess).toBe(0);
    expect(finalScore).toBe(100);
  });

  it("mendeteksi v-for tanpa :key, direct DOM access, God Component, duplikasi .vue, dan mengabaikan .nuxt", async () => {
    const dupBlock = `
      const a = 1;
      const b = 2;
      const c = a + b;
      const d = c * 2;
      const e = d - 1;
      const f = e + 10;
      console.log(a, b, c, d, e, f);
    `;
    const imports = generateLines(10, (i) => `import { u${i} } from "./u${i}";`);
    const filler = generateLines(220, (i) => `// baris komponen vue ${i}`);

    const repo = createRepo("vue-dirty", {
      "src/components/HeavyPage.vue": `
<template>
  <div>
    <img src="banner.png" />
    <ul>
      <li v-for="item in items">{{ item }}</li>
    </ul>
    <p>{{ title }} {{ count }} {{ doubled }}</p>
  </div>
</template>
<script setup lang="ts">
import { ref, computed, watch, onMounted } from "vue";
${imports}
const props = defineProps<{ title: string }>();
const items = ref(["x", "y"]);
const count = ref(0);
const doubled = computed(() => count.value * 2);
const unusedSecret = 42;
watch(count, () => {});
onMounted(() => {
  const el = document.querySelector(".box");
  if (el) console.log(el, u1);
});
function calc() {
  ${dupBlock}
}
calc();
${filler}
</script>
<style scoped>
.box { color: red !important; }
</style>
`,
      "src/components/CopyPage.vue": `
<template><div><p>Copy</p></div></template>
<script setup lang="ts">
function calcCopy() {
  ${dupBlock}
}
calcCopy();
</script>
`,
      // Folder generated Nuxt HARUS diabaikan
      ".nuxt/generated.js": `
        export function g1() { ${dupBlock} }
        export function g2() { ${dupBlock} }
      `,
    });

    const { finalScore, rawMetrics, scoreBreakdown } = await analyzeAndGrade(repo, "PASS", "vue");

    expect(rawMetrics.technology.vue.godComponents).toBe(1);
    expect(rawMetrics.technology.vue.vForMissingKey).toBe(1);
    expect(rawMetrics.technology.vue.directDomAccess).toBe(1);
    expect(rawMetrics.universal.duplicationPercent).toBeGreaterThan(0);
    expect(rawMetrics.universal.deadCodeCandidates).toBeGreaterThanOrEqual(1);
    expect(rawMetrics.universal.webQualityIssues).toBe(2); // 1 missingAlt + 1 !important
    expect(scoreBreakdown.technology).toBeLessThan(10);
    expect(scoreBreakdown.webQuality).toBeLessThan(10);
    expect(finalScore).toBeLessThan(92);
  });
});
