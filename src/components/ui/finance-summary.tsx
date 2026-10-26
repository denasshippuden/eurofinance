import type { ReactNode } from "react";
import { formatMoney } from "@/lib/format";
import type { Currency } from "@/lib/types";

export function moneyByCurrency<T extends { currency: Currency }>(items: T[], amount: (item: T) => number, fallback: Currency) {
  const totals = new Map<Currency, number>();
  for (const item of items) totals.set(item.currency, (totals.get(item.currency) ?? 0) + amount(item));
  return [...totals.entries()].map(([currency, value]) => formatMoney(value, currency)).join(" · ") || formatMoney(0, fallback);
}

export function FinanceSummary({ label, value, hint, danger = false }: { label: string; value: ReactNode; hint?: string; danger?: boolean }) {
  return <div className="min-w-0 rounded-xl border border-border bg-panel p-3 sm:p-5">
    <p className="text-xs text-muted sm:text-sm">{label}</p>
    <p className={`mt-2 break-words text-lg font-semibold tabular-nums sm:text-2xl ${danger ? "text-danger" : "text-foreground"}`}>{value}</p>
    {hint ? <p className="mt-2 text-[10px] leading-4 text-muted sm:text-xs">{hint}</p> : null}
  </div>;
}
