"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/components/providers/auth-provider";
import { APP_NAME } from "@/lib/constants";
import { Button } from "@/components/ui/button";
import { createFinanceRepository } from "@/lib/data";
import type { FinanceRepository } from "@/lib/data/finance-repository";
import type {
  AuditEntry,
  Category,
  FinanceSnapshot,
  FinanceUser,
  Profile,
  RecurringExpense,
  RecurringExpenseDraft,
  Transaction,
  TransactionDraft,
  TransactionFilters
} from "@/lib/types";

interface FinanceContextValue {
  loading: boolean;
  profile: Profile;
  walletUsers: FinanceUser[];
  transactions: Transaction[];
  categories: Category[];
  auditEntries: AuditEntry[];
  recurringExpenses: RecurringExpense[];
  listTransactions(filters?: TransactionFilters): Promise<Transaction[]>;
  addTransaction(input: TransactionDraft): Promise<Transaction>;
  updateTransaction(id: string, input: TransactionDraft): Promise<Transaction>;
  deleteTransaction(id: string): Promise<void>;
  listRecurringExpenses(status?: "active" | "paused" | "all"): Promise<RecurringExpense[]>;
  addRecurringExpense(input: RecurringExpenseDraft): Promise<RecurringExpense>;
  updateRecurringExpense(id: string, input: RecurringExpenseDraft): Promise<RecurringExpense>;
  deleteRecurringExpense(id: string): Promise<void>;
  ensureRecurringExpensesForMonth(monthKey: string, source?: "manual" | "automatic"): Promise<Transaction[]>;
  updateProfile(input: Pick<Profile, "name" | "defaultCurrency" | "theme">): Promise<Profile>;
  resetDemoData(): Promise<void>;
  decideTransaction(id: string, revision: number, decision: "confirmed" | "rejected"): Promise<Transaction>;
  reopenTransaction(id: string, revision: number): Promise<Transaction>;
  refreshFinance(): Promise<void>;
  refreshError: string | null;
}

const FinanceContext = createContext<FinanceContextValue | undefined>(undefined);

function applyTheme(theme: Profile["theme"]) {
  const resolved =
    theme === "system"
      ? window.matchMedia("(prefers-color-scheme: light)").matches
        ? "light"
        : "dark"
      : theme;

  document.documentElement.dataset.theme = resolved;
}

