"use client";

import Link from "next/link";
import { Bell } from "lucide-react";
import { useFinance } from "@/components/providers/finance-provider";
import { getPendingTransactions } from "@/lib/finance-confirmations";

export function NotificationBell() {
  const {transactions,profile}=useFinance();
  const count=getPendingTransactions(transactions,profile.appUserId,profile.groupId).length;
  return <Link href="/notifications" aria-label={`Notificações${count?`, ${count} lançamentos aguardando confirmação`:", nenhuma confirmação pendente"}`} className="relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-subtle transition-colors hover:bg-muted/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
    <Bell aria-hidden="true" className="h-5 w-5"/>{count>0&&<span aria-hidden="true" className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-foreground px-1 text-center text-[10px] font-semibold leading-4 text-background">{count>99?"99+":count}</span>}
  </Link>;
}
