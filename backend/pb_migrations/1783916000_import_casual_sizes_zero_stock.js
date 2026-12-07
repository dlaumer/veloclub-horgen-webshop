/// <reference path="../pb_data/types.d.ts" />
// Migration: adds the missing sizes for the Casual-wear articles
// 20136-20142 with stock 0.
//
// The original Excel import skipped these sizes because the stock cells were
// empty ("0" stock had been left blank, while "x" means "size not offered").
// The sizes below are exactly the non-"x" size columns of those rows in
// "Velo Club Horgen Webshop (5).xlsx" (Lagerbestand sheet).
//
// Safe to run on any database state: a size is only created if that
// article+size row doesn't exist yet - existing rows (and their stock) are
// never touched. After adding, the article's sizes are re-ranked
// (XXS < XS < S < M < L < XL < XXL < 3XL, same logic as
// 1783908000_article_items_size_order.js) so they display in a sensible
// order. Articles that don't exist in the database are skipped.

migrate(
  (app) => {
    const SIZES = {
      "20136": ["XS", "S", "M", "L", "XL", "XXL", "3XL"],
      "20137": ["XS", "S", "M", "L", "XL", "XXL", "3XL"],
      "20138": ["XS", "S", "M", "L", "XL", "XXL", "3XL"],
      "20139": ["XS", "S", "M", "L", "XL", "XXL", "3XL"],
      "20140": ["XXS", "XS", "S", "M", "L", "XL", "3XL"],
      "20141": ["XS", "S", "M", "L", "XL", "XXL"],
      "20142": ["XS", "S", "M", "L", "XL"],
    }

    function rankOf(raw) {
      const s = String(raw || "").trim().toUpperCase()
      if (s === "M") return { kind: 0, rank: 1 }
      let m = s.match(/^(\d+)X(L)$/)
      if (m) return { kind: 0, rank: 2 + parseInt(m[1], 10) }
      m = s.match(/^(X*)(S|L)$/)
      if (m) {
        const count = m[1].length
        return { kind: 0, rank: m[2] === "S" ? -count : 2 + count }
      }
      if (/^\d+(\.\d+)?$/.test(s)) return { kind: 1, rank: parseFloat(s) }
      return { kind: 2, rank: null }
    }

    const itemsCollection = app.findCollectionByNameOrId("article_items")

    for (const articleNumber in SIZES) {
      let article
      try {
        article = app.findFirstRecordByFilter("articles", "article_number = {:n}", { n: articleNumber })
      } catch (err) {
        continue // not in this database
      }

      for (const size of SIZES[articleNumber]) {
        let exists = true
        try {
          app.findFirstRecordByFilter("article_items", "article = {:aid} && size = {:size}", {
            aid: article.id,
            size: size,
          })
        } catch (err) {
          exists = false
        }
        if (exists) continue

        const item = new Record(itemsCollection)
        item.set("article", article.id)
        item.set("size", size)
        item.set("stock", 0)
        item.set("just_stock", article.get("just_stock") || "yes")
        app.save(item)
      }

      // re-rank this article's sizes into display order
      const items = app.findRecordsByFilter("article_items", "article = {:aid}", "", 0, 0, { aid: article.id })
      items.sort((a, b) => {
        const ra = rankOf(a.get("size"))
        const rb = rankOf(b.get("size"))
        if (ra.kind !== rb.kind) return ra.kind - rb.kind
        if (ra.rank !== null && rb.rank !== null && ra.rank !== rb.rank) return ra.rank - rb.rank
        return String(a.get("size")).localeCompare(String(b.get("size")))
      })
      items.forEach((it, i) => {
        it.set("sort_order", i)
        app.save(it)
      })
    }
  },
  (app) => {
    // Data-only import; nothing to revert (removing the sizes again could
    // delete stock that has since been counted).
  },
)
