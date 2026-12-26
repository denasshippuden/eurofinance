export const SECURITY_RETENTION_DAYS = 30;
export const securityEventLabels: Record<string, string> = {
  login_success: "Login confirmado", login_failure: "Tentativa de login recusada",
  logout_requested: "Saída solicitada", api_denied: "Acesso à API recusado",
  ai_requested: "Análise solicitada", ai_completed: "Análise concluída", ai_failed: "Análise não concluída",
  rate_limited: "Limite de requisições atingido", audit_viewed: "Histórico de segurança consultado"
};
export interface SecurityEvent {
  id: string; occurred_at: string; auth_user_id: string | null; group_id: string | null;
  event_type: string; outcome: "success" | "failure" | "info";
  source: "server" | "client_reported"; ip_address: string | null;
  browser: string; operating_system: string; path: string; request_id: string;
}
export interface SecurityHistory {
  configured: boolean; platformAdmin: boolean; retentionDays: number; events: SecurityEvent[];
}
