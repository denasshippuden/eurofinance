"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Notice } from "@/components/ui/notice";
import { SidePanel } from "@/components/ui/side-panel";
import { MetricCard } from "@/components/finance/metric-card";
import { formatMoney, formatDate, parseAmount } from "@/lib/format";
import { formatDuration, getWorkMinutes, getBelgiumDateKey, createWorkEntryId } from "@/lib/work-hours";
import { adjustManagedWorkEntry, assignWorkManager, canManageWorker, getWorkEntryAmount, loadWorkWorkspace, recordWorkHourPayment, setWorkManagerRole, WorkManagementSetupError, type ManagedWorkEntry, type WorkWorkspace } from "@/lib/work-management";
import { currencies, type Currency, type Profile } from "@/lib/types";

const actionLabels: Record<string,string> = { insert:"Horas registradas", update:"Horas ajustadas", delete:"Horas excluídas", assignment_saved:"Vínculo definido", assignment_removed:"Vínculo removido", role_changed:"Cargo alterado", payment_recorded:"Pagamento externo registrado" };
const number = (value: number) => value.toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2});

function auditSummary(value: unknown): string {
  if (!value || typeof value !== "object") return "—";
  const row = value as Record<string,unknown>;
  return `${row.clock_in_time ?? row.clockInTime ?? "—"} – ${row.clock_out_time ?? row.clockOutTime ?? "aberto"}; intervalo ${row.interval_minutes ?? row.intervalMinutes ?? 0} min; valor hora/diária ${row.hourly_rate ?? row.hourlyRate ?? row.daily_rate ?? row.dailyRate ?? "não definido"}`;
}

