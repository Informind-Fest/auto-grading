import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { TEMP_DIR } from '../utils/fileManager.js';

export function processRepository(teamName, repoUrl) {
    console.log(`\nProcessing Team: [${teamName}]`);
    
    const safeTeamName = teamName.replace(/\s+/g, '_');
    const repoPath = path.join(TEMP_DIR, safeTeamName);
    
    let statusBuild = 'FAIL';

    try {
        console.log(`Cloning Repository...`);
        execSync(`git clone "${repoUrl}" "${repoPath}"`, { stdio: 'ignore' });

        console.log(`Installing dependencies...`);
        execSync(`npm install`, { cwd: repoPath, stdio: 'ignore' });

        console.log(`Testing build process...`);
        try {
            const packageJsonPath = path.join(repoPath, 'package.json');
            let hasBuildScript = false;

            if (fs.existsSync(packageJsonPath)) {
                const packageData = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
                if (packageData.scripts && packageData.scripts.build) {
                    hasBuildScript = true;
                }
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

        return { success: true, repoPath, statusBuild };

    } catch (error) {
        console.log(`FAILED: Process stoped!`);
        console.log(`Error Message: ${error.message}`);

        return { success: false, repoPath, statusBuild: 'FAIL' };
    }
}