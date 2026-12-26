import { createLocalStorageRepository } from "@/lib/data/local-storage-repository";
import type { FinanceRepository } from "@/lib/data/finance-repository";
import { createSupabaseRepository } from "@/lib/data/supabase-repository";
import type { AuthUser } from "@/lib/auth";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

export function createFinanceRepository(user: AuthUser | null): FinanceRepository {
  if (!user) throw new Error("Sua sessão expirou. Entre novamente.");
  const actor = user;

  if (process.env.NEXT_PUBLIC_DATA_SOURCE === "supabase") {
    const client = getSupabaseBrowserClient();

    if (client) {
      return createSupabaseRepository(client, actor);
    }
    throw new Error("A conexão com o servidor não está configurada. Contate o responsável pelo sistema.");
  }

  return createLocalStorageRepository(actor);
}
