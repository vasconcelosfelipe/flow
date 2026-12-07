/**
 * Porta de entrada da API da Sol (`/api/sol`). O middleware deixa essas rotas
 * passarem sem sessão: cada uma **precisa** passar por `responder`.
 *
 * Sem `SOL_TOKEN_HASH` e `SOL_ESPACO_ID` no ambiente, a API fica desligada.
 */
import { createHash, timingSafeEqual } from "node:crypto";

import { db } from "@/lib/db";

export class ErroDaApi extends Error {
  constructor(
    readonly status: number,
    mensagem: string,
    /** Campos que acompanham o erro na resposta. */
    readonly dados?: object,
  ) {
    super(mensagem);
  }
}

// Em memória: há uma única instância do app. Tentativa sem token válido tem
// contagem própria, para um estranho não conseguir esgotar a cota da Sol.
const janelas = { valida: [] as number[], invalida: [] as number[] };
const LIMITES = { valida: 60, invalida: 20 };

function dentroDoLimite(tipo: keyof typeof janelas): boolean {
  const agora = Date.now();
  const janela = janelas[tipo];
  while (janela.length > 0 && agora - janela[0] > 60_000) janela.shift();
  if (janela.length >= LIMITES[tipo]) return false;
  janela.push(agora);
  return true;
}

function tokenConfere(request: Request): boolean {
  const esperado = process.env.SOL_TOKEN_HASH?.trim().toLowerCase() ?? "";
  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!/^[0-9a-f]{64}$/.test(esperado) || !token) return false;
  return timingSafeEqual(createHash("sha256").update(token).digest(), Buffer.from(esperado, "hex"));
}

/** O token é preso a um espaço pessoal — o cliente nunca escolhe qual. */
async function autenticar(request: Request): Promise<string> {
  if (!tokenConfere(request)) {
    if (!dentroDoLimite("invalida")) throw new ErroDaApi(429, "Muitas tentativas. Aguarde um minuto.");
    throw new ErroDaApi(401, "Acesso não autorizado.");
  }
  if (!dentroDoLimite("valida")) throw new ErroDaApi(429, "Muitas requisições. Aguarde um minuto.");

  const id = process.env.SOL_ESPACO_ID?.trim();
  const espaco = id ? await db.empresa.findUnique({ where: { id } }) : null;
  if (!espaco || !espaco.ativa || espaco.tipo !== "PESSOA_FISICA") {
    throw new ErroDaApi(401, "Acesso não autorizado.");
  }
  return espaco.id;
}

export async function responder(
  request: Request,
  atender: (empresaId: string) => Promise<object>,
  status = 200,
): Promise<Response> {
  const cabecalhos = { "Cache-Control": "no-store" };
  try {
    const empresaId = await autenticar(request);
    return Response.json(await atender(empresaId), { status, headers: cabecalhos });
  } catch (erro) {
    if (erro instanceof ErroDaApi) {
      return Response.json(
        { erro: erro.message, ...erro.dados },
        { status: erro.status, headers: cabecalhos },
      );
    }
    console.error("[api-sol] falha:", erro);
    return Response.json({ erro: "Falha interna no Flow." }, { status: 500, headers: cabecalhos });
  }
}
