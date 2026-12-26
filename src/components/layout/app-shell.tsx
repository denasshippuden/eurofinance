"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { useAuth } from "@/components/providers/auth-provider";
import { FinanceProvider } from "@/components/providers/finance-provider";
import { StarkProvider } from "@/components/providers/stark-provider";
import { NotificationBell } from "@/components/finance/notification-bell";

export function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { user, loading, logout } = useAuth();
  const redirecting = useRef(false);

  useEffect(() => {
    if (!loading && !user && !redirecting.current) {
      redirecting.current = true;
      void logout().finally(() => router.replace("/login"));
    }
  }, [loading, logout, router, user]);

  if (loading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-sm text-muted">
        Verificando acesso...
      </div>
    );
  }

  return (
    <FinanceProvider>
      <StarkProvider>
        <div className="min-h-screen bg-background text-foreground">
          <AppSidebar />
          <div className="sticky top-0 z-20 hidden justify-end border-b border-border bg-background/95 px-10 py-2 backdrop-blur lg:ml-72 lg:flex"><NotificationBell /></div>
          <main className="px-4 pb-8 pt-6 sm:px-6 lg:ml-72 lg:px-10 lg:py-8">{children}</main>
        </div>
      </StarkProvider>
    </FinanceProvider>
  );
}
