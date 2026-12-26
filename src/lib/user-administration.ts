import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { isUserRole } from "@/lib/roles";
import type { Profile, UserRole } from "@/lib/types";
import type { WorkAssignment } from "@/lib/work-management";

export interface AdminPerson { id: string; appUserId: string; name: string; email: string; groupId: string; groupName: string; role: UserRole; createdAt: string }
export interface UserAdminAudit { id: string; actorId: string; actorName: string; targetId: string; targetName: string; action: string; reason: string; beforeData: unknown; afterData: unknown; createdAt: string }
export class UserAdministrationSetupError extends Error {
  constructor() { super("A administração de usuários aguarda ativação das regras no banco. Suas horas continuam disponíveis."); this.name = "UserAdministrationSetupError"; }
}
function clientFor(profile: Profile) {
  if (profile.role !== "master") throw new Error("Acesso exclusivo do ADM.");
  if (process.env.NEXT_PUBLIC_DATA_SOURCE !== "supabase") throw new Error("A administração de usuários reais exige conexão com o servidor.");
  const client = getSupabaseBrowserClient();
  if (!client) throw new Error("Conexão com o servidor indisponível.");
  return client;
}
export async function loadUserAdministration(profile: Profile) {
  const client = clientFor(profile);
  const people: AdminPerson[] = [];
  let after: string | null = null;
  for (;;) {
    const { data, error } = await client.rpc("admin_list_users", { p_after: after, p_limit: 200 });
    if (error?.code === "PGRST202" || error?.code === "42883") throw new UserAdministrationSetupError();
    if (error) throw new Error("Não foi possível consultar os usuários. Verifique sua permissão e a conexão.");
    const page = (data ?? []) as AdminPerson[];
    people.push(...page);
    if (page.length < 200) break;
    const next = page[page.length - 1].id;
    if (next === after) throw new Error("A paginação de usuários não avançou. Atualize a página.");
    after = next;
  }
  const assignments: WorkAssignment[] = [];
  for (let offset = 0;; offset += 500) {
    const { data, error } = await client.from("work_manager_assignments").select("*").order("manager_id").order("worker_id").range(offset, offset + 499);
    if (error) throw new Error("Não foi possível carregar os vínculos de gestão.");
    assignments.push(...(data ?? []).map(a => ({ managerId: a.manager_id, workerId: a.worker_id, groupId: a.group_id, canAdjust: a.can_adjust, canPay: a.can_pay })));
    if ((data?.length ?? 0) < 500) break;
  }
  const { data: audit, error } = await client.rpc("admin_user_audit", { p_limit: 50 });
  if (error) throw new Error("Não foi possível consultar o histórico administrativo.");
  return { people, assignments, audit: (audit ?? []) as UserAdminAudit[] };
}
export async function changeUserRole(profile: Profile, targetId: string, role: UserRole, reason: string) {
  const client = clientFor(profile);
  if (!targetId || targetId === profile.id || !isUserRole(role) || reason.trim().length < 5 || reason.trim().length > 500) throw new Error("Selecione outra conta, um cargo válido e informe o motivo (5 a 500 caracteres).");
  const { error } = await client.rpc("admin_set_user_role", { p_user: targetId, p_role: role, p_reason: reason.trim() });
  if (error) throw new Error(error.message);
}
