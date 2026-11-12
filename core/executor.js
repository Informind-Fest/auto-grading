import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { TEMP_DIR } from '../utils/fileManager.js';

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

export function processRepository(teamName, rawRepoUrl) {
    console.log(`\nProcessing Team: [${teamName}]`);
    
    const safeTeamName = teamName.replace(/\s+/g, '_');
    const repoPath = path.join(TEMP_DIR, safeTeamName);
    
    let statusBuild = 'FAIL';
    let category = 'vanilla';

    try {
        const repoUrl = validateGitHubUrl(String(rawRepoUrl || "").trim());

        console.log(`Cloning Repository...`);
        execSync(`git clone "${repoUrl}" "${repoPath}"`, { stdio: 'ignore' });

        const composerPath = path.join(repoPath, 'composer.json');
        const artisanPath = path.join(repoPath, 'artisan');
        const isLaravelFramework = fs.existsSync(composerPath) || fs.existsSync(artisanPath)

        if (isLaravelFramework) {
            category = 'laravel';
            console.log(`[Auto-Detect] Ekosistem PHP / Laravel ditemukan.`);
            
            statusBuild = 'PASS';
            console.log(`Build Status: PASS (Skipped: Static PHP Analysis)`);
            
            return { success: true, repoPath, statusBuild, category };
        }

        console.log(`Installing dependencies...`);
        execSync(`npm install`, { cwd: repoPath, stdio: 'ignore' });

        console.log(`Testing build process...`);
        try {
            const packageJsonPath = path.join(repoPath, 'package.json');
            let hasBuildScript = false;

            if (fs.existsSync(packageJsonPath)) {
                const packageData = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
                const allDeps = { ...packageData.dependencies, ...packageData.devDependencies };
                
                const isReactProject = allDeps['react'] || allDeps['react-dom'] || allDeps['next'];
                const isVueProject = allDeps['vue'] || allDeps['nuxt'];

                if (isReactProject) {
                    category = 'react';
                    console.log(`[Auto-Detect] Framework React ditemukan.`);
                } else if (isVueProject) {
                    category = 'vue';
                    console.log(`[Auto-Detect] Framework Vue ditemukan.`);
                } else {
                    console.log(`[Auto-Detect] Vanilla JS ditemukan.`);
                }

                if (packageData.scripts && packageData.scripts.build) {
                    hasBuildScript = true;
                }
            } else {
                console.log(`[Auto-Detect] Tidak ada package.json, diasumsikan Vanilla JS murni.`);
            }

            if (hasBuildScript) {
                execSync(`npm run build`, { cwd: repoPath, stdio: 'ignore' });
                console.log(`Build Status: PASS`);
            } else {
                console.log(`Build Status: PASS (Skipped: No need for Vanilla JS)`);
            }
            statusBuild = 'PASS';
        } catch (buildError) {
            statusBuild = 'FAIL';
            console.log(`Build Status: FAIL`);
        }

        return { success: true, repoPath, statusBuild, category };

    } catch (error) {
        console.log(`FAILED: Process stoped!`);
        console.log(`Error Message: ${error.message}`);

        return { success: false, repoPath, statusBuild: 'FAIL' };
    }
}