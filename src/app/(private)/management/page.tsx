"use client";

import Link from "next/link";
import { useAuth } from "@/components/providers/auth-provider";
import { useFinance } from "@/components/providers/finance-provider";
import { WorkManagementPanel } from "@/components/management/work-management-panel";

export default function ManagementPage() {
  const { user } = useAuth();
  const { profile } = useFinance();
  if (!user || !["master", "manager"].includes(user.role) || !["master", "manager"].includes(profile.role)) {
    return <div className="space-y-3"><h1 className="text-xl font-semibold">Acesso restrito</h1><p className="text-sm text-muted">Esta área é exclusiva para gerentes e master.</p><Link className="text-sm underline" href="/dashboard">Voltar à visão geral</Link></div>;
  }
  return <WorkManagementPanel key={profile.id} profile={profile} />;
}
