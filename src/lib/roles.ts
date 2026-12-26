import type { UserRole } from "@/lib/types";

// Keep the stored values so existing identities and records do not change.
export const roleLabels: Record<UserRole, string> = { member: "User", master: "ADM", manager: "Gestor" };
export const roleDescriptions: Record<UserRole, string> = {
  member: "Uso pessoal, sem acesso à equipe ou à administração de usuários.",
  master: "Administração da plataforma, usuários, cargos e vínculos de gestão.",
  manager: "Uso pessoal e gerência das horas dos colaboradores vinculados ao seu ID."
};
export const isUserRole = (value: unknown): value is UserRole => value === "member" || value === "master" || value === "manager";