export function FinanceProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const repository = useRef<FinanceRepository | null>(null);
  const [snapshot, setSnapshot] = useState<FinanceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [refreshError,setRefreshError]=useState<string|null>(null);
  const mutationEpoch=useRef(0);
  const refreshSequence=useRef(0);
  const alive=useRef(false);

  const refreshFinance=useCallback(async()=>{
    const repo=repository.current;
    if(!repo || !alive.current)return;
    const sequence=++refreshSequence.current, epoch=mutationEpoch.current;
    try {
      const data=await repo.load();
      if(alive.current&&repo===repository.current&&sequence===refreshSequence.current&&epoch===mutationEpoch.current){setSnapshot({...data,recurringExpenses:data.recurringExpenses??[]});setRefreshError(null);}
    }catch(error){if(alive.current&&repo===repository.current)setRefreshError("Não foi possível atualizar os lançamentos. Tente novamente.");throw error;}
  },[]);

  useEffect(() => {
    let mounted = true;
    alive.current=true;
    setLoading(true);
    setLoadError(false);
    setSnapshot(null);

    Promise.resolve()
      .then(() => {
        const nextRepository = createFinanceRepository(user);
        if (mounted) repository.current = nextRepository;
        return nextRepository.load();
      })
      .then((data) => {
        if (mounted) {
          setSnapshot({ ...data, recurringExpenses: data.recurringExpenses ?? [] });
          applyTheme(data.profile.theme);
        }
      })
      .catch(() => {
        if (mounted) setLoadError(true);
      })
      .finally(() => {
        if (mounted) {
          setLoading(false);
        }
      });

    return () => {
      mounted = false;
      alive.current=false;
    };
  }, [user, attempt]);

  useEffect(()=>{
    let timer:number|undefined;
    const update=()=>{if(document.visibilityState!=="visible")return;window.clearTimeout(timer);timer=window.setTimeout(()=>{void refreshFinance().catch(()=>undefined);},150);};
    window.addEventListener("focus",update);window.addEventListener("storage",update);window.addEventListener("euroap:finance-changed",update);
    const interval=window.setInterval(update,60000);
    return()=>{window.clearTimeout(timer);window.clearInterval(interval);window.removeEventListener("focus",update);window.removeEventListener("storage",update);window.removeEventListener("euroap:finance-changed",update);};
  },[refreshFinance]);

  const value = useMemo<FinanceContextValue | undefined>(() => {
    if (!snapshot) {
      return undefined;
    }

    return {
      loading,
      profile: snapshot.profile,
      walletUsers: snapshot.walletUsers,
      transactions: snapshot.transactions,
      categories: snapshot.categories,
      auditEntries: snapshot.auditEntries,
      recurringExpenses: snapshot.recurringExpenses,
      refreshFinance,refreshError,
      async decideTransaction(id,revision,decision) {
        const transaction=await repository.current!.decideTransaction(id,revision,decision);
        mutationEpoch.current++;
        setSnapshot(current=>current?{...current,transactions:current.transactions.map(item=>item.id===id?transaction:item)}:current);
        return transaction;
      },
      async reopenTransaction(id,revision) {
        const transaction=await repository.current!.reopenTransaction(id,revision);mutationEpoch.current++;
        setSnapshot(current=>current?{...current,transactions:current.transactions.map(item=>item.id===id?transaction:item)}:current);
        return transaction;
      },
      async listTransactions(filters) {
        return repository.current!.listTransactions(filters);
      },
      async addTransaction(input) {
        const result = await repository.current!.addTransaction(input);
        mutationEpoch.current++;
        setSnapshot((current) =>
          current
            ? {
                ...current,
                transactions: [result.transaction, ...current.transactions],
                auditEntries: [result.auditEntry, ...current.auditEntries]
              }
            : current
        );
        return result.transaction;
      },
      async updateTransaction(id, input) {
        const result = await repository.current!.updateTransaction(id, input);
        mutationEpoch.current++;
        setSnapshot((current) =>
          current
            ? {
                ...current,
                transactions: current.transactions.map((item) => (item.id === id ? result.transaction : item)),
                auditEntries: [result.auditEntry, ...current.auditEntries]
              }
            : current
        );
        return result.transaction;
      },
      async deleteTransaction(id) {
        const auditEntry = await repository.current!.deleteTransaction(id);
        mutationEpoch.current++;
        setSnapshot((current) =>
          current
            ? {
                ...current,
                transactions: current.transactions.filter((transaction) => transaction.id !== id),
                auditEntries: [auditEntry, ...current.auditEntries]
              }
            : current
        );
      },
      async listRecurringExpenses(status = "all") {
        return repository.current!.listRecurringExpenses(status);
      },
      async addRecurringExpense(input) {
        const recurringExpense = await repository.current!.addRecurringExpense(input);
        mutationEpoch.current++;
        setSnapshot((current) =>
          current
            ? {
                ...current,
                recurringExpenses: [recurringExpense, ...current.recurringExpenses]
              }
            : current
        );
        return recurringExpense;
      },
      async updateRecurringExpense(id, input) {
        const recurringExpense = await repository.current!.updateRecurringExpense(id, input);
        mutationEpoch.current++;
        setSnapshot((current) =>
          current
            ? {
                ...current,
                recurringExpenses: current.recurringExpenses.map((item) => (item.id === id ? recurringExpense : item))
              }
            : current
        );
        return recurringExpense;
      },
      async deleteRecurringExpense(id) {
        await repository.current!.deleteRecurringExpense(id);
        mutationEpoch.current++;
        setSnapshot((current) =>
          current
            ? {
                ...current,
                recurringExpenses: current.recurringExpenses.filter((item) => item.id !== id)
              }
            : current
        );
      },
      async ensureRecurringExpensesForMonth(monthKey, source = "automatic") {
        const generated = await repository.current!.ensureRecurringExpensesForMonth(monthKey, source);
        mutationEpoch.current++;

        if (generated.length > 0) {
          setSnapshot((current) =>
            current
              ? {
                  ...current,
                  transactions: [...generated, ...current.transactions]
                }
              : current
          );
        }

        return generated;
      },
      async updateProfile(input) {
        const profile = await repository.current!.updateProfile(input);
        mutationEpoch.current++;
        applyTheme(profile.theme);
        setSnapshot((current) => (current ? { ...current, profile } : current));
        return profile;
      },
      async resetDemoData() {
        const data = await repository.current!.resetDemoData();
        mutationEpoch.current++;
        applyTheme(data.profile.theme);
        setSnapshot(data);
      }
    };
  }, [loading, snapshot,refreshFinance,refreshError]);

  if (!value) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-sm text-muted">
        {loadError ? (
          <div className="max-w-md space-y-4 px-6 text-center" role="alert">
            <h1 className="text-lg font-semibold text-foreground">Não foi possível carregar seus dados</h1>
            <p>Verifique sua conexão e tente novamente. Se o problema continuar, contate o responsável pelo sistema.</p>
            <Button onClick={() => setAttempt((current) => current + 1)}>Tentar novamente</Button>
            <a href="/login" className="block underline">Voltar ao acesso</a>
          </div>
        ) : <p role="status">Carregando {APP_NAME}...</p>}
      </div>
    );
  }

  return <FinanceContext.Provider value={value}>{children}</FinanceContext.Provider>;
}

export function useFinance() {
  const context = useContext(FinanceContext);

  if (!context) {
    throw new Error("useFinance precisa estar dentro de FinanceProvider.");
  }

  return context;
}
