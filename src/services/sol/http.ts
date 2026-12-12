/**
 * Porta de entrada da API da Sol (`/api/sol`). O middleware deixa essas rotas
 * passarem sem sessão: cada uma **precisa** passar por `responder`.
 *
 * Cada token é preso a um espaço, em pares do ambiente com o mesmo sufixo:
 * `SOL_TOKEN_HASH` + `SOL_ESPACO_ID` (o pessoal), `SOL_TOKEN_HASH_PUSH` +
 * `SOL_ESPACO_ID_PUSH`… O cliente nunca escolhe o espaço: ele vem do token.
 * Sem nenhum par no ambiente, a API fica desligada.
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

// Em memória: há uma única instância do app. Cada token tem a sua cota, e a
// tentativa sem token válido tem uma à parte, para um estranho não conseguir
// esgotar a da Sol.
const janelas = new Map<string, number[]>();
const LIMITE_VALIDA = 60;
const LIMITE_INVALIDA = 20;

function dentroDoLimite(chave: string, limite: number): boolean {
  const agora = Date.now();
  const janela = janelas.get(chave) ?? [];
  while (janela.length > 0 && agora - janela[0] > 60_000) janela.shift();
  janelas.set(chave, janela);
  if (janela.length >= limite) return false;
  janela.push(agora);
  return true;
}

type TokenConfigurado = { sufixo: string; hash: Buffer; espacoId: string };

/** Pares válidos do ambiente. Par incompleto ou malformado é ignorado. */
function tokensConfigurados(): TokenConfigurado[] {
  const tokens: TokenConfigurado[] = [];
  for (const [chave, valor] of Object.entries(process.env)) {
    const sufixo = /^SOL_TOKEN_HASH(_[A-Z0-9]+)?$/.exec(chave)?.[1] ?? (chave === "SOL_TOKEN_HASH" ? "" : null);
    if (sufixo === null) continue;
    const hash = valor?.trim().toLowerCase() ?? "";
    const espacoId = process.env[`SOL_ESPACO_ID${sufixo}`]?.trim();
    if (!/^[0-9a-f]{64}$/.test(hash) || !espacoId) continue;
    tokens.push({ sufixo, hash: Buffer.from(hash, "hex"), espacoId });
  }
  return tokens;
}

function tokenDoPedido(request: Request): TokenConfigurado | null {
  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  const recebido = createHash("sha256").update(token).digest();
  // Compara com todos, sem parar no primeiro, para o tempo não revelar nada.
  let achado: TokenConfigurado | null = null;
  for (const configurado of tokensConfigurados()) {
    if (timingSafeEqual(recebido, configurado.hash) && !achado) achado = configurado;
  }
  return achado;
}

/** O token é preso a um espaço — o cliente nunca escolhe qual. */
async function autenticar(request: Request): Promise<string> {
  const token = tokenDoPedido(request);
  if (!token) {
    if (!dentroDoLimite("invalida", LIMITE_INVALIDA)) {
      throw new ErroDaApi(429, "Muitas tentativas. Aguarde um minuto.");
    }
    throw new ErroDaApi(401, "Acesso não autorizado.");
  }
  if (!dentroDoLimite(`valida${token.sufixo}`, LIMITE_VALIDA)) {
    throw new ErroDaApi(429, "Muitas requisições. Aguarde um minuto.");
  }

  const espaco = await db.empresa.findUnique({ where: { id: token.espacoId } });
  // O token sem sufixo nasceu preso ao espaço pessoal: continua só nele.
  if (!espaco || !espaco.ativa || (token.sufixo === "" && espaco.tipo !== "PESSOA_FISICA")) {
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
