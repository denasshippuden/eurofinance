"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { AUTH_COOKIE, AUTH_STORAGE_KEY, AUTH_USER_COOKIE, type AuthUser, getAuthProvider } from "@/lib/auth";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { resolveAppUser } from "@/lib/users";
import { loadSupabaseAuthUser } from "@/lib/supabase/profile";

interface LoginResult {
  ok: boolean;
  message?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  login(email: string, password: string): Promise<LoginResult>;
  logout(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function setSessionCookie(user?: Pick<AuthUser, "email">) {
  const secure = typeof window !== "undefined" && window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${AUTH_COOKIE}=active; Path=/; Max-Age=2592000; SameSite=Lax${secure}`;

  if (getAuthProvider() === "local" && user?.email) {
    document.cookie = `${AUTH_USER_COOKIE}=${encodeURIComponent(user.email)}; Path=/; Max-Age=2592000; SameSite=Lax${secure}`;
  } else document.cookie = `${AUTH_USER_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

function clearSessionCookie() {
  document.cookie = `${AUTH_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
  document.cookie = `${AUTH_USER_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
}

function getDisplayName(email: string) {
  return email.split("@")[0]?.replace(/[._-]/g, " ") || "Usuário";
}

function normalizeStoredUser(user: Partial<AuthUser> | null): AuthUser | null {
  if (!user?.email) {
    return null;
  }

  return resolveAppUser(user.email, user.name);
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const authProvider = getAuthProvider();

  useEffect(() => {
    let mounted = true;

    async function loadSession() {
      try {
        if (authProvider === "supabase") {
          const supabase = getSupabaseBrowserClient();

          if (!supabase) {
            if (mounted) setLoading(false);
            return;
          }

          let revision = 0;
          const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
            const current = ++revision;
            // Leave the auth callback before making another Supabase request.
            setTimeout(async () => {
              if (!mounted || current !== revision) return;
              const sessionUser = session
                ? await loadSupabaseAuthUser(supabase, session.user).catch(() => null)
                : null;
              if (!mounted || current !== revision) return;

              setUser(sessionUser);
              if (sessionUser) setSessionCookie(sessionUser);
              else clearSessionCookie();
              setLoading(false);
            }, 0);
          });

          return () => listener.subscription.unsubscribe();
        }

        const stored = window.localStorage.getItem(AUTH_STORAGE_KEY);

        if (stored) {
          const storedUser = normalizeStoredUser(JSON.parse(stored) as Partial<AuthUser>);

          if (!storedUser) {
            window.localStorage.removeItem(AUTH_STORAGE_KEY);
            clearSessionCookie();
            return;
          }

          setUser(storedUser);
          window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(storedUser));
          setSessionCookie(storedUser);
          return;
        }

        clearSessionCookie();
      } catch {
        if (mounted) {
          clearSessionCookie();
          setUser(null);
          setLoading(false);
        }
      } finally {
        if (mounted && authProvider === "local") {
          setLoading(false);
        }
      }
    }

    const cleanupPromise = loadSession();

    return () => {
      mounted = false;
      cleanupPromise.then((cleanup) => cleanup?.());
    };
  }, [authProvider]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      async login(email: string, password: string) {
        if (!email.includes("@")) {
          return { ok: false, message: "Informe um email válido." };
        }

        if (password.length < 6) {
          return { ok: false, message: "A senha precisa ter pelo menos 6 caracteres." };
        }

        if (authProvider === "supabase") {
          const supabase = getSupabaseBrowserClient();

          if (!supabase) {
            return { ok: false, message: "Configure as variáveis do Supabase para entrar." };
          }

          const response = await fetch("/api/auth/login", {
            method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({email,password}),
            cache:"no-store", signal:AbortSignal.timeout(45000)
          });
          const result = await response.json() as {error?:string;user?:AuthUser;session?:{access_token:string;refresh_token:string}};
          if(!response.ok || !result.user || !result.session)return {ok:false,message:result.error??"Não foi possível entrar."};
          const {error} = await supabase.auth.setSession(result.session);
          if(error)return {ok:false,message:"Não foi possível iniciar a sessão. Tente novamente."};
          setUser(result.user);
          setSessionCookie(result.user);
          return { ok: true };
        }

        const localUser = resolveAppUser(email, getDisplayName(email));
        window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(localUser));
        setUser(localUser);
        setSessionCookie(localUser);
        return { ok: true };
      },
      async logout() {
        if (authProvider === "supabase") {
          const client=getSupabaseBrowserClient();
          if(client) {
            const session=await client.auth.getSession();
            const token=session.data.session?.access_token;
            if(token) await fetch("/api/security-events",{method:"POST",headers:{Authorization:`Bearer ${token}`},cache:"no-store",signal:AbortSignal.timeout(2000)}).catch(() => undefined);
            const {error}=await client.auth.signOut();
            if(error)throw new Error("Não foi possível encerrar a sessão. Tente novamente.");
          }
        }

        window.localStorage.removeItem(AUTH_STORAGE_KEY);
        clearSessionCookie();
        setUser(null);
      }
    }),
    [authProvider, loading, user]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error("useAuth precisa estar dentro de AuthProvider.");
  }

  return context;
}
