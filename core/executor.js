import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { TEMP_DIR } from '../utils/fileManager.js';
import { validatePhpSyntax } from './metricsExtractor_php.js';

const CLONE_TIMEOUT_MS = 120000;
const COMMAND_TIMEOUT_MS = 180000;

function validateGitHubUrl(repoUrl) {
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
    if (parts.length < 2) throw new Error("URL harus menunjuk ke repository.");
    return url.toString().replace(/\/$/, "");
}

function isLaravelProject(repoPath) {
    const artisanPath = path.join(repoPath, 'artisan');
    if (fs.existsSync(artisanPath)) return true;

    const composerPath = path.join(repoPath, 'composer.json');
    if (fs.existsSync(composerPath)) {
        try {
            const composerData = JSON.parse(fs.readFileSync(composerPath, 'utf-8'));
            const allComposerDeps = {
                ...composerData.require,
                ...composerData['require-dev'],
            };
            if (allComposerDeps['laravel/framework']) return true;
        } catch {
            // Biarkan fallback jika composer.json rusak
        }
    }

    return false;
}

function formatErrorSnippet(err) {
    const raw = err?.stderr?.toString() || err?.stdout?.toString() || err?.message || 'Unknown error';
    const lines = raw.trim().split(/\r?\n/).filter(Boolean);
    return lines.slice(-5).join('\n');
}

export function processRepository(teamName, rawRepoUrl) {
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
        execSync(`git clone "${repoUrl}" "${repoPath}"`, {
            stdio: 'pipe',
            timeout: CLONE_TIMEOUT_MS,
            windowsHide: true,
        });

        if (isLaravelProject(repoPath)) {
            category = 'laravel';
            console.log(`[Auto-Detect] Ekosistem PHP / Laravel ditemukan.`);

            const syntaxCheck = validatePhpSyntax(repoPath);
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

            return { success: true, repoPath, statusBuild, category };
        }

        const packageJsonPath = path.join(repoPath, 'package.json');
        if (!fs.existsSync(packageJsonPath)) {
            category = 'vanilla';
            statusBuild = 'PASS';
            console.log(`[Auto-Detect] Tidak ada package.json, diasumsikan Vanilla JS murni.`);
            console.log(`Build Status: PASS (Skipped: No build step needed for Pure Vanilla JS)`);
            return { success: true, repoPath, statusBuild, category };
        }

        let hasBuildScript = false;
        try {
            const packageData = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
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
            return { success: true, repoPath, statusBuild: 'FAIL', category };
        }

        console.log(`Installing dependencies...`);
        try {
            execSync(`npm install`, {
                cwd: repoPath,
                stdio: 'pipe',
                timeout: COMMAND_TIMEOUT_MS,
                windowsHide: true,
            });
        } catch (installError) {
            statusBuild = 'FAIL';
            console.log(`Build Status: FAIL (npm install gagal)`);
            console.log(formatErrorSnippet(installError));
            return { success: true, repoPath, statusBuild, category };
        }

        console.log(`Testing build process...`);
        try {
            if (hasBuildScript) {
                execSync(`npm run build`, {
                    cwd: repoPath,
                    stdio: 'pipe',
                    timeout: COMMAND_TIMEOUT_MS,
                    windowsHide: true,
                });
                console.log(`Build Status: PASS`);
            } else {
                console.log(`Build Status: PASS (Skipped: No build script in package.json)`);
            }
            statusBuild = 'PASS';
        } catch (buildError) {
            statusBuild = 'FAIL';
            console.log(`Build Status: FAIL (npm run build gagal)`);
            console.log(formatErrorSnippet(buildError));
        }

        return { success: true, repoPath, statusBuild, category };

    } catch (error) {
        console.log(`FAILED: Process stopped!`);
        console.log(`Error Message: ${formatErrorSnippet(error)}`);

        return { success: false, repoPath, statusBuild: 'FAIL', category };
    }
}
