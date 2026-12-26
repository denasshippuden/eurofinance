import { SECURITY_RETENTION_DAYS } from "@/lib/security-events";
import { isPlatformSecurityAdmin, recordSecurityEvent, requestBudget, securityAdminClient, securityJson, verifyRequestActor } from "@/lib/server/security";

export const runtime="nodejs";
export async function GET(request:Request) {
  const actor=await verifyRequestActor(request);
  if(!actor)return securityJson({error:"Sessão inválida."},401);
  const platformAdmin=isPlatformSecurityAdmin(actor);
  const platform=new URL(request.url).searchParams.get("scope")==="platform";
  if(platform&&!platformAdmin)return securityJson({error:"Acesso restrito ao responsável de segurança."},403);
  const client=securityAdminClient();
  if(!client)return securityJson({configured:false,platformAdmin,retentionDays:SECURITY_RETENTION_DAYS,events:[]});
  try {
    if(!await requestBudget(request,"history",actor))return securityJson({error:"Aguarde um minuto antes de consultar novamente."},429);
    let query=client.from("security_events").select("id,occurred_at,auth_user_id,group_id,event_type,outcome,source,ip_address,browser,operating_system,path,request_id").gte("occurred_at",new Date(Date.now()-SECURITY_RETENTION_DAYS*86400000).toISOString()).order("occurred_at",{ascending:false}).limit(50);
    if(!platform)query=query.eq("auth_user_id",actor.authId);
    const {data,error}=await query;
    if(error)return securityJson({error:"O histórico não está disponível. Confira a instalação da auditoria."},503);
    await recordSecurityEvent(request,actor,"audit_viewed","info","/api/security-events");
    return securityJson({configured:true,platformAdmin,retentionDays:SECURITY_RETENTION_DAYS,events:data??[]});
  } catch {return securityJson({error:"O histórico está temporariamente indisponível."},503);}
}

export async function POST(request:Request) {
  // No arbitrary client events or metadata: this endpoint only records a logout request.
  const actor=await verifyRequestActor(request);
  if(!actor)return securityJson({error:"Sessão inválida."},401);
  try {
    if(!await requestBudget(request,"logout",actor))return securityJson({error:"Limite de solicitações atingido."},429);
    await recordSecurityEvent(request,actor,"logout_requested","info","/api/security-events");
    return new Response(null,{status:204,headers:{"Cache-Control":"private, no-store"}});
  } catch {return securityJson({error:"Registro temporariamente indisponível."},503);}
}
