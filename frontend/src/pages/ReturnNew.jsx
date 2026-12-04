import {PageHeader, PageLayout} from '../components/page-layout/PageLayout';
import {selectInputOnFocus} from '../lib/selectInputOnFocus';
import RequiredMark from '../components/RequiredMark';
import { formatQuantity } from '@/lib/quantity';
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useLocation, Navigate } from "react-router-dom";
import { ArrowLeft, Plus, Trash2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import api, { formatApiError } from "../lib/api";
import { DRAFT_NOTICE_DURATION } from "../lib/localDraft";
import { useInvoiceDraft } from "../lib/draft";
import { DraftStatus } from "../components/DraftStatus";
import { useLanguage } from "../context/LanguageContext";
import { useAuth } from "../context/AuthContext";
import { fmtMoney } from "../lib/calculations";

const newRow = (fields) => ({ rowId: crypto.randomUUID(), ...fields });

const inputCls = "w-full px-3 py-2.5 rounded-lg border border-slate-200 text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition-colors bg-white";

export default function ReturnNew() {
  const { t } = useLanguage();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { id } = useParams();
  const isEdit = !!id;
  const location = useLocation();
  const editPin = location.state?.pin;
  const [sales, setSales] = useState([]);
  const [saleId, setSaleId] = useState("");
  const [reason, setReason] = useState("changed_mind");
  const [notes, setNotes] = useState("");
  const [restock, setRestock] = useState(true);
  const [refundMethod, setRefundMethod] = useState("cash");
  const [items, setItems] = useState(() => [newRow({ product_id: "", quantity: 1 })]);
  const clientRef = useRef(crypto.randomUUID());
  const draftSnapshot = useMemo(() => ({
    saleId,
    reason,
    notes,
    restock,
    refundMethod,
    items: items.map(({ product_id, quantity }) => ({ product_id, quantity })),
  }), [saleId, reason, notes, restock, refundMethod, items]);
  const draftDirty = !isEdit && (!!saleId || items.some((r) => r.product_id));
  const { status: draftStatus, clearDraft } = useInvoiceDraft("sale_return", draftSnapshot, {
    enabled: !isEdit,
    dirty: draftDirty,
    onRestore: (p) => {
      setSaleId(p.saleId || "");
      setReason(p.reason || "changed_mind");
      setNotes(p.notes || "");
      setRestock(p.restock !== false);
      setRefundMethod(p.refundMethod || "cash");
      if (Array.isArray(p.items) && p.items.length) {
        setItems(p.items.map((it) => newRow({ product_id: "", quantity: 1, ...it })));
      }
      toast.success(t("draftRestored"), { duration: DRAFT_NOTICE_DURATION });
    },
  });
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(isEdit);

  useEffect(() => {
    api.get("/sales").then(({ data }) => setSales(data.filter((s) => s.status === "confirmed"))).catch(() => {});
  }, []);

  const loadedRef = useRef(false);
  useEffect(() => {
    if (!isEdit || loadedRef.current) return;
    loadedRef.current = true;
    (async () => {
      try {
        const { data } = await api.get("/returns");
        const r = data.find((x) => x.return_id === id);
        if (!r) throw new Error("not found");
        setSaleId(r.sale_id || "");
        setReason(r.reason || "changed_mind");
        setNotes(r.notes || "");
        setRestock(r.restock !== false);
        setRefundMethod(r.refund_method || "cash");
        setItems(r.items.map((l) => newRow({ product_id: l.product_id, quantity: l.quantity })));
      } catch {
        toast.error(t("somethingWrong"));
        navigate("/returns");
      } finally {
        setLoading(false);
      }
    })();
  }, [id, isEdit, navigate, t]);

  const selectedSale = useMemo(() => sales.find((s) => s.sale_id === saleId), [sales, saleId]);

  const setItem = (i, k, v) => setItems((rows) => rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

  const saleProducts = useMemo(() => {
    const products = new Map();
    for (const line of selectedSale?.items || []) {
      const previous = products.get(line.product_id);
      products.set(line.product_id, { ...line, quantity: (previous?.quantity || 0) + line.quantity });
    }
    return [...products.values()];
  }, [selectedSale]);

  const previewRequest = useMemo(() => {
    const lines = items.filter(row => row.product_id).map(row => ({
      product_id: row.product_id, quantity: Number(row.quantity),
    }));
    if (!saleId || !lines.length || lines.some(row => !Number.isSafeInteger(row.quantity) || row.quantity <= 0)) return null;
    return { sale_id: saleId, items: lines };
  }, [items, saleId]);
  const [quote, setQuote] = useState(null);
  useEffect(() => {
    if (!previewRequest) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const path = isEdit ? `/returns/${id}/preview` : "/returns/preview";
        const { data } = await api.post(path, previewRequest, { signal: controller.signal });
        if (!controller.signal.aborted) setQuote({ request: previewRequest, total: data.total });
      } catch (err) {
        if (!controller.signal.aborted) setQuote({ request: previewRequest, error: formatApiError(err, t("somethingWrong")) });
      }
    }, 120);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [id, isEdit, previewRequest, t]);
  const currentQuote = quote?.request === previewRequest ? quote : null;

  const submit = async (e) => {
    e.preventDefault();
    const valid = items.filter((r) => r.product_id && (parseInt(r.quantity, 10) || 0) > 0);
    if (!valid.length || currentQuote?.total == null) return;
    setSaving(true);
    try {
      if (isEdit) {
        await api.put(`/returns/${id}`, {
          reason,
          notes,
          restock,
          refund_method: refundMethod,
          items: valid.map((r) => ({ product_id: r.product_id, quantity: parseInt(r.quantity, 10) })),
          pin: editPin || null,
        });
        toast.success(t("returnUpdated"));
      } else {
        await api.post("/returns", {
          sale_id: saleId || null,
          reason,
          notes,
          restock,
          refund_method: refundMethod,
          client_ref: clientRef.current,
          items: valid.map((r) => ({ product_id: r.product_id, quantity: parseInt(r.quantity, 10) })),
        });
        toast.success(t("returnCreated"));
        await clearDraft();
      }
      navigate("/returns");
    } catch (err) {
      if (err?.response?.status === 401) {
        toast.error(t("pinWrong"));
        navigate("/returns");
      } else {
        toast.error(formatApiError(err, t("somethingWrong")));
      }
    } finally {
      setSaving(false);
    }
  };

  if (isEdit && user && !editPin) return <Navigate to="/returns" replace />;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24" data-testid="return-edit-loading">
        <div className="w-10 h-10 rounded-full border-4 border-emerald-500 border-t-transparent animate-spin" />
      </div>
    );
  }

  return (
    <PageLayout as="div" className="fade-up max-w-4xl" data-testid="return-new-page">
      <button onClick={() => navigate("/returns")} data-testid="return-back-btn"
        className="inline-flex items-center gap-2 text-sm text-slate-500 hover:text-slate-800 transition-colors">
        <ArrowLeft className="w-4 h-4 rtl:-scale-x-100" /> {t("back")}
      </button>
      <PageHeader title={isEdit ? t("editReturnTitle") : t("newReturn")} heading="h1"/>

      <form onSubmit={submit} className="space-y-6" data-testid="return-form">
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6 grid grid-cols-1 sm:grid-cols-2 gap-5">
          <div>
            <label className="text-sm font-medium text-slate-700 mb-1.5 block">{t("originalSale")}</label>
            <select data-testid="return-sale-select" value={saleId} onChange={(e) => setSaleId(e.target.value)} className={inputCls} disabled={isEdit}>
              <option value="">—</option>
              {sales.map((s) => (
                <option key={s.sale_id} value={s.sale_id}>
                  {s.sale_number} · {fmtMoney(s.total)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-sm font-medium text-slate-700 mb-1.5 block">{t("reasonLabel")}</label>
            <select data-testid="return-reason-select" value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls}>
              <option value="changed_mind">{t("rChangedMind")}</option>
              <option value="damaged">{t("rDamaged")}</option>
              <option value="wrong_product">{t("rWrongProduct")}</option>
              <option value="defect">{t("rDefect")}</option>
              <option value="other">{t("rOther")}</option>
            </select>
          </div>
          <div>
            <label className="text-sm font-medium text-slate-700 mb-1.5 block">{t("refundMethod")}</label>
            <select data-testid="return-refund-select" value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)} className={inputCls}>
              <option value="cash">{t("pmCash")}</option>
              <option value="card">{t("pmCard")}</option>
              <option value="transfer">{t("pmTransfer")}</option>
              <option value="other">{t("pmOther")}</option>
            </select>
          </div>
          <div className="flex items-end pb-1">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700 cursor-pointer">
              <input data-testid="return-restock-check" type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-emerald-500 focus:ring-emerald-500" />
              {t("restockLabel")}
            </label>
          </div>
          <div className="sm:col-span-2">
            <label className="text-sm font-medium text-slate-700 mb-1.5 block">{t("notesLabel")}</label>
            <input data-testid="return-notes-input" value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} />
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-6">
          <h3 className="font-bold text-slate-900 mb-4">{t("itemsLabel")}</h3>
          <div className="space-y-3">
            {items.map((r, i) => (
              <div key={r.rowId} className="grid grid-cols-2 md:grid-cols-[1fr_100px_40px] gap-3 items-end rounded-xl border border-slate-100 bg-slate-50/60 p-3" data-testid={`return-item-${i}`}>
                <div className="col-span-2 md:col-span-1">
                  <label htmlFor={`return-item-product-${i}`} className="text-xs text-slate-500 mb-1 block">{t("selectProduct")}<RequiredMark/></label>
                  <select id={`return-item-product-${i}`} data-testid={`return-item-product-${i}`} value={r.product_id} onChange={(e) => setItem(i, "product_id", e.target.value)} className={inputCls} required>
                    <option value="">{t("selectProduct")}</option>
                    {saleProducts.map((l) => (
                      <option key={l.product_id} value={l.product_id}>
                        {l.name} (×{formatQuantity(l.quantity)})
                      </option>
                    ))}
                  </select>
                  {!selectedSale && (
                    <p className="text-xs text-amber-600 mt-1">{t("originalSale")}</p>
                  )}
                </div>
                <div>
                  <label htmlFor={`return-item-qty-${i}`} className="text-xs text-slate-500 mb-1 block">{t("qtyLabel")}<RequiredMark/></label>
                  <input id={`return-item-qty-${i}`} data-testid={`return-item-qty-${i}`} {...selectInputOnFocus} type="number" min="1" step="1" value={r.quantity} onChange={(e) => setItem(i, "quantity", e.target.value)} className={`${inputCls} tabular`} required />
                </div>
                <button type="button" data-testid={`return-item-remove-${i}`} onClick={() => setItems((rows) => rows.filter((_, j) => j !== i))}
                  className="p-2.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
          <button type="button" data-testid="return-add-item-btn" onClick={() => setItems((rows) => [...rows, newRow({ product_id: "", quantity: 1 })])}
            className="mt-4 inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-dashed border-slate-300 text-slate-600 text-sm font-medium hover:border-emerald-400 hover:text-emerald-600 transition-colors">
            <Plus className="w-4 h-4" /> {t("addItem")}
          </button>
        </div>

        <div className="bg-white rounded-xl border border-emerald-100 shadow-sm p-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500">{t("refundTotalLabel")}</p>
            <p className="text-xl font-extrabold text-red-600 tabular" data-testid="return-total">{currentQuote?.total != null ? fmtMoney(currentQuote.total) : previewRequest ? "—" : fmtMoney(0)}</p>
            {currentQuote?.error && <p role="alert" className="mt-1 text-sm text-red-600">{currentQuote.error}</p>}
          </div>
          <DraftStatus status={draftStatus} />
          <button data-testid="return-submit-btn" type="submit" disabled={saving || currentQuote?.total == null}
            className="inline-flex items-center gap-2 px-8 py-3 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white font-semibold text-sm transition-colors disabled:opacity-60">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {isEdit ? t("saveChanges") : t("confirmReturn")}
          </button>
        </div>
      </form>
    </PageLayout>
  );
}
