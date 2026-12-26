import type { Profile, UserRole, Currency } from "@/lib/types";
import { getUsersByGroup } from "@/lib/users";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { createWorkEntryId, getWorkMinutes, getBelgiumDateKey, getBelgiumTimestamp, type WorkEntry } from "@/lib/work-hours";
import { notifyFinanceChanged } from "@/lib/finance-confirmations";

export interface WorkPerson { id: string; appUserId: string; name: string; role: UserRole; groupId: string }
export interface WorkAssignment { managerId: string; workerId: string; groupId: string; canAdjust: boolean; canPay: boolean }
export interface ManagedWorkEntry extends WorkEntry { ownerId: string }
export interface WorkHourPayment { id: string; requestId: string; workEntryId: string; workerId: string; groupId: string; paidBy: string; amount: number; currency: Currency; paidOn: string; method: string; reference: string; entrySnapshot: WorkEntry; createdAt: string }
export interface WorkHourAudit { id: string; groupId: string; workerId: string; actorId: string; workEntryId?: string; action: string; reason?: string; beforeData?: unknown; afterData?: unknown; createdAt: string }
export interface WorkWorkspace { people: WorkPerson[]; assignments: WorkAssignment[]; entries: ManagedWorkEntry[]; payments: WorkHourPayment[]; audit: WorkHourAudit[] }
interface LocalWorkLedger { entries: WorkEntry[]; imported: string[]; assignments: WorkAssignment[]; payments: WorkHourPayment[]; audit: WorkHourAudit[] }
export interface WorkAdjustment { clockIn: string; clockOut: string; interval: number; paymentType: "hourly" | "daily"; rate: number; reason: string }
export interface WorkPaymentDraft { requestId: string; amount: number; currency: Currency; paidOn: string; method: string; reference: string }
export class WorkManagementSetupError extends Error {
  constructor(){super("A gerência de equipe aguarda ativação no servidor. As suas jornadas continuam disponíveis em Horas trabalhadas.");this.name="WorkManagementSetupError";}
}

