"use client";

import { useCallback, useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { getAuthProvider } from "@/lib/auth";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { securityEventLabels, type SecurityHistory } from "@/lib/security-events";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";

export function SecuritySettings() {
  const [history,setHistory]=useState<SecurityHistory|null>(null);
  const [scope,setScope]=useState<"own"|"platform">("own");
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const local=getAuthProvider()!=="supabase";
  const load=useCallback(async(signal?:AbortSignal) => {
    setLoading(true);setError(null);setHistory(null);
    try {
      const session=await getSupabaseBrowserClient()?.auth.getSession();
      const token=session?.data.session?.access_token;
      if(!token)throw new Error("Entre novamente para consultar seu histórico.");
      const response=await fetch(`/api/security-events?scope=${scope}`,{headers:{Authorization:`Bearer ${token}`},cache:"no-store",signal});
      const result=await response.json();
      if(!response.ok)throw new Error(result.error??"Não foi possível consultar os registros.");
      if(!signal?.aborted)setHistory(result);
    }catch(failure){if(!signal?.aborted)setError(failure instanceof Error?failure.message:"Não foi possível carregar o histórico.");}
    finally{if(!signal?.aborted)setLoading(false);}
  },[scope]);
  useEffect(() => {if(local)return;const controller=new AbortController();void load(controller.signal);return () => controller.abort();},[load,local]);

  function exportEvents() {
    if(!history?.configured)return;
    const data={exportedAt:new Date().toISOString(),scope,retentionDays:history.retentionDays,note:"Até 50 eventos desta consulta. IP não comprova autoria. Saída solicitada é informação reportada pelo cliente.",events:history.events};
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));
    const link=document.createElement("a");link.href=url;link.download=`euroap-seguranca-${new Date().toISOString().slice(0,10)}.json`;link.click();setTimeout(() => URL.revokeObjectURL(url),1000);
  }

  return <Card><CardHeader><CardTitle><span className="inline-flex items-center gap-2"><ShieldCheck aria-hidden="true" className="h-4 w-4"/>Segurança da conta</span></CardTitle></CardHeader><CardContent className="space-y-5">
    <p className="text-sm text-muted">Histórico técnico de acesso. Não contém senhas, cookies nem tokens de sessão. Os registros ajudam na investigação de incidentes; um endereço IP não comprova quem estava usando uma conexão.</p>
    {local ? <p className="text-sm text-muted">O modo de demonstração não possui auditoria central de acessos. Use autenticação real para proteger dados de uma equipe.</p> : <>
      <div className="flex flex-wrap items-center gap-2">
        {history?.platformAdmin&&<><Button variant={scope==="own"?"primary":"secondary"} onClick={() => setScope("own")} disabled={loading}>Meus registros</Button><Button variant={scope==="platform"?"primary":"secondary"} onClick={() => setScope("platform")} disabled={loading}>Plataforma</Button></>}
        <Button variant="secondary" onClick={() => void load()} disabled={loading}>Atualizar histórico</Button>
        {history?.configured&&history.events.length>0&&<Button variant="secondary" onClick={exportEvents} disabled={loading}>Exportar estes registros</Button>}
      </div>
      {error&&<Notice tone="error">{error}</Notice>}
      {loading&&<p role="status" className="text-sm text-muted">Consultando registros...</p>}
      {history&&!history.configured&&<p className="rounded-lg border border-border p-4 text-sm text-muted">A auditoria central do EuroAP ainda não foi ativada neste ambiente. Os eventos desta tela não estão sendo gravados no banco. O responsável precisa concluir a configuração antes de usá-los em uma investigação.</p>}
      {history?.configured&&<>
        <p className="text-xs text-muted">Últimos 50 eventos · retenção de {history.retentionDays} dias · {scope==="own"?"somente sua conta":"consulta restrita ao operador de segurança"}. A limpeza definitiva depende da manutenção diária configurada.</p>
        {history.events.length===0?<p className="text-sm text-muted">Nenhum evento disponível para esta consulta.</p>:<ul className="divide-y divide-border">{history.events.map((event) => <li key={event.id} className="space-y-1 py-3 text-sm">
          <div className="flex flex-wrap justify-between gap-2"><p className="font-medium">{securityEventLabels[event.event_type]??"Evento de segurança"}</p><time className="text-xs text-muted" dateTime={event.occurred_at}>{new Date(event.occurred_at).toLocaleString("pt-BR",{timeZone:"Europe/Brussels"})} · Bélgica</time></div>
          <p className="text-xs text-muted">{event.browser} · {event.operating_system} · IP: {event.ip_address??"não disponível"} · {event.outcome==="success"?"Sucesso":event.outcome==="failure"?"Falha":"Informativo"}</p>
          {event.source==="client_reported"&&<p className="text-xs text-muted">Solicitação reportada pelo navegador; não comprova a conclusão da saída.</p>}
          {scope==="platform"&&<p className="break-all text-xs text-muted">Conta: {event.auth_user_id??"tentativa não autenticada"} · grupo: {event.group_id??"não atribuído"}</p>}
        </li>)}</ul>}
      </>}
    </>}
  </CardContent></Card>;
}
