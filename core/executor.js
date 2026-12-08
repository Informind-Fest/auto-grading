import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { TEMP_DIR } from '../utils/fileManager.js';
import { GRADING_CONFIG } from '../config/gradingConfig.js';
import { validatePhpSyntax } from './metricsExtractor_php.js';
import { detectProjectEnvironment } from './envDetector.js';
import {
    checkDockerAvailable,
    runAdaptiveDockerBuild,
} from './dockerRunner.js';

const CLONE_TIMEOUT_MS = 120000;
const COMMAND_TIMEOUT_MS = 180000;
const HEARTBEAT_INTERVAL_MS = 5000;
const MAX_OUTPUT_LINES = 80;

export function validateGitHubUrl(repoUrl) {
    let url;
    try {
        url = new URL(repoUrl);
    } catch {
        throw new Error("Link GitHub tidak valid.");
    }

    if (url.protocol !== "https:" || !["github.com", "www.github.com"].includes(url.hostname.toLowerCase())) {
        throw new Error("Hanya URL repository HTTPS dari github.com yang diperbolehkan.");
    }
    if (url.username || url.password || url.search || url.hash) {
        throw new Error("URL repository tidak boleh berisi credential atau parameter tambahan.");
    }

    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 2) {
        throw new Error("URL harus menunjuk langsung ke root repository (format: https://github.com/user/repo).");
    }
    return url.toString().replace(/\/$/, "");
}

export function detectPhpFramework(repoPath) {
    // 1. Cek Laravel terlebih dahulu
    if (fs.existsSync(path.join(repoPath, 'artisan'))) {
        return 'laravel';
    }

    const composerPath = path.join(repoPath, 'composer.json');
    if (fs.existsSync(composerPath)) {
        try {
            const composerData = JSON.parse(fs.readFileSync(composerPath, 'utf-8'));
            const allComposerDeps = {
                ...composerData.require,
                ...composerData['require-dev'],
            };
            if (allComposerDeps['laravel/framework']) return 'laravel';
            if (allComposerDeps['codeigniter4/framework']) return 'ci';
        } catch {
            // Lanjutkan ke deteksi struktur folder jika composer.json rusak
        }
    }

    // 2. Cek CodeIgniter 4 (file spark atau struktur app/Config/App.php + app/Controllers)
    if (
        fs.existsSync(path.join(repoPath, 'spark')) ||
        (fs.existsSync(path.join(repoPath, 'app', 'Config', 'App.php')) &&
            fs.existsSync(path.join(repoPath, 'app', 'Controllers')))
    ) {
        return 'ci';
    }

    // 3. Cek CodeIgniter 3 (system/core/CodeIgniter.php atau application/controllers + system/autoload)
    if (
        fs.existsSync(path.join(repoPath, 'system', 'core', 'CodeIgniter.php')) ||
        (fs.existsSync(path.join(repoPath, 'application', 'controllers')) &&
            (fs.existsSync(path.join(repoPath, 'system')) ||
                fs.existsSync(path.join(repoPath, 'application', 'config', 'autoload.php'))))
    ) {
        return 'ci';
    }

    return null;
}

function killProcessTree(child) {
    if (!child || !child.pid) return;

    if (process.platform === 'win32') {
        try {
            const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
                stdio: 'ignore',
                windowsHide: true,
            });
            killer.on('error', () => {
                try { child.kill('SIGKILL'); } catch {}
            });
            killer.on('close', (code) => {
                if (code !== 0) {
                    try { child.kill('SIGKILL'); } catch {}
                }
            });
            setTimeout(() => {
                if (!child.killed) {
                    try { child.kill('SIGKILL'); } catch {}
                }
            }, 500).unref();
        } catch {
            try { child.kill('SIGKILL'); } catch {}
        }
    } else {
        try {
            child.kill('SIGKILL');
        } catch {
            // Process mungkin sudah berhenti
        }
    }
}