const localKey = (group: string) => `euroap:work-management:${group}`;
const cloudMode = () => process.env.NEXT_PUBLIC_DATA_SOURCE === "supabase";
function clientRequired() {
  const client = getSupabaseBrowserClient();
  if (!client) throw new Error("Conexão com o servidor indisponível.");
  return client;
}
function peopleLocal(profile: Profile): WorkPerson[] {
  const people = getUsersByGroup(profile.groupId).map((p) => ({ id: p.id, appUserId: p.id, name: p.name, role: p.role, groupId: p.groupId }));
  if (!people.some((p) => p.id === profile.id)) people.push({ id: profile.id, appUserId: profile.appUserId, name: profile.name, role: profile.role, groupId: profile.groupId });
  return people;
}
function readLedger(profile: Profile): LocalWorkLedger {
  const stored = window.localStorage.getItem(localKey(profile.groupId));
  const ledger: LocalWorkLedger = stored ? JSON.parse(stored) : { entries: [], imported: [], assignments: [], payments: [], audit: [] };
  for (const person of peopleLocal(profile)) {
    if (ledger.imported.includes(person.appUserId)) continue;
    const legacy: WorkEntry[] = JSON.parse(window.localStorage.getItem(`financeos:work-hours:${person.appUserId}`) ?? "[]");
    const existing = new Set(ledger.entries.map((entry) => entry.id));
    ledger.entries.push(...legacy.filter((entry) => entry.groupId === profile.groupId && entry.appUserId === person.appUserId && !existing.has(entry.id)));
    ledger.imported.push(person.appUserId);
  }
  return ledger;
}
function commit(profile: Profile, ledger: LocalWorkLedger) {
  window.localStorage.setItem(localKey(profile.groupId), JSON.stringify(ledger));
}
function auditRow(profile: Profile, workerId: string, action: string, extra: Partial<WorkHourAudit> = {}): WorkHourAudit {
  return { id: createWorkEntryId(), groupId: profile.groupId, workerId, actorId: profile.id, action, createdAt: new Date().toISOString(), ...extra };
}
export function canManageWorker(profile: Pick<Profile,"id"|"groupId"|"role">, person: WorkPerson, assignments: WorkAssignment[], permission: "view"|"adjust"|"pay") {
  if (profile.groupId !== person.groupId || profile.id === person.id) return false;
  if (profile.role === "master") return true;
  return profile.role === "manager" && assignments.some((a) => a.managerId === profile.id && a.workerId === person.id && a.groupId === profile.groupId && (permission === "view" || permission === "adjust" && a.canAdjust || permission === "pay" && a.canPay));
}
export function getWorkEntryAmount(entry: WorkEntry) {
  if (!entry.clockOutTime) return 0;
  const cents = entry.paymentType === "daily" ? Math.round((entry.dailyRate ?? 0)*100) : Math.round(getWorkMinutes(entry)*Math.round((entry.hourlyRate ?? 0)*100)/60);
  return Number.isFinite(cents) && cents > 0 ? cents/100 : 0;
}
export function validateWorkAdjustment(input: WorkAdjustment) {
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  const minutes = (value: string) => Number(value.slice(0,2))*60+Number(value.slice(3));
  if (!time.test(input.clockIn) || !time.test(input.clockOut) || input.clockOut <= input.clockIn || !Number.isInteger(input.interval) || input.interval < 0 || input.interval >= minutes(input.clockOut)-minutes(input.clockIn)
    || !["hourly","daily"].includes(input.paymentType) || !Number.isFinite(input.rate) || input.rate < 0 || input.rate > 999999999999.99 || Math.abs(input.rate*100-Math.round(input.rate*100))>0.000001 || input.reason.trim().length < 5 || input.reason.trim().length > 500) throw new Error("Confira horários, intervalo, valor com até duas casas decimais e um motivo com pelo menos 5 caracteres.");
}
function currentEntry(profile: Profile, ledger: LocalWorkLedger, entry: ManagedWorkEntry, permission: "adjust"|"pay") {
  const current = ledger.entries.find((row) => row.id === entry.id);
  const person = peopleLocal(profile).find((p) => p.appUserId === current?.appUserId);
  if (!current || !person || !canManageWorker(profile, person, ledger.assignments, permission)) throw new Error("Você não tem permissão para estas horas.");
  if (current.updatedAt !== entry.updatedAt) throw new Error("As horas mudaram. Atualize antes de continuar.");
  return { current, person };
}

export function loadOwnLocalWorkEntries(profile: Profile) {
  return readLedger(profile).entries.filter((entry) => entry.appUserId === profile.appUserId && entry.groupId === profile.groupId);
}
export async function loadOwnWorkPayments(profile: Profile): Promise<WorkHourPayment[]> {
  if (!cloudMode()) return readLedger(profile).payments.filter((payment) => payment.workerId === profile.id);
  const client = clientRequired();
  const rows: WorkHourPayment[] = [];
  for (let offset=0;;offset+=500) {
    const {data,error} = await client.from("work_hour_payments").select("*").eq("worker_id",profile.id).order("id").range(offset,offset+499);
    // Keep the worker's existing time clock available before the optional module is installed.
    if (error?.code === "42P01" || error?.code === "PGRST205") return [];
    if(error) throw new Error("Não foi possível consultar os pagamentos das horas.");
    rows.push(...(data ?? []).map((p) => ({id:p.id,requestId:p.request_id,workEntryId:p.work_entry_id,workerId:p.worker_id,groupId:p.group_id,paidBy:p.paid_by,amount:Number(p.amount),currency:p.currency,paidOn:p.paid_on,method:p.method,reference:p.reference,entrySnapshot:p.entry_snapshot,createdAt:p.created_at})));
    if((data?.length ?? 0)<500) return rows;
  }
}
export function saveOwnLocalWorkEntries(profile: Profile, next: WorkEntry[], expected?: WorkEntry[]) {
  const ledger = readLedger(profile);
  const own = ledger.entries.filter((entry) => entry.appUserId === profile.appUserId);
  if (expected) {
    const serialize = (rows: WorkEntry[]) => JSON.stringify([...rows].sort((a,b) => a.id.localeCompare(b.id)));
    if (serialize(own) !== serialize(expected)) throw new Error("Suas horas foram alteradas. Recarregue antes de continuar.");
  }
  if (next.some((entry) => entry.appUserId !== profile.appUserId || entry.groupId !== profile.groupId) || new Set(next.map((entry) => entry.id)).size !== next.length) throw new Error("Identidade inválida para estas horas.");
  for (const old of own) {
    const replacement = next.find((entry) => entry.id === old.id);
    if (JSON.stringify(old) === JSON.stringify(replacement)) continue;
    if (ledger.payments.some((payment) => payment.workEntryId === old.id)) throw new Error("Horas já pagas não podem ser alteradas ou excluídas.");
    if (replacement && Date.parse(replacement.updatedAt) <= Date.parse(old.updatedAt)) replacement.updatedAt = new Date(Date.parse(old.updatedAt)+1).toISOString();
    ledger.audit.push(auditRow(profile, profile.id, replacement ? "update" : "delete", { workEntryId: old.id, beforeData: old, afterData: replacement }));
  }
  for (const entry of next.filter((row) => !own.some((old) => old.id === row.id))) ledger.audit.push(auditRow(profile, profile.id, "insert", { workEntryId: entry.id, afterData: entry }));
  ledger.entries = [...ledger.entries.filter((entry) => entry.appUserId !== profile.appUserId), ...next];
  commit(profile, ledger);
}

