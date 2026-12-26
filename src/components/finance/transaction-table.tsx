"use client";

import { useEffect, useState } from "react";
import { Pencil, ReceiptText, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { EmptyState } from "@/components/ui/empty-state";
import { useFinance } from "@/components/providers/finance-provider";
import { cn, formatDate, formatMoney } from "@/lib/format";
import type { Transaction } from "@/lib/types";
import { getConfirmationStatus } from "@/lib/finance-confirmations";

interface TransactionTableProps {
  transactions: Transaction[];
  onEdit?: (transaction: Transaction) => void;
  onDeleted?: (transactionId: string) => void;
  showActions?: boolean;
  emptyTitle?: string;
}
const pageSize = 25;
export function TransactionTable({ transactions, onEdit, onDeleted, showActions = true, emptyTitle = "Nenhuma transação encontrada." }: TransactionTableProps) {
  const { deleteTransaction, profile } = useFinance();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  useEffect(() => { setPage(0); }, [transactions]);
  const lastPage = Math.max(0, Math.ceil(transactions.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const rows = transactions.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  async function handleDelete(transaction: Transaction) {
    if (busy || !window.confirm('Excluir "' + transaction.description + '"?')) return;
    setBusy(transaction.id); setError(null);
    try { await deleteTransaction(transaction.id); onDeleted?.(transaction.id); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Não foi possível excluir. Tente novamente."); }
    finally { setBusy(null); }
  }
  function actions(t: Transaction) {
    if (!showActions || t.originKind || (profile.role !== "master" && t.walletUserId !== profile.appUserId)) return null;
    return <div className="flex shrink-0 justify-end gap-1">{onEdit && <Button variant="ghost" size="icon" disabled={busy !== null} onClick={() => onEdit(t)} aria-label="Editar transação" title={"Editar " + t.description}><Pencil className="h-4 w-4" /></Button>}<Button variant="ghost" size="icon" disabled={busy !== null} onClick={() => void handleDelete(t)} aria-label="Excluir transação" title={"Excluir " + t.description}><Trash2 className="h-4 w-4" /></Button></div>;
  }
  function status(t: Transaction) {
    const value = getConfirmationStatus(t);
    return <span className={cn("text-xs",value === "confirmed" ? "text-success" : value === "rejected" ? "text-danger" : "text-muted")}>{value === "confirmed" ? "Confirmado" : value === "rejected" ? "Recusado" : "Pendente"}</span>;
  }
  function amount(t: Transaction) { return <span className={cn("whitespace-nowrap font-medium",t.type === "income" ? "text-success" : "text-danger")}>{t.type === "income" ? "+" : "−"}{formatMoney(t.amount,t.currency)}</span>; }
  if (!transactions.length) return <Card className="p-5"><EmptyState icon={<ReceiptText className="h-5 w-5" />} title={emptyTitle} description="Ajuste os filtros ou adicione um lançamento." /></Card>;
  return <div className="min-w-0 space-y-3">
    {error && <Notice tone="error">{error}</Notice>}
    <Card className="min-w-0 overflow-hidden">
      <ul className="divide-y divide-border md:hidden">{rows.map(t => <li key={t.id} className="space-y-2 p-4"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="break-words font-medium">{t.description}</p><p className="mt-1 text-xs text-muted">{formatDate(t.date)} · {t.category}</p></div>{amount(t)}</div><div className="flex items-center justify-between gap-2">{status(t)}{actions(t)}</div></li>)}</ul>
      <div className="hidden overflow-x-auto md:block"><table className="w-full border-collapse text-left text-sm"><thead className="bg-elevated text-xs text-muted"><tr><th className="px-4 py-3 font-medium">Data</th><th className="px-4 py-3 font-medium">Lançamento</th><th className="px-4 py-3 font-medium">Categoria</th><th className="px-4 py-3 text-right font-medium">Valor</th>{showActions && <th className="px-4 py-3 text-right font-medium">Ações</th>}</tr></thead><tbody>{rows.map(t => <tr key={t.id} className="border-t border-border"><td className="whitespace-nowrap px-4 py-3 text-xs text-muted">{formatDate(t.date)}</td><td className="min-w-0 px-4 py-3"><p className="break-words font-medium">{t.description}</p><div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">{status(t)}{profile.role === "master" && <span className="text-xs text-muted">{t.walletUserName}</span>}</div>{t.notes && <details className="mt-1 text-xs text-muted"><summary className="cursor-pointer">Observação</summary><p className="mt-1 max-w-md whitespace-pre-wrap break-words">{t.notes}</p></details>}</td><td className="px-4 py-3"><Badge>{t.category}</Badge></td><td className="whitespace-nowrap px-4 py-3 text-right">{amount(t)}</td>{showActions && <td className="px-3 py-3">{actions(t)}</td>}</tr>)}</tbody></table></div>
    </Card>
    {transactions.length > pageSize && <nav aria-label="Paginação dos lançamentos" className="flex flex-wrap items-center justify-between gap-3 text-sm"><span className="text-muted">{currentPage*pageSize+1}–{Math.min((currentPage+1)*pageSize,transactions.length)} de {transactions.length}</span><div className="flex gap-2"><Button variant="secondary" size="sm" disabled={currentPage === 0 || busy !== null} onClick={() => setPage(currentPage-1)}>Anterior</Button><Button variant="secondary" size="sm" disabled={currentPage === lastPage || busy !== null} onClick={() => setPage(currentPage+1)}>Próximo</Button></div></nav>}
  </div>;
}