export function WorkManagementPanel({profile}: {profile: Profile}) {
  const [month,setMonth] = useState(() => getBelgiumDateKey().slice(0,7));
  const [worker,setWorker] = useState("all");
  const [workspace,setWorkspace] = useState<WorkWorkspace|null>(null);
  const [revision,setRevision] = useState(0);
  const [loading,setLoading] = useState(true);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState<string|null>(null);
  const [setupPending,setSetupPending]=useState(false);
  const [success,setSuccess] = useState<string|null>(null);
  const [limit,setLimit] = useState(40);
  const [editing,setEditing] = useState<ManagedWorkEntry|null>(null);
  const [paying,setPaying] = useState<ManagedWorkEntry|null>(null);
  const [formError,setFormError] = useState<string|null>(null);
  const [managerId,setManagerId] = useState("");
  const [workerId,setWorkerId] = useState("");
  const [canAdjust,setCanAdjust] = useState(false);
  const [canPay,setCanPay] = useState(false);
  const cloud = process.env.NEXT_PUBLIC_DATA_SOURCE === "supabase";
  const master = profile.role === "master";

  useEffect(() => {
    let active = true;
    setLoading(true); setWorkspace(null); setError(null); setSetupPending(false);setLimit(40);
    loadWorkWorkspace(profile,month).then((data) => {
      if (active) { setWorkspace(data); setWorker((current) => current === "all" || data.people.some((p) => p.id===current) ? current : "all"); }
    }).catch((failure) => { if(active) {setSetupPending(failure instanceof WorkManagementSetupError);setError(failure instanceof Error?failure.message:"Não foi possível carregar a gerência.");} })
      .finally(() => { if(active) setLoading(false); });
    return () => {active=false;};
  },[profile,month,revision]);

  useEffect(() => {
    const assignment = workspace?.assignments.find((a) => a.managerId===managerId && a.workerId===workerId);
    setCanAdjust(assignment?.canAdjust ?? false); setCanPay(assignment?.canPay ?? false);
  },[managerId,workerId,workspace]);

  async function mutate(action: () => Promise<void>, message: string, panel=false) {
    if(busy) return;
    setBusy(true);setError(null);setFormError(null);setSuccess(null);
    try { await action(); setEditing(null);setPaying(null);setSuccess(message);setRevision((v) => v+1); }
    catch(failure) { const message=failure instanceof Error?failure.message:"Não foi possível salvar. Tente novamente."; if(panel)setFormError(message);else setError(message); }
    finally {setBusy(false);}
  }
  const people=workspace?.people ?? [];
  const workers=people.filter((p) => p.id!==profile.id && p.role!=="master");
  const entries=(workspace?.entries ?? []).filter((entry) => entry.ownerId!==profile.id && (worker==="all"||entry.ownerId===worker)).sort((a,b) => b.workDate.localeCompare(a.workDate)||a.userName.localeCompare(b.userName));
  const entryIds=new Set(entries.map((entry) => entry.id));
  const payments=(workspace?.payments ?? []).filter((p) => entryIds.has(p.workEntryId));
  const paid=new Map(payments.map((payment) => [payment.workEntryId,payment]));
  const personName=(id: string) => people.find((p) => p.id===id)?.name ?? "Responsável registrado";

  return <div className="mx-auto max-w-7xl space-y-6">
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div><p className="text-sm text-muted">{profile.groupName}</p><h1 className="mt-1 text-2xl font-semibold">Gerência de horas</h1><p className="mt-2 max-w-2xl text-sm text-muted">{master?"Defina os responsáveis, confira jornadas e acompanhe pagamentos externos.":"Acompanhe os usuários vinculados a você e as ações autorizadas pelo master."}</p></div>
      <Button variant="secondary" disabled={busy||loading} onClick={() => setRevision((v) => v+1)}>Atualizar</Button>
    </header>
    {!cloud && <p className="rounded-lg border border-border bg-panel p-4 text-sm text-muted">Demonstração neste navegador. Os vínculos e registros não são compartilhados entre dispositivos.</p>}
    <div aria-live="polite">{error && <Notice tone={setupPending?"warning":"error"}>{error}{setupPending&&<> <Link href="/work-hours" className="font-medium underline">Abrir minhas horas</Link></>}</Notice>}{success && <Notice tone="success">{success}</Notice>}</div>
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Mês das jornadas"><Input type="month" value={month} disabled={busy} onChange={(event) => { if(event.target.value)setMonth(event.target.value); }}/></Field>
      <Field label="Usuário"><Select value={worker} disabled={loading||busy} onChange={(event) => {setWorker(event.target.value);setLimit(40);}}><option value="all">Todos os usuários designados</option>{workers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
    </div>
    {loading ? <p role="status" className="py-10 text-center text-sm text-muted">Carregando equipe e jornadas...</p> : workspace && <>
      <div className="grid gap-4 sm:grid-cols-3">
        <MetricCard label="Horas encerradas" value={formatDuration(entries.reduce((sum,entry) => sum+getWorkMinutes(entry),0))}/>
        <MetricCard label="Jornadas em aberto" value={String(entries.filter((entry) => !entry.clockOutTime).length)}/>
        <MetricCard label="Jornadas com pagamento registrado" value={`${paid.size} de ${entries.length}`}/>
      </div>
      {master && <Card><CardHeader><CardTitle>Equipe e permissões</CardTitle></CardHeader><CardContent className="space-y-5">
        {cloud ? <details><summary className="cursor-pointer text-sm font-medium">Definir cargo de gerente</summary><div className="mt-3 space-y-3">{workers.map((person) => <div key={person.id} className="flex flex-wrap items-center justify-between gap-2 text-sm"><span>{person.name} · {person.role==="manager"?"Gerente":"Membro"}</span><Button variant="secondary" disabled={busy} onClick={() => {
          if(window.confirm(person.role==="manager"?`Remover o cargo de gerente de ${person.name} e seus vínculos de gestão?`:`Tornar ${person.name} gerente? O acesso às horas depende dos vínculos abaixo.`)) void mutate(() => setWorkManagerRole(profile,person.id,person.role==="manager"?"member":"manager"),"Cargo atualizado. O usuário deve atualizar a sessão para ver o novo menu.");
        }}>{person.role==="manager"?"Remover cargo":"Tornar gerente"}</Button></div>)}</div></details> : <p className="text-sm text-muted">Para testar o cargo, use gerente@financeos.local. O master define os vínculos abaixo.</p>}
        <form className="space-y-4" onSubmit={(event) => {event.preventDefault();void mutate(() => assignWorkManager(profile,{managerId,workerId,groupId:profile.groupId,canAdjust,canPay}),"Vínculo e permissões salvos.");}}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Gerente"><Select required disabled={busy} value={managerId} onChange={(event) => {setManagerId(event.target.value);setWorkerId("");}}><option value="">Selecione o gerente</option>{people.filter((p) => p.role==="manager").map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
            <Field label="Usuário designado"><Select required disabled={busy||!managerId} value={workerId} onChange={(event) => setWorkerId(event.target.value)}><option value="">Selecione o usuário</option>{workers.filter((p) => p.id!==managerId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          </div>
          <div className="flex flex-wrap gap-4 text-sm"><span className="text-muted">Visualização incluída no vínculo.</span><label className="inline-flex items-center gap-2"><input type="checkbox" checked={canAdjust} disabled={busy} onChange={(event) => setCanAdjust(event.target.checked)}/>Ajustar horas</label><label className="inline-flex items-center gap-2"><input type="checkbox" checked={canPay} disabled={busy} onChange={(event) => setCanPay(event.target.checked)}/>Registrar pagamentos</label></div>
          <Button type="submit" disabled={busy||!managerId||!workerId}>Salvar vínculo</Button>
        </form>
        <ul className="divide-y divide-border">{workspace.assignments.map((a) => <li key={`${a.managerId}:${a.workerId}`} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"><div><p>{personName(a.managerId)} → {personName(a.workerId)}</p><p className="text-xs text-muted">Visualizar{a.canAdjust?" · Ajustar horas":""}{a.canPay?" · Registrar pagamentos":""}</p></div><div className="flex gap-2"><Button variant="secondary" disabled={busy} onClick={() => {setManagerId(a.managerId);setWorkerId(a.workerId);}}>Editar</Button><Button variant="ghost" disabled={busy} onClick={() => {if(window.confirm("Remover este vínculo? O gerente perderá acesso a este usuário."))void mutate(() => assignWorkManager(profile,a,true),"Vínculo removido.");}}>Remover</Button></div></li>)}</ul>
      </CardContent></Card>}
      <Card><CardHeader><CardTitle>Jornadas designadas</CardTitle></CardHeader><CardContent className="space-y-4">
        {workers.length===0 ? <p className="text-sm text-muted">Nenhum usuário foi designado a você. Solicite ao master a definição dos vínculos.</p> : entries.length===0 ? <p className="text-sm text-muted">Nenhuma jornada encontrada neste mês.</p> : entries.slice(0,limit).map((entry) => {
          const person=people.find((p) => p.id===entry.ownerId),payment=paid.get(entry.id);
          return <div key={entry.id} className="space-y-3 rounded-lg border border-border p-4">
            <div className="flex flex-wrap justify-between gap-3"><div><p className="font-medium">{personName(entry.ownerId)}</p><p className="mt-1 text-sm text-muted">{formatDate(entry.workDate)} · {entry.clockInTime} – {entry.clockOutTime??"em aberto"} · intervalo {entry.intervalMinutes??0} min</p></div><div className="text-sm sm:text-right"><p>{formatDuration(getWorkMinutes(entry))}</p><p className="mt-1 text-muted">Valor da jornada: {number(getWorkEntryAmount(entry))}{entry.paymentType==="daily"?" · diária":""}</p></div></div>
            {payment ? <p className="text-sm text-success">Pagamento externo: {formatMoney(payment.amount,payment.currency)} em {formatDate(payment.paidOn)} · {payment.method} · ref. {payment.reference}</p> : <div className="flex flex-wrap gap-2">
              {person&&canManageWorker(profile,person,workspace.assignments,"adjust")&&<Button variant="secondary" disabled={busy} onClick={() => {setFormError(null);setEditing(entry);}}>Ajustar horas</Button>}
              {person&&canManageWorker(profile,person,workspace.assignments,"pay")&&<Button variant="secondary" disabled={busy||getWorkEntryAmount(entry)<=0} onClick={() => {setFormError(null);setPaying(entry);}}>Registrar pagamento externo</Button>}
              {getWorkEntryAmount(entry)<=0&&<p className="self-center text-xs text-muted">Encerre a jornada e defina o valor antes de registrar pagamento.</p>}
            </div>}
          </div>;
        })}
        {entries.length>limit&&<Button variant="secondary" onClick={() => setLimit((v) => v+40)}>Mostrar mais jornadas</Button>}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Pagamentos externos do período</CardTitle></CardHeader><CardContent className="space-y-3"><p className="text-sm text-muted">Registros de pagamentos feitos por fora. O EuroAP não transfere dinheiro. O destinatário confirma o recebimento nas notificações antes de o valor entrar na dashboard.</p>{currencies.map((currency) => {const rows=payments.filter((p) => p.currency===currency);return rows.length>0?<p key={currency} className="text-sm">{currency}: {formatMoney(rows.reduce((sum,p) => sum+p.amount,0),currency)} · {rows.length} jornadas</p>:null;})}{payments.length===0&&<p className="text-sm text-muted">Nenhum pagamento registrado para estas jornadas.</p>}</CardContent></Card>
      <Card><CardHeader><CardTitle>Histórico recente · últimas 50 alterações</CardTitle></CardHeader><CardContent>{workspace.audit.length===0?<p className="text-sm text-muted">Nenhuma alteração registrada.</p>:<ul className="divide-y divide-border">{workspace.audit.map((row) => <li key={row.id} className="space-y-1 py-3 text-sm"><p>{actionLabels[row.action]??"Alteração registrada"} · {personName(row.workerId)}</p><p className="text-xs text-muted">Por {personName(row.actorId)} · {new Date(row.createdAt).toLocaleString("pt-BR",{timeZone:"Europe/Brussels"})} · Bélgica</p>{row.reason&&<p>Motivo: {row.reason}</p>}{row.action==="update"&&<p className="text-xs text-muted">Antes: {auditSummary(row.beforeData)}<br/>Depois: {auditSummary(row.afterData)}</p>}</li>)}</ul>}</CardContent></Card>
    </>}
    {editing&&<AdjustmentForm entry={editing} busy={busy} error={formError} onClose={() => setEditing(null)} onSave={(input) => void mutate(() => adjustManagedWorkEntry(profile,editing,input),"Horas ajustadas com histórico preservado.",true)}/>}
    {paying&&<PaymentForm entry={paying} busy={busy} error={formError} onClose={() => setPaying(null)} onSave={(input) => void mutate(() => recordWorkHourPayment(profile,paying,input),"Pagamento externo registrado. Esta jornada está protegida contra alterações.",true)}/>}
  </div>;
}

function AdjustmentForm({entry,busy,error,onClose,onSave}: {entry:ManagedWorkEntry;busy:boolean;error:string|null;onClose:()=>void;onSave:(input:Parameters<typeof adjustManagedWorkEntry>[2])=>void}) {
  const [clockIn,setClockIn]=useState(entry.clockInTime),[clockOut,setClockOut]=useState(entry.clockOutTime??"");
  const [interval,setInterval]=useState(String(entry.intervalMinutes??0)),[paymentType,setPaymentType]=useState<"hourly"|"daily">(entry.paymentType??"hourly");
  const [rate,setRate]=useState(String(entry.paymentType==="daily"?entry.dailyRate??0:entry.hourlyRate??0)),[reason,setReason]=useState("");
  return <SidePanel title="Ajustar horas designadas" onClose={onClose} busy={busy}><form className="space-y-4" onSubmit={(event) => {event.preventDefault();onSave({clockIn,clockOut,interval:Number(interval),paymentType,rate:parseAmount(rate),reason});}}>
    <p className="text-sm text-muted">{entry.userName} · {formatDate(entry.workDate)}</p>{error&&<Notice tone="error">{error}</Notice>}
    <div className="grid grid-cols-2 gap-3"><Field label="Entrada"><Input type="time" required value={clockIn} disabled={busy} onChange={(e) => setClockIn(e.target.value)}/></Field><Field label="Saída"><Input type="time" required value={clockOut} disabled={busy} onChange={(e) => setClockOut(e.target.value)}/></Field></div>
    <Field label="Intervalo em minutos"><Input type="number" min="0" step="1" required value={interval} disabled={busy} onChange={(e) => setInterval(e.target.value)}/></Field>
    <Field label="Remuneração"><Select value={paymentType} disabled={busy} onChange={(e) => {setPaymentType(e.target.value as "hourly"|"daily");setRate("");}}><option value="hourly">Por hora</option><option value="daily">Por diária</option></Select></Field>
    <Field label={paymentType==="daily"?"Valor da diária acordada":"Valor da hora acordada"}><Input inputMode="decimal" required value={rate} disabled={busy} onChange={(e) => setRate(e.target.value)}/></Field>
    <Field label="Motivo do ajuste"><Textarea required minLength={5} maxLength={500} value={reason} disabled={busy} onChange={(e) => setReason(e.target.value)}/></Field>
    <Button type="submit" disabled={busy}>{busy?"Salvando...":"Salvar ajuste"}</Button>
  </form></SidePanel>;
}

function PaymentForm({entry,busy,error,onClose,onSave}: {entry:ManagedWorkEntry;busy:boolean;error:string|null;onClose:()=>void;onSave:(input:Parameters<typeof recordWorkHourPayment>[2])=>void}) {
  const [requestId]=useState(() => createWorkEntryId()),[currency,setCurrency]=useState<Currency|"">("");
  const [paidOn,setPaidOn]=useState(getBelgiumDateKey()),[method,setMethod]=useState("Transferência"),[reference,setReference]=useState("");
  const [confirmed,setConfirmed]=useState(false);
  return <SidePanel title="Registrar pagamento feito por fora" onClose={onClose} busy={busy}><form className="space-y-4" onSubmit={(event) => {event.preventDefault();if(currency&&confirmed)onSave({requestId,amount:getWorkEntryAmount(entry),currency,paidOn,method,reference});}}>
    <p className="text-sm text-muted">{entry.userName} · {formatDate(entry.workDate)}. Este registro quita toda a jornada. Não executa transferência bancária.</p><p className="text-xl font-semibold">Valor da jornada: {number(getWorkEntryAmount(entry))}</p>{error&&<Notice tone="error">{error}</Notice>}
    <Field label="Moeda acordada"><Select value={currency} required disabled={busy} onChange={(e) => setCurrency(e.target.value as Currency)}><option value="">Confirme a moeda do pagamento</option>{currencies.map((value) => <option key={value} value={value}>{value}</option>)}</Select></Field>
    <Field label="Data do pagamento"><Input type="date" required max={getBelgiumDateKey()} value={paidOn} disabled={busy} onChange={(e) => setPaidOn(e.target.value)}/></Field>
    <Field label="Forma de pagamento"><Select value={method} disabled={busy} onChange={(e) => setMethod(e.target.value)}><option>Transferência</option><option>Dinheiro</option><option>Outro</option></Select></Field>
    <Field label="Referência ou identificação do comprovante"><Input required maxLength={200} value={reference} disabled={busy} onChange={(e) => setReference(e.target.value)}/></Field>
    <label className="flex gap-2 text-sm"><input className="mt-1" type="checkbox" required checked={confirmed} disabled={busy} onChange={(e) => setConfirmed(e.target.checked)}/><span>Confirmei o valor, a moeda e que o pagamento já foi realizado. Após registrar, estas horas não poderão ser alteradas.</span></label>
    <Button type="submit" disabled={busy||!confirmed||!currency}>{busy?"Registrando...":"Confirmar registro do pagamento"}</Button>
  </form></SidePanel>;
}