export function runCommandAsync(command, args, options = {}) {
    const {
        cwd = process.cwd(),
        timeoutMs = COMMAND_TIMEOUT_MS,
        label = command,
        useShell = false,
        extraEnv = {},
    } = options;

    return new Promise((resolve, reject) => {
        const startTime = Date.now();
        let settled = false;
        let timedOut = false;
        const outputLines = [];

        const pushOutput = (chunk) => {
            const lines = chunk.toString('utf8').split(/\r?\n/).filter(Boolean);
            for (const line of lines) {
                outputLines.push(line);
                if (outputLines.length > MAX_OUTPUT_LINES) {
                    outputLines.shift();
                }
            }
        };

        const child = spawn(command, args, {
            cwd,
            shell: useShell,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            env: {
                ...process.env,
                CI: 'true',
                GIT_TERMINAL_PROMPT: '0',
                npm_config_progress: 'false',
                npm_config_audit: 'false',
                npm_config_fund: 'false',
                ...extraEnv,
            },
        });

        child.stdout?.on('data', pushOutput);
        child.stderr?.on('data', pushOutput);

        const heartbeat = setInterval(() => {
            const elapsedSec = Math.round((Date.now() - startTime) / 1000);
            console.log(`  [${label}] masih berjalan... (${elapsedSec}s)`);
        }, HEARTBEAT_INTERVAL_MS);

        const timer = setTimeout(() => {
            timedOut = true;
            killProcessTree(child);
            setTimeout(() => {
                if (!settled) {
                    settled = true;
                    cleanup();
                    const tail = outputLines.slice(-8).join('\n');
                    reject(
                        new Error(
                            `[${label}] Timeout setelah ${Math.round(timeoutMs / 1000)}s.${tail ? `\n${tail}` : ''}`,
                        ),
                    );
                }
            }, 1500).unref();
        }, timeoutMs);

        const cleanup = () => {
            clearInterval(heartbeat);
            clearTimeout(timer);
        };

        child.on('error', (err) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
        });

        child.on('close', (code) => {
            if (settled) return;
            settled = true;
            cleanup();

            const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);
            const tail = outputLines.slice(-8).join('\n');

            if (timedOut) {
                reject(
                    new Error(
                        `[${label}] Timeout setelah ${Math.round(timeoutMs / 1000)}s.${tail ? `\n${tail}` : ''}`,
                    ),
                );
                return;
            }

            if (code !== 0) {
                reject(
                    new Error(
                        `[${label}] Keluar dengan kode ${code} (${durationSec}s).${tail ? `\n${tail}` : ''}`,
                    ),
                );
                return;
            }

            resolve({ durationSec, output: tail });
        });
    });
}

async function runLocalJsBuild(repoPath, hasBuildScript) {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const useShell = process.platform === 'win32';

    console.log(`[Local Runner] Installing dependencies...`);
    try {
        const installRes = await runCommandAsync(
            npmCmd,
            ['install', '--no-audit', '--no-fund', '--prefer-offline'],
            {
                cwd: repoPath,
                timeoutMs: COMMAND_TIMEOUT_MS,
                label: 'npm install',
                useShell,
            },
        );
        console.log(`Dependencies ter-install (${installRes.durationSec}s).`);
    } catch (installError) {
        console.log(`Build Status: FAIL (npm install gagal)`);
        console.log(installError.message);
        return { statusBuild: 'FAIL', runner: 'local', nodeUsed: process.version };
    }

    console.log(`[Local Runner] Testing build process...`);
    try {
        if (hasBuildScript) {
            const buildRes = await runCommandAsync(
                npmCmd,
                ['run', 'build'],
                {
                    cwd: repoPath,
                    timeoutMs: COMMAND_TIMEOUT_MS,
                    label: 'npm run build',
                    useShell,
                },
            );
            console.log(`Build Status: PASS (${buildRes.durationSec}s)`);
        } else {
            console.log(`Build Status: PASS (Skipped: No build script in package.json)`);
        }
        return { statusBuild: 'PASS', runner: 'local', nodeUsed: process.version };
    } catch (buildError) {
        console.log(`Build Status: FAIL (npm run build gagal)`);
        console.log(buildError.message);
        return { statusBuild: 'FAIL', runner: 'local', nodeUsed: process.version };
    }
}

export async function runJsBuildStep(repoPath, packageData, hasBuildScript) {
    const execCfg = GRADING_CONFIG.execution || {};
    const envInfo = detectProjectEnvironment(repoPath, packageData);

    console.log(
        `[Env-Detect] Node target: v${envInfo.nodeMajor} (sumber: ${envInfo.source}${envInfo.rawSpec ? ` -> "${envInfo.rawSpec}"` : ''}) | Package Manager: ${envInfo.packageManager.name} (${envInfo.packageManager.source})`,
    );

    if (execCfg.buildRunner === 'docker') {
        const dockerStatus = await checkDockerAvailable();
        if (!dockerStatus.available) {
            if (execCfg.fallbackToLocalIfNoDocker) {
                console.log(`[Warning] ${dockerStatus.error} Fallback ke Local Runner...`);
                const localRes = await runLocalJsBuild(repoPath, hasBuildScript);
                return { ...localRes, envInfo };
            }
            console.log(`[Docker Error] ${dockerStatus.error}`);
            return {
                statusBuild: 'FAIL',
                runner: 'docker',
                nodeUsed: null,
                envInfo,
                error: dockerStatus.error,
            };
        }

        const modeDesc = hasBuildScript ? 'install + build' : 'install (tanpa script build)';
        console.log(`[Docker Runner] Menjalankan ${modeDesc} di container node:${envInfo.nodeMajor}-slim...`);

        try {
            const dockerRes = await runAdaptiveDockerBuild(repoPath, envInfo, hasBuildScript);
            const fallbackNote = dockerRes.usedFallback ? ' [via fallback]' : '';
            console.log(
                `Build Status: PASS (Docker ${dockerRes.imageTag}${fallbackNote}, ${dockerRes.durationSec}s)`,
            );
            return {
                statusBuild: 'PASS',
                runner: 'docker',
                nodeUsed: `v${dockerRes.nodeMajor}`,
                imageTag: dockerRes.imageTag,
                usedFallback: Boolean(dockerRes.usedFallback),
                envInfo,
            };
        } catch (dockerErr) {
            console.log(`Build Status: FAIL (Docker build gagal)`);
            console.log(dockerErr.message);
            return {
                statusBuild: 'FAIL',
                runner: 'docker',
                nodeUsed: `v${envInfo.nodeMajor}`,
                envInfo,
                error: dockerErr.message,
            };
        }
    }

    const localRes = await runLocalJsBuild(repoPath, hasBuildScript);
    return { ...localRes, envInfo };
}

