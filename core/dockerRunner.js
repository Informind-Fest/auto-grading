import { spawn } from "child_process";
import { GRADING_CONFIG } from "../config/gradingConfig.js";
import {
  isLikelyNodeCompatibilityError,
  isOpenSslLegacyError,
} from "./envDetector.js";

const HEARTBEAT_INTERVAL_MS = 5000;
const MAX_OUTPUT_LINES = 100;

let cachedDockerVersion = null;
const verifiedImages = new Set();

function runDockerCli(args, options = {}) {
  const {
    timeoutMs = 60000,
    label = "docker",
    containerName = null,
    quiet = false,
  } = options;

  return new Promise((resolve, reject) => {
    const startTime = Date.now();
    let settled = false;
    let timedOut = false;
    const outputLines = [];

    const pushOutput = (chunk) => {
      const lines = chunk.toString("utf8").split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        outputLines.push(line);
        if (outputLines.length > MAX_OUTPUT_LINES) {
          outputLines.shift();
        }
      }
    };

    const child = spawn("docker", args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    child.stdout?.on("data", pushOutput);
    child.stderr?.on("data", pushOutput);

    const heartbeat = quiet
      ? null
      : setInterval(() => {
          const elapsedSec = Math.round((Date.now() - startTime) / 1000);
          console.log(`  [${label}] masih berjalan... (${elapsedSec}s)`);
        }, HEARTBEAT_INTERVAL_MS);

    const forceRemoveContainer = () => {
      if (!containerName) return;
      try {
        const cleaner = spawn("docker", ["rm", "-f", containerName], {
          stdio: "ignore",
          windowsHide: true,
        });
        cleaner.on("error", () => {});
      } catch {
        // Abaikan jika container sudah dihapus
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      forceRemoveContainer();
      try {
        child.kill("SIGKILL");
      } catch {
        // Abaikan jika proses sudah keluar
      }
      setTimeout(() => {
        if (!settled) {
          settled = true;
          if (heartbeat) clearInterval(heartbeat);
          const tail = outputLines.slice(-10).join("\n");
          reject(
            new Error(
              `[${label}] Timeout setelah ${Math.round(timeoutMs / 1000)}s.${tail ? `\n${tail}` : ""}`,
            ),
          );
        }
      }, 2000).unref();
    }, timeoutMs);

    const cleanup = () => {
      if (heartbeat) clearInterval(heartbeat);
      clearTimeout(timer);
    };

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();

      const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);
      const tail = outputLines.slice(-10).join("\n");

      if (timedOut) {
        reject(
          new Error(
            `[${label}] Timeout setelah ${Math.round(timeoutMs / 1000)}s.${tail ? `\n${tail}` : ""}`,
          ),
        );
        return;
      }

      if (code !== 0) {
        reject(
          new Error(
            `[${label}] Keluar dengan kode ${code} (${durationSec}s).${tail ? `\n${tail}` : ""}`,
          ),
        );
        return;
      }

      resolve({ durationSec, output: outputLines.join("\n"), tail });
    });
  });
}

export async function checkDockerAvailable() {
  if (cachedDockerVersion) {
    return { available: true, version: cachedDockerVersion };
  }

  try {
    const res = await runDockerCli(
      ["info", "--format", "{{.ServerVersion}}"],
      { timeoutMs: 15000, label: "docker info", quiet: true },
    );
    cachedDockerVersion = res.output.trim() || "unknown";
    return { available: true, version: cachedDockerVersion };
  } catch (err) {
    return {
      available: false,
      error:
        "Docker Engine tidak aktif atau belum terpasang. Pastikan Docker Desktop sudah berjalan.",
      detail: err.message,
    };
  }
}

export function getNodeDockerImage(nodeMajor) {
  const variant = GRADING_CONFIG.execution.docker.imageVariant || "slim";
  return `node:${nodeMajor}-${variant}`;
}

export async function ensureDockerImage(imageTag) {
  if (verifiedImages.has(imageTag)) return;

  try {
    await runDockerCli(["image", "inspect", imageTag], {
      timeoutMs: 15000,
      label: `docker inspect ${imageTag}`,
      quiet: true,
    });
    verifiedImages.add(imageTag);
    return;
  } catch {
    // Image belum ada di lokal, tarik dari Docker Hub
  }

  console.log(`[Docker] Menarik image ${imageTag} (hanya sekali, setelah itu di-cache)...`);
  const pullTimeout = GRADING_CONFIG.execution.docker.pullTimeoutMs || 180000;
  const res = await runDockerCli(["pull", imageTag], {
    timeoutMs: pullTimeout,
    label: `docker pull ${imageTag}`,
  });
  console.log(`[Docker] Image ${imageTag} siap (${res.durationSec}s).`);
  verifiedImages.add(imageTag);
}

function buildContainerScript(packageManager, hasBuildScript, nodeMajor) {
  const pmName = packageManager?.name || "npm";
  const steps = [
    "set -e",
    "mkdir -p /work /pkg-cache/npm /pkg-cache/pnpm /pkg-cache/yarn /pkg-cache/corepack",
    "tar -C /src --exclude=.git --exclude=node_modules --exclude=.next --exclude=.nuxt --exclude=.output --exclude=dist --exclude=build -cf - . | tar -C /work -xf -",
    "cd /work",
    `echo "[Docker] Runtime: $(node -v) | Package Manager: ${pmName}"`,
  ];

  if (pmName === "pnpm") {
    if (nodeMajor >= 16) {
      steps.push("corepack enable || npm install -g pnpm");
    } else {
      steps.push("npm install -g pnpm@7");
    }
    steps.push("pnpm install --no-frozen-lockfile");
    if (hasBuildScript) {
      steps.push("pnpm run build");
    }
  } else if (pmName === "yarn") {
    if (nodeMajor >= 16) {
      steps.push("corepack enable || npm install -g yarn");
    }
    steps.push("yarn install");
    if (hasBuildScript) {
      steps.push("yarn build");
    }
  } else {
    steps.push("npm install --no-audit --no-fund --prefer-offline");
    if (hasBuildScript) {
      steps.push("npm run build");
    }
  }

  return steps.join(" && ");
}

