import fs from 'fs';
import { INPUT_CSV, OUTPUT_EXCEL, setupDirectories } from './utils/fileManager.js';
import { getParticipantsFromCSV, generateResultExcel } from './utils/csvHandler.js';
import { processRepository } from './core/executor.js';
import { analyzeAndGrade } from './core/analyzer.js';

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

            const { repoPath, statusBuild } = processRepository(teamName, repoUrl);

            const { linterErrors, duplication, penaltyPoint } = analyzeAndGrade(repoPath, statusBuild);

            finalResults.push({
                no: no,
                teamName: teamName,
                repoUrl: {text: repoUrl, hyperlink: repoUrl},
                statusBuild: statusBuild,
                linterErrors: linterErrors,
                duplikasi: duplication,
                poinPenalti: penaltyPoint,
                skorUIUX: null,
                skorAkhir: null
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