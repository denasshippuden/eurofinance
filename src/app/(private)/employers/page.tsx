"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { Ban, BriefcaseBusiness, CheckCircle2, Clock3, Eye, Pencil, Plus, Save, Trash2 } from "lucide-react";
import { SidePanel } from "@/components/ui/side-panel";
import { FinanceSummary, moneyByCurrency } from "@/components/ui/finance-summary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useFinance } from "@/components/providers/finance-provider";
import { loadOwnLocalWorkEntries } from "@/lib/work-management";
import {
  createBlankEmployer,
  deleteEmployer,
  loadEmployers,
  loadPayments,
  loadReceivables,
  migrateLegacyReceivables,
  persistEmployer,
  paymentsForReceivables
} from "@/lib/employer-data";
import {
  getReceivableBalance,
  getReceivedAmount,
  getReceiptEvents,
  isReceivableOverdue,
  normalizeEmployerName,
  type Employer,
  type EmployerPaymentType,
  type Payment,
  type PaymentItem,
  type Receivable
} from "@/lib/employers";
import { formatMoney, parseAmount, toInputDate } from "@/lib/format";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { formatBelgiumDate, getWorkMinutes, type WorkEntry } from "@/lib/work-hours";

type EmployerForm = {
  name: string;
  companyName: string;
  phone: string;
  email: string;
  defaultDailyRate: string;
  defaultHourlyRate: string;
  paymentType: EmployerPaymentType;
  expectedPaymentDay: string;
  notes: string;
  active: boolean;
};

type WorkEntryRow = {
  id: string;
  app_user_id: string;
  group_id: string;
  user_name: string;
  employer_id?: string | null;
  work_date: string;
  clock_in_at: string;
  clock_in_time: string;
  clock_out_at: string | null;
  clock_out_time: string | null;
  interval_minutes?: number | null;
  payment_type?: "hourly" | "daily" | null;
  hourly_rate?: number | null;
  daily_rate?: number | null;
  notes?: string | null;
  entry_source?: "clock" | "manual" | "automatic" | null;
  closed_automatically: boolean;
  created_at: string;
  updated_at: string;
};

const paymentTypeLabels: Record<EmployerPaymentType, string> = {
  daily: "Diária",
  weekly: "Semanal",
  biweekly: "Quinzenal",
  monthly: "Mensal",
  custom: "Personalizado"
};