export async function processRepository(teamName, rawRepoUrl) {
    console.log(`\nProcessing Team: [${teamName}]`);
    
    const safeTeamName = teamName
        .trim()
        .replace(/[<>:"/\\|?*]+/g, '_')
        .replace(/\s+/g, '_');
    const repoPath = path.join(TEMP_DIR, safeTeamName);
    
    let statusBuild = 'FAIL';
    let category = 'vanilla';

    try {
        const repoUrl = validateGitHubUrl(String(rawRepoUrl || "").trim());

        console.log(`Cloning Repository...`);
        const cloneRes = await runCommandAsync(
            'git',
            ['clone', '--depth', '1', '--', repoUrl, repoPath],
            { timeoutMs: CLONE_TIMEOUT_MS, label: 'git clone' },
        );
        console.log(`Clone selesai (${cloneRes.durationSec}s).`);

        const phpFramework = detectPhpFramework(repoPath);
        if (phpFramework) {
            category = phpFramework;
            const frameworkLabel = phpFramework === 'ci' ? 'CodeIgniter' : 'Laravel';
            console.log(`[Auto-Detect] Ekosistem PHP / ${frameworkLabel} ditemukan.`);

            const syntaxCheck = validatePhpSyntax(repoPath, phpFramework);
            if (syntaxCheck.valid) {
                statusBuild = 'PASS';
                console.log(`Build Status: PASS (PHP Syntax Valid: ${syntaxCheck.scannedFiles} file)`);
            } else {
                statusBuild = 'FAIL';
                console.log(`Build Status: FAIL (PHP Syntax Error ditemukan)`);
                if (syntaxCheck.scannedFiles === 0) {
                    console.log(`  - Tidak ada file PHP yang ditemukan untuk divalidasi.`);
                } else {
                    syntaxCheck.errors.slice(0, 5).forEach((e) => {
                        console.log(`  - ${e.file}: ${e.message}`);
                    });
                }
            }

            return { success: true, repoPath, statusBuild, category, runtimeInfo: null };
        }

        const packageJsonPath = path.join(repoPath, 'package.json');
        if (!fs.existsSync(packageJsonPath)) {
            category = 'vanilla';
            statusBuild = 'PASS';
            console.log(`[Auto-Detect] Tidak ada package.json, diasumsikan Vanilla JS murni.`);
            console.log(`Build Status: PASS (Skipped: No build step needed for Pure Vanilla JS)`);
            return { success: true, repoPath, statusBuild, category, runtimeInfo: null };
        }

        let packageData = null;
        let hasBuildScript = false;
        try {
            packageData = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
            const allDeps = { ...packageData.dependencies, ...packageData.devDependencies };

            const isReactProject = Boolean(allDeps['react'] || allDeps['react-dom'] || allDeps['next']);
            const isVueProject = Boolean(allDeps['vue'] || allDeps['nuxt']);

            if (isReactProject) {
                category = 'react';
                console.log(`[Auto-Detect] Framework React/Next ditemukan.`);
            } else if (isVueProject) {
                category = 'vue';
                console.log(`[Auto-Detect] Framework Vue/Nuxt ditemukan.`);
            } else {
                category = 'vanilla';
                console.log(`[Auto-Detect] Vanilla JS (dengan package.json) ditemukan.`);
            }

            if (packageData.scripts && packageData.scripts.build) {
                hasBuildScript = true;
            }
        } catch (pkgError) {
            console.log(`[Error] Gagal membaca package.json: ${pkgError.message}`);
            return { success: true, repoPath, statusBuild: 'FAIL', category, runtimeInfo: null };
        }

        const buildResult = await runJsBuildStep(repoPath, packageData, hasBuildScript);
        statusBuild = buildResult.statusBuild;

        return {
            success: true,
            repoPath,
            statusBuild,
            category,
            runtimeInfo: {
                runner: buildResult.runner,
                nodeUsed: buildResult.nodeUsed,
                packageManager: buildResult.envInfo?.packageManager?.name || 'npm',
                usedFallback: Boolean(buildResult.usedFallback),
            },
        };

    } catch (error) {
        console.log(`FAILED: Process stopped!`);
        console.log(`Error Message: ${error.message}`);

        return { success: false, repoPath, statusBuild: 'FAIL', category, runtimeInfo: null };
    }
}
