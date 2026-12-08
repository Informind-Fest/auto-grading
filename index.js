import fs from 'fs';
import { INPUT_CSV, OUTPUT_EXCEL, setupDirectories } from './utils/fileManager.js';
import { getParticipantsFromCSV, generateResultExcel } from './utils/csvHandler.js';
import { processRepository } from './core/executor.js';
import { analyzeAndGrade } from './core/analyzer.js';

const VALID_CSV_CATEGORIES = new Set(['react', 'vue', 'vanilla', 'laravel', 'ci']);

async function runAutoGrader() {
    console.log('AUTO-GRADER ACTIVATED');
    
    setupDirectories();
    console.log('Temp folder is ready to use');

    try {
        if (!fs.existsSync(INPUT_CSV)) {
            console.log(`\nERROR: File ${INPUT_CSV} not found!`);
            console.log(`Make sure you have created the participants-stage2.csv file, which contains the “Team Name” and “GitHub Link” columns.`);
            return;
        }

        const participants = await getParticipantsFromCSV(INPUT_CSV);
        const finalResults = [];
        let no = 1;

        for (const p of participants) {
            const teamName = p['Nama Tim']; // STRICT
            const rawRepoUrl = p['Link GitHub']; // STRICT
            const repoUrl = rawRepoUrl ? rawRepoUrl.trim() : null;

            if (!repoUrl) {
                console.log(`\nSKIP: [${teamName}] didnt have Github Link.`);
                continue;
            }
            
            let csvCategory = null;
            let submitTime = '-';
            for (const key in p) {
                const lowerKey = key.trim().toLowerCase();
                if (lowerKey.includes('category')) {
                    csvCategory = p[key].trim().toLowerCase();
                }
                if (lowerKey.includes('timestamp')) {
                    submitTime = p[key].trim();
                }
            }

            const { repoPath, statusBuild, category: detectedCategory, runtimeInfo } = await processRepository(teamName, repoUrl);

            const isValidCsvCategory = VALID_CSV_CATEGORIES.has(csvCategory);
            const finalCategory = isValidCsvCategory ? csvCategory : detectedCategory;

            const { finalScore, rawMetrics, scoreBreakdown, flags } = await analyzeAndGrade(repoPath, statusBuild, finalCategory);

            if (rawMetrics) {
                console.log(`\n=== METRICS REPORT: [${teamName}] ===`);
                console.log(JSON.stringify({ finalCategory, finalScore, flags, runtimeInfo, scoreBreakdown, ...rawMetrics }, null, 2));
            }

            finalResults.push({
                no: no,
                teamName: teamName,
                timestamp: submitTime,
                category: finalCategory,
                repoUrl: {text: repoUrl, hyperlink: repoUrl},
                statusBuild: statusBuild,
                machineScore: finalScore,
                flag: flags.length > 0 ? flags.join(', ') : '-'
            });

            if (fs.existsSync(repoPath)) {
                fs.rmSync(repoPath, { recursive: true, force: true });
            }

            no++;
        }

        console.log('\n====================================================');
        console.log('Creating the final report...');
        await generateResultExcel(OUTPUT_EXCEL, finalResults);
        
        setupDirectories();
        
        console.log('All is done!');
        console.log('====================================================\n');

    } catch (error) {
        console.error('\nFatal error in the system:', error);
    }
}

runAutoGrader();