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
    { header: "Kategori", key: "category", width: 15 },
    { header: "Link GitHub", key: "repoUrl", width: 45 },
    { header: "Status Build", key: "statusBuild", width: 15 },
    { header: "Skor Akhir (Mesin)", key: "machineScore", width: 25 },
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

  sheet.eachRow((row) => {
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
