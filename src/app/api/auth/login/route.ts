import { z } from "zod";
import { loadSupabaseAuthUser } from "@/lib/supabase/profile";
import { createAuthClient, createLoginAuthClient, limitedJson, recordSecurityEvent, requestBudget, RequestBodyError, sameOriginRequest, securityJson } from "@/lib/server/security";

export const runtime="nodejs";
const credentials=z.object({email:z.email().max(320),password:z.string().min(6).max(4096)}).strict();

export async function POST(request:Request) {
  if(process.env.NEXT_PUBLIC_AUTH_PROVIDER!=="supabase")return securityJson({error:"Autenticação indisponível neste ambiente."},503);
  if(!sameOriginRequest(request))return securityJson({error:"Origem da solicitação não autorizada."},403);
  try {if(!await requestBudget(request,"login")) {await recordSecurityEvent(request,null,"rate_limited","failure","/api/auth/login");return securityJson({error:"Muitas tentativas. Aguarde um minuto e tente novamente."},429);}}
  catch {return securityJson({error:"A proteção de acesso está indisponível. Tente novamente mais tarde."},503);}
  let input:unknown;
  try {input=await limitedJson(request);}catch(error){return securityJson({error:"Solicitação inválida."},error instanceof RequestBodyError?error.status:400);}
  const parsed=credentials.safeParse(input);
  if(!parsed.success)return securityJson({error:"Confira o email e a senha."},400);
  try {
    const client=createLoginAuthClient(request);
    if(!client)return securityJson({error:"Acesso indisponível no momento."},503);
    const {data,error}=await client.auth.signInWithPassword(parsed.data);
    if(error || !data.user || !data.session) {
      await recordSecurityEvent(request,null,"login_failure","failure","/api/auth/login");
      return securityJson({error:"Não foi possível entrar. Confira suas credenciais e tente novamente."},401);
    }
    const profileClient=createAuthClient(data.session.access_token);
    const profile=profileClient?await loadSupabaseAuthUser(profileClient,data.user).catch(() => null):null;
    if(!profile) {
      await client.auth.signOut({scope:"local"});
      await recordSecurityEvent(request,null,"login_failure","failure","/api/auth/login");
      return securityJson({error:"Não foi possível entrar. Confira seu acesso com o responsável pelo sistema."},403);
    }
    await recordSecurityEvent(request,{authId:data.user.id,profile},"login_success","success","/api/auth/login");
    // These are delivered only to the same-origin browser to establish the Supabase session.
    // They are never inserted into security_events or written to application logs.
    return securityJson({user:profile,session:{access_token:data.session.access_token,refresh_token:data.session.refresh_token}});
  } catch {return securityJson({error:"Não foi possível conectar. Tente novamente."},503);}
}