export function workEntryFromRow(row: Record<string, unknown>): ManagedWorkEntry {
  return {
    id: String(row.id), ownerId: String(row.auth_user_id), appUserId: String(row.app_user_id), groupId: String(row.group_id), userName: String(row.user_name),
    employerId: row.employer_id ? String(row.employer_id) : undefined, workDate: String(row.work_date), clockInAt: String(row.clock_in_at), clockInTime: String(row.clock_in_time),
    clockOutAt: row.clock_out_at ? String(row.clock_out_at) : undefined, clockOutTime: row.clock_out_time ? String(row.clock_out_time) : undefined,
    intervalMinutes: Number(row.interval_minutes ?? 0), paymentType: row.payment_type === "daily" ? "daily" : "hourly",
    hourlyRate: row.hourly_rate == null ? undefined : Number(row.hourly_rate), dailyRate: row.daily_rate == null ? undefined : Number(row.daily_rate), notes: row.notes ? String(row.notes) : undefined,
    entrySource: row.entry_source === "manual" ? "manual" : row.entry_source === "automatic" ? "automatic" : "clock", closedAutomatically: Boolean(row.closed_automatically), createdAt: String(row.created_at), updatedAt: String(row.updated_at)
  };
}
export async function loadWorkWorkspace(profile: Profile, month: string): Promise<WorkWorkspace> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Selecione um mês válido.");
  if (!["master","manager"].includes(profile.role)) throw new Error("Acesso restrito à gerência.");
  if (!cloudMode()) {
    const ledger = readLedger(profile);
    const allPeople = peopleLocal(profile);
    const people = allPeople.filter((person) => person.id === profile.id || canManageWorker(profile,person,ledger.assignments,"view"));
    const visible = new Set(people.map((p) => p.id));
    const entries = ledger.entries.filter((entry) => entry.workDate.startsWith(month)).flatMap((entry) => {
      const owner = people.find((p) => p.appUserId === entry.appUserId);
      return owner ? [{ ...entry, ownerId: owner.id }] : [];
    });
    return { people, assignments: ledger.assignments.filter((a) => profile.role === "master" || a.managerId === profile.id), entries,
      payments: ledger.payments.filter((p) => visible.has(p.workerId)), audit: ledger.audit.filter((a) => visible.has(a.workerId)).slice().sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0,50) };
  }
  const client = clientRequired();
  const { data: people, error: rosterError } = await client.rpc("work_management_roster");
  if(rosterError?.code==="PGRST202" || rosterError?.code==="42883")throw new WorkManagementSetupError();
  if (rosterError) throw new Error("Não foi possível consultar a equipe. Verifique a conexão e o acesso com o responsável pelo sistema.");
  const end = new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10);
  const entries: ManagedWorkEntry[] = [];
  for (let offset=0;;offset+=500) {
    const result = await client.from("time_entries").select("*").eq("group_id",profile.groupId).gte("work_date",`${month}-01`).lte("work_date",end).order("id").range(offset,offset+499);
    if (result.error) throw new Error("Não foi possível carregar as horas da equipe.");
    entries.push(...(result.data ?? []).map(workEntryFromRow));
    if ((result.data?.length ?? 0) < 500) break;
  }
  const assignments: WorkAssignment[] = [];
  for(let offset=0;;offset+=500) {
    const result = await client.from("work_manager_assignments").select("*").eq("group_id",profile.groupId).order("manager_id").order("worker_id").range(offset,offset+499);
    if(result.error) throw new Error("Não foi possível carregar os vínculos.");
    assignments.push(...(result.data ?? []).map((a) => ({managerId:a.manager_id,workerId:a.worker_id,groupId:a.group_id,canAdjust:a.can_adjust,canPay:a.can_pay})));
    if((result.data?.length ?? 0)<500) break;
  }
  const [paymentResults, audit] = await Promise.all([
    Promise.all(Array.from({length:Math.ceil(entries.length/200)},(_,index) => client.from("work_hour_payments").select("*").eq("group_id",profile.groupId).in("work_entry_id",entries.slice(index*200,(index+1)*200).map((entry) => entry.id)).limit(200))),
    client.from("work_hour_audit").select("*").eq("group_id",profile.groupId).order("created_at",{ascending:false}).limit(50)
  ]);
  if (paymentResults.some((result) => result.error) || audit.error) throw new Error("Não foi possível carregar pagamentos e histórico.");
  return { people: people as WorkPerson[], entries,
    assignments,
    payments: paymentResults.flatMap((result) => result.data ?? []).map((p) => ({id:p.id,requestId:p.request_id,workEntryId:p.work_entry_id,workerId:p.worker_id,groupId:p.group_id,paidBy:p.paid_by,amount:Number(p.amount),currency:p.currency,paidOn:p.paid_on,method:p.method,reference:p.reference,entrySnapshot:p.entry_snapshot,createdAt:p.created_at})),
    audit: (audit.data ?? []).map((a) => ({id:a.id,groupId:a.group_id,workerId:a.worker_id,actorId:a.actor_id,workEntryId:a.work_entry_id,action:a.action,reason:a.reason,beforeData:a.before_data,afterData:a.after_data,createdAt:a.created_at})) };
}

