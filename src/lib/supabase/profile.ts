import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { AuthUser } from "@/lib/auth";

export const missingProfileMessage = "Sua conta ainda não foi provisionada no EuroAP. Entre em contato com o administrador.";

export async function loadSupabaseAuthUser(
  client: SupabaseClient,
  user: Pick<User, "id" | "email">
): Promise<AuthUser | null> {
  const { data, error } = await client
    .from("profiles")
    .select("app_user_id,name,group_id,group_name,role")
    .eq("id", user.id)
    .maybeSingle();

  if (error) throw error;
  if (!user.email || !data?.app_user_id || !data.group_id ||
      (data.role !== "member" && data.role !== "master" && data.role !== "manager")) {
    return null;
  }

  return {
    id: data.app_user_id,
    email: user.email,
    name: data.name,
    groupId: data.group_id,
    groupName: data.group_name,
    role: data.role
  };
}
