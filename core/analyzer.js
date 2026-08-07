import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

export function analyzeAndGrade(repoPath, statusBuild) {
    let linterErrors = 0;
    let duplikasi = 0;
    let poinPenalti = 0;

    if (statusBuild === 'FAIL') {
        console.log(`Build Failed. (Disqualification)`);
        return {
            linterErrors: 0,
            duplikasi: '0%',
            poinPenalti: -100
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
            duplikasi = Math.round(jscpdData.statistics.total.percentage);
        } catch (err) {
            console.log(`Failed to read: jscpd-report.json`);
        }
    }

    // Formula: (1 Linter Error = -1 Point) + (1% Duplication = -1 Point)
    poinPenalti = -(linterErrors + duplikasi);

    console.log(`Result: ${linterErrors} Error Linter | ${duplikasi}% Duplication | Penalty: ${poinPenalti} Poin`);

    return {
        linterErrors,
        duplikasi: `${duplikasi}%`,
        poinPenalti
    };
}