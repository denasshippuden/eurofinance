import { timingSafeEqual } from "node:crypto";
import { securityAdminClient, securityJson } from "@/lib/server/security";

export const runtime="nodejs";
export async function GET(request:Request) {
  const secret=process.env.CRON_SECRET;
  if(!secret || secret.length<32)return securityJson({error:"Manutenção não configurada."},503);
  const actual=Buffer.from(request.headers.get("authorization")??"");
  const expected=Buffer.from(`Bearer ${secret}`);
  if(actual.length!==expected.length || !timingSafeEqual(actual,expected))return securityJson({error:"Não autorizado."},401);
  const client=securityAdminClient();
  if(!client)return securityJson({error:"Auditoria não configurada."},503);
  try {
    const result=await client.rpc("purge_expired_security_events");
    if(result.error)return securityJson({error:"Manutenção temporariamente indisponível."},503);
    return securityJson({ok:true,removed:result.data});
  } catch {return securityJson({error:"Manutenção temporariamente indisponível."},503);}
}
