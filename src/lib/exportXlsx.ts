// Client-side Excel export for the admin dashboard's "download" buttons -
// generates .xlsx files entirely in the browser (via the "xlsx"/SheetJS
// package, already a dependency) from data the dashboard already has
// loaded, and triggers a normal file download. No backend route involved.
//
// Column layout deliberately mirrors the legacy "Velo Club Horgen
// Webshop.xlsx" (Lagerbestand / Bestellungen sheets) that
// backend/scripts/import_legacy_xlsx.py|mjs know how to read - same header
// names, same core column order - so the result looks familiar to whoever
// used the old sheet, with a few extra columns appended at the end for
// things that didn't exist back then (cancellation, promo codes, ...).

import * as XLSX from "xlsx";
import { ArticleRecord, ArticleItemRecord, parseTriState } from "@/lib/adminApi";
import { EnrichedOrder } from "@/types/admin";

function triStateLabel(v: ReturnType<typeof parseTriState>): string {
  if (v === true) return "Ja";
  if (v === false) return "Nein";
  return "";
}

function downloadWorkbook(wb: XLSX.WorkBook, filename: string) {
  XLSX.writeFile(wb, filename);
}

/**
 * Same as downloadWorkbook, but gives the listed cells (A1 refs on the FIRST
 * sheet) a light background colour. The free SheetJS build can't write cell
 * styles, so this patches the generated .xlsx (a zip) directly: adds one
 * solid fill + one cell format to xl/styles.xml and tags the cells with
 * s="1" in the sheet XML. (Verified to open with the fill intact.)
 */
