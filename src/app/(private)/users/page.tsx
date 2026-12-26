"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useAuth } from "@/components/providers/auth-provider";
import { useFinance } from "@/components/providers/finance-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Notice } from "@/components/ui/notice";
import { SidePanel } from "@/components/ui/side-panel";
import { Textarea } from "@/components/ui/textarea";
import { roleDescriptions, roleLabels } from "@/lib/roles";
import { changeUserRole, loadUserAdministration, UserAdministrationSetupError, type AdminPerson } from "@/lib/user-administration";
import { assignWorkManager } from "@/lib/work-management";
import type { UserRole } from "@/lib/types";

type Workspace = Awaited<ReturnType<typeof loadUserAdministration>>;
export default function UsersPage() {
  const { user } = useAuth();
  const { profile } = useFinance();
  const allowed = user?.role === "master" && profile.role === "master";
  const [data, setData] = useState<Workspace | null>(null);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [revision, setRevision] = useState(0);
  const [error, setError] = useState<string | null>(null), [success, setSuccess] = useState<string | null>(null), [setup, setSetup] = useState(false);
  const [search, setSearch] = useState(""), [limit, setLimit] = useState(30);
  const [editing, setEditing] = useState<AdminPerson | null>(null), [role, setRole] = useState<UserRole>("member"), [reason, setReason] = useState("");
  const [linkOpen,setLinkOpen] = useState(false);
  const [managerId, setManagerId] = useState(""), [workerId, setWorkerId] = useState("");
  const [canAdjust, setCanAdjust] = useState(false), [canPay, setCanPay] = useState(false);
  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setLoading(true); setData(null); setError(null); setSetup(false);
    loadUserAdministration(profile).then(result => { if (active) setData(result); })
      .catch(failure => { if (active) { setError(failure instanceof Error ? failure.message : "Não foi possível carregar os usuários."); setSetup(failure instanceof UserAdministrationSetupError); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [allowed, profile, revision]);
  useEffect(() => {
    const link = data?.assignments.find(a => a.managerId === managerId && a.workerId === workerId);
    setCanAdjust(link?.canAdjust ?? false); setCanPay(link?.canPay ?? false);
  }, [data, managerId, workerId]);
  async function mutate(action: () => Promise<void>, message: string) {
    if (busy) return;
    setBusy(true); setError(null); setSuccess(null);
    try { await action(); setEditing(null); setLinkOpen(false); setSuccess(message); setRevision(value => value + 1); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Não foi possível salvar."); }
    finally { setBusy(false); }
  }
  if (!allowed) return <div className="space-y-3"><h1 className="text-xl font-semibold">Acesso exclusivo do ADM</h1><Link href="/dashboard" className="underline">Voltar à visão geral</Link></div>;
  const people = data?.people ?? [];
  const manager = people.find(p => p.id === managerId);
  const name = (id: string) => people.find(p => p.id === id)?.name ?? id;
  const filtered = people.filter(p => `${p.name} ${p.email} ${p.id} ${p.appUserId} ${p.groupName} ${roleLabels[p.role]}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  return <div className="mx-auto max-w-7xl space-y-6">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><h1 className="text-2xl font-semibold">Usuários</h1></div><div className="flex flex-wrap gap-2"><Button disabled={loading || busy || !people.some(p=>p.role==="manager")} onClick={()=>{setManagerId("");setWorkerId("");setLinkOpen(true);}}>Vincular colaborador</Button><Button variant="secondary" disabled={loading || busy} onClick={() => setRevision(v => v + 1)}>Atualizar</Button></div></header>
    <details><summary className="cursor-pointer text-sm text-muted">Permissões dos cargos</summary><div className="mt-3 grid gap-3 md:grid-cols-3">{(["member", "manager", "master"] as const).map(value => <Card key={value}><CardContent className="pt-5"><p className="font-semibold">{roleLabels[value]}</p><p className="mt-2 text-sm text-muted">{roleDescriptions[value]}</p></CardContent></Card>)}</div></details>
    <div aria-live="polite">{error && <Notice tone={setup ? "warning" : "error"}>{error}{setup && <> <Link href="/work-hours" className="underline">Abrir minhas horas</Link></>}</Notice>}{success && <Notice tone="success">{success}</Notice>}</div>
    {loading ? <p role="status">Carregando usuários e permissões...</p> : data && <>
      <Card><CardHeader><CardTitle>Contas da plataforma · {people.length}</CardTitle></CardHeader><CardContent className="space-y-4">
        <Field label="Pesquisar nome, email, ID ou grupo"><Input value={search} onChange={event => { setSearch(event.target.value); setLimit(30); }} /></Field>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b border-border"><th className="p-3">Usuário / IDs</th><th className="p-3">Grupo</th><th className="p-3">Cargo</th><th className="p-3">Controle</th></tr></thead><tbody>{filtered.slice(0, limit).map(person => <tr key={person.id} className="border-b border-border"><td className="p-3"><p className="font-medium">{person.name}</p><p>{person.email}</p><details className="mt-1 text-xs text-muted"><summary className="cursor-pointer">Ver IDs</summary><p className="mt-1 break-all">Acesso: {person.id}<br />Carteira: {person.appUserId}</p></details></td><td className="p-3">{person.groupName}</td><td className="p-3">{roleLabels[person.role]}</td><td className="p-3">{person.id === profile.id ? <span className="text-muted">Sua conta</span> : <Button variant="secondary" disabled={busy} onClick={() => { setEditing(person); setRole(person.role); setReason(""); }}>Alterar cargo</Button>}</td></tr>)}</tbody></table></div>
        {filtered.length === 0 && <p className="text-sm text-muted">Nenhuma conta encontrada.</p>}{filtered.length > limit && <Button variant="secondary" onClick={() => setLimit(v => v + 30)}>Mostrar mais usuários</Button>}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Vínculos por ID</CardTitle></CardHeader><CardContent className="space-y-5"><p className="text-sm text-muted">Selecione os colaboradores que cada Gestor pode acompanhar.</p>

        <ul className="divide-y divide-border">{data.assignments.map(link => <li className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm" key={`${link.managerId}:${link.workerId}`}><div><p>{name(link.managerId)} → {name(link.workerId)}</p><p className="text-xs text-muted">Visualizar{link.canAdjust ? " · Ajustar horas" : ""}{link.canPay ? " · Registrar pagamentos" : ""}</p></div><div className="flex gap-2"><Button variant="secondary" disabled={busy} onClick={() => { setManagerId(link.managerId); setWorkerId(link.workerId); setLinkOpen(true); }}>Editar vínculo</Button><Button variant="ghost" disabled={busy} onClick={() => { if (window.confirm(`Revogar o acesso de ${name(link.managerId)} às horas de ${name(link.workerId)}?`)) void mutate(() => assignWorkManager(profile, link, true), "Vínculo removido. Acesso revogado no servidor."); }}>Revogar</Button></div></li>)}</ul>{data.assignments.length === 0 && <p className="text-sm text-muted">{people.some(p=>p.role==="manager")?"Nenhum vínculo configurado. Use Vincular colaborador.":"Defina o cargo Gestor em Alterar cargo para criar um vínculo."}</p>}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Log administrativo · últimas 50 alterações</CardTitle></CardHeader><CardContent><ul className="divide-y divide-border">{data.audit.map(row => <li key={row.id} className="space-y-1 py-3 text-sm"><p>{row.action === "role_changed" ? "Cargo alterado" : row.action === "assignment_removed" ? "Vínculo revogado" : "Vínculo configurado"} · {row.targetName}</p><p className="text-xs text-muted">Por {row.actorName} · {new Date(row.createdAt).toLocaleString("pt-BR", { timeZone: "Europe/Brussels" })} · Bélgica</p><p>{row.reason}</p><details className="text-xs text-muted"><summary className="cursor-pointer">Ver alterações</summary><pre className="mt-2 overflow-auto whitespace-pre-wrap">Antes: {JSON.stringify(row.beforeData)}{"\n"}Depois: {JSON.stringify(row.afterData)}</pre></details></li>)}</ul>{data.audit.length === 0 && <p className="text-sm text-muted">Nenhuma alteração administrativa registrada.</p>}</CardContent></Card>
    </>}
    {linkOpen && <SidePanel title="Vincular colaborador" busy={busy} onClose={()=>setLinkOpen(false)}>        <form className="space-y-4" onSubmit={event => { event.preventDefault(); const worker = people.find(p => p.id === workerId); if (worker) void mutate(() => assignWorkManager(profile, { managerId, workerId, groupId: worker.groupId, canAdjust, canPay }), "Vínculo salvo. A permissão já vale no servidor."); }}>
          {error && <Notice tone="error">{error}</Notice>}<div className="grid gap-3"><Field label="Gestor"><Select required disabled={busy} value={managerId} onChange={event => { setManagerId(event.target.value); setWorkerId(""); }}><option value="">Selecione o Gestor</option>{people.filter(p => p.role === "manager").map(p => <option key={p.id} value={p.id}>{p.name} · {p.groupName}</option>)}</Select></Field><Field label="Colaborador autorizado"><Select required disabled={busy || !manager} value={workerId} onChange={event => setWorkerId(event.target.value)}><option value="">Selecione o colaborador</option>{people.filter(p => p.id !== managerId && p.role !== "master" && p.groupId === manager?.groupId).map(p => <option key={p.id} value={p.id}>{p.name} · {p.email}</option>)}</Select></Field></div>
          <div className="flex flex-wrap gap-4 text-sm"><label><input type="checkbox" disabled={busy} checked={canAdjust} onChange={e => setCanAdjust(e.target.checked)} /> Ajustar horas</label><label><input type="checkbox" disabled={busy} checked={canPay} onChange={e => setCanPay(e.target.checked)} /> Registrar pagamentos externos</label></div><div className="flex gap-2"><Button variant="secondary" disabled={busy} onClick={()=>setLinkOpen(false)}>Cancelar</Button><Button disabled={busy || !managerId || !workerId} type="submit">{busy?"Salvando...":"Salvar vínculo"}</Button></div>
        </form></SidePanel>}
    {editing && <SidePanel title={`Alterar cargo de ${editing.name}`} busy={busy} onClose={() => setEditing(null)}><form className="space-y-4" onSubmit={event => { event.preventDefault(); if (window.confirm(`Confirmar ${roleLabels[role]} para ${editing.name}? ${roleDescriptions[role]}`)) void mutate(() => changeUserRole(profile, editing.id, role, reason), "Cargo atualizado. Vínculos incompatíveis foram revogados; o usuário deve atualizar a página."); }}><p className="break-all text-sm">{editing.email}<br />ID: {editing.id}</p>{error && <Notice tone="error">{error}</Notice>}<Field label="Cargo"><Select value={role} disabled={busy} onChange={event => setRole(event.target.value as UserRole)}>{(["member", "manager", "master"] as const).map(value => <option key={value} value={value}>{roleLabels[value]}</option>)}</Select></Field><p className="text-sm text-muted">{roleDescriptions[role]}</p><Field label="Motivo da alteração"><Textarea required minLength={5} maxLength={500} disabled={busy} value={reason} onChange={event => setReason(event.target.value)} /></Field><Button type="submit" disabled={busy || role === editing.role}>{busy ? "Salvando..." : "Confirmar alteração"}</Button></form></SidePanel>}
  </div>;
}
