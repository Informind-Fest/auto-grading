import fs from "fs";
import csv from "csv-parser";
import ExcelJS from "exceljs";

export function getParticipantsFromCSV(csvPath) {
  return new Promise((resolve, reject) => {
    const results = [];
    console.log(`Reading: ${csvPath}...`);

    fs.createReadStream(csvPath)
      .pipe(csv())
      .on("data", (data) => results.push(data))
      .on("end", () => {
        console.log(`Found! ${results.length} team for grading.`);
        resolve(results);
      })
      .on("error", (err) => reject(err));
  });
}

export async function generateResultExcel(outputPath, dataArray) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Hasil Tahap 2");

  sheet.columns = [
    { header: "No", key: "no", width: 5 },
    { header: "Nama Tim", key: "teamName", width: 25 },
    { header: "Link GitHub", key: "repoUrl", width: 45 },
    { header: "Status Build", key: "statusBuild", width: 15 },
    { header: "Linter Error", key: "linterErrors", width: 15 },
    { header: "Duplikasi", key: "duplikasi", width: 15 },
    { header: "Poin Penalti", key: "poinPenalti", width: 15 },
    { header: "Skor UI/UX (Manual)", key: "skorUIUX", width: 25 },
    { header: "Skor Akhir Tahap 2", key: "skorAkhir", width: 25 },
  ];

  sheet.addRows(dataArray);

  const headerRow = sheet.getRow(1);
  headerRow.eachCell((c) => {
    c.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF1F4E79" }, // dark blue
    };

    c.font = {
      bold: true,
      color: { argb: "FFFFFFFF" },
    };

    c.alignment = {
      vertical: "middle",
      horizontal: "center",
    };
  });

  sheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1) {
      const INITIAL_SCORE = 100;
      const CLEAN_CODE_WEIGHT = 0.7; // 70%
      const UI_UX_WEIGHT = 0.3; // 30%

      const uiuxCell = `H${rowNumber}`;
      const penaltyCell = `G${rowNumber}`;

      row.getCell("skorAkhir").value = {
        formula: `IF(${uiuxCell}="", (${INITIAL_SCORE}+${penaltyCell})*${CLEAN_CODE_WEIGHT}, ((${INITIAL_SCORE}+${penaltyCell})*${CLEAN_CODE_WEIGHT}) + (${uiuxCell}*${UI_UX_WEIGHT}))`,
      };

      row.getCell("skorAkhir").value = 0
    }

    row.eachCell((c) => {
      c.border = {
        top: { style: "thin" },
        left: { style: "thin" },
        right: { style: "thin" },
        bottom: { style: "thin" },
      };
    });
  });

  await workbook.xlsx.writeFile(outputPath);
  console.log(`\nGrading report is saved in: ${outputPath}`);
}
