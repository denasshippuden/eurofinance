import { isIP } from "node:net";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { loadSupabaseAuthUser } from "@/lib/supabase/profile";
import type { AuthUser } from "@/lib/auth";
import type { SecurityEvent } from "@/lib/security-events";

export interface VerifiedActor { authId: string; profile: AuthUser }
export type SecurityEventType = "login_success" | "login_failure" | "logout_requested" | "api_denied" | "ai_requested" | "ai_completed" | "ai_failed" | "rate_limited" | "audit_viewed";
type SecurityPath = "/api/auth/login" | "/api/security-events" | "/api/ai-investments";

export function createAuthClient(token?: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}), fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(15000) }) }
  });
}

export function createLoginAuthClient(request: Request) {
  if(process.env.SUPABASE_AUTH_IP_FORWARDING !== "true")return createAuthClient();
  const url=process.env.NEXT_PUBLIC_SUPABASE_URL, key=process.env.SUPABASE_AUTH_SECRET_KEY, ip=trustedClientIp(request);
  // Supabase's IP-forwarding feature requires a new secret API key and a dashboard setting.
  if(!url || !key?.startsWith("sb_secret_") || !ip)throw new Error("auth_ip_forwarding_not_configured");
  return createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{headers:{"Sb-Forwarded-For":ip},fetch:(input,init) => fetch(input,{...init,signal:AbortSignal.timeout(15000)})}});
}

export function securityAuditEnabled() { return process.env.SECURITY_AUDIT_ENABLED === "true"; }
export function securityAdminClient() {
  if (!securityAuditEnabled()) return null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { fetch: (input, init) => fetch(input, {...init, signal: AbortSignal.timeout(5000)}) } });
}

export async function verifyRequestActor(request: Request): Promise<VerifiedActor | null> {
  if (process.env.NEXT_PUBLIC_AUTH_PROVIDER !== "supabase") return null;
  const authorization = request.headers.get("authorization") ?? "";
  if (!authorization.startsWith("Bearer ") || authorization.length > 8192) return null;
  const token = authorization.slice(7).trim();
  if (!token) return null;
  const client = createAuthClient(token);
  if (!client) return null;
  try {
    const { data, error } = await client.auth.getUser(token);
    if (error || !data.user?.email) return null;
    const profile = await loadSupabaseAuthUser(client, data.user);
    return profile ? { authId: data.user.id, profile } : null;
  } catch { return null; }
}

export function isPlatformSecurityAdmin(actor: VerifiedActor) {
  const ids = (process.env.SECURITY_ADMIN_USER_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  return actor.profile.role === "master" && ids.includes(actor.authId);
}

export function trustedClientIp(request: Request): string | null {
  // Only trust the header supplied by the Vercel ingress, never a body field or arbitrary proxy header.
  if (process.env.VERCEL !== "1") return null;
  const value = request.headers.get("x-vercel-forwarded-for")?.trim();
  return value && value.length <= 45 && isIP(value) ? value : null;
}

export function coarseDevice(request: Request) {
  const ua = (request.headers.get("user-agent") ?? "").slice(0,512);
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /(?:Chrome|CriOS)\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Outro";
  const operatingSystem = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Macintosh|Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "Outro";
  return { browser, operatingSystem };
}

const requestIds=new WeakMap<Request,string>();
export function buildSecurityEvent(request: Request, actor: VerifiedActor | null, eventType: SecurityEventType, outcome: SecurityEvent["outcome"], path: SecurityPath) {
  const device = coarseDevice(request);
  let requestId=requestIds.get(request);
  if(!requestId){requestId=randomUUID();requestIds.set(request,requestId);}
  return { auth_user_id: actor?.authId ?? null, group_id: actor?.profile.groupId ?? null,
    event_type: eventType, outcome, source: eventType === "logout_requested" ? "client_reported" : "server",
    ip_address: trustedClientIp(request), browser: device.browser, operating_system: device.operatingSystem,
    path, request_id: requestId };
}

export async function recordSecurityEvent(request: Request, actor: VerifiedActor | null, eventType: SecurityEventType, outcome: SecurityEvent["outcome"], path: SecurityPath) {
  const client = securityAdminClient();
  if (!client) return false;
  try {
    const event = buildSecurityEvent(request,actor,eventType,outcome,path);
    // Bound denial-log volume as well as endpoint traffic, so logging cannot fill the database freely.
    const budget = await client.rpc("consume_security_budget", {p_key:`log:${actor?.authId ?? event.ip_address ?? "unknown"}`,p_limit:30});
    if (budget.error || budget.data !== true) return false;
    const { error } = await client.from("security_events").insert(event);
    if (error) console.error("security_audit_write_failed");
    return !error;
  } catch { console.error("security_audit_write_failed"); return false; }
}

const localBudgets = new Map<string,{count:number;minute:number}>();
export function consumeLocalBudget(key: string, limit: number, now=Date.now()) {
  const minute = Math.floor(now/60000);
  const stored = localBudgets.get(key);
  if (stored?.minute === minute) { if (stored.count >= limit) return false; stored.count++; return true; }
  if (localBudgets.size >= 2000) {
    for (const [id,budget] of localBudgets) if(budget.minute !== minute) localBudgets.delete(id);
    if(localBudgets.size >= 2000) return false;
  }
  localBudgets.set(key,{count:1,minute});return true;
}

export async function requestBudget(request: Request, kind: "login" | "ai" | "history" | "logout", actor?: VerifiedActor) {
  const limits = {login:10,ai:8,history:20,logout:20};
  const key = `${kind}:${actor?.authId ?? trustedClientIp(request) ?? "unknown"}`;
  if (!securityAuditEnabled()) return consumeLocalBudget(key,limits[kind]);
  const client = securityAdminClient();
  if (!client) throw new Error("security_configuration_missing");
  const result = await client.rpc("consume_security_budget",{p_key:key,p_limit:limits[kind]});
  if (result.error) throw new Error("security_budget_unavailable");
  return result.data === true;
}

export class RequestBodyError extends Error { constructor(public status:number) { super("invalid_request_body"); } }
export async function limitedJson(request: Request, maximum=8192): Promise<unknown> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new RequestBodyError(415);
  if (!request.body) throw new RequestBodyError(400);
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let total=0;
  try {
    while(true) { const result=await reader.read();if(result.done) break; total+=result.value.byteLength;if(total>maximum) {await reader.cancel();throw new RequestBodyError(413);}chunks.push(result.value); }
    const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    try {return JSON.parse(new TextDecoder().decode(bytes));}catch {throw new RequestBodyError(400);}
  } finally {reader.releaseLock();}
}

export function sameOriginRequest(request: Request) {
  const origin=request.headers.get("origin");
  if(!origin || request.headers.get("sec-fetch-site")==="cross-site")return false;
  try {return new URL(origin).origin===new URL(request.url).origin;}catch{return false;}
}
export function securityJson(body:unknown,status=200) { return Response.json(body,{status,headers:{"Cache-Control":"private, no-store","Pragma":"no-cache"}}); }
