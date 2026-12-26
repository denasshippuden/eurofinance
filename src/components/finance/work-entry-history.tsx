"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { formatBelgiumDate, formatDuration, getWorkMinutes, type WorkEntry } from "@/lib/work-hours";

export function WorkEntryHistory({ entries, onEdit, employerName, amount, paidIds }: {
  entries: WorkEntry[]; onEdit: (date: string) => void; employerName: (id?: string) => string;
  amount: (entry: WorkEntry) => string; paidIds: Set<string>;
}) {
  const [limit, setLimit] = useState(40);
  const rows = [...entries].sort((a,b) => b.workDate.localeCompare(a.workDate));
  return <div className="space-y-2">
    {rows.length === 0 && <p className="py-8 text-center text-sm text-muted">Nenhuma jornada neste período.</p>}
    {rows.slice(0,limit).map(entry => <div key={entry.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
      <div className="min-w-0"><p className="text-sm font-medium">{formatBelgiumDate(entry.workDate)}</p><p className="mt-1 break-words text-xs text-muted">{employerName(entry.employerId)} · {entry.clockInTime} – {entry.clockOutTime ?? "Em aberto"}</p></div>
      <div className="flex items-center gap-3"><div className="text-right text-sm"><p className="font-medium">{formatDuration(getWorkMinutes(entry))}</p><p className="text-xs text-muted">{amount(entry)}{paidIds.has(entry.id) ? " · Pago" : ""}</p></div><Button variant="secondary" size="sm" onClick={() => onEdit(entry.workDate)}>{paidIds.has(entry.id) ? "Consultar" : "Editar"}</Button></div>
    </div>)}
    {rows.length > limit && <Button variant="secondary" onClick={() => setLimit(v => v + 40)}>Mostrar mais jornadas</Button>}
  </div>;
}
