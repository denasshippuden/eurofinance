"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { Banknote, CalendarDays, ChevronLeft, ChevronRight, Clock3, Download, Pencil, Save, TimerReset, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useFinance } from "@/components/providers/finance-provider";
import { useStark } from "@/components/providers/stark-provider";
import { loadEmployers, persistReceivable } from "@/lib/employer-data";
import { createEntityId, getEmployerDisplayName, type Employer, type Receivable } from "@/lib/employers";
import { formatMoney, parseAmount } from "@/lib/format";
import { formatPdfDate, formatPdfDateTime, formatPdfMoney, getPdfHtmlLang, pdfLanguageLabels, type PdfLanguage } from "@/lib/pdf-language";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { loadOwnLocalWorkEntries, saveOwnLocalWorkEntries, loadOwnWorkPayments, type WorkHourPayment } from "@/lib/work-management";
import { loadWorkHoursResources } from "@/lib/work-hours-resources";
import {
  BELGIUM_TIME_ZONE,
  DAILY_CLOSING_TIME,
  buildMonthCalendar,
  closeEntryAtDayEnd,
  closeEntryNow,
  createWorkEntryId,
  formatBelgiumDate,
  formatDuration,
  getBelgiumDateKey,
  getBelgiumTime,
  getBelgiumTimestamp,
  getWorkMinutes,
  shiftMonth,
  shouldAutoCloseEntry,
  type WorkEntry
} from "@/lib/work-hours";
import type { Currency } from "@/lib/types";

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

type PeriodScope = "month" | "all";
type PaymentType = "hourly" | "daily";

const workHoursPdfCopy: Record<
  PdfLanguage,
  {
    title: string;
    generatedAt: string;
    general: string;
    totalHours: string;
    defaultHourlyRate: string;
    finalValue: string;
    date: string;
    clockIn: string;
    clockOut: string;
    hours: string;
    employer: string;
    type: string;
    value: string;
    open: string;
    dailyRate: string;
    hourlyRate: string;
  }
> = {
  "pt-BR": {
    title: "Horas trabalhadas",
    generatedAt: "Gerado em",
    general: "Geral",
    totalHours: "Total de horas",
    defaultHourlyRate: "Valor hora padr\u00e3o",
    finalValue: "Valor estimado",
    date: "Data",
    clockIn: "Entrada",
    clockOut: "Sa\u00edda",
    hours: "Horas",
    employer: "Patr\u00e3o",
    type: "Tipo",
    value: "Valor",
    open: "Aberto",
    dailyRate: "Di\u00e1ria",
    hourlyRate: "Hora"
  },
  "fr-FR": {
    title: "Heures travaill\u00e9es",
    generatedAt: "G\u00e9n\u00e9r\u00e9 le",
    general: "G\u00e9n\u00e9ral",
    totalHours: "Total des heures",
    defaultHourlyRate: "Taux horaire par d\u00e9faut",
    finalValue: "Montant estimé",
    date: "Date",
    clockIn: "Entr\u00e9e",
    clockOut: "Sortie",
    hours: "Heures",
    employer: "Patron",
    type: "Type",
    value: "Montant",
    open: "Ouvert",
    dailyRate: "Forfait journalier",
    hourlyRate: "Heure"
  }
};

const weekDays = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function buildEditedTimestamp(dateKey: string, time: string) {
  return getBelgiumTimestamp(dateKey, time);
}

function getEntryPaymentType(entry?: WorkEntry): PaymentType {
  return entry?.paymentType === "daily" ? "daily" : "hourly";
}

function getEntryAmount(entry: WorkEntry, fallbackHourlyRate: number) {
  if (getEntryPaymentType(entry) === "daily") {
    return entry.dailyRate ?? 0;
  }

  const rate = entry.hourlyRate ?? fallbackHourlyRate;
  return (getWorkMinutes(entry) / 60) * rate;
}

function getEntryPaymentLabel(entry: WorkEntry, fallbackHourlyRate: number, currency: Currency, language: PdfLanguage) {
  const copy = workHoursPdfCopy[language];

  if (getEntryPaymentType(entry) === "daily") {
    return `${copy.dailyRate}: ${formatPdfMoney(entry.dailyRate ?? 0, currency, language)}`;
  }

  return `${copy.hourlyRate}: ${formatPdfMoney(entry.hourlyRate ?? fallbackHourlyRate, currency, language)}`;
}

function getWorkHoursErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);

  if (message.includes("time_entries") || message.includes("schema cache")) {
    return "A tabela de horas ainda não existe no Supabase. Rode o arquivo supabase/time_entries.sql no SQL Editor e recarregue esta página.";
  }

  return error instanceof Error ? error.message : "Não foi possível carregar as horas trabalhadas.";
}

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

function toWorkEntryRow(entry: WorkEntry, authUserId: string) {
  return {
    id: entry.id,
    auth_user_id: authUserId,
    app_user_id: entry.appUserId,
    group_id: entry.groupId,
    user_name: entry.userName,
    employer_id: entry.employerId ?? null,
    work_date: entry.workDate,
    clock_in_at: entry.clockInAt,
    clock_in_time: entry.clockInTime,
    clock_out_at: entry.clockOutAt ?? null,
    clock_out_time: entry.clockOutTime ?? null,
    interval_minutes: entry.intervalMinutes ?? 0,
    payment_type: entry.paymentType ?? "hourly",
    hourly_rate: entry.hourlyRate ?? null,
    daily_rate: entry.dailyRate ?? null,
    notes: entry.notes ?? null,
    entry_source: entry.entrySource ?? "clock",
    closed_automatically: entry.closedAutomatically,
    updated_at: entry.updatedAt
  };
}

