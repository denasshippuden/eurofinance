import type { Currency } from "@/lib/types";

export type EmployerPaymentType = "daily" | "weekly" | "biweekly" | "monthly" | "custom";
export type ReceivableStatus = "open" | "received";

export interface Employer {
  id: string;
  groupId: string;
  name: string;
  normalizedName: string;
  companyName?: string;
  phone?: string;
  email?: string;
  defaultDailyRate: number;
  defaultHourlyRate?: number;
  paymentType: EmployerPaymentType;
  expectedPaymentDay?: number;
  notes?: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Receivable {
  id: string;
  authUserId?: string;
  appUserId: string;
  groupId: string;
  employerId?: string;
  paymentId?: string;
  payerName: string;
  workOrService: string;
  amount: number;
  receivedAmount?: number;
  currency: Currency;
  dueDate?: string;
  receivedAt?: string;
  status: ReceivableStatus;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Payment {
  id: string;
  groupId: string;
  employerId?: string;
  amount: number;
  currency: Currency;
  receivedAt: string;
  notes?: string;
  createdAt: string;
}

export interface PaymentItem {
  paymentId: string;
  receivableId: string;
  appliedAmount: number;
}

export function createEntityId(prefix: string) {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID()}`;
  }

  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function normalizeEmployerName(value: string) {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("pt-BR");
}

export function getEmployerDisplayName(employers: Employer[], employerId?: string, fallbackName?: string) {
  const employer = employerId ? employers.find((item) => item.id === employerId) : undefined;
  return employer?.name ?? fallbackName?.trim() ?? "Patrao nao definido";
}

export function getReceivableBalance(item: Receivable) {
  return roundMoney(Math.max(item.amount - getReceivedAmount(item), 0));
}

export function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function getReceivedAmount(item: Receivable) {
  return item.status === "received" ? item.amount : Math.min(item.amount, Math.max(0, item.receivedAmount ?? 0));
}

export function getReceiptEvents(items: Receivable[], payments: Payment[], allocations: PaymentItem[]) {
  const paymentMap = new Map(payments.map((payment) => [payment.id, payment]));
  return items.flatMap((item) => {
    const events = allocations.filter((allocation) => allocation.receivableId === item.id && paymentMap.has(allocation.paymentId)).map((allocation) => {
      const payment = paymentMap.get(allocation.paymentId)!;
      return { id: `${payment.id}:${item.id}`, employerId: item.employerId, currency: item.currency, amount: allocation.appliedAmount, date: payment.receivedAt, notes: payment.notes };
    });
    const legacy = roundMoney(getReceivedAmount(item) - events.reduce((sum, event) => sum + event.amount, 0));
    if (legacy > 0) events.push({ id: `legacy:${item.id}`, employerId: item.employerId, currency: item.currency, amount: legacy, date: item.receivedAt ?? "", notes: "Recebimento anterior ao extrato" });
    return events;
  });
}

export function isReceivableOverdue(item: Receivable, today: string) {
  return item.status === "open" && Boolean(item.dueDate && item.dueDate < today);
}

export function migrateEmployersFromNames<T extends { payerName?: string; employerId?: string; groupId: string }>(
  records: T[],
  existingEmployers: Employer[],
  groupId: string,
  now = new Date().toISOString()
) {
  const employersByNormalizedName = new Map(existingEmployers.map((employer) => [employer.normalizedName, employer]));
  const createdEmployers: Employer[] = [];
  const migratedRecords = records.map((record) => {
    if (record.employerId) {
      return record;
    }

    const normalizedName = normalizeEmployerName(record.payerName ?? "");

    if (!normalizedName) {
      return record;
    }

    let employer = employersByNormalizedName.get(normalizedName);

    if (!employer) {
      const displayName = record.payerName?.trim().replace(/\s+/g, " ") ?? "Patrao";
      employer = {
        id: createEntityId("employer"),
        groupId,
        name: displayName,
        normalizedName,
        defaultDailyRate: 0,
        paymentType: "custom",
        active: true,
        createdAt: now,
        updatedAt: now
      };
      employersByNormalizedName.set(normalizedName, employer);
      createdEmployers.push(employer);
    }

    return {
      ...record,
      employerId: employer.id
    };
  });

  return {
    employers: [...existingEmployers, ...createdEmployers],
    records: migratedRecords,
    createdEmployers
  };
}