export async function assignWorkManager(profile: Profile, assignment: WorkAssignment, remove=false) {
  if (profile.role !== "master" || assignment.groupId !== profile.groupId || assignment.managerId === assignment.workerId) throw new Error("Vínculo não autorizado.");
  if (cloudMode()) {
    const { error } = await clientRequired().rpc("assign_work_manager",{p_manager:assignment.managerId,p_worker:assignment.workerId,p_can_adjust:assignment.canAdjust,p_can_pay:assignment.canPay,p_remove:remove});
    if (error) throw new Error(error.message);
    return;
  }
  const ledger = readLedger(profile), people = peopleLocal(profile);
  const manager = people.find((p) => p.id === assignment.managerId), worker = people.find((p) => p.id === assignment.workerId);
  if (!manager || !worker || manager.role !== "manager" || worker.role === "master") throw new Error("Selecione gerente e usuário do grupo.");
  const before = ledger.assignments.find((a) => a.managerId === manager.id && a.workerId === worker.id);
  ledger.assignments = ledger.assignments.filter((a) => a.managerId !== manager.id || a.workerId !== worker.id);
  if (!remove) ledger.assignments.push(assignment);
  ledger.audit.push(auditRow(profile,worker.id,remove?"assignment_removed":"assignment_saved",{beforeData:before,afterData:remove?undefined:assignment}));
  commit(profile,ledger);
}
export async function setWorkManagerRole(profile: Profile, userId: string, role: "member"|"manager") {
  if (profile.role !== "master") throw new Error("Somente o master altera cargos.");
  if (!cloudMode()) throw new Error("Na demonstração, use a conta gerente@financeos.local. Cargos reais são alterados na nuvem.");
  const { error } = await clientRequired().rpc("set_work_manager_role",{p_user:userId,p_role:role});
  if (error) throw new Error(error.message);
}
export async function adjustManagedWorkEntry(profile: Profile, entry: ManagedWorkEntry, input: WorkAdjustment) {
  validateWorkAdjustment(input);
  if (cloudMode()) {
    const { error } = await clientRequired().rpc("adjust_managed_work_entry",{p_id:entry.id,p_expected_updated_at:entry.updatedAt,p_clock_in:input.clockIn,p_clock_out:input.clockOut,p_interval:input.interval,p_payment_type:input.paymentType,p_rate:input.rate,p_reason:input.reason.trim()});
    if (error) throw new Error(error.message);
    return;
  }
  const ledger = readLedger(profile), {current,person} = currentEntry(profile,ledger,entry,"adjust");
  if (ledger.payments.some((p) => p.workEntryId === entry.id)) throw new Error("Horas já pagas não podem ser ajustadas.");
  const changed: WorkEntry = {...current,clockInAt:getBelgiumTimestamp(current.workDate,input.clockIn),clockOutAt:getBelgiumTimestamp(current.workDate,input.clockOut),clockInTime:input.clockIn,clockOutTime:input.clockOut,intervalMinutes:input.interval,paymentType:input.paymentType,hourlyRate:input.paymentType==="hourly"?input.rate:undefined,dailyRate:input.paymentType==="daily"?input.rate:undefined,entrySource:"manual",closedAutomatically:false,updatedAt:new Date(Math.max(Date.now(),Date.parse(current.updatedAt)+1)).toISOString()};
  ledger.entries = ledger.entries.map((row) => row.id===entry.id?changed:row);
  ledger.audit.push(auditRow(profile,person.id,"update",{workEntryId:entry.id,reason:input.reason.trim(),beforeData:current,afterData:changed}));
  commit(profile,ledger);
}
export async function recordWorkHourPayment(profile: Profile, entry: ManagedWorkEntry, input: WorkPaymentDraft) {
  if (!input.requestId || !["EUR","BRL","USD"].includes(input.currency) || !/^\d{4}-\d{2}-\d{2}$/.test(input.paidOn) || !Number.isFinite(Date.parse(input.paidOn)) || new Date(`${input.paidOn}T00:00:00Z`).toISOString().slice(0,10)!==input.paidOn || input.paidOn>getBelgiumDateKey() || !input.method.trim() || input.method.trim().length>80 || !input.reference.trim() || input.reference.trim().length>200 || input.amount<=0 || input.amount!==getWorkEntryAmount(entry)) throw new Error("Confira o valor acordado, a moeda, a data e a referência do pagamento.");
  if (cloudMode()) {
    const { error } = await clientRequired().rpc("record_work_hour_payment",{p_request_id:input.requestId,p_id:entry.id,p_expected_updated_at:entry.updatedAt,p_expected_amount:input.amount,p_currency:input.currency,p_paid_on:input.paidOn,p_method:input.method.trim(),p_reference:input.reference.trim()});
    if (error) throw new Error(error.message);
    notifyFinanceChanged();
    return;
  }
  const ledger = readLedger(profile), {current,person} = currentEntry(profile,ledger,entry,"pay");
  const existing = ledger.payments.find((p) => p.requestId===input.requestId);
  if (existing) {
    if(existing.workEntryId===entry.id && existing.paidBy===profile.id && existing.amount===input.amount && existing.currency===input.currency && existing.paidOn===input.paidOn && existing.method===input.method.trim() && existing.reference===input.reference.trim()) return;
    throw new Error("Identificador de pagamento já utilizado.");
  }
  if (ledger.payments.some((p) => p.workEntryId===entry.id)) throw new Error("Estas horas já foram pagas.");
  if (getWorkEntryAmount(current)!==input.amount) throw new Error("O valor das horas mudou. Atualize antes de continuar.");
  const payment: WorkHourPayment = {id:createWorkEntryId(),requestId:input.requestId,workEntryId:entry.id,workerId:person.id,groupId:profile.groupId,paidBy:profile.id,amount:input.amount,currency:input.currency,paidOn:input.paidOn,method:input.method.trim(),reference:input.reference.trim(),entrySnapshot:current,createdAt:new Date().toISOString()};
  ledger.payments.push(payment);
  ledger.audit.push(auditRow(profile,person.id,"payment_recorded",{workEntryId:entry.id,afterData:payment}));
  commit(profile,ledger);
  notifyFinanceChanged();
}
