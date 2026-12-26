"use client";

import Link from "next/link";
import { useState } from "react";
import { useAuth } from "@/components/providers/auth-provider";
import { useFinance } from "@/components/providers/finance-provider";
import { MetricCard } from "@/components/finance/metric-card";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { getMonthlySummary } from "@/lib/finance";
import { formatMoney } from "@/lib/format";
import { currencies, type Currency } from "@/lib/types";
import { getAuthProvider } from "@/lib/auth";

export default function ManagementPage() {
  const { user } = useAuth();
  const { profile, transactions, walletUsers, auditEntries, recurringExpenses } = useFinance();
  const [currency, setCurrency] = useState<Currency>(profile.defaultCurrency);
  if (user?.role !== "master" || profile.role !== "master") {
    return <Card><CardContent><h1 className="text-xl font-semibold">Acesso restrito</h1><p className="mt-2 text-muted">Esta área está disponível para o responsável pelo grupo.</p><Link className="mt-4 inline-block underline" href="/dashboard">Voltar à visão geral</Link></CardContent></Card>;
  }

  const groupTransactions = transactions.filter((item) => item.groupId === profile.groupId);
  const members = walletUsers.filter((item) => item.groupId === profile.groupId);
  const monthly = getMonthlySummary(groupTransactions, currency);
  const activity = auditEntries.filter((item) => item.groupId === profile.groupId)
    .slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 12);
  const cloud = process.env.NEXT_PUBLIC_DATA_SOURCE === "supabase";
  const cloudAuth = getAuthProvider() === "supabase";
  const actions = { created: "Criou", updated: "Editou", deleted: "Excluiu" };

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div><p className="text-sm text-muted">{profile.groupName}</p><h1 className="mt-1 text-2xl font-semibold">Gerência</h1><p className="mt-2 text-sm text-muted">Acompanhe o resultado do mês e as alterações do seu grupo.</p></div>
        <label className="text-sm text-muted">Moeda<Select className="mt-1" value={currency} onChange={(event) => setCurrency(event.target.value as Currency)}>{currencies.map((value) => <option key={value} value={value}>{value}</option>)}</Select></label>
      </header>
      <div className="grid gap-4 sm:grid-cols-3">
        <MetricCard label="Entradas do mês" value={formatMoney(monthly.income, currency)} detail="Movimentações registradas" />
        <MetricCard label="Gastos do mês" value={formatMoney(monthly.expenses, currency)} detail="Movimentações registradas" />
        <MetricCard label="Resultado do mês" value={formatMoney(monthly.net, currency)} detail="Entradas menos gastos, sem conversão cambial" />
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        <Card><CardHeader><CardTitle>Carteiras do grupo</CardTitle></CardHeader><CardContent className="space-y-4">
          {members.length === 0 ? <p className="text-sm text-muted">Nenhuma carteira disponível.</p> : members.map((member) => {
            const summary = getMonthlySummary(groupTransactions.filter((item) => item.walletUserId === member.id), currency);
            return <div key={member.id} className="flex items-center justify-between gap-4 border-b border-border pb-3"><div><p className="font-medium">{member.name}</p><p className="text-xs text-muted">{member.role === "master" ? "Responsável" : "Membro"}</p></div><p className="text-sm">{formatMoney(summary.net, currency)}</p></div>;
          })}
          <Link className="inline-block text-sm underline" href="/transactions">Consultar transações</Link>
        </CardContent></Card>
        <Card><CardHeader><CardTitle>Operação e integrações</CardTitle></CardHeader><CardContent className="space-y-4 text-sm">
          <div><p className="font-medium">Armazenamento: {cloud ? "Supabase" : "neste navegador"}</p><p className="mt-1 text-muted">{cloud ? "Dados carregados pela conexão do usuário. O acesso continua limitado ao grupo." : "Os registros locais não são compartilhados entre dispositivos. Configure a nuvem antes de operar com uma equipe."}</p></div>
          <div><p className="font-medium">Acesso: {cloudAuth ? "Supabase Auth" : "demonstração local"}</p>{!cloudAuth && <p className="mt-1 text-muted">O acesso local serve para demonstração e não autentica uma operação de pagamentos.</p>}</div>
          {cloud !== cloudAuth && <p role="alert" className="rounded-md border border-border p-3">Configuração inconsistente: autenticação e dados usam modos diferentes. Alinhe os dois antes de usar em produção.</p>}
          <p className="text-muted">{recurringExpenses.filter((item) => item.groupId === profile.groupId && item.status === "active").length} contas fixas ativas no grupo.</p>
          <div className="border-t border-border pt-4"><p className="font-medium">Pagamentos: integração pendente</p><p className="mt-1 text-muted">O EuroAP registra movimentações. Para processar cobranças, ainda é necessário definir o parceiro, configurar credenciais no servidor e validar confirmação, estorno e conciliação em ambiente de testes.</p></div>
          <div className="flex flex-wrap gap-4"><Link className="underline" href="/receivables">A receber</Link><Link className="underline" href="/refund-pending">Estornos</Link><Link className="underline" href="/settings">Configurações</Link></div>
        </CardContent></Card>
      </div>
      <Card><CardHeader><CardTitle>Últimas alterações</CardTitle></CardHeader><CardContent>
        {activity.length === 0 ? <p className="text-sm text-muted">As alterações em transações aparecerão aqui.</p> : <ul className="divide-y divide-border">{activity.map((entry) => <li key={entry.id} className="flex flex-wrap justify-between gap-2 py-3 text-sm"><div><p>{actions[entry.action]}: {entry.transactionDescription}</p><p className="text-xs text-muted">{entry.actorName}</p></div><time className="text-xs text-muted" dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString("pt-BR", { timeZone: "Europe/Brussels" })} · Bélgica</time></li>)}</ul>}
      </CardContent></Card>
    </div>
  );
}
