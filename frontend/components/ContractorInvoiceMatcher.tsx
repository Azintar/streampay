"use client";
import { useEffect, useState } from "react";
import { formatAmount } from "@/lib/format";
import { useLocale } from "@/lib/i18n/provider";
import { matchInvoice, streamedDuringPeriod } from "@/lib/payroll/matching";
import type { StreamView } from "@/lib/stream-types";

type Invoice = { id: string; reference: string; start: string; end: string; amount: string; note: string; reconciled: boolean };

export default function ContractorInvoiceMatcher({
  stream,
  decimals,
  assetCode,
}: {
  stream: StreamView;
  decimals: number;
  assetCode: string;
}) {
  const { t } = useLocale();
  const key = `streampay:invoice-reconciliation:${stream.id}`;
  const [reference, setReference] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [items, setItems] = useState<Invoice[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setItems(JSON.parse(window.localStorage.getItem(key) || "[]") as Invoice[]);
    } catch {
      setItems([]);
    }
  }, [key]);

  let result: null | { earned: bigint; variance: bigint; variancePercent: number | null; classification: string } = null;
  if (start && end && /^\d+$/.test(amount)) {
    const a = Math.floor(new Date(start).getTime() / 1000);
    const b = Math.floor(new Date(end).getTime() / 1000);
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) {
      const earned = streamedDuringPeriod(BigInt(stream.deposit), stream.startTime, stream.endTime, a, b);
      const m = matchInvoice(BigInt(amount), earned);
      result = { earned, ...m };
    }
  }

  function save(next: Invoice[]) {
    setItems(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      setError("Unable to save in browser storage.");
    }
  }

  function add() {
    setError("");
    if (!result) {
      setError("Enter a valid amount and period.");
      return;
    }
    const startMs = new Date(start).getTime();
    const endMs = new Date(end).getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      setError("Invoice end must be later than its start.");
      return;
    }
    if (
      items.some((x) => {
        const oldStart = new Date(x.start).getTime();
        const oldEnd = new Date(x.end).getTime();
        return Number.isFinite(oldStart) && Number.isFinite(oldEnd) && startMs < oldEnd && oldStart < endMs;
      })
    ) {
      setError("This invoice period overlaps an existing invoice for the stream.");
      return;
    }
    save([{ id: String(Date.now()), reference, start, end, amount, note, reconciled: false }, ...items]);
    setReference("");
    setStart("");
    setEnd("");
    setAmount("");
    setNote("");
  }

  const percent =
    result === null
      ? ""
      : result.variancePercent === null
        ? t("invoice.percentUnavailable")
        : t("invoice.percent", { value: result.variancePercent.toFixed(2) });

  return (
    <section className="card" aria-labelledby="invoice-matcher-title">
      <h2 id="invoice-matcher-title">{t("invoice.title")}</h2>
      <p className="muted">{t("invoice.advisory")}</p>
      <label>
        {t("invoice.reference")}
        <input value={reference} onChange={(e) => setReference(e.target.value)} />
      </label>
      <label>
        {t("invoice.periodStart")}
        <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
      </label>
      <label>
        {t("invoice.periodEnd")}
        <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
      </label>
      <label>
        {t("invoice.amount", { asset: assetCode })}
        <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label>
        {t("invoice.note")}
        <textarea value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {result && (
        <div aria-live="polite">
          <p>{t("invoice.streamed", { amount: formatAmount(result.earned, decimals), asset: assetCode })}</p>
          <p>{t("invoice.variance", { amount: formatAmount(result.variance, decimals), asset: assetCode, percent })}</p>
          <strong>{result.classification}</strong>
        </div>
      )}
      <p className="muted">{t("invoice.withdrawalsNote")}</p>
      {error && (
        <p role="alert" className="err">
          {error}
        </p>
      )}
      <button type="button" onClick={add}>
        {t("invoice.save")}
      </button>
      <h3>{t("invoice.saved")}</h3>
      {items.length === 0 ? (
        <p>{t("invoice.none")}</p>
      ) : (
        <ul>
          {items.map((x) => (
            <li key={x.id}>
              <strong>{x.reference || "Invoice"}</strong> — {t("invoice.savedLine", { start: x.start, end: x.end, amount: x.amount })}
              {x.note && <p>{x.note}</p>}
              <button
                type="button"
                onClick={() => save(items.map((v) => (v.id === x.id ? { ...v, reconciled: !v.reconciled } : v)))}
              >
                {x.reconciled ? "Mark pending" : "Mark reconciled"}
              </button>{" "}
              — {x.reconciled ? "Reconciled" : "Pending"}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
