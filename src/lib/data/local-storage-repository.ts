import { createMockSnapshot } from "@/lib/mock-data";
import type { FinanceRepository } from "@/lib/data/finance-repository";
import { getDueDateForMonth } from "@/lib/date-period";
import { filterTransactions } from "@/lib/finance";
import type { AuditEntry, FinanceSnapshot, Profile, RecurringExpense, RecurringExpenseDraft, Transaction, TransactionDraft } from "@/lib/types";
import type { AuthUser } from "@/lib/auth";
import { getUsersByGroup, getWalletUserName } from "@/lib/users";
import { getConfirmationStatus, importLocalReceiptTransactions, isValidConfirmationTransaction } from "@/lib/finance-confirmations";

function getStorageKey(actor: AuthUser) {
  return `financeos:snapshot:${actor.groupId}`;
}

function createId(prefix: string) {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID()}`;
  }

  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function createAuditEntry(actor: AuthUser, transaction: Transaction, action: AuditEntry["action"]): AuditEntry {
  return {
    id: createId("audit"),
    groupId: actor.groupId,
    transactionId: transaction.id,
    transactionDescription: transaction.description,
    action,
    actorUserId: actor.id,
    actorName: actor.name,
    createdAt: new Date().toISOString()
  };
}

function getStoredSnapshot(actor: AuthUser): FinanceSnapshot {
  if (typeof window === "undefined") {
    return createMockSnapshot(actor);
  }

  const storageKey = getStorageKey(actor);
  const stored = window.localStorage.getItem(storageKey);

  if (!stored) {
    const initial = createMockSnapshot(actor);
    window.localStorage.setItem(storageKey, JSON.stringify(initial));
    return getStoredSnapshot(actor);
  }

  let snapshot: FinanceSnapshot;
  try {
    snapshot = JSON.parse(stored) as FinanceSnapshot;

    if (!snapshot.profile?.groupId || !snapshot.walletUsers || !snapshot.auditEntries) {
      throw new Error("Dados locais inválidos.");
    }

  } catch {
    throw new Error("Não foi possível ler os dados locais. Os registros originais foram preservados.");
  }
  const normalized: FinanceSnapshot = {
      ...snapshot,
      recurringExpenses: snapshot.recurringExpenses ?? [],
      profile: {
        ...snapshot.profile,
        id: actor.id,
        appUserId: actor.id,
        email: actor.email,
        name: actor.name,
        groupId: actor.groupId,
        groupName: actor.groupName,
        role: actor.role
      }
    };
  const people=getUsersByGroup(actor.groupId);
  if(!people.some((person)=>person.id===actor.id))people.push(actor);
  const imported=importLocalReceiptTransactions(normalized,people,(key)=>window.localStorage.getItem(key));
  if(imported.length){normalized.transactions=[...imported,...normalized.transactions];persist(actor,normalized);}
  return normalized;
}

function persist(actor: AuthUser, snapshot: FinanceSnapshot) {
  if (typeof window !== "undefined") {
    window.localStorage.setItem(getStorageKey(actor), JSON.stringify(snapshot));
  }
}

export function createLocalStorageRepository(actor: AuthUser): FinanceRepository {
  return {
    async load() {
      return getStoredSnapshot(actor);
    },

    async listTransactions(filters = {}) {
      return filterTransactions(getStoredSnapshot(actor).transactions, filters);
    },

    async addTransaction(input: TransactionDraft) {
      const snapshot = getStoredSnapshot(actor);
      const now = new Date().toISOString();
      const transaction: Transaction = {
        ...input,
        id: createId("tx"),
        userId: actor.id,
        groupId: actor.groupId,
        walletUserName: input.walletUserName || getWalletUserName(input.walletUserId),
        createdByUserId: actor.id,
        createdByName: actor.name,
        updatedByUserId: actor.id,
        updatedByName: actor.name,
        createdAt: now,
        updatedAt: now,
        confirmationStatus: "pending", confirmationRevision: 1
      };
      const auditEntry = createAuditEntry(actor, transaction, "created");
      const next = {
        ...snapshot,
        transactions: [transaction, ...snapshot.transactions],
        auditEntries: [auditEntry, ...snapshot.auditEntries]
      };
      persist(actor, next);
      return { transaction, auditEntry };
    },

    async updateTransaction(id: string, input: TransactionDraft) {
      const snapshot = getStoredSnapshot(actor);
      let updated: Transaction | undefined;
      const transactions = snapshot.transactions.map((transaction) => {
        if (transaction.id !== id) {
          return transaction;
        }

        updated = {
          ...transaction,
          ...input,
          walletUserName: input.walletUserName || getWalletUserName(input.walletUserId),
          updatedByUserId: actor.id,
          updatedByName: actor.name,
          updatedAt: new Date().toISOString(),
          confirmationRevision:(transaction.confirmationRevision??1)+1,
          confirmationStatus:"pending",confirmationDecidedAt:undefined,confirmationDecidedBy:undefined
        };
        return updated;
      });

      if (!updated) {
        throw new Error("Transação não encontrada.");
      }
      if(updated.originKind)throw new Error("Este recebimento vem de outro módulo e não pode ser editado aqui.");

      const auditEntry = createAuditEntry(actor, updated, "updated");
      persist(actor, { ...snapshot, transactions, auditEntries: [auditEntry, ...snapshot.auditEntries] });
      return { transaction: updated, auditEntry };
    },

    async deleteTransaction(id: string) {
      const snapshot = getStoredSnapshot(actor);
      const transaction = snapshot.transactions.find((item) => item.id === id);

      if (!transaction) {
        throw new Error("Transação não encontrada.");
      }
      if(transaction.originKind)throw new Error("Este recebimento deve ser revisado nas notificações, sem excluir sua origem.");

      const auditEntry = createAuditEntry(actor, transaction, "deleted");
      persist(actor, {
        ...snapshot,
        transactions: snapshot.transactions.filter((item) => item.id !== id),
        auditEntries: [auditEntry, ...snapshot.auditEntries]
      });
      return auditEntry;
    },

    async decideTransaction(id, revision, decision) {
      const snapshot=getStoredSnapshot(actor);
      const transaction=snapshot.transactions.find((item)=>item.id===id);
      if(!transaction || transaction.groupId!==actor.groupId || transaction.walletUserId!==actor.id)throw new Error("Somente o dono da carteira pode confirmar este lançamento.");
      if(!["confirmed","rejected"].includes(decision) || (transaction.confirmationRevision??1)!==revision)throw new Error("O lançamento mudou. Atualize as notificações antes de decidir.");
      if(decision==="confirmed"&&!isValidConfirmationTransaction(transaction))throw new Error("Confira o valor, a moeda e a data antes de confirmar este lançamento.");
      const status=getConfirmationStatus(transaction);
      if(status===decision)return transaction;
      if(status!=="pending")throw new Error("Este lançamento já foi revisado.");
      const updated:Transaction={...transaction,confirmationStatus:decision,confirmationDecidedAt:new Date().toISOString(),confirmationDecidedBy:actor.id};
      persist(actor,{...snapshot,transactions:snapshot.transactions.map((item)=>item.id===id?updated:item),confirmationHistory:[...(snapshot.confirmationHistory??[]),{transactionId:id,revision,decision,actorUserId:actor.id,decidedAt:updated.confirmationDecidedAt!,snapshot:transaction}]});
      return updated;
    },

    async reopenTransaction(id,revision) {
      const snapshot=getStoredSnapshot(actor),item=snapshot.transactions.find(row=>row.id===id);
      if(!item||item.walletUserId!==actor.id||item.groupId!==actor.groupId)throw new Error("Somente o dono da carteira pode reabrir este lançamento.");
      if((item.confirmationRevision??1)!==revision)throw new Error("O lançamento mudou. Atualize as notificações.");
      if(getConfirmationStatus(item)==="pending")return item;
      const updated:Transaction={...item,confirmationStatus:"pending",confirmationRevision:revision+1,confirmationDecidedAt:undefined,confirmationDecidedBy:undefined,updatedAt:new Date().toISOString()};
      persist(actor,{...snapshot,transactions:snapshot.transactions.map(row=>row.id===id?updated:row)});return updated;
    },

    async listRecurringExpenses(status = "all") {
      const items = getStoredSnapshot(actor).recurringExpenses ?? [];
      return status === "all" ? items : items.filter((item) => item.status === status);
    },

    async addRecurringExpense(input: RecurringExpenseDraft) {
      const snapshot = getStoredSnapshot(actor);
      const now = new Date().toISOString();
      const recurringExpense: RecurringExpense = {
        ...input,
        id: createId("recurring"),
        groupId: actor.groupId,
        walletUserName: getWalletUserName(input.walletUserId),
        createdByUserId: actor.id,
        createdByName: actor.name,
        updatedByUserId: actor.id,
        updatedByName: actor.name,
        createdAt: now,
        updatedAt: now
      };

      persist(actor, {
        ...snapshot,
        recurringExpenses: [recurringExpense, ...(snapshot.recurringExpenses ?? [])]
      });
      return recurringExpense;
    },

    async updateRecurringExpense(id: string, input: RecurringExpenseDraft) {
      const snapshot = getStoredSnapshot(actor);
      let updated: RecurringExpense | undefined;
      const recurringExpenses = (snapshot.recurringExpenses ?? []).map((item) => {
        if (item.id !== id) {
          return item;
        }

        updated = {
          ...item,
          ...input,
          walletUserName: getWalletUserName(input.walletUserId),
          updatedByUserId: actor.id,
          updatedByName: actor.name,
          updatedAt: new Date().toISOString()
        };
        return updated;
      });

      if (!updated) {
        throw new Error("Conta fixa nao encontrada.");
      }

      persist(actor, { ...snapshot, recurringExpenses });
      return updated;
    },

    async deleteRecurringExpense(id: string) {
      const snapshot = getStoredSnapshot(actor);
      persist(actor, {
        ...snapshot,
        recurringExpenses: (snapshot.recurringExpenses ?? []).filter((item) => item.id !== id)
      });
    },

    async ensureRecurringExpensesForMonth(monthKey: string, source = "automatic") {
      const snapshot = getStoredSnapshot(actor);
      const recurrenceMonth = `${monthKey}-01`;
      const generated: Transaction[] = [];
      const existingKeys = new Set(
        snapshot.transactions
          .filter((item) => item.recurringExpenseId && item.recurrenceMonth)
          .map((item) => `${item.recurringExpenseId}:${item.recurrenceMonth}`)
      );

      const active = (snapshot.recurringExpenses ?? []).filter(
        (item) => item.status === "active" && item.autoGenerate && (actor.role === "master" || item.walletUserId === actor.id)
      );
      for (const item of active) {
        const dueDate = getDueDateForMonth(monthKey, item.dueDay);
        const key = `${item.id}:${recurrenceMonth}`;

        if (existingKeys.has(key) || item.startDate > dueDate || (item.endDate && item.endDate < recurrenceMonth)) {
          continue;
        }

        const now = new Date().toISOString();
        const transaction: Transaction = {
          id: createId("tx"),
          userId: actor.id,
          groupId: actor.groupId,
          walletUserId: item.walletUserId,
          walletUserName: item.walletUserName,
          type: "expense",
          description: item.description,
          amount: item.amount,
          currency: item.currency,
          category: item.category,
          paymentMethod: item.paymentMethod,
          notes: item.notes,
          date: dueDate,
          recurringExpenseId: item.id,
          recurrenceMonth,
          isRecurringInstance: true,
          generationSource: source,
          createdByUserId: actor.id,
          createdByName: actor.name,
          updatedByUserId: actor.id,
          updatedByName: actor.name,
          createdAt: now,
          updatedAt: now,
          confirmationStatus: "pending", confirmationRevision: 1
        };
        generated.push(transaction);
        existingKeys.add(key);
      }

      if (generated.length > 0) {
        persist(actor, {
          ...snapshot,
          transactions: [...generated, ...snapshot.transactions],
          auditEntries: [...generated.map((item) => createAuditEntry(actor, item, "created")), ...snapshot.auditEntries]
        });
      }

      return generated;
    },

    async updateProfile(input: Pick<Profile, "name" | "defaultCurrency" | "theme">) {
      const snapshot = getStoredSnapshot(actor);
      const profile = {
        ...snapshot.profile,
        ...input
      };

      persist(actor, { ...snapshot, profile });
      return profile;
    },

    async resetDemoData() {
      const snapshot = createMockSnapshot(actor);
      persist(actor, snapshot);
      return snapshot;
    }
  };
}
