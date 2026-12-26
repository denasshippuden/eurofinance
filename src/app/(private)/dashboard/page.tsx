"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Plus, Clock3, ArrowDownCircle, ArrowUpCircle, BadgeEuro, PiggyBank, WalletCards } from "lucide-react";
import { AiFinancialAssistant } from "@/components/finance/ai-financial-assistant";
import { CategoryBreakdown } from "@/components/finance/category-breakdown";
import { MetricCard } from "@/components/finance/metric-card";
import { TransactionTable } from "@/components/finance/transaction-table";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { currencyOptions } from "@/lib/constants";
import { formatMoney } from "@/lib/format";
import {
  getBalanceByCurrency,
  getExpenseBreakdown,
  getLatestTransactions,
  getMonthlySummary,
  getSavingsSuggestion,
  getWalletSummaries
} from "@/lib/finance";
import { useFinance } from "@/components/providers/finance-provider";
import { useStark } from "@/components/providers/stark-provider";
import { getBusinessMonthKey, getDueDateForMonth } from "@/lib/date-period";
import { getSelectedWalletStorageKey } from "@/lib/use-url-transaction-filters";
import { getVisibleWalletUsers } from "@/lib/users";
import { getConfirmedTransactions, getPendingTransactions } from "@/lib/finance-confirmations";