export async function runSingleDockerBuild(repoPath, options) {
  const {
    nodeMajor,
    packageManager,
    hasBuildScript,
    extraEnv = {},
  } = options;

  const dockerCfg = GRADING_CONFIG.execution.docker;
  const imageTag = getNodeDockerImage(nodeMajor);
  await ensureDockerImage(imageTag);

  const containerName = `informind-build-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const script = buildContainerScript(packageManager, hasBuildScript, nodeMajor);

  const args = [
    "run",
    "--rm",
    "--name",
    containerName,
    "--cpus",
    String(dockerCfg.cpus || "2"),
    "--memory",
    String(dockerCfg.memory || "2g"),
    "--pids-limit",
    String(dockerCfg.pidsLimit || 256),
    "-e",
    "CI=true",
    "-e",
    "COREPACK_ENABLE_DOWNLOAD_PROMPT=0",
    "-e",
    "COREPACK_HOME=/pkg-cache/corepack",
    "-e",
    "npm_config_cache=/pkg-cache/npm",
    "-e",
    "npm_config_audit=false",
    "-e",
    "npm_config_fund=false",
    "-e",
    "npm_config_progress=false",
    "-e",
    "PNPM_STORE_DIR=/pkg-cache/pnpm",
    "-e",
    "YARN_CACHE_FOLDER=/pkg-cache/yarn",
  ];

  for (const [k, v] of Object.entries(extraEnv)) {
    args.push("-e", `${k}=${v}`);
  }

  // Mount repo secara READ-ONLY agar kode peserta tidak bisa memodifikasi host
  args.push("-v", `${repoPath}:/src:ro`);

  if (dockerCfg.useCacheVolume) {
    args.push("-v", `${dockerCfg.cacheVolumeName}:/pkg-cache`);
  }

  args.push("-w", "/work", imageTag, "sh", "-lc", script);

  const phaseLabel = hasBuildScript
    ? `docker node:${nodeMajor} install+build`
    : `docker node:${nodeMajor} install`;

  const res = await runDockerCli(args, {
    timeoutMs: dockerCfg.timeoutMs || 240000,
    label: phaseLabel,
    containerName,
  });

  return {
    success: true,
    nodeMajor,
    imageTag,
    durationSec: res.durationSec,
    output: res.tail,
  };
}

export async function runAdaptiveDockerBuild(repoPath, envInfo, hasBuildScript) {
  const { fallbackNodeMajors } = GRADING_CONFIG.execution;
  const primaryMajor = envInfo.nodeMajor;

  // 1. Percobaan utama dengan versi Node terdeteksi
  try {
    return await runSingleDockerBuild(repoPath, {
      nodeMajor: primaryMajor,
      packageManager: envInfo.packageManager,
      hasBuildScript,
    });
  } catch (primaryErr) {
    // Jika error OpenSSL 3 (umum di CRA/webpack lama), coba sekali dengan legacy provider
    if (primaryMajor >= 18 && isOpenSslLegacyError(primaryErr.message)) {
      console.log(
        `[Docker] Terdeteksi error OpenSSL 3 di Node ${primaryMajor}. Mencoba ulang dengan NODE_OPTIONS=--openssl-legacy-provider...`,
      );
      try {
        return await runSingleDockerBuild(repoPath, {
          nodeMajor: primaryMajor,
          packageManager: envInfo.packageManager,
          hasBuildScript,
          extraEnv: { NODE_OPTIONS: "--openssl-legacy-provider" },
        });
      } catch {
        // Lanjutkan ke smart fallback jika diizinkan
      }
    }

    // Jika versi Node eksplisit dipin oleh peserta (misal .nvmrc / engines.node),
    // jangan diam-diam ganti versi kecuali error kompatibilitas nyata tidak ada gunanya di-override.
    if (envInfo.isExplicit) {
      throw primaryErr;
    }

    // Jika repo TIDAK mencantumkan versi Node dan gagal karena indikasi kompatibilitas runtime/install,
    // coba smart fallback ke versi LTS lain.
    if (!isLikelyNodeCompatibilityError(primaryErr.message)) {
      throw primaryErr;
    }

    const candidates = fallbackNodeMajors.filter((m) => m !== primaryMajor);
    let lastError = primaryErr;

    for (const candidateMajor of candidates) {
      console.log(
        `[Docker Fallback] Gagal di Node ${primaryMajor} (indikasi mismatch runtime). Mencoba Node ${candidateMajor}...`,
      );
      try {
        const res = await runSingleDockerBuild(repoPath, {
          nodeMajor: candidateMajor,
          packageManager: envInfo.packageManager,
          hasBuildScript,
        });
        return { ...res, usedFallback: true };
      } catch (candidateErr) {
        lastError = candidateErr;
        if (!isLikelyNodeCompatibilityError(candidateErr.message)) {
          // Error sudah berubah menjadi error kode/build biasa (bukan mismatch Node)
          throw candidateErr;
        }
      }
    }

    throw lastError;
  }
}
