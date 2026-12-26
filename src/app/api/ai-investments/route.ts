import { NextResponse, type NextRequest } from "next/server";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { AUTH_COOKIE, AUTH_USER_COOKIE } from "@/lib/auth";
import { aiFinancialAnalysisSchema, aiFinancialSummarySchema } from "@/lib/ai-financial-analysis";
import { resolveAppUser } from "@/lib/users";
import { limitedJson, recordSecurityEvent, requestBudget, RequestBodyError, verifyRequestActor } from "@/lib/server/security";

export const runtime = "nodejs";

const defaultModel = "gpt-5.1";

const systemPrompt = `
Voce e um assistente financeiro educacional para o EuroAP.
Responda sempre em portugues do Brasil.
Use somente os totais agregados recebidos. Nao solicite nem infira nomes, bancos, documentos, contas, cartoes ou historico de transacoes.
Produza conteudo educacional estruturado, sem prometer retorno, sem executar investimentos e sem recomendar acao, fundo, criptomoeda, corretora ou produto especifico.
Use apenas categorias genericas de organizacao financeira.
Inclua no campo cashParking uma orientacao pratica sobre onde deixar dinheiro parado por enquanto, sempre em categorias genericas e conservadoras de curto prazo.
Para cashParking, priorize liquidez, baixo risco, separacao da reserva de emergencia e verificacao de protecao/regulacao aplicavel; nao cite bancos, plataformas, corretoras, nomes de produtos, taxas ou rentabilidades atuais.
Se o saldo mensal for negativo, priorize equilibrar o orcamento antes de qualquer exemplo de alocacao.
Se a reserva de emergencia for insuficiente, priorize fortalecer a reserva.
Se houver dividas, destaque a organizacao e reducao de dividas antes de investimentos.
Nao invente taxas, rentabilidades atuais, indices, precos ou condicoes de mercado.
Os proximos passos devem ser curtos, aplicaveis e prudentes.
Inclua obrigatoriamente um disclaimer financeiro claro no campo disclaimer.
`.trim();

function jsonError(status: number, message: string) {
  return NextResponse.json({ error: message }, { status, headers:{"Cache-Control":"private, no-store"} });
}

function decodeCookieValue(value: string | undefined) {
  if (!value) {
    return undefined;
  }

  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function getLocalAuthUser(request: NextRequest) {
  if(process.env.NODE_ENV === "production" || process.env.NEXT_PUBLIC_AUTH_PROVIDER === "supabase") return null;
  const hasSession = request.cookies.get(AUTH_COOKIE)?.value === "active";

  if (!hasSession) {
    return null;
  }

  const email = decodeCookieValue(request.cookies.get(AUTH_USER_COOKIE)?.value);
  return email ? resolveAppUser(email) : null;
}

export async function POST(request: NextRequest) {
  const actor = await verifyRequestActor(request);
  const user = actor?.profile ?? getLocalAuthUser(request);

  if (!user) {
    await recordSecurityEvent(request,null,"api_denied","failure","/api/ai-investments");
    return jsonError(401, "Sessao invalida.");
  }

  if (user.role !== "master") {
    await recordSecurityEvent(request,actor,"api_denied","failure","/api/ai-investments");
    return jsonError(403, "Acesso nao autorizado.");
  }

  let rawBody: unknown;

  try {
    rawBody = await limitedJson(request,16384);
  } catch(error) {
    return jsonError(error instanceof RequestBodyError?error.status:400, "Solicitacao invalida.");
  }

  const body = aiFinancialSummarySchema.safeParse(rawBody);

  if (!body.success) {
    return jsonError(400, "Solicitacao invalida.");
  }
  try {
    if(!await requestBudget(request,"ai",actor??undefined)) {
      await recordSecurityEvent(request,actor,"rate_limited","failure","/api/ai-investments");
      return jsonError(429,"Limite de análises atingido. Aguarde um minuto.");
    }
  } catch {return jsonError(503,"Proteção do serviço temporariamente indisponível.");}

  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return jsonError(500, "Assistente indisponivel no momento.");
  }

  const openai = new OpenAI({ apiKey });
  const model = process.env.OPENAI_MODEL?.trim() || defaultModel;

  try {
    await recordSecurityEvent(request,actor,"ai_requested","info","/api/ai-investments");
    const response = await openai.responses.parse({
      model,
      instructions: systemPrompt,
      input: JSON.stringify({
        contexto: "Resumo financeiro agregado ja calculado pelo EuroAP.",
        dados: body.data
      }),
      text: {
        format: zodTextFormat(aiFinancialAnalysisSchema, "financial_analysis")
      },
      store: false,
      reasoning: { effort: "low" },
      background: false,
      parallel_tool_calls: false,
      max_output_tokens: 1800
    });

    if (!response.output_parsed) {
      await recordSecurityEvent(request,actor,"ai_failed","failure","/api/ai-investments");
      return jsonError(500, "Nao foi possivel gerar a analise.");
    }

    await recordSecurityEvent(request,actor,"ai_completed","success","/api/ai-investments");
    return NextResponse.json({ analysis: response.output_parsed },{headers:{"Cache-Control":"private, no-store"}});
  } catch (error) {
    console.error("AI financial analysis failed", {status:error instanceof OpenAI.APIError?error.status:undefined});
    await recordSecurityEvent(request,actor,"ai_failed","failure","/api/ai-investments");
    return jsonError(500, "Nao foi possivel gerar a analise.");
  }
}