function toWorkEntry(row: WorkEntryRow): WorkEntry {
  return {
    id: row.id,
    appUserId: row.app_user_id,
    groupId: row.group_id,
    userName: row.user_name,
    employerId: row.employer_id ?? undefined,
    workDate: row.work_date,
    clockInAt: row.clock_in_at,
    clockInTime: row.clock_in_time,
    clockOutAt: row.clock_out_at ?? undefined,
    clockOutTime: row.clock_out_time ?? undefined,
    intervalMinutes: row.interval_minutes ?? 0,
    paymentType: row.payment_type ?? "hourly",
    hourlyRate: row.hourly_rate ?? undefined,
    dailyRate: row.daily_rate ?? undefined,
    notes: row.notes ?? undefined,
    entrySource: row.entry_source ?? "clock",
    closedAutomatically: row.closed_automatically,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function getWorkStorageKey(appUserId: string) {
  return `financeos:work-hours:${appUserId}`;
}

function createForm(employer?: Employer): EmployerForm {
  return {
    name: employer?.name ?? "",
    companyName: employer?.companyName ?? "",
    phone: employer?.phone ?? "",
    email: employer?.email ?? "",
    defaultDailyRate: employer ? String(employer.defaultDailyRate) : "",
    defaultHourlyRate: employer?.defaultHourlyRate ? String(employer.defaultHourlyRate) : "",
    paymentType: employer?.paymentType ?? "daily",
    expectedPaymentDay: employer?.expectedPaymentDay ? String(employer.expectedPaymentDay) : "",
    notes: employer?.notes ?? "",
    active: employer?.active ?? true
  };
}

function getWorkAmount(entry: WorkEntry) {
  if (entry.paymentType === "daily") {
    return entry.dailyRate ?? 0;
  }

  return (getWorkMinutes(entry) / 60) * (entry.hourlyRate ?? 0);
}

export default function EmployersPage() {
  const { profile } = useFinance();
  const [employers, setEmployers] = useState<Employer[]>([]);
  const [receivables, setReceivables] = useState<Receivable[]>([]);
  const [workEntries, setWorkEntries] = useState<WorkEntry[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [paymentItems, setPaymentItems] = useState<PaymentItem[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [detailTab, setDetailTab] = useState<"summary" | "work" | "payments">("summary");
  const [detailMonth, setDetailMonth] = useState("");
  const [detailCurrency, setDetailCurrency] = useState(profile.defaultCurrency);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Employer | null>(null);
  const [selected, setSelected] = useState<Employer | null>(null);
  const [form, setForm] = useState<EmployerForm>(() => createForm());
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const useSupabase = process.env.NEXT_PUBLIC_DATA_SOURCE === "supabase";
  const today = toInputDate();

  const filteredEmployers = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("pt-BR");
    return employers
      .filter((employer) => {
        if (!query) {
          return true;
        }

        return employer.name.toLocaleLowerCase("pt-BR").includes(query) || Boolean(employer.companyName?.toLocaleLowerCase("pt-BR").includes(query));
      })
      .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  }, [employers, search]);

  const metricsByEmployer = useMemo(() => {
    const map = new Map<string, { open: number; overdue: number; received: number; records: number; worked: number; days: number }>();

    for (const employer of employers) {
      map.set(employer.id, { open: 0, overdue: 0, received: 0, records: 0, worked: 0, days: 0 });
    }

    for (const item of receivables) {
      if (!item.employerId) {
        continue;
      }

      const metrics = map.get(item.employerId) ?? { open: 0, overdue: 0, received: 0, records: 0, worked: 0, days: 0 };
      metrics.records += 1;
      metrics.open += item.status === "open" ? getReceivableBalance(item) : 0;
      metrics.overdue += isReceivableOverdue(item, today) ? getReceivableBalance(item) : 0;
      metrics.received += getReceivedAmount(item);
      map.set(item.employerId, metrics);
    }

    for (const entry of workEntries) {
      if (!entry.employerId) {
        continue;
      }

      const metrics = map.get(entry.employerId) ?? { open: 0, overdue: 0, received: 0, records: 0, worked: 0, days: 0 };
      metrics.worked += getWorkAmount(entry);
      metrics.days += 1;
      map.set(entry.employerId, metrics);
    }

    return map;
  }, [employers, receivables, today, workEntries]);

  const selectedReceivables = selected ? receivables.filter((item) => item.employerId === selected.id && item.currency === detailCurrency) : [];
  const selectedWorkEntries = selected ? workEntries.filter((entry) => entry.employerId === selected.id && (!detailMonth || entry.workDate.startsWith(detailMonth))) : [];
  const receiptEvents = getReceiptEvents(receivables, payments, paymentItems);
  const selectedPayments = selected ? receiptEvents.filter((payment) => payment.employerId === selected.id && payment.currency === detailCurrency && (!detailMonth || payment.date.startsWith(detailMonth))).sort((a, b) => b.date.localeCompare(a.date)) : [];
  const selectedMonthlyHistory = useMemo(() => {
    const map = new Map<string, { worked: number; received: number; open: number }>();

    for (const entry of selectedWorkEntries) {
      const month = entry.workDate.slice(0, 7);
      const row = map.get(month) ?? { worked: 0, received: 0, open: 0 };
      row.worked += getWorkAmount(entry);
      map.set(month, row);
    }

    for (const item of selectedReceivables) {
      const month = (item.dueDate ?? item.createdAt.slice(0, 10)).slice(0, 7);
      if (detailMonth && month !== detailMonth) continue;
      const row = map.get(month) ?? { worked: 0, received: 0, open: 0 };
      row.open += item.status === "open" ? getReceivableBalance(item) : 0;
      map.set(month, row);
    }

    for (const payment of selectedPayments) {
      const month = payment.date.slice(0, 7) || "Sem data";
      const row = map.get(month) ?? { worked: 0, received: 0, open: 0 };
      row.received += payment.amount;
      map.set(month, row);
    }

    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [selectedPayments, selectedReceivables, selectedWorkEntries, detailMonth]);

  async function loadWorkEntries() {
    if (!useSupabase) {
      return loadOwnLocalWorkEntries(profile);
    }

    const client = getSupabaseBrowserClient();

    if (!client) {
      return [];
    }

    const { data: userData, error: userError } = await client.auth.getUser();

    if (userError || !userData.user) {
      throw new Error("Sessao Supabase nao encontrada.");
    }

    const { data, error } = await client.from("time_entries").select("*").eq("auth_user_id", userData.user.id).order("work_date", { ascending: false });

    if (error) {
      throw new Error(error.message);
    }

    return ((data ?? []) as WorkEntryRow[]).map(toWorkEntry);
  }

  async function loadAll() {
    const [loadedEmployers, loadedReceivables, loadedWorkEntries, paymentData] = await Promise.all([
      loadEmployers(profile, useSupabase),
      loadReceivables(profile, useSupabase, "user"),
      loadWorkEntries(),
      loadPayments(profile, useSupabase, "group")
    ]);
    const migration = await migrateLegacyReceivables(profile, useSupabase, loadedEmployers, loadedReceivables);

    setEmployers(migration.employers);
    setReceivables(migration.receivables);
    setWorkEntries(loadedWorkEntries);
    const ownPayments=paymentsForReceivables(paymentData,migration.receivables);
    setPayments(ownPayments.payments);
    setPaymentItems(ownPayments.paymentItems);
  }

  useEffect(() => {
    let mounted = true;

    async function run() {
      try {
        await loadAll();
      } catch (error) {
        if (mounted) {
          setMessage({ tone: "error", text: error instanceof Error ? error.message : "Não foi possível carregar patrões." });
        }
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    }

    void run();

    return () => {
      mounted = false;
    };
  }, [profile.appUserId, profile.groupId]);

  function startEdit(employer: Employer) {
    setFormOpen(true);
    setEditing(employer);
    setForm(createForm(employer));
    setMessage(null);
  }

  function resetForm() {
    setFormOpen(false);
    setEditing(null);
    setForm(createForm());
  }

  function updateField<Key extends keyof EmployerForm>(key: Key, value: EmployerForm[Key]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);

    const normalizedName = normalizeEmployerName(form.name);
    const duplicated = employers.some((employer) => employer.id !== editing?.id && employer.normalizedName === normalizedName);
    const defaultDailyRate = parseAmount(form.defaultDailyRate || "0");
    const defaultHourlyRate = form.defaultHourlyRate ? parseAmount(form.defaultHourlyRate) : undefined;
    const expectedPaymentDay = form.expectedPaymentDay ? Number(form.expectedPaymentDay) : undefined;

    if (!normalizedName) {
      setMessage({ tone: "error", text: "Informe o nome do patrão." });
      return;
    }

    if (duplicated) {
      setMessage({ tone: "error", text: "Já existe um patrão com esse nome." });
      return;
    }

    if (!Number.isFinite(defaultDailyRate) || defaultDailyRate < 0) {
      setMessage({ tone: "error", text: "Informe uma diária padrão válida." });
      return;
    }

    if (defaultHourlyRate !== undefined && (!Number.isFinite(defaultHourlyRate) || defaultHourlyRate < 0)) {
      setMessage({ tone: "error", text: "Informe um valor por hora válido." });
      return;
    }

    if (expectedPaymentDay !== undefined && (!Number.isInteger(expectedPaymentDay) || expectedPaymentDay < 1 || expectedPaymentDay > 31)) {
      setMessage({ tone: "error", text: "O dia previsto deve ficar entre 1 e 31." });
      return;
    }

    setSubmitting(true);

    try {
      const now = new Date().toISOString();
      const saved: Employer = {
        ...(editing ?? createBlankEmployer(profile)),
        name: form.name.trim().replace(/\s+/g, " "),
        normalizedName,
        companyName: form.companyName.trim() || undefined,
        phone: form.phone.trim() || undefined,
        email: form.email.trim() || undefined,
        defaultDailyRate,
        defaultHourlyRate,
        paymentType: form.paymentType,
        expectedPaymentDay,
        notes: form.notes.trim() || undefined,
        active: form.active,
        updatedAt: now
      };
      const next = editing ? employers.map((employer) => (employer.id === editing.id ? saved : employer)) : [saved, ...employers];

      await persistEmployer(profile, useSupabase, saved);
      setEmployers(next);
      setSelected((current) => (current?.id === saved.id ? saved : current));
      resetForm();
      setMessage({ tone: "success", text: editing ? "Patrão atualizado." : "Patrão cadastrado." });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Não foi possível salvar o patrão." });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRemove(employer: Employer) {
    const hasHistory =
      receivables.some((item) => item.employerId === employer.id) ||
      workEntries.some((entry) => entry.employerId === employer.id) ||
      payments.some((payment) => payment.employerId === employer.id);

    setSubmitting(true);
    setMessage(null);

    try {
      if (hasHistory) {
        const inactive = { ...employer, active: false, updatedAt: new Date().toISOString() };
        await persistEmployer(profile, useSupabase, inactive);
        setEmployers((current) => current.map((item) => (item.id === employer.id ? inactive : item)));
        setSelected((current) => (current?.id === employer.id ? inactive : current));
        setMessage({ tone: "success", text: "Patrão desativado para preservar o histórico." });
      } else {
        await deleteEmployer(profile, useSupabase, employer.id);
        setEmployers((current) => current.filter((item) => item.id !== employer.id));
        setSelected((current) => (current?.id === employer.id ? null : current));
        setMessage({ tone: "success", text: "Patrão excluído." });
      }
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Não foi possível alterar o patrão." });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-8">
      <header className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <Badge>Cadastro central</Badge>
          <h1 className="mt-4 text-3xl font-semibold tracking-normal text-foreground">Patrões</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
            Cadastre responsáveis, valores padrão e acompanhe horas, valores em aberto e pagamentos por pessoa.
          </p>
        </div>
        <Button onClick={() => { resetForm(); setMessage(null); setFormOpen(true); }}><Plus className="h-4 w-4" />Novo patrão</Button>
      </header>

      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <FinanceSummary label="Patrões ativos" value={employers.filter((item) => item.active).length} />
        <FinanceSummary label="A receber" value={moneyByCurrency(receivables.filter((item) => item.status === "open"), getReceivableBalance, profile.defaultCurrency)} hint="Saldo restante dos títulos" />
        <FinanceSummary label="Deste total, vencido" value={moneyByCurrency(receivables.filter((item) => isReceivableOverdue(item, today)), getReceivableBalance, profile.defaultCurrency)} danger={receivables.some((item) => isReceivableOverdue(item, today))} hint="Previsões cadastradas; confira os prazos combinados" />
      </div>

      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      <section>


        <div className="space-y-4">
          <div className="grid gap-3 rounded-lg border border-border bg-panel p-4 md:grid-cols-[1fr_auto] md:items-end">
            <Field label="Pesquisar por nome">
              <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar patrão ou empresa" />
            </Field>
            <Badge>{loading ? "Carregando..." : `${filteredEmployers.length} exibido(s)`}</Badge>
          </div>

          <div className="grid gap-3">
            {filteredEmployers.map((employer) => {
              const metrics = metricsByEmployer.get(employer.id) ?? { open: 0, overdue: 0, received: 0, records: 0, worked: 0, days: 0 };

              return (
                <Card key={employer.id}>
                  <CardContent className="p-4">
                    <div className="flex flex-col gap-4 2xl:flex-row 2xl:items-center 2xl:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-semibold text-foreground">{employer.name}</p>
                          <Badge>{employer.active ? "Ativo" : "Inativo"}</Badge>
                          <Badge>{paymentTypeLabels[employer.paymentType]}</Badge>
                        </div>
                        <p className="mt-2 text-xs text-muted">{employer.companyName || "Sem empresa"} - diária {formatMoney(employer.defaultDailyRate, profile.defaultCurrency)}</p>
                        <p className="mt-1 text-xs text-muted">
                          {metrics.records} título(s), {metrics.days} dia(s) trabalhado(s)
                        </p>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-3">
                        <Badge>{moneyByCurrency(receivables.filter((item) => item.employerId === employer.id && item.status === "open"), getReceivableBalance, profile.defaultCurrency)} aberto</Badge>
                        <Badge tone={metrics.overdue > 0 ? "danger" : "neutral"}>{moneyByCurrency(receivables.filter((item) => item.employerId === employer.id && isReceivableOverdue(item, today)), getReceivableBalance, profile.defaultCurrency)} vencido</Badge>
                        <span className="text-xs text-muted">Último recebimento<br /><span className="text-foreground">{receiptEvents.filter((item) => item.employerId === employer.id).map((item) => item.date).sort().reverse()[0] ? formatBelgiumDate(receiptEvents.filter((item) => item.employerId === employer.id).map((item) => item.date).sort().reverse()[0]) : "Sem registro"}</span></span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button variant="ghost" size="sm" onClick={() => { setSelected(employer); setDetailTab("summary"); setDetailMonth(""); setDetailCurrency(profile.defaultCurrency); }}>
                          <Eye className="h-4 w-4" />
                          Detalhes
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => startEdit(employer)}>
                          <Pencil className="h-4 w-4" />
                          Editar
                        </Button>
                        <Button variant={employer.active ? "danger" : "secondary"} size="sm" onClick={() => void handleRemove(employer)} disabled={submitting || (!employer.active && Boolean(metrics.records || metrics.days))}>
                          {employer.active ? <Ban className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
                          {employer.active ? "Desativar" : metrics.records || metrics.days ? "Manter inativo" : "Excluir"}
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
            {!loading && filteredEmployers.length === 0 ? (
              <EmptyState title="Nenhum patrão encontrado." description="Cadastre o primeiro patrão ou ajuste a pesquisa." icon={<BriefcaseBusiness className="h-5 w-5" />} />
            ) : null}
          </div>
        </div>
      </section>

      {formOpen ? <SidePanel title={editing ? "Editar patrão" : "Novo patrão"} onClose={resetForm} busy={submitting}>
        {message?.tone === "error" ? <Notice tone="error">{message.text}</Notice> : null}
            <form className="space-y-4" onSubmit={handleSubmit}>
              <Field label="Nome">
                <Input value={form.name} onChange={(event) => updateField("name", event.target.value)} placeholder="Ex: Ueslei" required />
              </Field>
              <Field label="Empresa opcional">
                <Input value={form.companyName} onChange={(event) => updateField("companyName", event.target.value)} placeholder="Nome da empresa" />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Telefone">
                  <Input value={form.phone} onChange={(event) => updateField("phone", event.target.value)} />
                </Field>
                <Field label="Email">
                  <Input type="email" value={form.email} onChange={(event) => updateField("email", event.target.value)} />
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Diária padrão">
                  <Input inputMode="decimal" value={form.defaultDailyRate} onChange={(event) => updateField("defaultDailyRate", event.target.value)} placeholder="80,00" />
                </Field>
                <Field label="Valor por hora">
                  <Input inputMode="decimal" value={form.defaultHourlyRate} onChange={(event) => updateField("defaultHourlyRate", event.target.value)} />
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Tipo de pagamento">
                  <Select value={form.paymentType} onChange={(event) => updateField("paymentType", event.target.value as EmployerPaymentType)}>
                    {Object.entries(paymentTypeLabels).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Dia do mês (mensal ou personalizado)">
                  <Input type="number" min={1} max={31} value={form.expectedPaymentDay} onChange={(event) => updateField("expectedPaymentDay", event.target.value)} />
                </Field>
              </div>
              <Field label="Status">
                <Select value={form.active ? "active" : "inactive"} onChange={(event) => updateField("active", event.target.value === "active")}>
                  <option value="active">Ativo</option>
                  <option value="inactive">Inativo</option>
                </Select>
              </Field>
              <Field label="Observações">
                <Textarea value={form.notes} onChange={(event) => updateField("notes", event.target.value)} />
              </Field>
              <Button type="submit" className="w-full" disabled={submitting}>
                {editing ? <Save className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                {submitting ? "Salvando..." : editing ? "Salvar patrão" : "Cadastrar patrão"}
              </Button>
            </form>
      </SidePanel> : null}

      {selected ? (
        <SidePanel title={selected.name} onClose={() => setSelected(null)}>
            <div className="space-y-5">

              <div className="flex flex-wrap items-end gap-3">
                <Field label="Período"><Input type="month" value={detailMonth} onChange={(event) => setDetailMonth(event.target.value)} /></Field>
                <Field label="Moeda dos títulos"><Select value={detailCurrency} onChange={(event) => setDetailCurrency(event.target.value as typeof detailCurrency)}>{["EUR", "BRL", "USD"].map((currency) => <option key={currency}>{currency}</option>)}</Select></Field>
                <Button variant="ghost" onClick={() => setDetailMonth("")}>Todo o período</Button>
              </div>
              <div className="flex gap-2 border-b border-border pb-3" role="tablist" aria-label="Detalhes do patrão">
                {([["summary", "Resumo"], ["work", "Trabalhos"], ["payments", "Pagamentos"]] as const).map(([key, label]) => <Button key={key} role="tab" aria-selected={detailTab === key} variant={detailTab === key ? "primary" : "ghost"} onClick={() => setDetailTab(key)}>{label}</Button>)}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-border bg-elevated p-4">
                  <p className="text-xs uppercase text-muted">Trabalhado ({profile.defaultCurrency})</p>
                  <p className="mt-2 text-xl font-semibold text-foreground">{formatMoney(selectedWorkEntries.reduce((sum, entry) => sum + getWorkAmount(entry), 0), profile.defaultCurrency)}</p>
                </div>
                <div className="rounded-lg border border-border bg-elevated p-4">
                  <p className="text-xs uppercase text-muted">Em aberto</p>
                  <p className="mt-2 text-xl font-semibold text-foreground">{formatMoney(selectedReceivables.filter((item) => !detailMonth || (item.dueDate ?? item.createdAt).startsWith(detailMonth)).reduce((sum, item) => sum + getReceivableBalance(item), 0), detailCurrency)}</p>
                </div>
                <div className="rounded-lg border border-border bg-elevated p-4">
                  <p className="text-xs uppercase text-muted">Vencido</p>
                  <p className="mt-2 text-xl font-semibold text-foreground">{formatMoney(selectedReceivables.filter((item) => isReceivableOverdue(item, today) && (!detailMonth || (item.dueDate ?? item.createdAt).startsWith(detailMonth))).reduce((sum, item) => sum + getReceivableBalance(item), 0), detailCurrency)}</p>
                </div>
                <div className="rounded-lg border border-border bg-elevated p-4">
                  <p className="text-xs uppercase text-muted">Dias</p>
                  <p className="mt-2 text-xl font-semibold text-foreground">{new Set(selectedWorkEntries.map((entry) => entry.workDate)).size}</p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button onClick={() => window.location.assign(`/work-hours?employerId=${encodeURIComponent(selected.id)}`)}>
                  <Clock3 className="h-4 w-4" />
                  Adicionar horas
                </Button>
                <Button variant="secondary" onClick={() => window.location.assign(`/receivables?employerId=${encodeURIComponent(selected.id)}`)}>
                  <CheckCircle2 className="h-4 w-4" />
                  Registrar pagamento
                </Button>
              </div>

              <div className={detailTab === "summary" ? "grid gap-5" : "hidden"}>
                <div className="space-y-3">
                  <p className="text-sm font-medium text-foreground">Histórico por mês</p>
                  {selectedMonthlyHistory.map(([month, row]) => (
                    <div key={month} className="rounded-lg border border-border bg-elevated p-3 text-sm">
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-medium text-foreground">{month}</span>
                        <span className="text-muted">{formatMoney(row.worked, profile.defaultCurrency)} trabalhado</span>
                      </div>
                      <p className="mt-1 text-xs text-muted">
                        {formatMoney(row.open, detailCurrency)} aberto - {formatMoney(row.received, detailCurrency)} recebido
                      </p>
                    </div>
                  ))}
                  {selectedMonthlyHistory.length === 0 ? <p className="text-sm text-muted">Sem histórico financeiro.</p> : null}
                </div>

                <div className="space-y-3">
                  <p className="text-sm font-medium text-foreground">Valores a receber</p>
                  {selectedReceivables.filter((item) => item.status === "open" && (!detailMonth || (item.dueDate ?? item.createdAt).startsWith(detailMonth))).slice(0, 5).map((item) => <div key={item.id} className="flex justify-between gap-3 rounded-lg border border-border p-3 text-sm"><span className="text-muted">{item.workOrService}</span><span className="shrink-0 font-medium text-foreground">{formatMoney(getReceivableBalance(item), item.currency)}</span></div>)}
                  <Button variant="secondary" onClick={() => window.location.assign(`/receivables?employerId=${encodeURIComponent(selected.id)}`)}>Ver todos os títulos</Button>
                </div>
              </div>

              <div>
                <div className={detailTab === "work" ? "space-y-3" : "hidden"}>
                  <p className="text-sm font-medium text-foreground">Registros de horas</p>
                  {selectedWorkEntries.map((entry) => (
                    <div key={entry.id} className="rounded-lg border border-border bg-elevated p-3 text-sm">
                      <p className="font-medium text-foreground">{formatBelgiumDate(entry.workDate)}</p>
                      <p className="mt-1 text-xs text-muted">
                        {entry.clockInTime} - {entry.clockOutTime ?? "Aberto"} - {formatMoney(getWorkAmount(entry), profile.defaultCurrency)}
                      </p>
                    </div>
                  ))}
                  {selectedWorkEntries.length === 0 ? <p className="text-sm text-muted">Sem horas vinculadas.</p> : null}
                </div>

                <div className={detailTab === "payments" ? "space-y-3" : "hidden"}>
                  <p className="text-sm font-medium text-foreground">Pagamentos</p>
                  {selectedPayments.map((payment) => (
                    <div key={payment.id} className="rounded-lg border border-border bg-elevated p-3 text-sm">
                      <p className="font-medium text-foreground">{formatMoney(payment.amount, payment.currency)}</p>
                      <p className="mt-1 text-xs text-muted">
                        {payment.date ? formatBelgiumDate(payment.date) : "Data não informada"} {payment.notes ? `- ${payment.notes}` : ""}
                      </p>
                    </div>
                  ))}
                  {selectedPayments.length === 0 ? <p className="text-sm text-muted">Sem pagamentos registrados.</p> : null}
                </div>
              </div>
            </div>
        </SidePanel>
      ) : null}
    </div>
  );
}
