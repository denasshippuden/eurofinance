"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowDownCircle, ArrowRightLeft, ArrowUpCircle, BrainCircuit,
  BriefcaseBusiness, Calculator, CalendarClock, ChevronDown, Clock3,
  Gift, HandCoins, Home, LayoutDashboard, LogOut, Menu, Moon,
  RotateCcw, Settings, ShieldCheck, Sparkles, Sun, Target, Wallet, X,
  Users, type LucideIcon
} from "lucide-react";
import { APP_NAME } from "@/lib/constants";
import { cn } from "@/lib/format";
import { roleLabels } from "@/lib/roles";
import type { UserRole } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/providers/auth-provider";
import { useFinance } from "@/components/providers/finance-provider";
import { NotificationBell } from "@/components/finance/notification-bell";

interface NavigationItem {
  href: string;
  label: string;
  icon: LucideIcon;
  roles?: UserRole[];
}

interface NavigationSection {
  id: string;
  label: string;
  icon: LucideIcon;
  items: NavigationItem[];
}

const primaryNavigation: NavigationItem[] = [
  { href: "/dashboard", label: "Visão geral", icon: LayoutDashboard },
  { href: "/management", label: "Gerência", icon: ShieldCheck, roles: ["master", "manager"] },
  { href: "/users", label: "Usuários", icon: Users, roles: ["master"] }
];

const navigationSections: NavigationSection[] = [
  {
    id: "finance", label: "Financeiro", icon: Wallet,
    items: [
      { href: "/transactions", label: "Transações", icon: ArrowRightLeft },
      { href: "/income", label: "Entradas", icon: ArrowUpCircle },
      { href: "/expenses", label: "Gastos", icon: ArrowDownCircle },
      { href: "/fixed-expenses", label: "Contas fixas", icon: CalendarClock },
      { href: "/receivables", label: "A receber", icon: HandCoins },
      { href: "/refund-pending", label: "Estornos", icon: RotateCcw }
    ]
  },
  {
    id: "work", label: "Trabalho", icon: BriefcaseBusiness,
    items: [
      { href: "/work-hours", label: "Horas trabalhadas", icon: Clock3 },
      { href: "/employers", label: "Patrões", icon: BriefcaseBusiness },
      { href: "/hourly-calculator", label: "Calculadora", icon: Calculator }
    ]
  },
  {
    id: "resources", label: "Mais recursos", icon: Sparkles,
    items: [
      { href: "/ai-investments", label: "Assistente IA", icon: BrainCircuit, roles: ["master"] },
      { href: "/stark-home", label: "Casa do Stark", icon: Home },
      { href: "/missions", label: "Missões", icon: Target },
      { href: "/rewards", label: "Recompensas", icon: Gift }
    ]
  }
];

const settingsNavigation: NavigationItem = { href: "/settings", label: "Configurações", icon: Settings };
const rowStyle = "flex min-h-10 w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40";

