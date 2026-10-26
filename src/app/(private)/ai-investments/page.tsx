"use client";

import { useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { AiFinancialAssistant } from "@/components/finance/ai-financial-assistant";
import { Card, CardContent } from "@/components/ui/card";
import { useFinance } from "@/components/providers/finance-provider";
import { getBalanceByCurrency, getMonthlySummary } from "@/lib/finance";

export default function AiInvestmentsPage() {
  const router = useRouter();
  const { profile, transactions } = useFinance();
  const currency = profile.defaultCurrency;

  useEffect(() => {
    if (profile.role !== "master") {
      router.replace("/dashboard");
    }
  }, [profile.role, router]);

  const scopedTransactions = useMemo(
    () => transactions.filter((transaction) => transaction.walletUserId === profile.appUserId),
    [profile.appUserId, transactions]
  );
  const monthly = getMonthlySummary(scopedTransactions, currency);
  const balances = getBalanceByCurrency(scopedTransactions);
  const scopeLabel = profile.name;

  if (profile.role !== "master") {
    return (
      <Card>
        <CardContent className="flex items-start gap-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 text-danger" />
          <div>
            <p className="text-sm font-medium text-foreground">Acesso restrito</p>
            <p className="mt-1 text-sm text-muted">Esta area esta disponivel somente para o Administrador.</p>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-8">
      <header className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <h1 className="text-3xl font-semibold tracking-normal text-foreground">Assistente financeiro IA</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
            Analise educacional gerada sob demanda a partir dos totais agregados ja calculados.
          </p>
        </div>
      </header>

      <AiFinancialAssistant
        monthlyIncome={monthly.income}
        monthlyExpenses={monthly.expenses}
        monthlyBalance={monthly.net}
        emergencyReserve={Math.max(0, balances[currency])}
        currency={currency}
        scopeLabel={scopeLabel}
        isAdmin={profile.role === "master"}
      />
    </div>
  );
}