function downloadWorkbookWithHighlights(wb: XLSX.WorkBook, filename: string, highlightRefs: string[]) {
  const out = XLSX.write(wb, { bookType: "xlsx", type: "array" });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const CFB = (XLSX as any).CFB;
  const cfb = CFB.read(new Uint8Array(out), { type: "array" });
  const entry = (name: string) => {
    const i = (cfb.FullPaths as string[]).findIndex((p) => p.endsWith("/" + name));
    return i < 0 ? null : cfb.FileIndex[i];
  };
  const dec = (c: ArrayLike<number>) => new TextDecoder().decode(new Uint8Array(Array.from(c)));
  const enc = (s: string) => new TextEncoder().encode(s);

  const styles = entry("xl/styles.xml");
  const sheet = entry("xl/worksheets/sheet1.xml");
  if (styles && sheet) {
    let sx = dec(styles.content);
    sx = sx.replace(
      /<fills count="2">([\s\S]*?)<\/fills>/,
      '<fills count="3">$1<fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill></fills>',
    );
    sx = sx.replace(
      /<cellXfs count="1">([\s\S]*?)<\/cellXfs>/,
      '<cellXfs count="2">$1<xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"/></cellXfs>',
    );
    styles.content = enc(sx);
    styles.size = styles.content.length;

    let sh = dec(sheet.content);
    for (const ref of highlightRefs) {
      sh = sh.replace(new RegExp(`<c r="${ref}"`), `<c r="${ref}" s="1"`);
    }
    sheet.content = enc(sh);
    sheet.size = sheet.content.length;
  }

  const zip = CFB.write(cfb, { type: "array", fileType: "zip" });
  const blob = new Blob([new Uint8Array(zip)], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Turns free text (a search term, a category) into something safe to put in
 * a filename: letters/digits/umlauts kept, everything else becomes "-",
 * capped in length. Empty input gives "".
 */
export function filenamePart(text: string): string {
  return text
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** Joins the non-empty parts of a filename label with "_". */
export function filenameLabel(...parts: string[]): string {
  return parts.filter(Boolean).join("_");
}

function dateStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Same fixed size-column order as the legacy sheet (backend/scripts/
// import_legacy_xlsx.py's SIZE_COLUMNS) - kept first for familiarity. Any
// size actually used in the exported data that isn't in this list (a
// newly-added size, see ArticleModal's free-text size field) is appended
// afterwards instead of being dropped.
const LEGACY_SIZE_ORDER = [
  "OneSize", "6/7 Jahre", "8/9 Jahre", "10/11 Jahre", "12/13 Jahre",
  "36-41", "42-47", "XXS", "XS", "S", "M", "L", "XL", "XXL", "3XL",
];

/**
 * Stock/Lagerbestand export - one row per article (color-variant record),
 * same granularity as the legacy sheet's "Artikel-Nr." rows. `articles` and
 * `items` should already be filtered to whatever the admin currently has
 * visible (category + search) in ArticlesPanel, matching "download what
 * I'm looking at".
 */
export function exportStockToXlsx(articles: ArticleRecord[], items: ArticleItemRecord[], label = "") {
  const stockByArticle = new Map<string, Map<string, number>>();
  const usedSizes = new Set<string>();
  for (const it of items) {
    if (!stockByArticle.has(it.article)) stockByArticle.set(it.article, new Map());
    stockByArticle.get(it.article)!.set(it.size, it.stock);
    usedSizes.add(it.size);
  }

  const extraSizes = Array.from(usedSizes)
    .filter((s) => !LEGACY_SIZE_ORDER.includes(s))
    .sort();
  const sizeColumns = [...LEGACY_SIZE_ORDER.filter((s) => usedSizes.has(s)), ...extraSizes];

  const baseHeaders = [
    "Pos.", "Artikel-Nr.", "Handle", "Artikel", "Farbe", "Rubrik", "Kategorie",
    "Preis", "Preis\nThömus", "JustStock", "Rückgabe", "3D Bild",
    "Beschreibung", "Bemerkungen Lagerbestand",
  ];
  const headers = [...baseHeaders, ...sizeColumns];

  const sorted = [...articles].sort((a, b) => a.sort_order - b.sort_order);

  const rows = sorted.map((a) => {
    const sizes = stockByArticle.get(a.id) || new Map<string, number>();
    const row: (string | number)[] = [
      a.sort_order,
      a.article_number,
      a.product_id,
      a.color_name,
      a.color_code,
      a.main_category,
      a.category,
      a.price,
      a.cost_price,
      a.just_stock === "yes" ? "yes" : "no",
      a.return_category || "no",
      a.embed_3d ? "ja" : "",
      a.description || "",
      a.notes || "",
    ];
    for (const size of sizeColumns) {
      const stock = sizes.get(size);
      row.push(stock === undefined ? "" : stock);
    }
    return row;
  });

  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Lagerbestand");
  downloadWorkbook(wb, `${filenameLabel("Lagerbestand", dateStamp(), label)}.xlsx`);
}

/**
 * "Articles per size" export - same layout as the stock export (one row per
 * article/color variant, one column per size), but the cells hold ORDERED
 * quantities instead of stock:
 *   - preOrderOnly = false: units ordered in `orders` (already filtered to
 *     the selected period/search by the caller), cancelled orders excluded.
 *   - preOrderOnly = true: the units currently sold beyond stock, i.e. the
 *     negative stock per size shown as a positive number (-stock). The
 *     period is ignored on purpose (stock is a current state, not a period
 *     figure).
 * ALL articles get a row (so the sheet can later be reused to adjust stock);
 * cells with a quantity > 0 get a light background. A size the article
 * doesn't have stays blank; a size it has but with nothing to show is 0.
 * Returns false only when there are no articles at all.
 */
export function exportArticleSizesToXlsx(
  articles: ArticleRecord[],
  items: ArticleItemRecord[],
  orders: EnrichedOrder[],
  rangeLabel: string,
  preOrderOnly: boolean,
): boolean {
  // article_number -> size -> ordered qty (cancelled orders don't count)
  const orderedByArticle = new Map<string, Map<string, number>>();
  if (!preOrderOnly) {
    for (const order of orders) {
      if (order.cancelled) continue;
      for (const item of order.items) {
        if (!orderedByArticle.has(item.articleNumber)) orderedByArticle.set(item.articleNumber, new Map());
        const m = orderedByArticle.get(item.articleNumber)!;
        m.set(item.size, (m.get(item.size) || 0) + item.quantity);
      }
    }
  }

  const sizesByArticleId = new Map<string, Map<string, number>>(); // size -> stock
  const usedSizes = new Set<string>();
  for (const it of items) {
    if (!sizesByArticleId.has(it.article)) sizesByArticleId.set(it.article, new Map());
    sizesByArticleId.get(it.article)!.set(it.size, it.stock);
    usedSizes.add(it.size);
  }

  // value to show for one article + size, or "" if the size doesn't exist
  const cell = (a: ArticleRecord, size: string): number | "" => {
    const stock = sizesByArticleId.get(a.id)?.get(size);
    if (preOrderOnly) return stock === undefined ? "" : Math.max(0, -stock);
    const ordered = orderedByArticle.get(a.article_number)?.get(size) || 0;
    // an ordered size that no longer exists on the article must still show
    return stock === undefined && ordered === 0 ? "" : ordered;
  };

  // include sizes that were ordered but are no longer on any article, so
  // they're never silently dropped from the totals
  for (const m of orderedByArticle.values()) for (const s of m.keys()) usedSizes.add(s);

  const extraSizes = Array.from(usedSizes)
    .filter((s) => !LEGACY_SIZE_ORDER.includes(s))
    .sort();
  const sizeColumns = [...LEGACY_SIZE_ORDER.filter((s) => usedSizes.has(s)), ...extraSizes];

  // Every article gets a row (also those with nothing ordered/pre-ordered),
  // so the same sheet can later be edited and used to adjust the stock.
  // Cells with a quantity > 0 are highlighted.
  const sorted = [...articles].sort((a, b) => a.sort_order - b.sort_order);
  const BASE_COLS = 7;
  const rows: (string | number)[][] = [];
  const highlights: string[] = [];
  for (const a of sorted) {
    const values = sizeColumns.map((s) => cell(a, s));
    const total = values.reduce<number>((sum, v) => sum + (typeof v === "number" ? v : 0), 0);
    const rowIdx = rows.length + 1; // +1 for the header row
    values.forEach((v, i) => {
      if (typeof v === "number" && v > 0) highlights.push(XLSX.utils.encode_cell({ r: rowIdx, c: BASE_COLS + i }));
    });
    rows.push([
      a.sort_order,
      a.article_number,
      a.product_id,
      a.color_name,
      a.color_code,
      a.main_category,
      a.category,
      ...values,
      total,
    ]);
  }
  if (rows.length === 0) return false;

  const headers = [
    "Pos.", "Artikel-Nr.", "Handle", "Artikel", "Farbe", "Rubrik", "Kategorie",
    ...sizeColumns,
    preOrderOnly ? "Total Pre-Order" : "Total bestellt",
  ];

  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, preOrderOnly ? "Pre-Order" : "Bestellmengen");
  downloadWorkbookWithHighlights(
    wb,
    `${preOrderOnly ? filenameLabel("PreOrder", dateStamp()) : filenameLabel("Bestellmengen", rangeLabel)}.xlsx`,
    highlights,
  );
  return true;
}

/**
 * Orders/Bestellungen export - one row per order line item (same
 * granularity as the legacy sheet), grouped under each order's own fields
 * repeated per line, matching how the original sheet reads. `orders` should
 * already be whatever's currently filtered/visible in OrdersPanel.
 */
export function exportOrdersToXlsx(orders: EnrichedOrder[], rangeLabel: string) {
  const headers = [
    "Order ID", "Name", "Timestamp", "Email", "KidzBike", "Comments", "Währung",
    "Artikelnummer", "Grösse", "Farbe", "Anzahl", "Preis pro Artikel",
    "Einkaufspreis", "Bezahlt von Kunde (Total)", "Erhalten (Total)",
    "isReturn", "Promocode", "Storniert", "Bereit", "Abgeholt", "Zahlungsart",
  ];

  const rows: Array<Array<string | number | boolean | Date>> = [];

  for (const order of orders) {
    const fullName = [order.buyer_name, order.buyer_lastname].filter(Boolean).join(" ");
    const placedAt = order.placed_at ? new Date(order.placed_at) : "";
    const common = [
      order.order_number,
      fullName,
      placedAt,
      order.buyer_email,
      !!order.kidzbike,
      order.comments || "",
      order.currency || "CHF",
    ];
    const trailing = [
      order.promo_code || "",
      !!order.cancelled,
      triStateLabel(parseTriState(order.ready)),
      triStateLabel(parseTriState(order.picked_up)),
      order.payment_provider || "",
    ];
    // The order-level totals (what the customer paid in total, and what we
    // actually received after the payment provider's fee) only go on the
    // LAST row of the order - repeating them on every item row would make
    // them look like per-item amounts and double-count if someone sums the
    // column, same convention as the legacy sheet's "Summe Pro Kunde".
    const emptyTotals = ["", ""];
    const orderTotals = [order.pricePaid, order.moneyReceived];

    if (order.items.length === 0) {
      rows.push([...common, "", "", "", "", "", "", ...orderTotals, "", ...trailing]);
      continue;
    }

    order.items.forEach((item, idx) => {
      const isLast = idx === order.items.length - 1;
      rows.push([
        ...common,
        item.articleNumber,
        item.size,
        item.color,
        item.quantity,
        item.unitPrice,
        item.costPrice,
        ...(isLast ? orderTotals : emptyTotals),
        item.isReturn,
        ...trailing,
      ]);
    });
  }

  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Bestellungen");
  downloadWorkbook(wb, `${filenameLabel("Bestellungen", rangeLabel)}.xlsx`);
}