function getHourlyRateStorageKey(appUserId: string) {
  return `financeos:work-hours-rate:${appUserId}`;
}

export default function WorkHoursPage() {
  const { profile } = useFinance();
  const { markWorkHoursRecorded } = useStark();
  const [entries, setEntries] = useState<WorkEntry[]>([]);
  const [entriesLoaded,setEntriesLoaded]=useState(false);
  const [resourceWarnings,setResourceWarnings]=useState<Record<string,string>>({});
  const [workPayments, setWorkPayments] = useState<WorkHourPayment[]>([]);
  const [employers, setEmployers] = useState<Employer[]>([]);
  const [selectedEmployerId, setSelectedEmployerId] = useState("");
  const [hourlyRate, setHourlyRate] = useState("0");
  const [selectedMonth, setSelectedMonth] = useState(() => getBelgiumDateKey().slice(0, 7));
  const [selectedDateFilter, setSelectedDateFilter] = useState("");
  const [periodScope, setPeriodScope] = useState<PeriodScope>("month");
  const [currentBelgiumTime, setCurrentBelgiumTime] = useState(() => getBelgiumTime());
  const [editingDate, setEditingDate] = useState<string | null>(null);
  const [editClockIn, setEditClockIn] = useState("");
  const [editClockOut, setEditClockOut] = useState("");
  const [editIntervalMinutes, setEditIntervalMinutes] = useState("0");
  const [editPaymentType, setEditPaymentType] = useState<PaymentType>("hourly");
  const [editEmployerId, setEditEmployerId] = useState("");
  const [editHourlyRate, setEditHourlyRate] = useState("");
  const [editDailyRate, setEditDailyRate] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [pdfLanguage, setPdfLanguage] = useState<PdfLanguage>("pt-BR");

  const useSupabase = process.env.NEXT_PUBLIC_DATA_SOURCE === "supabase";
  const today = getBelgiumDateKey();
  const activeEmployers = useMemo(() => employers.filter((employer) => employer.active), [employers]);
  const calendarDays = useMemo(() => buildMonthCalendar(selectedMonth), [selectedMonth]);
  const visibleCalendarDays = useMemo(
    () => (selectedDateFilter ? calendarDays.filter((day) => day.date === selectedDateFilter) : calendarDays),
    [calendarDays, selectedDateFilter]
  );
  const entriesByDate = useMemo(() => new Map(entries.map((entry) => [entry.workDate, entry])), [entries]);
  const selectedMonthEntries = useMemo(
    () => entries.filter((entry) => entry.workDate.startsWith(selectedMonth)).sort((a, b) => a.workDate.localeCompare(b.workDate)),
    [entries, selectedMonth]
  );
  const allEntries = useMemo(() => [...entries].sort((a, b) => a.workDate.localeCompare(b.workDate)), [entries]);
  const selectedPeriodEntries = useMemo(
    () => {
      if (selectedDateFilter) {
        return allEntries.filter((entry) => entry.workDate === selectedDateFilter);
      }

      return periodScope === "all" ? allEntries : selectedMonthEntries;
    },
    [allEntries, periodScope, selectedDateFilter, selectedMonthEntries]
  );
  const todayEntry = entriesByDate.get(today);
  const activeEntry = entries.find((entry) => !entry.clockOutTime);
  const periodMinutes = selectedPeriodEntries.reduce((total, entry) => total + getWorkMinutes(entry), 0);
  const parsedHourlyRate = parseAmount(hourlyRate);
  const hasValidHourlyRate = Number.isFinite(parsedHourlyRate) && parsedHourlyRate > 0;
  const fallbackHourlyRate = hasValidHourlyRate ? parsedHourlyRate : 0;
  const periodValue = selectedPeriodEntries.reduce((total, entry) => total + getEntryAmount(entry, fallbackHourlyRate), 0);
  const selectedPeriodLabel = selectedDateFilter ? formatBelgiumDate(selectedDateFilter) : periodScope === "all" ? "Geral" : formatBelgiumDate(`${selectedMonth}-01`);
  const isAfterClosing = currentBelgiumTime >= DAILY_CLOSING_TIME;
  const canStartToday = entriesLoaded && !todayEntry && !isAfterClosing;

  useEffect(() => {
    if (selectedMonthEntries.length > 0) {
      markWorkHoursRecorded(selectedMonth);
    }
  }, [markWorkHoursRecorded, selectedMonth, selectedMonthEntries.length]);

  async function getAuthUserId() {
    const client = getSupabaseBrowserClient();

    if (!client) {
      throw new Error("Supabase não está configurado.");
    }

    const { data, error } = await client.auth.getUser();

    if (error || !data.user) {
      throw new Error("Sessão Supabase não encontrada.");
    }

    return data.user.id;
  }

  async function loadEntries() {
    if (!useSupabase) {
      return loadOwnLocalWorkEntries(profile);
    }

    const client = getSupabaseBrowserClient();

    if (!client) {
      throw new Error("Conexão com o servidor indisponível.");
    }

    const authUserId = await getAuthUserId();
    const rows:WorkEntry[]=[];
    for(let offset=0;;offset+=500) {
      const {data,error}=await client.from("time_entries").select("*").eq("auth_user_id",authUserId).order("work_date",{ascending:false}).order("id").range(offset,offset+499);
      if(error)throw new Error(error.message);
      rows.push(...((data??[]) as WorkEntryRow[]).map(toWorkEntry));
      if((data?.length??0)<500)break;
    }
    return rows;
  }

  async function persistEntry(entry: WorkEntry, expectedEntry = entries.find((item) => item.id === entry.id)) {
    if (!useSupabase) {
      return;
    }

    const client = getSupabaseBrowserClient();

    if (!client) {
      throw new Error("Conexão com o servidor indisponível.");
    }

    const authUserId = await getAuthUserId();
    const row = toWorkEntryRow(entry, authUserId);
    const result = expectedEntry
      ? await client.from("time_entries").update(row).eq("id",entry.id).eq("auth_user_id",authUserId).eq("updated_at",expectedEntry.updatedAt).select("id,updated_at").maybeSingle()
      : await client.from("time_entries").insert(row).select("id,updated_at").single();

    if (result.error) throw new Error(result.error.message);
    if (!result.data) throw new Error("As horas foram alteradas. Atualize a página antes de salvar.");
    entry.updatedAt = result.data.updated_at;
  }

  async function deletePersistedEntry(entry: WorkEntry) {
    if (!useSupabase) {
      return;
    }

    const client = getSupabaseBrowserClient();

    if (!client) {
      throw new Error("Conexão com o servidor indisponível.");
    }

    const authUserId = await getAuthUserId();
    const { data, error } = await client.from("time_entries").delete().eq("id", entry.id).eq("auth_user_id", authUserId).eq("updated_at",entry.updatedAt).select("id").maybeSingle();

    if (error) {
      throw new Error(error.message);
    }
    if (!data) throw new Error("As horas foram alteradas. Atualize a página antes de excluir.");
  }

  function persistLocal(nextEntries: WorkEntry[], expected = entries) {
    if (!useSupabase) {
      saveOwnLocalWorkEntries(profile, nextEntries, expected);
    }
  }

  function handleHourlyRateChange(value: string) {
    setHourlyRate(value);
    window.localStorage.setItem(getHourlyRateStorageKey(profile.appUserId), value);
  }

  function applyEmployerDefaults(employerId: string) {
    const employer = employers.find((item) => item.id === employerId);
    setEditEmployerId(employerId);

    if (!employer) {
      return;
    }

    if (employer.defaultHourlyRate !== undefined) {
      setEditPaymentType("hourly");
      setEditHourlyRate(String(employer.defaultHourlyRate));
    } else if (employer.defaultDailyRate > 0) {
      setEditPaymentType("daily");
      setEditDailyRate(String(employer.defaultDailyRate));
    }
  }

  function getExpectedPaymentDate(employer?: Employer, dateKey = today) {
    if (!employer) return undefined;
    if (employer.paymentType === "daily") return dateKey;
    if (employer.paymentType !== "monthly" && employer.paymentType !== "custom") return undefined;
    if (!employer.expectedPaymentDay) return undefined;
    const [year, month, day] = dateKey.split("-").map(Number);
    const offset = employer.expectedPaymentDay < day ? 1 : 0;
    const date = new Date(Date.UTC(year, month - 1 + offset, 1));
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(employer.expectedPaymentDay, lastDay));
    return date.toISOString().slice(0, 10);
  }

  function handleDateFilterChange(value: string) {
    setSelectedDateFilter(value);

    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      setSelectedMonth(value.slice(0, 7));
    }
  }

  function showAllEntries() {
    setSelectedDateFilter("");
    setPeriodScope("all");
  }

  function showMonthEntries() {
    setSelectedDateFilter("");
    setPeriodScope("month");
  }

  function shiftVisibleMonth(offset: number) {
    setSelectedDateFilter("");
    setPeriodScope("month");
    setSelectedMonth((current) => shiftMonth(current, offset));
  }

  async function normalizeEntries(nextEntries: WorkEntry[]) {
    const normalized = nextEntries.map((entry) => (shouldAutoCloseEntry(entry) ? closeEntryAtDayEnd(entry) : entry));
    const changed = normalized.filter((entry, index) => entry !== nextEntries[index]);

    if (changed.length > 0) {
      persistLocal(normalized, nextEntries);
      await Promise.all(changed.map((entry) => persistEntry(entry, nextEntries.find((item) => item.id === entry.id))));
    }

    return normalized;
  }

  useEffect(() => {
    let mounted = true;
    setLoading(true);setEntriesLoaded(false);setEntries([]);setEmployers([]);setWorkPayments([]);setResourceWarnings({});
    void loadWorkHoursResources({entries:loadEntries,employers:()=>loadEmployers(profile,useSupabase,"group"),payments:()=>loadOwnWorkPayments(profile)},{
      entries(loadedEntries) {
        if(!mounted)return;
        setEntries(loadedEntries);setEntriesLoaded(true);setLoading(false);
        void normalizeEntries(loadedEntries).then(normalized=>{if(mounted)setEntries(current=>current===loadedEntries?normalized:current);}).catch(()=>{if(mounted)setResourceWarnings(current=>({...current,closing:"Alguns pontos não puderam ser encerrados automaticamente. As jornadas carregadas continuam visíveis e foram preservadas."}));});
      },
      employers(loadedEmployers) {
        if(!mounted)return;
        setEmployers(loadedEmployers);
        const queryEmployerId=new URLSearchParams(window.location.search).get("employerId");
        setSelectedEmployerId(queryEmployerId??loadedEmployers.find(employer=>employer.active)?.id??"");
      },
      payments(payments) {if(mounted)setWorkPayments(payments);},
      error(resource,error) {
        if(!mounted)return;
        if(resource==="entries") {setLoading(false);setMessage({tone:"error",text:"Não foi possível carregar suas horas. Os registros não foram apagados. Use Atualizar jornadas para tentar novamente."});}
        else setResourceWarnings(current=>({...current,[resource]:resource==="employers"?"Não foi possível carregar os patrões. As horas são carregadas separadamente; novos pontos dependem da escolha de um patrão.":"Não foi possível consultar os pagamentos de horas. A exibição das jornadas foi mantida."}));
      }
    });

    return () => {
      mounted = false;
    };
  }, [profile.appUserId, profile.groupId, useSupabase]);

  useEffect(() => {
    const storedRate = window.localStorage.getItem(getHourlyRateStorageKey(profile.appUserId));
    setHourlyRate(storedRate ?? "0");
  }, [profile.appUserId]);

  useEffect(() => {
    if(!entriesLoaded)return;
    const timer = window.setInterval(() => {
      setCurrentBelgiumTime(getBelgiumTime());
      setEntries((current) => {
        const normalized = current.map((entry) => (shouldAutoCloseEntry(entry) ? closeEntryAtDayEnd(entry) : entry));
        const changed = normalized.filter((entry, index) => entry !== current[index]);

        if (changed.length > 0) {
          try { persistLocal(normalized, current); }
          catch (error) { setMessage({tone:"error",text:getWorkHoursErrorMessage(error)}); return current; }
          void Promise.all(changed.map((entry) => persistEntry(entry, current.find((item) => item.id === entry.id)))).catch((error) => {
            setMessage({
              tone: "error",
              text: getWorkHoursErrorMessage(error)
            });
          });
        }

        return normalized;
      });
    }, 60000);

    return () => window.clearInterval(timer);
  }, [profile.appUserId, useSupabase,entriesLoaded]);

  async function handlePunch() {
    setSubmitting(true);
    setMessage(null);

    try {
      const now = new Date();
      const openEntry = entries.find((entry) => !entry.clockOutTime);
      let nextEntry: WorkEntry;
      let nextEntries: WorkEntry[];

      if (openEntry) {
        nextEntry = closeEntryNow(openEntry, now);
        nextEntries = entries.map((entry) => (entry.id === openEntry.id ? nextEntry : entry));
        setMessage({ tone: "success", text: "Ponto encerrado." });
      } else {
        if (!canStartToday) {
          setMessage({ tone: "error", text: "O ponto de hoje já foi encerrado às 20:00 na Bélgica." });
          return;
        }

        const employer = employers.find((item) => item.id === selectedEmployerId);

        if (!employer) {
          setMessage({ tone: "error", text: "Selecione um patrao para bater ponto." });
          return;
        }

        nextEntry = {
          id: createWorkEntryId(),
          appUserId: profile.appUserId,
          groupId: profile.groupId,
          userName: profile.name,
          employerId: employer.id,
          workDate: today,
          clockInAt: now.toISOString(),
          clockInTime: getBelgiumTime(now),
          intervalMinutes: 0,
          paymentType: employer.defaultHourlyRate !== undefined ? "hourly" : employer.defaultDailyRate > 0 ? "daily" : "hourly",
          hourlyRate: employer.defaultHourlyRate,
          dailyRate: employer.defaultHourlyRate === undefined && employer.defaultDailyRate > 0 ? employer.defaultDailyRate : undefined,
          entrySource: "clock",
          closedAutomatically: false,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString()
        };
        nextEntries = [nextEntry, ...entries];
        setMessage({ tone: "success", text: "Ponto iniciado." });
      }

      persistLocal(nextEntries);
      await persistEntry(nextEntry);
      setEntries(nextEntries);
    } catch (error) {
      setMessage({
        tone: "error",
        text: getWorkHoursErrorMessage(error)
      });
    } finally {
      setSubmitting(false);
    }
  }

  function startEdit(date: string) {
    if(!entriesLoaded){setMessage({tone:"error",text:"Aguarde o carregamento das horas ou atualize a página antes de editar."});return;}
    const entry = entriesByDate.get(date);
    if (entry && workPayments.some((payment) => payment.workEntryId === entry.id)) {
      setMessage({tone:"success",text:"Esta jornada tem pagamento registrado e está disponível somente para consulta."});
      return;
    }

    setEditingDate(date);
    setEditClockIn(entry?.clockInTime ?? "09:00");
    setEditClockOut(entry?.clockOutTime ?? "18:00");
    setEditIntervalMinutes(String(entry?.intervalMinutes ?? 0));
    setEditPaymentType(getEntryPaymentType(entry));
    setEditEmployerId(entry?.employerId ?? selectedEmployerId);
    setEditHourlyRate(String(entry?.hourlyRate ?? (hasValidHourlyRate ? parsedHourlyRate : "")));
    setEditDailyRate(String(entry?.dailyRate ?? ""));
    setEditNotes(entry?.notes ?? "");
    setEditError(null);
    setMessage(null);
  }

  function closeEdit() {
    setEditingDate(null);
    setEditClockIn("");
    setEditClockOut("");
    setEditIntervalMinutes("0");
    setEditPaymentType("hourly");
    setEditEmployerId("");
    setEditHourlyRate("");
    setEditDailyRate("");
    setEditNotes("");
    setEditError(null);
  }

  async function handleSaveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!editingDate) {
      return;
    }

    if (!editEmployerId) {
      setEditError("Selecione um patrao.");
      return;
    }

    if (!editClockIn || !editClockOut) {
      setEditError("Informe entrada e saída.");
      return;
    }

    if (editClockOut <= editClockIn) {
      setEditError("A saída precisa ser depois da entrada.");
      return;
    }

    const intervalMinutes = Number(editIntervalMinutes || 0);
    const entryHourlyRate = parseAmount(editHourlyRate || "0");
    const entryDailyRate = parseAmount(editDailyRate || "0");

    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 0) {
      setEditError("O intervalo precisa ser um numero de minutos valido.");
      return;
    }

    if (editPaymentType === "hourly" && editHourlyRate && (!Number.isFinite(entryHourlyRate) || entryHourlyRate < 0)) {
      setEditError("Informe um valor de hora valido.");
      return;
    }

    if (editPaymentType === "daily" && (!Number.isFinite(entryDailyRate) || entryDailyRate <= 0)) {
      setEditError("Informe um valor de diária maior que zero.");
      return;
    }

    setSubmitting(true);
    setEditError(null);
    setMessage(null);

    try {
      const now = new Date();
      const currentEntry = entriesByDate.get(editingDate);
      const editedEntry: WorkEntry = {
        id: currentEntry?.id ?? createWorkEntryId(),
        appUserId: profile.appUserId,
        groupId: profile.groupId,
        userName: profile.name,
        employerId: editEmployerId,
        workDate: editingDate,
        clockInAt: buildEditedTimestamp(editingDate, editClockIn),
        clockInTime: editClockIn,
        clockOutAt: buildEditedTimestamp(editingDate, editClockOut),
        clockOutTime: editClockOut,
        intervalMinutes,
        paymentType: editPaymentType,
        hourlyRate: editPaymentType === "hourly" && editHourlyRate ? entryHourlyRate : undefined,
        dailyRate: editPaymentType === "daily" ? entryDailyRate : undefined,
        notes: editNotes.trim() || undefined,
        entrySource: "manual",
        closedAutomatically: false,
        createdAt: currentEntry?.createdAt ?? now.toISOString(),
        updatedAt: now.toISOString()
      };
      const nextEntries = currentEntry
        ? entries.map((entry) => (entry.id === currentEntry.id ? editedEntry : entry))
        : [editedEntry, ...entries];

      persistLocal(nextEntries);
      await persistEntry(editedEntry);
      setEntries(nextEntries);
      closeEdit();
      setMessage({ tone: "success", text: "Horas atualizadas." });
    } catch (error) {
      setEditError(getWorkHoursErrorMessage(error));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteEdit() {
    if (!editingDate) {
      return;
    }

    const currentEntry = entriesByDate.get(editingDate);

    if (!currentEntry) {
      return;
    }

    if (!window.confirm(`Excluir o registro de ${formatBelgiumDate(editingDate)}?`)) {
      return;
    }

    setSubmitting(true);
    setEditError(null);
    setMessage(null);

    try {
      const nextEntries = entries.filter((entry) => entry.id !== currentEntry.id);
      persistLocal(nextEntries);
      await deletePersistedEntry(currentEntry);
      setEntries(nextEntries);
      closeEdit();
      setMessage({ tone: "success", text: "Registro excluido." });
    } catch (error) {
      setEditError(getWorkHoursErrorMessage(error));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateReceivableFromEdit() {
    if (!editingDate) {
      return;
    }

    const entry = entriesByDate.get(editingDate);
    const employer = employers.find((item) => item.id === (entry?.employerId ?? editEmployerId));

    if (!entry || !employer) {
      setEditError("Salve a jornada com um patrao antes de criar o valor a receber.");
      return;
    }

    const amount = getEntryAmount(entry, fallbackHourlyRate);

    if (!Number.isFinite(amount) || amount <= 0) {
      setEditError("Informe um valor valido na jornada antes de criar o valor a receber.");
      return;
    }

    setSubmitting(true);
    setEditError(null);
    setMessage(null);

    try {
      const now = new Date().toISOString();
      const receivable: Receivable = {
        id: createEntityId("receivable"),
        appUserId: profile.appUserId,
        groupId: profile.groupId,
        employerId: employer.id,
        payerName: employer.name,
        workOrService: entry.notes?.trim() || `Horas de ${formatBelgiumDate(entry.workDate)}`,
        amount,
        receivedAmount: 0,
        currency: profile.defaultCurrency,
        dueDate: getExpectedPaymentDate(employer, entry.workDate),
        status: "open",
        notes: `Criado a partir das horas de ${formatBelgiumDate(entry.workDate)}.`,
        createdAt: now,
        updatedAt: now
      };

      await persistReceivable(profile, useSupabase, receivable);
      setMessage({ tone: "success", text: "Valor a receber criado com vinculo ao patrao." });
    } catch (error) {
      setEditError(getWorkHoursErrorMessage(error));
    } finally {
      setSubmitting(false);
    }
  }

  function handleExportPdf() {
    if (selectedPeriodEntries.length === 0) {
      setMessage({ tone: "error", text: selectedDateFilter ? "Não há horas registradas nesta data para exportar." : "Não há horas registradas neste mês para exportar." });
      return;
    }

    const reportWindow = window.open("", "_blank", "width=900,height=700");

    if (!reportWindow) {
      setMessage({ tone: "error", text: "O navegador bloqueou a janela do PDF. Permita pop-ups e tente novamente." });
      return;
    }

    const copy = workHoursPdfCopy[pdfLanguage];
    const pdfPeriodLabel = selectedDateFilter
      ? formatPdfDate(selectedDateFilter, pdfLanguage)
      : periodScope === "all"
        ? copy.general
        : formatPdfDate(`${selectedMonth}-01`, pdfLanguage);
    const rows = selectedPeriodEntries
      .map((entry) => {
        const minutes = getWorkMinutes(entry);
        const value = getEntryAmount(entry, fallbackHourlyRate);

        return `
          <tr>
            <td>${escapeHtml(formatPdfDate(entry.workDate, pdfLanguage))}</td>
            <td>${escapeHtml(entry.clockInTime)}</td>
            <td>${escapeHtml(entry.clockOutTime ?? copy.open)}</td>
            <td>${escapeHtml(formatDuration(minutes))}</td>
            <td>${escapeHtml(getEmployerDisplayName(employers, entry.employerId))}</td>
            <td>${escapeHtml(getEntryPaymentLabel(entry, fallbackHourlyRate, profile.defaultCurrency, pdfLanguage))}</td>
            <td>${escapeHtml(formatPdfMoney(value, profile.defaultCurrency, pdfLanguage))}</td>
          </tr>
        `;
      })
      .join("");

    reportWindow.document.write(`
      <!doctype html>
      <html lang="${escapeHtml(getPdfHtmlLang(pdfLanguage))}">
        <head>
          <meta charset="utf-8" />
          <title>${escapeHtml(copy.title)} - ${escapeHtml(pdfPeriodLabel)}</title>
          <style>
            * { box-sizing: border-box; }
            body { margin: 32px; color: #111; font-family: Arial, sans-serif; }
            header { display: flex; justify-content: space-between; gap: 24px; border-bottom: 1px solid #d6d6d6; padding-bottom: 18px; }
            h1 { margin: 0 0 8px; font-size: 24px; }
            p { margin: 0; color: #555; font-size: 13px; }
            .summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 24px 0; }
            .box { border: 1px solid #d6d6d6; border-radius: 8px; padding: 12px; }
            .label { color: #666; font-size: 11px; text-transform: uppercase; }
            .value { margin-top: 6px; color: #111; font-size: 18px; font-weight: 700; }
            table { width: 100%; border-collapse: collapse; font-size: 12px; }
            th { background: #f1f1f1; color: #444; font-size: 11px; text-transform: uppercase; }
            th, td { border: 1px solid #d6d6d6; padding: 9px; text-align: left; }
            @media print {
              body { margin: 18mm; }
            }
          </style>
        </head>
        <body>
          <header>
            <div>
              <h1>${escapeHtml(copy.title)}</h1>
              <p>${escapeHtml(profile.name)} - ${escapeHtml(pdfPeriodLabel)}</p>
            </div>
            <p>${escapeHtml(copy.generatedAt)} ${escapeHtml(formatPdfDateTime(new Date(), pdfLanguage))}</p>
          </header>
          <section class="summary">
            <div class="box">
              <div class="label">${escapeHtml(copy.totalHours)}</div>
              <div class="value">${escapeHtml(formatDuration(periodMinutes))}</div>
            </div>
            <div class="box">
              <div class="label">${escapeHtml(copy.defaultHourlyRate)}</div>
              <div class="value">${escapeHtml(formatPdfMoney(hasValidHourlyRate ? parsedHourlyRate : 0, profile.defaultCurrency, pdfLanguage))}</div>
            </div>
            <div class="box">
              <div class="label">${escapeHtml(copy.finalValue)}</div>
              <div class="value">${escapeHtml(formatPdfMoney(periodValue, profile.defaultCurrency, pdfLanguage))}</div>
            </div>
          </section>
          <table>
            <thead>
              <tr>
                <th>${escapeHtml(copy.date)}</th>
                <th>${escapeHtml(copy.clockIn)}</th>
                <th>${escapeHtml(copy.clockOut)}</th>
                <th>${escapeHtml(copy.hours)}</th>
                <th>${escapeHtml(copy.employer)}</th>
                <th>${escapeHtml(copy.type)}</th>
                <th>${escapeHtml(copy.value)}</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
          <script>
            window.addEventListener("load", () => {
              window.print();
            });
          </script>
        </body>
      </html>
    `);
    reportWindow.document.close();
  }

  return (
    <div className="mx-auto w-full max-w-7xl space-y-8">
      <header className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <div className="inline-flex items-center gap-2 rounded-md border border-border bg-panel px-3 py-2 text-xs text-subtle">
            <Clock3 className="h-4 w-4" />
            Horário oficial: Bélgica
          </div>
          <h1 className="mt-4 text-3xl font-semibold tracking-normal text-foreground">Horas trabalhadas</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
            Calendário de ponto baseado em {BELGIUM_TIME_ZONE}, com encerramento automático diário às 20:00.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={submitting} onClick={() => window.location.reload()}>Atualizar jornadas</Button>
          <Badge>Hoje: {formatBelgiumDate(today)}</Badge>
          <Badge>Agora: {currentBelgiumTime}</Badge>
          <Select className="w-36" aria-label="Idioma do PDF" value={pdfLanguage} onChange={(event) => setPdfLanguage(event.target.value as PdfLanguage)}>
            <option value="pt-BR">{pdfLanguageLabels["pt-BR"]}</option>
            <option value="fr-FR">{pdfLanguageLabels["fr-FR"]}</option>
          </Select>
          <Button variant="secondary" onClick={handleExportPdf} disabled={loading || selectedPeriodEntries.length === 0}>
            <Download className="h-4 w-4" />
            Exportar PDF
          </Button>
        </div>
      </header>

      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {Object.entries(resourceWarnings).map(([key,text])=><Notice key={key} tone="warning">{text}</Notice>)}
      {entriesLoaded&&<p className="text-sm text-muted">{entries.length} {entries.length===1?"jornada carregada":"jornadas carregadas"} · {selectedMonthEntries.length} neste mês. {selectedMonthEntries.length===0&&entries.length>0?<button type="button" className="font-medium underline" onClick={showAllEntries}>Ver resumo geral das horas existentes</button>:null}</p>}
      {workPayments.length > 0 && <Card><CardHeader><CardTitle>Pagamentos das suas jornadas</CardTitle></CardHeader><CardContent className="space-y-3"><p className="text-sm text-muted">Pagamentos feitos por fora e registrados pela gerência. As jornadas pagas ficam disponíveis somente para consulta.</p>{workPayments.filter((payment) => selectedPeriodEntries.some((entry) => entry.id === payment.workEntryId)).map((payment) => <p key={payment.id} className="text-sm">{formatMoney(payment.amount,payment.currency)} · {formatBelgiumDate(payment.paidOn)} · {payment.method} · ref. {payment.reference}</p>)}</CardContent></Card>}
      {editingDate ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-background/80 p-4 backdrop-blur-sm">
          <Card className="max-h-[92vh] w-full max-w-md overflow-y-auto">
            <CardHeader>
              <div className="flex items-center justify-between gap-3">
                <CardTitle>Editar jornada</CardTitle>
                <Button variant="ghost" size="icon" onClick={closeEdit} aria-label="Fechar edição">
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              <form className="space-y-4" onSubmit={handleSaveEdit}>
                <div className="rounded-lg border border-border bg-elevated p-4">
                  <p className="text-xs uppercase text-muted">Data</p>
                  <p className="mt-2 text-sm font-medium text-foreground">{formatBelgiumDate(editingDate)}</p>
                </div>
                <Field label="Patrao">
                  <Select value={editEmployerId} onChange={(event) => applyEmployerDefaults(event.target.value)} required>
                    <option value="">Selecione um patrao</option>
                    {employers.map((employer) => (
                      <option key={employer.id} value={employer.id}>
                        {employer.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Entrada">
                    <Input type="time" value={editClockIn} onChange={(event) => setEditClockIn(event.target.value)} />
                  </Field>
                  <Field label="Saída">
                    <Input type="time" value={editClockOut} onChange={(event) => setEditClockOut(event.target.value)} />
                  </Field>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Intervalo em minutos">
                    <Input
                      type="number"
                      min={0}
                      value={editIntervalMinutes}
                      onChange={(event) => setEditIntervalMinutes(event.target.value)}
                    />
                  </Field>
                  <Field label="Tipo de valor">
                    <Select value={editPaymentType} onChange={(event) => setEditPaymentType(event.target.value as PaymentType)}>
                      <option value="hourly">Por hora</option>
                      <option value="daily">Diária</option>
                    </Select>
                  </Field>
                </div>
                {editPaymentType === "hourly" ? (
                  <Field label="Valor da hora">
                    <Input inputMode="decimal" value={editHourlyRate} onChange={(event) => setEditHourlyRate(event.target.value)} />
                  </Field>
                ) : (
                  <Field label="Valor da diária">
                    <Input inputMode="decimal" value={editDailyRate} onChange={(event) => setEditDailyRate(event.target.value)} placeholder="80,00" />
                  </Field>
                )}
                <Field label="Observação opcional">
                  <Textarea value={editNotes} onChange={(event) => setEditNotes(event.target.value)} placeholder="Ajuste manual, contexto ou observação." />
                </Field>
                {editError ? <Notice tone="error">{editError}</Notice> : null}
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
                  {entriesByDate.has(editingDate) ? (
                    <Button variant="danger" onClick={handleDeleteEdit} disabled={submitting}>
                      <Trash2 className="h-4 w-4" />
                      Excluir registro
                    </Button>
                  ) : (
                    <span />
                  )}
                  <div className="flex flex-wrap justify-end gap-2">
                  <Button variant="ghost" onClick={closeEdit} disabled={submitting}>
                    Cancelar
                  </Button>
                  {entriesByDate.has(editingDate) ? (
                    <Button variant="secondary" onClick={() => void handleCreateReceivableFromEdit()} disabled={submitting}>
                      <Banknote className="h-4 w-4" />
                      Criar falta receber
                    </Button>
                  ) : null}
                  <Button type="submit" disabled={submitting}>
                    <Save className="h-4 w-4" />
                    {submitting ? "Salvando..." : "Salvar jornada"}
                  </Button>
                  </div>
                </div>
              </form>
            </CardContent>
          </Card>
        </div>
      ) : null}

      <section className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,380px)_minmax(0,1fr)] xl:items-start">
        <div className="min-w-0 space-y-5">
          <Card className="overflow-hidden shadow-line">
            <CardHeader>
              <CardTitle>Ponto do dia</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Field label="Patrao">
                <Select value={selectedEmployerId} onChange={(event) => setSelectedEmployerId(event.target.value)} disabled={Boolean(activeEntry)}>
                  <option value="">Selecione um patrao</option>
                  {activeEmployers.map((employer) => (
                    <option key={employer.id} value={employer.id}>
                      {employer.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
                <div className="rounded-lg border border-border bg-elevated p-4">
                  <p className="text-xs uppercase text-muted">Entrada</p>
                  <p className="mt-2 text-2xl font-semibold text-foreground">{todayEntry?.clockInTime ?? "--:--"}</p>
                </div>
                <div className="rounded-lg border border-border bg-elevated p-4">
                  <p className="text-xs uppercase text-muted">Saída</p>
                  <p className="mt-2 text-2xl font-semibold text-foreground">{todayEntry?.clockOutTime ?? "--:--"}</p>
                </div>
              </div>
              <Button className="h-12 w-full text-base" onClick={handlePunch} disabled={loading || submitting || (!activeEntry && (!canStartToday || !selectedEmployerId))}>
                <TimerReset className="h-5 w-5" />
                {submitting ? "Registrando..." : activeEntry ? "Encerrar ponto" : "Bater ponto"}
              </Button>
              <p className="text-xs leading-5 text-muted">
                Se houver ponto aberto, o sistema encerra automaticamente às {DAILY_CLOSING_TIME} no horário da Bélgica.
              </p>
            </CardContent>
          </Card>

          <Card className="overflow-hidden shadow-line">
            <CardHeader>
              <CardTitle>{selectedDateFilter ? "Resumo do dia" : periodScope === "all" ? "Resumo geral" : "Resumo do mês"}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Field label="Valor da hora">
                <Input
                  inputMode="decimal"
                  value={hourlyRate}
                  onChange={(event) => handleHourlyRateChange(event.target.value)}
                  placeholder="12,50"
                />
              </Field>
              <div className="rounded-lg border border-border bg-elevated p-4">
                <p className="text-xs uppercase text-muted">Total registrado</p>
                <p className="mt-2 text-3xl font-semibold text-foreground">{entriesLoaded?formatDuration(periodMinutes):"—"}</p>
              </div>
              <div className="rounded-lg border border-border bg-elevated p-4">
                <p className="flex items-center gap-2 text-xs uppercase text-muted">
                  <Banknote className="h-4 w-4" />
                  Valor estimado das jornadas
                </p>
                <p className="mt-2 text-3xl font-semibold text-foreground">{entriesLoaded?formatMoney(periodValue, profile.defaultCurrency):"—"}</p>
              </div>
              {!hasValidHourlyRate ? <p className="text-xs leading-5 text-muted">Defina um valor da hora maior que zero para calcular o total financeiro.</p> : null}
            </CardContent>
          </Card>
        </div>

        <Card className="min-w-0 overflow-hidden rounded-xl shadow-line">
          <CardHeader>
            <div className="flex flex-col gap-4">
              <CardTitle className="flex min-w-0 items-center gap-2">
                <CalendarDays className="h-4 w-4" />
                <span className="truncate">{selectedPeriodLabel}</span>
              </CardTitle>
              <div className="grid gap-3 md:grid-cols-[minmax(180px,1fr)_auto] md:items-end">
                <Field label="Filtrar data especifica">
                  <Input type="date" value={selectedDateFilter} onChange={(event) => handleDateFilterChange(event.target.value)} />
                </Field>
                <div className="grid grid-cols-2 gap-2 sm:flex">
                  <Button className="justify-center" variant="secondary" size="sm" onClick={() => shiftVisibleMonth(-1)}>
                    <ChevronLeft className="h-4 w-4" />
                    Anterior
                  </Button>
                  <Button className="justify-center" variant="secondary" size="sm" onClick={() => shiftVisibleMonth(1)}>
                    Próximo
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                  <Button className="justify-center" variant={periodScope === "month" && !selectedDateFilter ? "primary" : "secondary"} size="sm" onClick={showMonthEntries}>
                    Mês
                  </Button>
                  <Button className="justify-center" variant={periodScope === "all" && !selectedDateFilter ? "primary" : "secondary"} size="sm" onClick={showAllEntries}>
                    Geral
                  </Button>
                  <Button className="justify-center" variant="ghost" size="sm" onClick={showMonthEntries} disabled={!selectedDateFilter && periodScope === "month"}>
                    Limpar
                  </Button>
                </div>
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-3 sm:p-5">
            <div className={["grid min-w-0 gap-1.5 sm:gap-2", selectedDateFilter ? "grid-cols-1 sm:grid-cols-[minmax(180px,240px)]" : "grid-cols-7"].join(" ")}>
              {!selectedDateFilter ? weekDays.map((day) => (
                <div key={day} className="min-w-0 px-1 text-center text-[10px] font-medium uppercase text-muted sm:px-2 sm:text-xs">
                  {day}
                </div>
              )) : null}
              {visibleCalendarDays.map((day) => {
                const entry = entriesByDate.get(day.date);
                const minutes = entry ? getWorkMinutes(entry) : 0;

                return (
                  <div
                    key={day.date}
                    role="button"
                    tabIndex={0}
                    onClick={() => startEdit(day.date)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        startEdit(day.date);
                      }
                    }}
                    className={[
                      "min-w-0 cursor-pointer overflow-hidden rounded-md border p-2 transition sm:min-h-28 sm:rounded-lg sm:p-3",
                      day.inCurrentMonth ? "border-border bg-elevated" : "border-border/50 bg-panel/50 opacity-50",
                      day.isToday ? "ring-2 ring-foreground/30" : ""
                    ].join(" ")}
                  >
                    <div className="flex min-w-0 items-center justify-between gap-1">
                      <span className="text-sm font-medium text-foreground">{day.dayNumber}</span>
                      <div className="flex shrink-0 items-center gap-1">
                        {entry && workPayments.some((payment) => payment.workEntryId === entry.id) ? <Badge>Pago</Badge> : entry?.closedAutomatically ? <span className="hidden sm:inline-flex"><Badge>20h</Badge></span> : null}
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 sm:h-7 sm:w-7"
                            onClick={(event) => {
                              event.stopPropagation();
                              startEdit(day.date);
                            }}
                            aria-label={`Editar horas de ${formatBelgiumDate(day.date)}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                      </div>
                    </div>
                    {entry ? (
                      <div className="mt-2 min-w-0 space-y-1 text-[10px] text-muted [&>p:nth-child(-n+2)]:hidden [&>p]:truncate [&>p:last-child]:hidden sm:mt-3 sm:text-xs sm:[&>p:nth-child(-n+2)]:block sm:[&>p:last-child]:block">
                        <p>Entrada: {entry.clockInTime}</p>
                        <p>Saída: {entry.clockOutTime ?? "Aberto"}</p>
                        <p className="font-medium text-foreground">{formatDuration(minutes)}</p>
                        <p className="font-medium text-foreground">
                          {formatMoney(getEntryAmount(entry, fallbackHourlyRate), profile.defaultCurrency)}
                        </p>
                        <p>{getEmployerDisplayName(employers, entry.employerId)}</p>
                      </div>
                    ) : (
                      <p className="mt-2 hidden truncate text-xs text-muted sm:block">{entriesLoaded?"Sem ponto":loading?"Carregando...":"Não carregado"}</p>
                    )}
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
