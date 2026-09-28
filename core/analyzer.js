import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

export function analyzeAndGrade(repoPath, statusBuild) {
    let linterErrors = 0;
    let duplication = 0;
    let penaltyPoint = 0;

    if (statusBuild === 'FAIL') {
        console.log(`Build Failed. (Disqualification)`);
        return {
            linterErrors: 0,
            duplication: '0%',
            penaltyPoint: -100
        };
    }

    console.log(`Running Linter & JSCPD...`);
    
    try {
        execSync(`npm run lint:grader`, { cwd: repoPath, stdio: 'ignore' });
    } catch (e) {
        //
    }
    
    try {
        execSync(`npm run jscpd:grader`, { cwd: repoPath, stdio: 'ignore' });
    } catch (e) {
        //
    }

    const eslintReportPath = path.join(repoPath, 'eslint-report.json');
    if (fs.existsSync(eslintReportPath)) {
        try {
            const eslintData = JSON.parse(fs.readFileSync(eslintReportPath, 'utf-8'));
            linterErrors = eslintData.reduce((total, file) => total + file.errorCount, 0);
        } catch (err) {
            console.log(`Failed to read: eslint-report.json`);
        }
    }

    const jscpdReportPath = path.join(repoPath, 'jscpd-report.json');
    if (fs.existsSync(jscpdReportPath)) {
        try {
            const jscpdData = JSON.parse(fs.readFileSync(jscpdReportPath, 'utf-8'));
            duplication = Math.round(jscpdData.statistics.total.percentage);
        } catch (err) {
            console.log(`Failed to read: jscpd-report.json`);
        }
    }

    // Formula: (1 Linter Error = -1 Point) + (1% Duplication = -1 Point)
    penaltyPoint = -(linterErrors + duplication);

    console.log(`Result: ${linterErrors} Error Linter | ${duplication}% Duplication | Penalty: ${penaltyPoint} Poin`);

    return {
        linterErrors,
        duplication: `${duplication}%`,
        penaltyPoint
    };
}