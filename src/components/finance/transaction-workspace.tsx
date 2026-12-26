"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Plus, RefreshCw, SlidersHorizontal } from "lucide-react";
import { useFinance } from "@/components/providers/finance-provider";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { SidePanel } from "@/components/ui/side-panel";
import { Notice } from "@/components/ui/notice";
import { TransactionForm } from "./transaction-form";
import { TransactionTable } from "./transaction-table";
import { PeriodFilter } from "./period-filter";
import { filterTransactions } from "@/lib/finance";
import { getConfirmedTransactions, getConfirmationStatus } from "@/lib/finance-confirmations";
import { getVisibleWalletUsers } from "@/lib/users";
import { useUrlTransactionFilters } from "@/lib/use-url-transaction-filters";
import { formatMoney } from "@/lib/format";
import type { ConfirmationStatus, Currency, Transaction, TransactionType } from "@/lib/types";

export function TransactionWorkspace({ fixedType }: { fixedType?: TransactionType }) {
  const { transactions, profile, walletUsers, refreshFinance, refreshError } = useFinance();
  const wallets = getVisibleWalletUsers(profile, walletUsers);
  const { filters, appliedFilters, setFilters, commitFilters } = useUrlTransactionFilters(profile.id, wallets, true);
  const [type, setType] = useState<TransactionType | "all">(fixedType ?? "all");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<ConfirmationStatus | "all">("all");
  const [currency, setCurrency] = useState<Currency | "all">("all");
  const [category, setCategory] = useState("all");
  const [sort, setSort] = useState<"newest" | "oldest">("newest");
  const [showFilters, setShowFilters] = useState(false);
  const [formType, setFormType] = useState<TransactionType | null>(null);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [busy, setBusy] = useState(false), [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("new") === "1" && fixedType) {
      setFormType(fixedType);
      url.searchParams.delete("new");
      window.history.replaceState(null,"",url.pathname + url.search);
    }
  }, [fixedType]);
  // The provider already paginates and refreshes the authorized snapshot. Local filtering
  // keeps search immediate and prevents older network responses replacing newer edits.
  const visible = useMemo(() => filterTransactions(transactions.filter(t => t.groupId === profile.groupId && (profile.role === "master" || t.walletUserId === profile.appUserId)), {
    ...appliedFilters, type: fixedType ?? type, search, currency, category, sort
  }).filter(t => status === "all" || getConfirmationStatus(t) === status), [transactions, appliedFilters, fixedType, type, search, currency, category, sort, status, profile]);
  const categories = [...new Set(transactions.filter(t => !fixedType || t.type === fixedType).map(t => t.category))].sort((a,b) => a.localeCompare(b));
  const confirmed = getConfirmedTransactions(visible).filter(t => t.currency === (currency === "all" ? profile.defaultCurrency : currency));
  const activeCurrency = currency === "all" ? profile.defaultCurrency : currency;
  const income = confirmed.filter(t => t.type === "income").reduce((sum,t) => sum + t.amount, 0);
  const expense = confirmed.filter(t => t.type === "expense").reduce((sum,t) => sum + t.amount, 0);
  const title = fixedType === "expense" ? "Gastos" : fixedType === "income" ? "Entradas" : "Transações";
  const activeFilters = Boolean(filters.startDate || filters.endDate || filters.walletUserId !== "all" || currency !== "all" || category !== "all");
  function open(type: TransactionType, item: Transaction | null = null) { setEditing(item); setFormType(type); setMessage(null); }
  async function refresh() { setRefreshing(true); try { await refreshFinance(); } catch { setMessage({ tone: "error", text: "Não foi possível atualizar. Tente novamente." }); } finally { setRefreshing(false); } }
  return <div className="space-y-5">
    <header className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-semibold">{title}</h1><div className="flex flex-wrap gap-2">
      <Button variant="secondary" size="icon" aria-label="Atualizar lançamentos" title="Atualizar" disabled={refreshing} onClick={() => void refresh()}><RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} /></Button>
      {!fixedType && <Button variant="secondary" onClick={() => open("income")}><Plus className="h-4 w-4" />Nova entrada</Button>}
      <Button onClick={() => open(fixedType ?? "expense")}><Plus className="h-4 w-4" />{fixedType === "income" ? "Nova entrada" : "Novo gasto"}</Button>
    </div></header>
    <div aria-live="polite">{(message || refreshError) && <Notice tone={message?.tone ?? "error"}>{message?.text ?? refreshError}{message?.tone === "success" && <> <Link href="/notifications" className="font-medium underline">Confirmar nas notificações</Link></>}</Notice>}</div>
    <div className="flex flex-wrap items-end gap-3">
      <Field label="Buscar lançamento" className="min-w-0 flex-1 basis-56"><Input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Descrição, categoria ou observação" /></Field>
      {!fixedType && <Field label="Tipo" className="w-36"><Select value={type} onChange={e => { setType(e.target.value as TransactionType | "all"); setCategory("all"); }}><option value="all">Todos</option><option value="income">Entradas</option><option value="expense">Gastos</option></Select></Field>}
      <Field label="Confirmação" className="w-40"><Select value={status} onChange={e => setStatus(e.target.value as ConfirmationStatus | "all")}><option value="all">Todas</option><option value="pending">Pendentes</option><option value="confirmed">Confirmadas</option><option value="rejected">Recusadas</option></Select></Field>
      <Button variant={showFilters || activeFilters ? "primary" : "secondary"} aria-expanded={showFilters} aria-controls="transaction-filters" onClick={() => setShowFilters(v => !v)}><SlidersHorizontal className="h-4 w-4" />Filtros{activeFilters ? " · ativos" : ""}</Button>
    </div>
    {showFilters && <div id="transaction-filters" className="space-y-3 rounded-lg border border-border p-3">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {wallets.length > 1 && <Field label="Carteira"><Select value={filters.walletUserId} onChange={e => commitFilters({ ...filters, walletUserId: e.target.value })}><option value="all">Todas as carteiras</option>{wallets.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</Select></Field>}
        <Field label="Moeda"><Select value={currency} onChange={e => setCurrency(e.target.value as Currency | "all")}><option value="all">Todas</option>{(["EUR","BRL","USD"] as const).map(value => <option key={value}>{value}</option>)}</Select></Field>
        <Field label="Categoria"><Select value={category} onChange={e => setCategory(e.target.value)}><option value="all">Todas</option>{categories.map(value => <option key={value}>{value}</option>)}</Select></Field>
        <Field label="Ordenar"><Select value={sort} onChange={e => setSort(e.target.value as "newest" | "oldest")}><option value="newest">Mais recentes</option><option value="oldest">Mais antigas</option></Select></Field>
      </div>
      <PeriodFilter value={filters} onChange={period => setFilters(current => ({ ...current, ...period }))} onApply={() => commitFilters(filters)} onQuickApply={period => commitFilters({ ...filters, ...period })} onClear={() => { commitFilters({ walletUserId: "all" }); setCategory("all"); setCurrency("all"); setSearch(""); setStatus("all"); setType(fixedType ?? "all"); setSort("newest"); }} />
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><p className="text-muted">{visible.length} {visible.length === 1 ? "lançamento" : "lançamentos"}</p><p>{fixedType === "income" ? "Entradas confirmadas" : fixedType === "expense" ? "Gastos confirmados" : "Saldo confirmado"}: <strong>{formatMoney(fixedType === "income" ? income : fixedType === "expense" ? expense : income-expense, activeCurrency)}</strong></p></div>
    <TransactionTable transactions={visible} onEdit={item => open(item.type,item)} emptyTitle="Nenhum lançamento encontrado." />
    {formType && <SidePanel title={editing ? "Editar lançamento" : formType === "expense" ? "Novo gasto" : "Nova entrada"} busy={busy} onClose={() => { if (!busy) { setFormType(null); setEditing(null); } }}>
      <TransactionForm type={formType} editing={editing} onBusyChange={setBusy} onCancelEdit={() => { setFormType(null); setEditing(null); }} onSaved={() => { setBusy(false); setFormType(null); setEditing(null); setMessage({ tone: "success", text: "Lançamento salvo. Aguarda confirmação." }); }} />
    </SidePanel>}
  </div>;
}
