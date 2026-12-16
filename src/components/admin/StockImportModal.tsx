import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Upload, FileSpreadsheet } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTranslation } from "@/hooks/useTranslation";
import { useToast } from "@/hooks/use-toast";
import { useAdminAuth } from "@/contexts/AdminAuthContext";
import {
  ArticleRecord,
  ArticleItemRecord,
  listAllArticleItems,
  updateArticleItem,
  createStockAdjustment,
} from "@/lib/adminApi";
import { parseStockSheet, ParsedStockSheet, StockSheetError } from "@/lib/importStockXlsx";
import { cn } from "@/lib/utils";

interface StockImportModalProps {
  open: boolean;
  onClose: () => void;
  // raw records the dashboard already has loaded - used for the preview
  // only; the real update re-reads the current stock right before writing.
  articles: ArticleRecord[];
  items: ArticleItemRecord[];
}

type PlannedChange = {
  item: ArticleItemRecord;
  article: ArticleRecord;
  qty: number;
};

export const StockImportModal = ({ open, onClose, articles, items }: StockImportModalProps) => {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { auth } = useAdminAuth();
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);

  const [parsed, setParsed] = useState<ParsedStockSheet | null>(null);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [reason, setReason] = useState("");
  const [applying, setApplying] = useState(false);

  const reset = () => {
    setParsed(null);
    setFileName("");
    setError("");
    setReason("");
    setDragOver(false);
  };
  const close = () => {
    if (applying) return;
    reset();
    onClose();
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    setParsed(null);
    setFileName(file.name);
    try {
      setParsed(await parseStockSheet(file));
    } catch (err) {
      setError(
        err instanceof StockSheetError && err.message === "wrong-format"
          ? t("adminImportWrongFormat")
          : t("adminImportUnreadable"),
      );
    }
  };

  // match every sheet cell to an existing article + size; anything that
  // doesn't exist is listed as skipped (this never creates articles/sizes)
  const plan = useMemo(() => {
    const changes: PlannedChange[] = [];
    const unknown: string[] = [];
    if (!parsed) return { changes, unknown };
    const articleByNumber = new Map(articles.map((a) => [a.article_number, a]));
    for (const row of parsed.rows) {
      const article = articleByNumber.get(row.articleNumber);
      const item = article ? items.find((it) => it.article === article.id && it.size === row.size) : undefined;
      if (!article || !item) {
        unknown.push(`${row.articleNumber} / ${row.size}`);
        continue;
      }
      changes.push({ item, article, qty: row.qty });
    }
    return { changes, unknown };
  }, [parsed, articles, items]);

  const canApply = plan.changes.length > 0 && reason.trim().length > 0 && !applying;

  const apply = async () => {
    if (!auth || !canApply) return;
    setApplying(true);
    let done = 0;
    try {
      // re-read the CURRENT stock right before writing, so a sale that came
      // in while this dialog was open isn't overwritten
      const fresh = await listAllArticleItems(auth.token);
      const freshById = new Map(fresh.map((it) => [it.id, it]));
      const adminName = auth.record.name || auth.record.email;

      for (const c of plan.changes) {
        const current = freshById.get(c.item.id);
        if (!current) continue;
        const oldStock = current.stock;
        const newStock = oldStock + c.qty;
        await updateArticleItem(auth.token, current.id, { stock: newStock });
        done++;
        await createStockAdjustment(auth.token, {
          article_number: c.article.article_number,
          article_name: c.article.product_id,
          color_name: c.article.color_name,
          size: c.item.size,
          old_stock: oldStock,
          new_stock: newStock,
          reason: reason.trim(),
          admin_name: adminName,
        });
      }
      toast({ description: t("adminImportSuccess").replace("{n}", String(done)) });
      reset();
      onClose();
    } catch {
      toast({
        variant: "destructive",
        description: t("adminImportPartialError").replace("{n}", String(done)),
      });
    } finally {
      setApplying(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["admin-stock"] }),
        queryClient.invalidateQueries({ queryKey: ["admin-article-items-raw"] }),
        queryClient.invalidateQueries({ queryKey: ["stock-adjustments"] }),
      ]);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="w-[calc(100vw-2rem)] max-w-[640px] max-h-[86vh] overflow-y-auto p-6">
        <DialogTitle className="text-lg font-semibold">{t("adminImportTitle")}</DialogTitle>
        <p className="text-[13px] text-[hsl(220_13%_45%)] -mt-1">{t("adminImportHint")}</p>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            handleFile(e.dataTransfer.files?.[0]);
          }}
          onClick={() => fileInput.current?.click()}
          className={cn(
            "flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center cursor-pointer transition-colors",
            dragOver
              ? "border-[hsl(227_69%_45%)] bg-[hsl(227_69%_97%)]"
              : "border-[hsl(220_13%_85%)] hover:bg-[hsl(210_30%_97%)]",
          )}
        >
          {fileName ? (
            <FileSpreadsheet className="w-7 h-7 text-[hsl(150_45%_35%)]" />
          ) : (
            <Upload className="w-7 h-7 text-[hsl(220_13%_55%)]" />
          )}
          <div className="text-[13.5px] font-medium">{fileName || t("adminImportDrop")}</div>
          <div className="text-[12px] text-[hsl(220_13%_55%)]">{t("adminImportBrowse")}</div>
          <input
            ref={fileInput}
            type="file"
            accept=".xlsx,.xls"
            className="hidden"
            onChange={(e) => {
              handleFile(e.target.files?.[0]);
              e.target.value = ""; // allow re-selecting the same file
            }}
          />
        </div>

        {error && <div className="text-[13px] text-[hsl(0_74%_42%)]">{error}</div>}

        {parsed && !error && (
          <div className="flex flex-col gap-3">
            {plan.changes.length === 0 ? (
              <div className="text-[13px] text-[hsl(220_13%_45%)]">{t("adminImportNothing")}</div>
            ) : (
              <div className="rounded-lg border border-[hsl(220_13%_90%)] overflow-hidden">
                <div className="max-h-[240px] overflow-y-auto">
                  <table className="w-full text-[12.5px]">
                    <thead className="sticky top-0 bg-[hsl(210_30%_96%)] text-left text-[hsl(220_13%_45%)]">
                      <tr>
                        <th className="px-3 py-1.5 font-medium">{t("adminImportColArticle")}</th>
                        <th className="px-3 py-1.5 font-medium">{t("adminSize")}</th>
                        <th className="px-3 py-1.5 font-medium text-right">{t("adminImportColAdd")}</th>
                        <th className="px-3 py-1.5 font-medium text-right">{t("adminImportColStock")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {plan.changes.map((c) => (
                        <tr key={c.item.id} className="border-t border-[hsl(220_13%_93%)]">
                          <td className="px-3 py-1.5">
                            {c.article.product_id} <span className="text-[hsl(220_13%_55%)]">{c.article.color_name}</span>
                          </td>
                          <td className="px-3 py-1.5">{c.item.size}</td>
                          <td className="px-3 py-1.5 text-right font-semibold">+{c.qty}</td>
                          <td className="px-3 py-1.5 text-right">
                            {c.item.stock} → <span className="font-semibold">{c.item.stock + c.qty}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {plan.unknown.length > 0 && (
              <div className="text-[12px] text-[hsl(35_80%_35%)]">
                {t("adminImportUnknown")}: {plan.unknown.join(", ")}
              </div>
            )}
            {parsed.invalidCells.length > 0 && (
              <div className="text-[12px] text-[hsl(35_80%_35%)]">
                {t("adminImportInvalid")}: {parsed.invalidCells.join(", ")}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="stock-import-reason">{t("adminImportReason")}</Label>
          <Input
            id="stock-import-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t("adminImportReasonPlaceholder")}
            maxLength={500}
          />
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close} disabled={applying}>
            {t("adminCancel")}
          </Button>
          <Button type="button" onClick={apply} disabled={!canApply}>
            {applying ? t("adminImportApplying") : t("adminImportApply")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
