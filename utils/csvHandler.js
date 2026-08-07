import fs from 'fs';
import csv from 'csv-parser';
import { createObjectCsvWriter } from 'csv-writer';

export function getParticipantsFromCSV(csvPath) {
    return new Promise((resolve, reject) => {
        const results = [];
        console.log(`Reading: ${csvPath}...`);
        
        fs.createReadStream(csvPath)
            .pipe(csv())
            .on('data', (data) => results.push(data))
            .on('end', () => {
                console.log(`Found! ${results.length} team for grading.`);
                resolve(results);
            })
            .on('error', (err) => reject(err));
    });
}

export async function generateResultCSV(outputPath, dataArray) {
    const csvWriter = createObjectCsvWriter({
        path: outputPath,
        header: [
            { id: 'no', title: 'No' },
            { id: 'teamName', title: 'Nama Tim' },
            { id: 'repoUrl', title: 'Link GitHub' },
            { id: 'statusBuild', title: 'Status Build' },
            { id: 'linterErrors', title: 'Linter Error' },
            { id: 'duplikasi', title: 'Duplikasi' },
            { id: 'poinPenalti', title: 'Poin Penalti' },
            { id: 'skorUIUX', title: 'Skor UI/UX (Manual)' },
            { id: 'skorAkhir', title: 'Skor Akhir Tahap 2' } 
        ]
    });

    await csvWriter.writeRecords(dataArray);
    console.log(`\nGrading report is saved in: ${outputPath}`);
}