export default function DashboardPage() {
  const { profile, transactions, walletUsers, auditEntries, recurringExpenses } = useFinance();
  const { markMonthlySummaryReviewed, updateContextualTip } = useStark();
  const currency = profile.defaultCurrency;
  const visibleWalletUsers = useMemo(() => {
    const people=walletUsers.filter(person=>person.groupId===profile.groupId);
    if(!people.some(person=>person.id===profile.appUserId))people.push({id:profile.appUserId,name:profile.name,email:profile.email??"",role:profile.role,groupId:profile.groupId,groupName:profile.groupName});
    if(profile.role==="master")for(const item of transactions.filter(item=>item.groupId===profile.groupId))if(!people.some(person=>person.id===item.walletUserId))people.push({id:item.walletUserId,name:item.walletUserName,email:"",role:"member",groupId:profile.groupId,groupName:profile.groupName});
    return getVisibleWalletUsers(profile,people);
  }, [profile, walletUsers,transactions]);
  const confirmedTransactions=useMemo(()=>getConfirmedTransactions(transactions).filter(item=>item.groupId===profile.groupId&&(profile.role==="master"||item.walletUserId===profile.appUserId)),[transactions,profile.groupId,profile.role,profile.appUserId]);
  const pendingCount=getPendingTransactions(transactions,profile.appUserId,profile.groupId).length;
  function getInitialScope() {
    const stored = typeof window === "undefined" ? null : window.localStorage.getItem(getSelectedWalletStorageKey(profile.id));
    return stored === "all" || visibleWalletUsers.some((user) => user.id === stored) ? stored! : "all";
  }
  const [scope, setScope] = useState(getInitialScope);
  const scopedTransactions = useMemo(
    () => (scope === "all" ? confirmedTransactions : confirmedTransactions.filter((transaction) => transaction.walletUserId === scope)),
    [scope, confirmedTransactions]
  );
  const scopedAuditEntries = useMemo(
    () => auditEntries.filter(entry=>scopedTransactions.some(transaction=>transaction.id===entry.transactionId)),
    [auditEntries, scopedTransactions]
  );
  const scopedRecurringExpenses = useMemo(
    () => (scope === "all" ? recurringExpenses : recurringExpenses.filter((item) => item.walletUserId === scope)),
    [recurringExpenses, scope]
  );
  const balances = getBalanceByCurrency(scopedTransactions);
  const monthly = getMonthlySummary(scopedTransactions, currency);
  const savings = getSavingsSuggestion(monthly.income, monthly.expenses);
  const walletSummaries = getWalletSummaries(scopedTransactions, visibleWalletUsers, currency);
  const latest = getLatestTransactions(scopedTransactions, 6);
  const breakdown = getExpenseBreakdown(scopedTransactions, currency).slice(0, 6);
  const scopeLabel = scope === "all" ? profile.role==="master"?profile.groupName:"Sua carteira" : visibleWalletUsers.find((user) => user.id === scope)?.name ?? "Carteira";
  const monthKey = getBusinessMonthKey();
  const hasRecurringExpensesDueSoon = scopedRecurringExpenses.some((item) => {
    if (item.status !== "active") {
      return false;
    }

    const dueDate = getDueDateForMonth(monthKey, item.dueDay);
    const daysUntilDue = Math.ceil((new Date(`${dueDate}T00:00:00`).getTime() - Date.now()) / 86400000);
    return daysUntilDue >= 0 && daysUntilDue <= 7;
  });

  useEffect(() => {
    setScope(getInitialScope());
  }, [profile.id, visibleWalletUsers]);

  useEffect(() => {
    if (scope !== "all" && !visibleWalletUsers.some((user) => user.id === scope)) {
      setScope("all");
      window.localStorage.setItem(getSelectedWalletStorageKey(profile.id), "all");
    }
  }, [profile.id, scope, visibleWalletUsers]);

  useEffect(() => {
    markMonthlySummaryReviewed(monthKey);
    updateContextualTip({
      monthlyIncome: monthly.income,
      monthlyExpenses: monthly.expenses,
      monthlyBalance: monthly.net,
      transactionCount: scopedTransactions.length,
      hasRecentTransactions: latest.length > 0,
      hasReviewedMonthlySummary: true,
      hasRecurringExpensesDueSoon
    });
  }, [
    hasRecurringExpensesDueSoon,
    latest.length,
    markMonthlySummaryReviewed,
    monthKey,
    monthly.expenses,
    monthly.income,
    monthly.net,
    scopedTransactions.length,
    updateContextualTip
  ]);

  function handleScopeChange(value: string) {
    const nextScope = value === "all" || visibleWalletUsers.some((user) => user.id === value) ? value : "all";
    window.localStorage.setItem(getSelectedWalletStorageKey(profile.id), nextScope);
    setScope(nextScope);
  }

  return (
    <div className="space-y-8">
      <header className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <p className="text-xs text-muted">{scopeLabel} · {currency}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-normal text-foreground">Visão geral</h1>

        </div>
        <div className="w-full md:w-64">
          <Select aria-label="Carteira da visão geral" value={scope} onChange={(event) => handleScopeChange(event.target.value)}>
            <option value="all">{profile.role==="master"?"Grupo completo":"Minha carteira"}</option>
            {visibleWalletUsers.map((user) => (
              <option key={user.id} value={user.id}>
                Carteira: {user.name}
              </option>
            ))}
          </Select>
        </div>
      </header>
      <nav aria-label="Ações rápidas" className="flex flex-wrap gap-2"><Link href="/expenses?new=1" className="inline-flex h-10 items-center gap-2 rounded-md bg-foreground px-4 text-sm font-medium text-background"><Plus className="h-4 w-4"/>Novo gasto</Link><Link href="/income?new=1" className="inline-flex h-10 items-center gap-2 rounded-md border border-border px-4 text-sm font-medium"><Plus className="h-4 w-4"/>Nova entrada</Link><Link href="/work-hours" className="inline-flex h-10 items-center gap-2 rounded-md border border-border px-4 text-sm font-medium"><Clock3 className="h-4 w-4"/>Registrar horas</Link></nav>
      {pendingCount>0&&<Link href="/notifications" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-panel px-5 py-4 text-sm"><span><strong>{pendingCount} {pendingCount===1?"lançamento aguarda":"lançamentos aguardam"} sua confirmação.</strong></span><span className="font-medium underline">Revisar notificações</span></Link>}

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        <MetricCard
          label="Saldo atual"
          value={formatMoney(balances[currency], currency)}
          detail="Moeda principal, sem conversão cambial"
          icon={<WalletCards className="h-4 w-4" />}
        />
        <MetricCard
          label="Entradas no mês"
          value={formatMoney(monthly.income, currency)}
          detail="Recebimentos confirmados no mês"
          icon={<ArrowUpCircle className="h-4 w-4" />}
        />
        <MetricCard
          label="Gastos no mês"
          value={formatMoney(monthly.expenses, currency)}
          detail="Despesas confirmadas no mês"
          icon={<ArrowDownCircle className="h-4 w-4" />}
        />
        <MetricCard
          label="Resultado mensal"
          value={formatMoney(monthly.net, currency)}
          detail={monthly.net >= 0 ? "Resultado positivo" : "Resultado negativo"}
          icon={<BadgeEuro className="h-4 w-4" />}
        />
        <MetricCard
          label="Guardar sugerido"
          value={formatMoney(savings.suggestedMonthlySaving, currency)}
          detail={
            monthly.net > 0
              ? `${Math.round(savings.savingRate)}% das entradas · reserva alvo ${formatMoney(savings.emergencyReserveTarget, currency)}`
              : "Sem sobra mensal nesta visão"
          }
          icon={<PiggyBank className="h-4 w-4" />}
        />
      </section>

      <section className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <Card>
          <CardHeader>
            <CardTitle>Saldos por moeda</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-3">
            {currencyOptions.map((option) => (
              <div key={option.value} className="rounded-lg border border-border bg-elevated p-4">
                <p className="text-xs uppercase text-muted">{option.label}</p>
                <p className="mt-2 text-xl font-semibold text-foreground">{formatMoney(balances[option.value], option.value)}</p>
              </div>
            ))}
          </CardContent>
        </Card>
        <CategoryBreakdown items={breakdown} currency={currency} />
      </section>

      <section className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <Card>
          <CardHeader>
            <CardTitle>{scope === "all" ? "Carteiras do grupo" : "Sua carteira"}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {walletSummaries.map((wallet) => (
              <div key={wallet.user.id} className="rounded-lg border border-border bg-elevated p-4">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium text-foreground">{wallet.user.name}</p>
                    <p className="mt-1 text-xs text-muted">Guardar sugerido: {formatMoney(wallet.suggestedSaving, currency)}</p>
                  </div>
                  <p className={wallet.net >= 0 ? "text-sm font-semibold text-success" : "text-sm font-semibold text-danger"}>
                    {formatMoney(wallet.net, currency)}
                  </p>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Últimas alterações</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {scopedAuditEntries.slice(0, 5).map((entry) => (
              <div key={entry.id} className="rounded-lg border border-border bg-elevated p-3">
                <p className="text-sm font-medium text-foreground">{entry.actorName}</p>
                <p className="mt-1 text-xs text-muted">
                  {entry.action === "created" ? "Criou" : entry.action === "updated" ? "Editou" : "Excluiu"} · {entry.transactionDescription}
                </p>
              </div>
            ))}
          </CardContent>
        </Card>
      </section>

      <section>
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 className="text-lg font-medium text-foreground">Últimas transações confirmadas</h2>
          <Badge>{latest.length} registros</Badge>
        </div>
        <TransactionTable transactions={latest} showActions={false} emptyTitle="Nenhuma movimentação recente." />
      </section>
      <details id="assistente-financeiro" className="rounded-lg border border-border p-4"><summary className="cursor-pointer text-sm font-medium">Análise financeira</summary>
        <AiFinancialAssistant
          monthlyIncome={monthly.income}
          monthlyExpenses={monthly.expenses}
          monthlyBalance={monthly.net}
          emergencyReserve={Math.max(0, balances[currency])}
          currency={currency}
          scopeLabel={scopeLabel}
          isAdmin={profile.role === "master"}
        />
      </details>
    </div>
  );
}
