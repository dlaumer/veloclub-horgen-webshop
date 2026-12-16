// Reads back an "Artikel pro Grösse" Excel (the "bestellt" or "nur Pre-Order"
// download from the orders panel - see exportArticleSizesToXlsx in
// exportXlsx.ts) after an admin has adjusted the quantities, so they can be
// ADDED to the stock (e.g. after a mass order: pre-orders plus a few extra to
// round up).
//
// Format it expects (same as the export): first sheet, header row with
// "Artikel-Nr." and one column per size, plus a "Total bestellt" /
// "Total Pre-Order" column at the end. Every cell in a size column is a
// quantity to ADD to that article's stock for that size. Blank and 0 cells
// are ignored.
//
// Safety: a file without the "Total bestellt"/"Total Pre-Order" column is
// rejected - that is what tells these sheets apart from the normal
// "Lagerbestand" download, whose size cells are the stock itself and would
// wrongly be added on top of the stock.

import * as XLSX from "xlsx";

export type ParsedStockRow = {
  articleNumber: string;
  size: string;
  /** quantity to add to the current stock */
  qty: number;
};

export type ParsedStockSheet = {
  rows: ParsedStockRow[];
  /** cells that were skipped because they aren't a whole number >= 0 */
  invalidCells: string[];
};

const MARKER_HEADERS = ["Total bestellt", "Total Pre-Order"];
const BASE_HEADERS = ["Pos.", "Artikel-Nr.", "Handle", "Artikel", "Farbe", "Rubrik", "Kategorie"];

export class StockSheetError extends Error {}

export async function parseStockSheet(file: File): Promise<ParsedStockSheet> {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
  } catch {
    throw new StockSheetError("unreadable");
  }
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) throw new StockSheetError("unreadable");

  const data = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "" });
  const headers = (data[0] || []).map((h) => String(h).trim());

  const articleCol = headers.indexOf("Artikel-Nr.");
  const totalCol = headers.findIndex((h) => MARKER_HEADERS.includes(h));
  if (articleCol < 0 || totalCol < 0) throw new StockSheetError("wrong-format");

  // size columns = everything between the fixed leading columns and the total
  const firstSizeCol = Math.max(...BASE_HEADERS.map((h) => headers.indexOf(h))) + 1;
  const rows: ParsedStockRow[] = [];
  const invalidCells: string[] = [];

  for (let r = 1; r < data.length; r++) {
    const line = data[r] || [];
    const articleNumber = String(line[articleCol] ?? "").trim();
    if (!articleNumber) continue;
    for (let c = firstSizeCol; c < totalCol; c++) {
      const raw = line[c];
      if (raw === "" || raw === null || raw === undefined) continue;
      const qty = typeof raw === "number" ? raw : Number(String(raw).replace(",", "."));
      if (!Number.isFinite(qty) || qty < 0 || !Number.isInteger(qty)) {
        invalidCells.push(`${articleNumber} / ${headers[c]}`);
        continue;
      }
      if (qty === 0) continue;
      rows.push({ articleNumber, size: headers[c], qty });
    }
  }
  return { rows, invalidCells };
}
