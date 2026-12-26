import type { Profile } from "@/lib/types";
import {
  createEntityId,
  getReceivableBalance,
  getReceivedAmount,
  roundMoney,
  migrateEmployersFromNames,
  type Employer,
  type EmployerPaymentType,
  type Payment,
  type PaymentItem,
  type Receivable,
  type ReceivableStatus
} from "@/lib/employers";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { notifyFinanceChanged } from "@/lib/finance-confirmations";

type EmployerRow = {
  id: string;
  user_id?: string | null;
  group_id: string;
  name: string;
  normalized_name: string;
  company_name: string | null;
  phone: string | null;
  email: string | null;
  default_daily_rate: number | string;
  default_hourly_rate: number | string | null;
  payment_type: EmployerPaymentType;
  expected_payment_day: number | null;
  notes: string | null;
  active: boolean;
  created_at: string;
  updated_at: string;
};

type ReceivableRow = {
  id: string;
  auth_user_id?: string;
  app_user_id: string;
  group_id: string;
  employer_id?: string | null;
  payment_id?: string | null;
  payer_name: string;
  work_or_service: string;
  amount: number | string;
  received_amount?: number | string | null;
  currency: Receivable["currency"];
  due_date: string | null;
  received_at?: string | null;
  status: ReceivableStatus;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

type PaymentRow = {
  id: string;
  user_id?: string | null;
  group_id: string;
  employer_id: string | null;
  amount: number | string;
  currency: Payment["currency"];
  received_at: string;
  notes: string | null;
  created_at: string;
};

type PaymentItemRow = {
  payment_id: string;
  receivable_id: string;
  applied_amount: number | string;
};

type OwnerScope = "user" | "group";

type LocalLedger = { receivables: Receivable[]; payments: Payment[]; paymentItems: PaymentItem[]; importedUsers: string[] };

function readLocalLedger(profile: Profile): LocalLedger {
  const stored = window.localStorage.getItem(`financeos:ledger:${profile.groupId}`);
  const ledger = stored ? JSON.parse(stored) as LocalLedger : undefined;
  if (ledger?.importedUsers?.includes(profile.appUserId)) return ledger;
  const read = <T,>(key: string): T[] => JSON.parse(window.localStorage.getItem(key) ?? "[]") as T[];
  const receivables = [...new Map([...(!ledger ? read<Receivable>(getGroupReceivablesStorageKey(profile.groupId)) : []), ...read<Receivable>(getReceivablesStorageKey(profile.appUserId)), ...(ledger?.receivables ?? [])].map((item) => [item.id, item])).values()];
  const payments = [...new Map([...(!ledger ? read<Payment>(getPaymentsStorageKey(profile.groupId)) : []), ...read<Payment>(getPaymentsStorageKey(profile.groupId, profile.id)), ...(ledger?.payments ?? [])].map((item) => [item.id, item])).values()];
  const paymentItems = [...new Map([...(!ledger ? read<PaymentItem>(getPaymentItemsStorageKey(profile.groupId)) : []), ...read<PaymentItem>(getPaymentItemsStorageKey(profile.groupId, profile.id)), ...(ledger?.paymentItems ?? [])].map((item) => [`${item.paymentId}:${item.receivableId}`, item])).values()];
  return { receivables, payments, paymentItems, importedUsers: [...(ledger?.importedUsers ?? []), profile.appUserId] };
}

function writeLocalLedger(profile: Profile, ledger: LocalLedger) {
  // One storage write commits titles, payments and allocations together.
  window.localStorage.setItem(`financeos:ledger:${profile.groupId}`, JSON.stringify(ledger));
  notifyFinanceChanged();
}

export async function settleReceivables(profile: Profile, useSupabase: boolean, targets: Receivable[], amount: number, receivedAt: string, notes: string) {
  if (!targets.length || new Set(targets.map((item) => item.id)).size !== targets.length || !Number.isFinite(amount) || amount <= 0 || amount !== roundMoney(amount) || !/^\d{4}-\d{2}-\d{2}$/.test(receivedAt)) throw new Error("Confira o valor e a data do recebimento.");
  const first = targets[0];
  if (targets.some((item) => item.currency !== first.currency || item.employerId !== first.employerId || item.groupId !== profile.groupId || item.status !== "open")) throw new Error("Selecione títulos em aberto do mesmo patrão e moeda.");
  if (amount > roundMoney(targets.reduce((sum, item) => sum + getReceivableBalance(item), 0))) throw new Error("O recebimento excede o saldo selecionado.");
  const payment: Payment = { id: createEntityId("payment"), groupId: profile.groupId, employerId: first.employerId, currency: first.currency, amount: roundMoney(amount), receivedAt, notes: notes.trim() || undefined, createdAt: new Date().toISOString() };
  let remaining = payment.amount;
  const allocations = [...targets].sort((a, b) => (a.dueDate ?? a.createdAt).localeCompare(b.dueDate ?? b.createdAt) || a.id.localeCompare(b.id)).flatMap((item) => {
    const appliedAmount = roundMoney(Math.min(getReceivableBalance(item), remaining));
    remaining = roundMoney(remaining - appliedAmount);
    return appliedAmount > 0 ? [{ paymentId: payment.id, receivableId: item.id, appliedAmount, expectedReceivedAmount: getReceivedAmount(item), expectedAmount: item.amount }] : [];
  });
  if (useSupabase) {
    const client = getSupabaseBrowserClient();
    if (!client) throw new Error("Conexão com o banco indisponível.");
    const { error } = await client.rpc("record_receivable_payment", {
      p_payment: { id: payment.id, group_id: payment.groupId, employer_id: payment.employerId ?? null, amount: payment.amount, currency: payment.currency, received_at: receivedAt, notes: payment.notes ?? null },
      p_items: allocations.map((item) => ({ receivable_id: item.receivableId, applied_amount: item.appliedAmount, expected_received_amount: item.expectedReceivedAmount, expected_amount: item.expectedAmount }))
    });
    if (error) throw new Error(error.message.includes("record_receivable_payment") ? "O banco precisa da atualização de recebimentos antes de registrar pagamentos. Nenhuma baixa foi feita." : error.message);
    notifyFinanceChanged();
    return;
  }
  const commitLocal = () => {
    const ledger = readLocalLedger(profile);
    for (const target of targets) {
      const current = ledger.receivables.find((item) => item.id === target.id);
      if (!current || current.status !== target.status || getReceivedAmount(current) !== getReceivedAmount(target) || current.amount !== target.amount || current.currency !== target.currency || current.employerId !== target.employerId) throw new Error("O saldo mudou. Atualize a página antes de receber.");
    }
    const receivables = ledger.receivables.map((item) => {
      const allocation = allocations.find((entry) => entry.receivableId === item.id);
      if (!allocation) return item;
      const receivedAmount = roundMoney(getReceivedAmount(item) + allocation.appliedAmount);
      return { ...item, receivedAmount, paymentId: payment.id, receivedAt, status: receivedAmount >= item.amount ? "received" as const : "open" as const, updatedAt: payment.createdAt };
    });
    writeLocalLedger(profile, { ...ledger, receivables, payments: [payment, ...ledger.payments], paymentItems: [...ledger.paymentItems, ...allocations] });
  };
  if (typeof document !== "undefined" && navigator.locks) await navigator.locks.request(`financeos:ledger:${profile.groupId}`, async () => commitLocal());
  else commitLocal();
}

export function getEmployersStorageKey(groupId: string, userId?: string) {
  return userId ? `financeos:employers:${groupId}:${userId}` : `financeos:employers:${groupId}`;
}

export function getReceivablesStorageKey(appUserId: string) {
  return `financeos:receivables:${appUserId}`;
}

function getGroupReceivablesStorageKey(groupId: string) {
  return `financeos:receivables:${groupId}:group`;
}

function getPaymentsStorageKey(groupId: string, userId?: string) {
  return userId ? `financeos:payments:${groupId}:${userId}` : `financeos:payments:${groupId}`;
}

function getPaymentItemsStorageKey(groupId: string, userId?: string) {
  return userId ? `financeos:payment-items:${groupId}:${userId}` : `financeos:payment-items:${groupId}`;
}

async function getAuthUserId() {
  const client = getSupabaseBrowserClient();

  if (!client) {
    throw new Error("Supabase nao esta configurado.");
  }

  const { data, error } = await client.auth.getUser();

  if (error || !data.user) {
    throw new Error("Sessao Supabase nao encontrada.");
  }

  return data.user.id;
}

export function toEmployer(row: EmployerRow): Employer {
  return {
    id: row.id,
    groupId: row.group_id,
    name: row.name,
    normalizedName: row.normalized_name,
    companyName: row.company_name ?? undefined,
    phone: row.phone ?? undefined,
    email: row.email ?? undefined,
    defaultDailyRate: Number(row.default_daily_rate),
    defaultHourlyRate: row.default_hourly_rate === null || row.default_hourly_rate === undefined ? undefined : Number(row.default_hourly_rate),
    paymentType: row.payment_type,
    expectedPaymentDay: row.expected_payment_day ?? undefined,
    notes: row.notes ?? undefined,
    active: row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function toEmployerRow(employer: Employer, authUserId?: string) {
  return {
    id: employer.id,
    ...(authUserId ? { user_id: authUserId } : {}),
    group_id: employer.groupId,
    name: employer.name,
    normalized_name: employer.normalizedName,
    company_name: employer.companyName ?? null,
    phone: employer.phone ?? null,
    email: employer.email ?? null,
    default_daily_rate: employer.defaultDailyRate,
    default_hourly_rate: employer.defaultHourlyRate ?? null,
    payment_type: employer.paymentType,
    expected_payment_day: employer.expectedPaymentDay ?? null,
    notes: employer.notes ?? null,
    active: employer.active,
    updated_at: employer.updatedAt
  };
}

export function toReceivable(row: ReceivableRow): Receivable {
  return {
    id: row.id,
    authUserId: row.auth_user_id,
    appUserId: row.app_user_id,
    groupId: row.group_id,
    employerId: row.employer_id ?? undefined,
    paymentId: row.payment_id ?? undefined,
    payerName: row.payer_name,
    workOrService: row.work_or_service,
    amount: Number(row.amount),
    receivedAmount: row.received_amount === null || row.received_amount === undefined ? 0 : Number(row.received_amount),
    currency: row.currency,
    dueDate: row.due_date ?? undefined,
    receivedAt: row.received_at ?? undefined,
    status: row.status,
    notes: row.notes ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function toReceivableRow(item: Receivable, authUserId: string) {
  return {
    id: item.id,
    auth_user_id: item.authUserId ?? authUserId,
    app_user_id: item.appUserId,
    group_id: item.groupId,
    employer_id: item.employerId ?? null,
    payment_id: item.paymentId ?? null,
    payer_name: item.payerName,
    work_or_service: item.workOrService,
    amount: item.amount,
    received_amount: item.receivedAmount ?? 0,
    currency: item.currency,
    due_date: item.dueDate ?? null,
    received_at: item.receivedAt ?? null,
    status: item.status,
    notes: item.notes ?? null,
    updated_at: item.updatedAt
  };
}

export function toPayment(row: PaymentRow): Payment {
  return {
    id: row.id,
    groupId: row.group_id,
    employerId: row.employer_id ?? undefined,
    amount: Number(row.amount),
    currency: row.currency,
    receivedAt: row.received_at,
    notes: row.notes ?? undefined,
    createdAt: row.created_at
  };
}

export function toPaymentItem(row: PaymentItemRow): PaymentItem {
  return {
    paymentId: row.payment_id,
    receivableId: row.receivable_id,
    appliedAmount: Number(row.applied_amount)
  };
}

export function paymentsForReceivables(ledger:{payments:Payment[];paymentItems:PaymentItem[]},receivables:Receivable[]) {
  const ids=new Set(receivables.map(item=>item.id));
  const paymentItems=ledger.paymentItems.filter(item=>ids.has(item.receivableId));
  const amounts=new Map<string,number>();
  for(const item of paymentItems)amounts.set(item.paymentId,roundMoney((amounts.get(item.paymentId)??0)+item.appliedAmount));
  return {paymentItems,payments:ledger.payments.filter(item=>amounts.has(item.id)).map(item=>({...item,amount:amounts.get(item.id)!}))};
}

export async function loadEmployers(profile: Profile, useSupabase: boolean, scope: OwnerScope = useSupabase ? "group" : "user") {
  if (!useSupabase) {
    if (scope === "group") {
      const prefix = getEmployersStorageKey(profile.groupId);
      const rows: Employer[] = [];
      for (let index = 0; index < window.localStorage.length; index += 1) {
        const key = window.localStorage.key(index);
        if (key === prefix || key?.startsWith(`${prefix}:`)) rows.push(...JSON.parse(window.localStorage.getItem(key) ?? "[]") as Employer[]);
      }
      return [...new Map(rows.filter((item) => item.groupId === profile.groupId).map((item) => [item.id, item])).values()];
    }
    const stored = window.localStorage.getItem(getEmployersStorageKey(profile.groupId, scope === "user" ? profile.id : undefined));
    return stored ? (JSON.parse(stored) as Employer[]) : [];
  }

  const client = getSupabaseBrowserClient();

  if (!client) {
    throw new Error("Conexão com o banco indisponível.");
  }

  let query = client.from("employers").select("*").eq("group_id", profile.groupId);

  if (scope === "user") {
    query = query.eq("user_id", profile.id);
  }

  const { data, error } = await query.order("name", { ascending: true });

  if (error) {
    throw new Error(error.message);
  }

  return ((data ?? []) as EmployerRow[]).map(toEmployer);
}

export async function persistEmployer(profile: Profile, useSupabase: boolean, employer: Employer, scope: OwnerScope = useSupabase ? "group" : "user") {
  if (!useSupabase) {
    const employers = await loadEmployers(profile, false, scope);
    const next = employers.some((item) => item.id === employer.id)
      ? employers.map((item) => (item.id === employer.id ? employer : item))
      : [employer, ...employers];
    window.localStorage.setItem(getEmployersStorageKey(profile.groupId, scope === "user" ? profile.id : undefined), JSON.stringify(next));
    return;
  }

  const client = getSupabaseBrowserClient();

  if (!client) {
    throw new Error("Conexão com o banco indisponível.");
  }

  const authUserId = await getAuthUserId();
  const { error } = await client.from("employers").upsert(toEmployerRow(employer, scope === "user" ? authUserId : undefined));

  if (error) {
    throw new Error(error.message);
  }
}

export async function deleteEmployer(profile: Profile, useSupabase: boolean, employerId: string, scope: OwnerScope = useSupabase ? "group" : "user") {
  if (!useSupabase) {
    const employers = await loadEmployers(profile, false, scope);
    window.localStorage.setItem(getEmployersStorageKey(profile.groupId, scope === "user" ? profile.id : undefined), JSON.stringify(employers.filter((item) => item.id !== employerId)));
    return;
  }

  const client = getSupabaseBrowserClient();

  if (!client) {
    throw new Error("Conexão com o banco indisponível.");
  }

  let query = client.from("employers").delete().eq("id", employerId).eq("group_id", profile.groupId);

  if (scope === "user") {
    query = query.eq("user_id", profile.id);
  }

  const { error } = await query;

  if (error) {
    throw new Error(error.message);
  }
}

export async function loadReceivables(profile: Profile, useSupabase: boolean, scope: OwnerScope = "group") {
  if (!useSupabase) {
    const items = readLocalLedger(profile).receivables;
    return scope === "user" ? items.filter((item) => item.appUserId === profile.appUserId) : items;
  }

  const client = getSupabaseBrowserClient();

  if (!client) {
    throw new Error("Conexão com o banco indisponível.");
  }

  let query = client
    .from("receivables")
    .select("*")
    .eq("group_id", profile.groupId);

  if (scope === "user") {
    query = query.eq("auth_user_id", profile.id);
  }

  const { data, error } = await query
    .order("due_date", { ascending: true })
    .order("created_at", { ascending: false });

  if (error) {
    throw new Error(error.message);
  }

  return ((data ?? []) as ReceivableRow[]).map(toReceivable);
}

export async function persistReceivables(profile: Profile, useSupabase: boolean, receivables: Receivable[]) {
  if (!useSupabase) {
    const ledger = readLocalLedger(profile);
    writeLocalLedger(profile, { ...ledger, receivables: [...new Map([...ledger.receivables, ...receivables].map((item) => [item.id, item])).values()] });
    return;
  }

  if (receivables.length === 0) {
    return;
  }

  const client = getSupabaseBrowserClient();

  if (!client) {
    throw new Error("Conexão com o banco indisponível.");
  }

  const authUserId = await getAuthUserId();
  const { error } = await client.from("receivables").upsert(receivables.map((item) => toReceivableRow(item, authUserId)));

  if (error) {
    throw new Error(error.message);
  }
}

export async function persistReceivable(profile: Profile, useSupabase: boolean, receivable: Receivable, expectedUpdatedAt?: string) {
  if (useSupabase) {
    const client = getSupabaseBrowserClient();

    if (!client) {
    throw new Error("Conexão com o banco indisponível.");
  }

    const authUserId = await getAuthUserId();
    if (expectedUpdatedAt) {
      const { data, error } = await client.from("receivables").update(toReceivableRow(receivable, authUserId)).eq("id", receivable.id).eq("group_id", profile.groupId).eq("updated_at", expectedUpdatedAt).select("id");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error("Este título mudou. Atualize a página antes de editar.");
      return;
    }
    const { error } = await client.from("receivables").insert(toReceivableRow(receivable, authUserId));

    if (error) {
      throw new Error(error.message);
    }

    return;
  }

  const current = await loadReceivables(profile, useSupabase);
  if (expectedUpdatedAt && current.find((item) => item.id === receivable.id)?.updatedAt !== expectedUpdatedAt) throw new Error("Este título mudou. Atualize a página antes de editar.");
  const next = current.some((item) => item.id === receivable.id)
    ? current.map((item) => (item.id === receivable.id ? receivable : item))
    : [receivable, ...current];
  await persistReceivables(profile, false, next);
}

export async function deleteReceivable(profile: Profile, useSupabase: boolean, item: Receivable) {
  if (!useSupabase) {
    const ledger = readLocalLedger(profile);
    if (getReceivedAmount(ledger.receivables.find((row) => row.id === item.id) ?? item) > 0) throw new Error("Títulos com recebimentos ficam preservados no histórico.");
    writeLocalLedger(profile, { ...ledger, receivables: ledger.receivables.filter((row) => row.id !== item.id) });
    return;
  }

  const client = getSupabaseBrowserClient();

  if (!client) {
    throw new Error("Conexão com o banco indisponível.");
  }

  const { data, error } = await client.from("receivables").delete().eq("id", item.id).eq("group_id", profile.groupId).eq("status", "open").eq("received_amount", 0).select("id");

  if (error) {
    throw new Error(error.message);
  }
  if (!data?.length) throw new Error("Este título mudou ou já tem recebimentos. Atualize a página.");
}

export async function loadPayments(profile: Profile, useSupabase: boolean, scope: OwnerScope = "group") {
  if (!useSupabase) {
    const { payments, paymentItems } = readLocalLedger(profile);
    return { payments, paymentItems };
  }

  const client = getSupabaseBrowserClient();

  if (!client) {
    throw new Error("Conexão com o banco indisponível.");
  }

  let paymentsQuery = client.from("payments").select("*").eq("group_id", profile.groupId);

  if (scope === "user") {
    paymentsQuery = paymentsQuery.eq("user_id", profile.id);
  }

  const [{ data: payments, error: paymentsError }, { data: paymentItems, error: itemsError }] = await Promise.all([
    paymentsQuery.order("received_at", { ascending: false }),
    client.from("payment_items").select("*")
  ]);

  if (paymentsError) {
    throw new Error(paymentsError.message);
  }

  if (itemsError) {
    throw new Error(itemsError.message);
  }

  const mappedPayments = ((payments ?? []) as PaymentRow[]).map(toPayment);
  const paymentIds = new Set(mappedPayments.map((payment) => payment.id));

  return {
    payments: mappedPayments,
    paymentItems: ((paymentItems ?? []) as PaymentItemRow[]).map(toPaymentItem).filter((item) => paymentIds.has(item.paymentId))
  };
}

export async function migrateLegacyReceivables(profile: Profile, useSupabase: boolean, employers: Employer[], receivables: Receivable[], scope: OwnerScope = useSupabase ? "group" : "user") {
  const migration = migrateEmployersFromNames(receivables, employers, profile.groupId);
  const changedReceivables = migration.records.filter((item, index) => item.employerId !== receivables[index]?.employerId);

  if (migration.createdEmployers.length > 0) {
    await Promise.all(migration.createdEmployers.map((employer) => persistEmployer(profile, useSupabase, employer, scope)));
  }

  if (changedReceivables.length > 0) {
    if (useSupabase) {
      const client = getSupabaseBrowserClient();
      if (!client) throw new Error("Conexão com o banco indisponível.");
      for (const item of changedReceivables) {
        const { error } = await client.from("receivables").update({ employer_id: item.employerId }).eq("id", item.id).eq("group_id", profile.groupId).is("employer_id", null);
        if (error) throw new Error(error.message);
      }
    } else {
      const ledger = readLocalLedger(profile);
      const links = new Map(changedReceivables.map((item) => [item.id, item.employerId]));
      writeLocalLedger(profile, { ...ledger, receivables: ledger.receivables.map((item) => !item.employerId && links.has(item.id) ? { ...item, employerId: links.get(item.id) } : item) });
    }
  }

  return {
    employers: migration.employers,
    receivables: migration.records
  };
}

export function createBlankEmployer(profile: Profile): Employer {
  const now = new Date().toISOString();
  return {
    id: createEntityId("employer"),
    groupId: profile.groupId,
    name: "",
    normalizedName: "",
    defaultDailyRate: 0,
    paymentType: "daily",
    active: true,
    createdAt: now,
    updatedAt: now
  };
}
