"use client";

import { useState } from "react";
import { Bell, Check, X } from "lucide-react";
import Link from "next/link";
import { useFinance } from "@/components/providers/finance-provider";
import { getConfirmationStatus, isValidConfirmationTransaction } from "@/lib/finance-confirmations";
import { formatDate, formatMoney } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Notice } from "@/components/ui/notice";
import type { ConfirmationStatus, Transaction } from "@/lib/types";

function displayDate(value:string){try{return formatDate(value);}catch{return "Data a revisar";}}

export default function NotificationsPage() {
  const {transactions,profile,decideTransaction,reopenTransaction,refreshFinance,refreshError}=useFinance();
  const [tab,setTab]=useState<ConfirmationStatus>("pending");
  const [busy,setBusy]=useState<string|null>(null);
  const [refreshing,setRefreshing]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [success,setSuccess]=useState<string|null>(null);
  const [limit,setLimit]=useState(40);
  const own=transactions.filter(item=>item.groupId===profile.groupId&&item.walletUserId===profile.appUserId);
  const items=own.filter(item=>getConfirmationStatus(item)===tab).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));

  async function decide(item:Transaction,decision:"confirmed"|"rejected") {
    if(busy)return;
    if(decision==="rejected"&&!window.confirm(`Não reconhecer "${item.description}"? Este lançamento ficará fora da dashboard. O registro de origem será preservado.`))return;
    setBusy(item.id);setError(null);setSuccess(null);
    try {await decideTransaction(item.id,item.confirmationRevision??1,decision);setSuccess(decision==="confirmed"?"Lançamento confirmado. A dashboard foi atualizada.":"Lançamento recusado. Ele não será incluído na dashboard.");}
    catch(failure){setError(failure instanceof Error?failure.message:"Não foi possível registrar sua decisão.");void refreshFinance().catch(()=>undefined);}
    finally{setBusy(null);}
  }
  async function refresh(){setRefreshing(true);setError(null);try{await refreshFinance();}catch{setError("Não foi possível atualizar as notificações. Tente novamente.");}finally{setRefreshing(false);}}
  async function reopen(item:Transaction) {
    if(busy||!window.confirm("Reabrir este lançamento para revisão? Ele ficará fora da dashboard até uma nova confirmação."))return;
    setBusy(item.id);setError(null);setSuccess(null);
    try {await reopenTransaction(item.id,item.confirmationRevision??1);setSuccess("Lançamento reaberto. Revise-o na lista de pendentes.");}
    catch(failure){setError(failure instanceof Error?failure.message:"Não foi possível reabrir.");}
    finally{setBusy(null);}
  }

  return <div className="mx-auto max-w-5xl space-y-6">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-sm text-muted">Sua carteira · {profile.name}</p><h1 className="mt-1 text-2xl font-semibold">Notificações</h1><p className="mt-2 max-w-2xl text-sm text-muted">Confira compras, gastos, contas fixas e recebimentos. Somente os lançamentos confirmados por você entram na dashboard da sua carteira.</p></div><Button variant="secondary" disabled={refreshing||busy!==null} onClick={() => void refresh()}>{refreshing?"Atualizando...":"Atualizar"}</Button></header>
    <div aria-live="polite">{(error||refreshError)&&<Notice tone="error">{error??refreshError}</Notice>}{success&&<Notice tone="success">{success}</Notice>}</div>
    <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar notificações">{([['pending','Pendentes'],['confirmed','Confirmadas'],['rejected','Recusadas']] as const).map(([value,label])=><Button key={value} variant={tab===value?"primary":"secondary"} aria-pressed={tab===value} disabled={busy!==null} onClick={()=>{setTab(value);setLimit(40);}}>{label} · {own.filter(item=>getConfirmationStatus(item)===value).length}</Button>)}</div>
    {items.length===0?<Card><CardContent className="py-10 text-center"><Bell aria-hidden="true" className="mx-auto mb-3 h-6 w-6 text-muted"/><p className="font-medium">{tab==="pending"?"Nenhuma confirmação pendente":"Nenhum lançamento nesta lista"}</p><p className="mt-2 text-sm text-muted">{tab==="pending"?"Novos lançamentos da sua carteira aparecerão aqui para revisão.":"Suas decisões ficam disponíveis para consulta."}</p></CardContent></Card>:<ul className="space-y-4">{items.slice(0,limit).map(item=><li key={item.id}><Card><CardContent className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><Badge>{item.type==="income"?"Recebimento":item.isRecurringInstance?"Conta fixa":"Gasto / compra"}</Badge><h2 className="mt-2 font-medium">{item.description}</h2><p className="mt-1 text-sm text-muted">{displayDate(item.date)} · {item.category}{item.paymentMethod?` · ${item.paymentMethod}`:""}</p></div><p className={`text-lg font-semibold ${item.type==="income"?"text-success":"text-danger"}`}>{isValidConfirmationTransaction(item)?`${item.type==="income"?"+":"−"}${formatMoney(item.amount,item.currency)}`:"Valor a revisar"}</p></div>
      <p className="text-xs text-muted">{item.originKind==="work_payment"?"Pagamento de horas registrado pela gerência":item.originKind==="receivable_payment"?"Recebimento registrado em A receber":`Cadastrado por ${item.createdByName}`}{item.notes?` · ${item.notes}`:""}</p>
      {!isValidConfirmationTransaction(item)&&<p className="text-sm text-danger">O valor, a moeda ou a data precisam de correção antes da confirmação.</p>}
      {tab==="pending"?<div className="flex flex-wrap gap-2"><Button disabled={busy!==null||refreshing||!isValidConfirmationTransaction(item)} onClick={()=>void decide(item,"confirmed")}><Check aria-hidden="true" className="h-4 w-4"/>{busy===item.id?"Registrando...":item.type==="income"?"Confirmar recebimento":"Confirmar gasto"}</Button><Button variant="secondary" disabled={busy!==null||refreshing} onClick={()=>void decide(item,"rejected")}><X aria-hidden="true" className="h-4 w-4"/>Não reconheço</Button></div>:<div className="flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-muted">{tab==="confirmed"?"Confirmado":"Recusado"} por você{item.confirmationDecidedAt?` em ${new Date(item.confirmationDecidedAt).toLocaleString("pt-BR",{timeZone:"Europe/Brussels"})} · Bélgica`:""}.</p><Button variant="secondary" disabled={busy!==null||refreshing} onClick={()=>void reopen(item)}>Revisar novamente</Button></div>}
    </CardContent></Card></li>)}</ul>}
    {items.length>limit&&<Button variant="secondary" onClick={()=>setLimit(value=>value+40)}>Mostrar mais</Button>}
    <p className="text-xs leading-5 text-muted">Revisar uma notificação não executa pagamentos bancários. Recusar um recebimento não desfaz o registro em A receber ou no pagamento de horas. Lançamentos antigos sem confirmação também precisam de revisão.</p>
    <Link href="/dashboard" className="inline-block text-sm underline">Voltar à dashboard</Link>
  </div>;
}
