/// <reference path="../pb_data/types.d.ts" />
// Migration: creates the "stock_adjustments" collection - an append-only
// history of manual stock corrections made in the admin dashboard's article
// editor (e.g. after an inventory count), so every change is traceable:
// which article/size, old -> new stock, the reason, who, and when.
//
// Written by the dashboard right after it saves the changed stock values
// (see src/components/admin/ArticleModal.tsx). Stock changes caused by orders
// (checkout, cancel/restock, exchanges) are NOT logged here - those are
// already traceable through the orders themselves.
//
// Article/size are stored as plain text (not relations) on purpose: like the
// "logs" collection this is a history that must survive the article or size
// row being renamed or deleted later.
//
// Access: admins can list/view/create. update/delete rules are left null
// (= superuser only) so the history can't be edited or erased from the
// dashboard.

migrate(
  (app) => {
    const adminRule = "@request.auth.collectionName = 'admins'"

    let adjustments = new Collection({
      type: "base",
      name: "stock_adjustments",
      listRule: adminRule,
      viewRule: adminRule,
      createRule: adminRule,
      updateRule: null,
      deleteRule: null,
      fields: [
        { name: "article_number", type: "text", required: true, max: 50 },
        { name: "article_name", type: "text", max: 200 },
        { name: "color_name", type: "text", max: 100 },
        { name: "size", type: "text", required: true, max: 50 },
        { name: "old_stock", type: "number" },
        { name: "new_stock", type: "number" },
        { name: "reason", type: "text", required: true, max: 500 },
        { name: "admin_name", type: "text", max: 200 },
        { name: "created", type: "autodate", onCreate: true },
      ],
      indexes: ["CREATE INDEX idx_stock_adjustments_article ON stock_adjustments (article_number)"],
    })
    app.save(adjustments)
  },
  (app) => {
    try {
      app.delete(app.findCollectionByNameOrId("stock_adjustments"))
    } catch (err) {
      // already gone, ignore
    }
  },
)
