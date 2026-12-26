"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { AUTH_COOKIE, AUTH_STORAGE_KEY, AUTH_USER_COOKIE, type AuthUser, getAuthProvider } from "@/lib/auth";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { resolveAppUser } from "@/lib/users";
import { loadSupabaseAuthUser, missingProfileMessage } from "@/lib/supabase/profile";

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

  if (user?.email) {
    document.cookie = `${AUTH_USER_COOKIE}=${encodeURIComponent(user.email)}; Path=/; Max-Age=2592000; SameSite=Lax${secure}`;
  }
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

          const { data, error } = await supabase.auth.signInWithPassword({ email, password });

          if (error || !data.user?.email) {
            return { ok: false, message: error?.message ?? "Não foi possível entrar." };
          }

          let signedUser: AuthUser | null;
          try {
            signedUser = await loadSupabaseAuthUser(supabase, data.user);
          } catch {
            await supabase.auth.signOut({ scope: "local" });
            return { ok: false, message: "Não foi possível consultar seu perfil. Tente novamente." };
          }
          if (!signedUser) {
            await supabase.auth.signOut({ scope: "local" });
            return { ok: false, message: missingProfileMessage };
          }
          setUser(signedUser);
          setSessionCookie(signedUser);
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
          await getSupabaseBrowserClient()?.auth.signOut();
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