function isActiveRoute(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function NavigationLink({ item, pathname, onNavigate, nested = false }: {
  item: NavigationItem; pathname: string; onNavigate?: () => void; nested?: boolean;
}) {
  const active = isActiveRoute(pathname, item.href);
  const Icon = item.icon;
  return (
    <Link href={item.href} onClick={onNavigate} aria-current={active ? "page" : undefined}
      className={cn(rowStyle, nested && "min-h-9 gap-2.5 text-[13px]",
        active ? "bg-foreground font-medium text-background" : "text-subtle hover:bg-muted/10 hover:text-foreground")}
    >
      <Icon aria-hidden="true" className={cn("h-4 w-4 shrink-0", nested && "h-3.5 w-3.5")} />
      <span>{item.label}</span>
    </Link>
  );
}

function NavigationGroup({ section, pathname, prefix, onNavigate }: {
  section: NavigationSection; pathname: string; prefix: string; onNavigate?: () => void;
}) {
  const active = section.items.some((item) => isActiveRoute(pathname, item.href));
  const [expanded, setExpanded] = useState(active);
  const Icon = section.icon;
  const contentId = `${prefix}-${section.id}`;

  useEffect(() => { setExpanded(active); }, [active, pathname]);

  return (
    <div>
      <button type="button" aria-expanded={expanded} aria-controls={contentId}
        onClick={() => setExpanded((current) => !current)}
        className={cn(rowStyle, "text-subtle hover:bg-muted/10 hover:text-foreground", active && "font-medium text-foreground")}
      >
        <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
        <span className="flex-1 text-left">{section.label}</span>
        {active && !expanded && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-foreground" />}
        <ChevronDown aria-hidden="true" className={cn("h-3.5 w-3.5 text-muted transition-transform", expanded && "rotate-180")} />
      </button>
      <div id={contentId} hidden={!expanded} className="mb-2 ml-5 mt-1 space-y-1 border-l border-border pl-2">
        {section.items.map((item) => <NavigationLink key={item.href} item={item} pathname={pathname} nested onNavigate={onNavigate} />)}
      </div>
    </div>
  );
}

export function AppSidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout } = useAuth();
  const { profile, updateProfile } = useFinance();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [pending, setPending] = useState<"theme" | "logout" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [systemLight, setSystemLight] = useState(false);
  const isLightTheme = profile.theme === "light" || (profile.theme === "system" && systemLight);
  const canAccess = (item: NavigationItem) => !item.roles || item.roles.includes(profile.role);
  const primary = primaryNavigation.filter(canAccess);
  const sections = navigationSections.map((section) => ({ ...section, items: section.items.filter(canAccess) })).filter((section) => section.items.length > 0);
  const currentPage = [...primary, ...sections.flatMap((section) => section.items), settingsNavigation].find((item) => isActiveRoute(pathname, item.href));

  useEffect(() => { setMobileOpen(false); }, [pathname]);
  useEffect(() => {
    const preference = window.matchMedia("(prefers-color-scheme: light)");
    const sync = () => setSystemLight(preference.matches);
    sync();
    preference.addEventListener("change", sync);
    return () => preference.removeEventListener("change", sync);
  }, []);

  async function handleLogout() {
    if (pending) return;
    setPending("logout"); setActionError(null);
    try { await logout(); router.replace("/login"); }
    catch { setActionError("Não foi possível sair. Tente novamente."); }
    finally { setPending(null); }
  }

  async function handleThemeToggle() {
    if (pending) return;
    setPending("theme"); setActionError(null);
    try {
      await updateProfile({ name: profile.name, defaultCurrency: profile.defaultCurrency, theme: isLightTheme ? "dark" : "light" });
    } catch { setActionError("Não foi possível alterar o tema. Tente novamente."); }
    finally { setPending(null); }
  }

  function renderNavigation(prefix: string, onNavigate?: () => void) {
    return <>
      <div className="space-y-1">{primary.map((item) => <NavigationLink key={item.href} item={item} pathname={pathname} onNavigate={onNavigate} />)}</div>
      <div className="mt-4 space-y-1 border-t border-border/70 pt-4">{sections.map((section) => <NavigationGroup key={section.id} section={section} pathname={pathname} prefix={prefix} onNavigate={onNavigate} />)}</div>
    </>;
  }

  const themeLabel = isLightTheme ? "Usar tema escuro" : "Usar tema claro";
  const roleLabel = roleLabels[profile.role];

  function renderAccount(onNavigate?: () => void) {
    return <>
      <NavigationLink item={settingsNavigation} pathname={pathname} onNavigate={onNavigate} />
      <div className="mt-3 flex items-center gap-2 px-2">
        <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{profile.name || user?.name}</p><p className="truncate text-xs text-muted">{profile.groupName} · {roleLabel}</p></div>
        <Button variant="ghost" size="icon" disabled={pending !== null} onClick={handleThemeToggle} aria-label={themeLabel} title={themeLabel}>
          {isLightTheme ? <Moon aria-hidden="true" className="h-4 w-4" /> : <Sun aria-hidden="true" className="h-4 w-4" />}
        </Button>
        <Button variant="ghost" size="icon" disabled={pending !== null} onClick={handleLogout} aria-label="Sair da conta" title="Sair da conta"><LogOut aria-hidden="true" className="h-4 w-4" /></Button>
      </div>
      {actionError && <p role="alert" className="mt-3 px-2 text-xs text-danger">{actionError}</p>}
    </>;
  }

  return <>
    <aside className="fixed inset-y-0 left-0 hidden w-72 flex-col border-r border-border bg-panel/85 backdrop-blur-xl lg:flex">
      <div className="shrink-0 px-6 py-6"><Link href="/dashboard" className="inline-block rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"><p className="text-base font-semibold tracking-tight">{APP_NAME}</p><p className="mt-1 text-xs text-muted">Finanças e trabalho</p></Link></div>
      <nav aria-label="Menu principal" className="min-h-0 flex-1 overflow-y-auto px-3 pb-5">{renderNavigation("desktop")}</nav>
      <div className="shrink-0 border-t border-border p-3">{renderAccount()}</div>
    </aside>

    <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur lg:hidden">
      <div className="flex items-center justify-between gap-3 px-4 py-3"><Link href="/dashboard" className="text-sm font-semibold">{APP_NAME}</Link><span className="min-w-0 flex-1 truncate text-sm text-muted">{pathname==="/notifications"?"Notificações":currentPage?.label}</span><NotificationBell/><Button variant="ghost" size="icon" onClick={() => setMobileOpen((current) => !current)} aria-label={mobileOpen ? "Fechar menu" : "Abrir menu"} aria-expanded={mobileOpen} aria-controls="mobile-navigation">{mobileOpen ? <X aria-hidden="true" className="h-5 w-5" /> : <Menu aria-hidden="true" className="h-5 w-5" />}</Button></div>
      <div id="mobile-navigation" hidden={!mobileOpen} className="max-h-[calc(100dvh-64px)] overflow-y-auto overscroll-contain border-t border-border">
        <nav aria-label="Menu principal no celular" className="p-3">{renderNavigation("mobile", () => setMobileOpen(false))}</nav>
        <div className="border-t border-border p-3">{renderAccount(() => setMobileOpen(false))}</div>
      </div>
    </header>
  </>;
}
