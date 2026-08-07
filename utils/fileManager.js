import fs from 'fs';
import path from 'path';

export const TEMP_DIR = path.resolve('./temp_repos');
export const INPUT_CSV = path.resolve('./input/peserta-tahap2.csv');
export const OUTPUT_CSV = path.resolve('./output/hasil-penilaian-tahap2.csv');

export function setupDirectories() {
    if (fs.existsSync(TEMP_DIR)) {
        fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    }
    fs.mkdirSync(TEMP_DIR);

    const inputDir = path.dirname(INPUT_CSV);
    if (!fs.existsSync(inputDir)) {
        fs.mkdirSync(inputDir, { recursive: true });
    }

    const outputDir = path.dirname(OUTPUT_CSV);
    if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
    }
}