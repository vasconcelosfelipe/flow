/**
 * Contas a pagar e a receber pela Sol ("compromissos"). São as mesmas
 * pendências da tela: `Movimentacao` PENDENTE com `dataVencimento`, série por
 * `grupoParcelamento`. As que ela cria ganham `criadoPor: "SOL"`.
 *
 * Decisões do Felipe (16/12/2026): a Sol pode alterar e cancelar qualquer
 * pendência em aberto, inclusive as lançadas na tela; nunca apaga. Na baixa,
 * vale o que saiu do banco, na mesma categoria, e o previsto fica guardado em
 * `valorPrevistoCentavos` (ver `baixaPeloValorDoBanco` no núcleo).
 * Tudo o que ela faz aqui fica em `AcaoSol`.
 *
 * Contrato: `Sol-Agent/docs/API-SOL-COMPROMISSOS.md`.
 */
import type { Prisma } from "@prisma/client";
import { addDays, addMonths, addWeeks } from "date-fns";

import { db } from "@/lib/db";
import { ErroDaApi } from "@/services/sol/http";

const DIA_MS = 86_400_000;
const LIMITE_EM_24H = 100;
const MAXIMO_DE_VEZES = 60;
const MAXIMO_LISTADO = 200;

const dia = (data: Date) => data.toISOString().slice(0, 10);
/** Hoje no calendário de Brasília, como meia-noite UTC. */
const hoje = () => new Date(`${dia(new Date(Date.now() - 3 * 3_600_000))}T00:00:00.000Z`);

/** Ainda não paga, fora de cartão (compra no cartão já nasce paga). */
export const PENDENCIA_ABERTA = {
  status: "PENDENTE",
  data: null,
  transferenciaId: null,
  divisaoId: null,
  conta: { tipo: { not: "CARTAO" } },
} satisfies Prisma.MovimentacaoWhereInput;

const incluir = {
  categoria: { select: { id: true, nome: true } },
  conta: { select: { id: true, nome: true } },
  contato: { select: { id: true, nome: true } },
} satisfies Prisma.MovimentacaoInclude;

type Compromisso = Prisma.MovimentacaoGetPayload<{ include: typeof incluir }>;

export function compromissoParaApi(m: Compromisso) {
  const vencimento = m.dataVencimento ?? m.dataCompetencia;
  return {
    id: m.id,
    tipo: m.tipo,
    descricao: m.descricao,
    valor_centavos: m.valorCentavos,
    vencimento: dia(vencimento),
    vencido: vencimento < hoje(),
    categoria: m.categoria,
    conta: m.conta,
    contato: m.contato,
    serie: m.grupoParcelamento
      ? { id: m.grupoParcelamento, numero: m.numeroParcela, total: m.totalParcelas }
      : null,
    criado_pela_sol: m.criadoPor === "SOL",
  };
}

// ── leitura do corpo ────────────────────────────────────────────────────────

function lerObjeto(corpo: unknown, aceitos: string[]): Record<string, unknown> {
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) {
    throw new ErroDaApi(400, "Envie um objeto JSON.");
  }
  const estranho = Object.keys(corpo).find((chave) => !aceitos.includes(chave));
  if (estranho) throw new ErroDaApi(400, `Campo desconhecido: ${estranho}. Use: ${aceitos.join(", ")}.`);
  return corpo as Record<string, unknown>;
}

function lerDia(valor: unknown, nome: string): Date {
  const texto = typeof valor === "string" ? valor : "";
  const data = new Date(`${texto}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto) || Number.isNaN(+data) || dia(data) !== texto) {
    throw new ErroDaApi(400, `Envie ${nome} no formato AAAA-MM-DD.`);
  }
  const distancia = (+data - +hoje()) / DIA_MS;
  if (distancia < -366 || distancia > 5 * 366) {
    throw new ErroDaApi(400, `${nome} precisa estar entre um ano atrás e cinco anos à frente.`);
  }
  return data;
}

function lerValor(valor: unknown): number {
  if (typeof valor !== "number" || !Number.isInteger(valor) || valor <= 0 || valor > 100_000_000) {
    throw new ErroDaApi(400, "valor_centavos é um número inteiro de centavos, maior que zero.");
  }
  return valor;
}

function lerDescricao(valor: unknown): string {
  const texto = typeof valor === "string" ? valor.trim().replace(/\s+/g, " ") : "";
  if (texto.length < 2 || texto.length > 120) {
    throw new ErroDaApi(400, "A descrição precisa ter de 2 a 120 caracteres.");
  }
  return texto;
}

function lerBooleano(valor: unknown, nome: string): boolean {
  if (valor === undefined) return false;
  if (typeof valor !== "boolean") throw new ErroDaApi(400, `${nome} é true ou false.`);
  return valor;
}

const PASSO = {
  SEMANAL: (data: Date, i: number) => addWeeks(data, i),
  QUINZENAL: (data: Date, i: number) => addDays(data, 14 * i),
  MENSAL: (data: Date, i: number) => addMonths(data, i),
} as const;

function lerRepeticao(valor: unknown) {
  if (valor === undefined || valor === null) return { passo: PASSO.MENSAL, vezes: 1 };
  const r = lerObjeto(valor, ["frequencia", "vezes"]);
  const frequencia = r.frequencia;
  if (frequencia !== "SEMANAL" && frequencia !== "QUINZENAL" && frequencia !== "MENSAL") {
    throw new ErroDaApi(400, "repetir.frequencia é SEMANAL, QUINZENAL ou MENSAL.");
  }
  const vezes = r.vezes;
  if (typeof vezes !== "number" || !Number.isInteger(vezes) || vezes < 1 || vezes > MAXIMO_DE_VEZES) {
    throw new ErroDaApi(400, `repetir.vezes vai de 1 a ${MAXIMO_DE_VEZES}.`);
  }
  return { passo: PASSO[frequencia], vezes };
}

// ── rotas ───────────────────────────────────────────────────────────────────

/** `POST /compromissos`: uma conta a pagar/receber ou uma série. */
export async function criarCompromissos(empresaId: string, corpo: unknown) {
  const o = lerObjeto(corpo, [
    "tipo",
    "descricao",
    "valor_centavos",
    "vencimento",
    "categoria_id",
    "conta_id",
    "contato_id",
    "repetir",
  ]);
  const tipo = o.tipo;
  if (tipo !== "DESPESA" && tipo !== "RECEITA") throw new ErroDaApi(400, "tipo é DESPESA ou RECEITA.");
  const descricao = lerDescricao(o.descricao);
  const valorCentavos = lerValor(o.valor_centavos);
  const vencimento = lerDia(o.vencimento, "vencimento");
  const { passo, vezes } = lerRepeticao(o.repetir);

  if (typeof o.categoria_id !== "string" || !o.categoria_id) throw new ErroDaApi(400, "Envie categoria_id.");
  const categoria = await db.categoria.findFirst({ where: { id: o.categoria_id, empresaId, ativa: true } });
  if (!categoria) throw new ErroDaApi(400, "Categoria não encontrada.");
  if (categoria.tipo !== tipo) throw new ErroDaApi(400, "A categoria é de outro tipo (receita ou despesa).");

  let contaId: string;
  if (o.conta_id !== undefined) {
    if (typeof o.conta_id !== "string") throw new ErroDaApi(400, "conta_id inválido.");
    const conta = await db.conta.findFirst({ where: { id: o.conta_id, empresaId, ativa: true } });
    if (!conta) throw new ErroDaApi(400, "Conta não encontrada.");
    if (conta.tipo === "CARTAO") {
      throw new ErroDaApi(400, "Conta a pagar não vai em cartão: compra no cartão já entra pelo banco.");
    }
    contaId = conta.id;
  } else {
    // A baixa leva o lançamento para a conta de onde o dinheiro saiu de fato.
    const padrao = await db.conta.findFirst({
      where: { empresaId, ativa: true, tipo: { not: "CARTAO" } },
      orderBy: [{ tipo: "asc" }, { criadoEm: "asc" }],
    });
    if (!padrao) throw new ErroDaApi(400, "O espaço não tem conta para lançar. Envie conta_id.");
    contaId = padrao.id;
  }

  let contatoId: string | null = null;
  if (o.contato_id !== undefined && o.contato_id !== null) {
    if (typeof o.contato_id !== "string") throw new ErroDaApi(400, "contato_id inválido.");
    const contato = await db.contato.findFirst({ where: { id: o.contato_id, empresaId, ativo: true } });
    if (!contato) throw new ErroDaApi(400, "Contato não encontrado.");
    contatoId = contato.id;
  }

  const criados = await db.$transaction(async (tx) => {
    const recentes = await tx.acaoSol.count({
      where: {
        empresaId,
        escolha: { path: ["acao"], equals: "criar_compromisso" },
        criadaEm: { gte: new Date(Date.now() - DIA_MS) },
      },
    });
    if (recentes >= LIMITE_EM_24H) {
      throw new ErroDaApi(429, `Limite de ${LIMITE_EM_24H} lançamentos de compromisso por dia atingido.`);
    }

    const grupo = vezes > 1 ? crypto.randomUUID() : null;
    const lista: Compromisso[] = [];
    for (let i = 0; i < vezes; i++) {
      const venc = passo(vencimento, i);
      lista.push(
        await tx.movimentacao.create({
          data: {
            empresaId,
            contaId,
            categoriaId: categoria.id,
            contatoId,
            descricao,
            tipo,
            valorCentavos,
            status: "PENDENTE",
            data: null,
            dataVencimento: venc,
            dataCompetencia: venc,
            criadoPor: "SOL",
            ...(grupo && {
              grupoParcelamento: grupo,
              numeroParcela: i + 1,
              totalParcelas: vezes,
              recorrente: true,
            }),
          },
          include: incluir,
        }),
      );
    }

    await tx.acaoSol.create({
      data: {
        empresaId,
        escolha: { acao: "criar_compromisso", ...o } as Prisma.InputJsonValue,
        desfazer: { criadas: lista.map((m) => m.id) },
      },
    });
    return lista;
  });

  return { compromissos: criados.map(compromissoParaApi) };
}

/** `GET /compromissos`: os abertos, vencidos ou não, por vencimento. */
export async function listarCompromissos(empresaId: string, params: URLSearchParams) {
  const aceitos = ["situacao", "de", "ate"];
  const estranho = [...params.keys()].find((chave) => !aceitos.includes(chave));
  if (estranho) throw new ErroDaApi(400, `Parâmetro desconhecido. Use: ${aceitos.join(", ")}.`);
  const situacao = params.get("situacao") ?? "ABERTO";
  if (situacao !== "ABERTO") throw new ErroDaApi(400, "situacao só aceita ABERTO.");
  const de = params.get("de") ? lerDia(params.get("de"), "de") : undefined;
  const ate = params.get("ate") ? lerDia(params.get("ate"), "ate") : undefined;
  if (de && ate && de > ate) throw new ErroDaApi(400, "de precisa vir antes de ate.");

  const where: Prisma.MovimentacaoWhereInput = {
    empresaId,
    ...PENDENCIA_ABERTA,
    ...((de || ate) && { dataVencimento: { gte: de, lte: ate } }),
  };
  const [total, lista] = await Promise.all([
    db.movimentacao.count({ where }),
    db.movimentacao.findMany({
      where,
      include: incluir,
      orderBy: [{ dataVencimento: "asc" }, { numeroParcela: "asc" }],
      take: MAXIMO_LISTADO,
    }),
  ]);
  return { total, compromissos: lista.map(compromissoParaApi) };
}

/** A pendência pedida e, com `daqui_pra_frente`, as seguintes da série ainda em aberto. */
async function alvos(empresaId: string, id: string, daquiPraFrente: boolean) {
  const mov = await db.movimentacao.findFirst({ where: { id, empresaId } });
  if (!mov) throw new ErroDaApi(404, "Compromisso não encontrado.");
  const aberta = await db.movimentacao.findFirst({ where: { id, empresaId, ...PENDENCIA_ABERTA } });
  if (!aberta) throw new ErroDaApi(409, "Este compromisso não está em aberto (já pago, cancelado ou no cartão).");
  if (!daquiPraFrente || !mov.grupoParcelamento || !mov.numeroParcela) return [aberta];
  const seguintes = await db.movimentacao.findMany({
    where: {
      empresaId,
      ...PENDENCIA_ABERTA,
      grupoParcelamento: mov.grupoParcelamento,
      numeroParcela: { gt: mov.numeroParcela },
    },
    orderBy: { numeroParcela: "asc" },
  });
  return [aberta, ...seguintes];
}

/** `PATCH /compromissos/{id}`: valor, vencimento ou descrição de um aberto. */
export async function alterarCompromisso(empresaId: string, id: string, corpo: unknown) {
  const o = lerObjeto(corpo, ["valor_centavos", "vencimento", "descricao", "daqui_pra_frente"]);
  const valorCentavos = o.valor_centavos !== undefined ? lerValor(o.valor_centavos) : undefined;
  const vencimento = o.vencimento !== undefined ? lerDia(o.vencimento, "vencimento") : undefined;
  const descricao = o.descricao !== undefined ? lerDescricao(o.descricao) : undefined;
  if (valorCentavos === undefined && !vencimento && descricao === undefined) {
    throw new ErroDaApi(400, "Envie valor_centavos, vencimento ou descricao.");
  }
  const lista = await alvos(empresaId, id, lerBooleano(o.daqui_pra_frente, "daqui_pra_frente"));
  // Novo vencimento na primeira; as seguintes andam o mesmo número de dias.
  const atual = lista[0].dataVencimento ?? lista[0].dataCompetencia;
  const deslocamento = vencimento ? +vencimento - +atual : 0;

  const alterados = await db.$transaction(async (tx) => {
    const feitos: Compromisso[] = [];
    for (const m of lista) {
      const venc = new Date(+(m.dataVencimento ?? m.dataCompetencia) + deslocamento);
      const { count } = await tx.movimentacao.updateMany({
        where: { id: m.id, empresaId, ...PENDENCIA_ABERTA, atualizadoEm: m.atualizadoEm },
        data: {
          ...(valorCentavos !== undefined && { valorCentavos }),
          ...(descricao !== undefined && { descricao }),
          ...(vencimento && { dataVencimento: venc, dataCompetencia: venc }),
        },
      });
      if (count !== 1) throw new ErroDaApi(409, "O compromisso mudou enquanto era alterado. Tente de novo.");
      feitos.push(await tx.movimentacao.findUniqueOrThrow({ where: { id: m.id }, include: incluir }));
    }
    await tx.acaoSol.create({
      data: {
        empresaId,
        escolha: { acao: "alterar_compromisso", id, ...o } as Prisma.InputJsonValue,
        desfazer: {
          antes: lista.map((m) => ({
            id: m.id,
            valorCentavos: m.valorCentavos,
            descricao: m.descricao,
            dataVencimento: m.dataVencimento?.toISOString() ?? null,
            dataCompetencia: m.dataCompetencia.toISOString(),
          })),
        },
      },
    });
    return feitos;
  });
  return { compromissos: alterados.map(compromissoParaApi) };
}

/** `POST /compromissos/{id}/cancelar`: fica no histórico como cancelado. */
export async function cancelarCompromisso(empresaId: string, id: string, corpo: unknown) {
  const o = lerObjeto(corpo ?? {}, ["daqui_pra_frente"]);
  const lista = await alvos(empresaId, id, lerBooleano(o.daqui_pra_frente, "daqui_pra_frente"));
  await db.$transaction(async (tx) => {
    const { count } = await tx.movimentacao.updateMany({
      where: { id: { in: lista.map((m) => m.id) }, empresaId, ...PENDENCIA_ABERTA },
      data: { status: "CANCELADO" },
    });
    if (count !== lista.length) throw new ErroDaApi(409, "O compromisso mudou enquanto era cancelado. Tente de novo.");
    await tx.acaoSol.create({
      data: {
        empresaId,
        escolha: { acao: "cancelar_compromisso", id, ...o } as Prisma.InputJsonValue,
        desfazer: { canceladas: lista.map((m) => m.id) },
      },
    });
  });
  return { cancelados: lista.map((m) => m.id) };
}

// ── candidatos para a caixa de entrada ──────────────────────────────────────

/** Pendências em aberto do espaço, para procurar candidatos. */
export function pendenciasAbertas(empresaId: string) {
  return db.movimentacao.findMany({ where: { empresaId, ...PENDENCIA_ABERTA }, include: incluir });
}

/**
 * Até 3 pendências que podem ser este pagamento: mesmo tipo, valor a até 25%
 * ou R$ 50 do previsto (o que for maior) e pago de 10 dias antes a 45 dias
 * depois do vencimento. As de valor mais próximo primeiro; empatadas, a mais
 * antiga (duas semanas da doméstica abertas: baixa a primeira).
 */
export function candidatosDe(
  item: { tipo: string; valorCentavos: number; data: Date },
  abertas: Compromisso[],
  excetoId?: string,
) {
  return abertas
    .filter((m) => m.tipo === item.tipo && m.id !== excetoId)
    .map((m) => {
      const vencimento = m.dataVencimento ?? m.dataCompetencia;
      return {
        m,
        vencimento,
        diferenca: item.valorCentavos - m.valorCentavos,
        dias: Math.round((+item.data - +vencimento) / DIA_MS),
      };
    })
    .filter(
      (c) =>
        Math.abs(c.diferenca) <= Math.max(Math.round(c.m.valorCentavos * 0.25), 5000) &&
        c.dias >= -10 &&
        c.dias <= 45,
    )
    .sort((a, b) => Math.abs(a.diferenca) - Math.abs(b.diferenca) || +a.vencimento - +b.vencimento)
    .slice(0, 3)
    .map(({ m, vencimento, diferenca, dias }) => ({
      id: m.id,
      descricao: m.descricao,
      previsto_centavos: m.valorCentavos,
      vencimento: dia(vencimento),
      diferenca_centavos: diferenca,
      dias_de_diferenca: dias,
      categoria: m.categoria,
      conta: m.conta,
      serie: m.grupoParcelamento ? { numero: m.numeroParcela, total: m.totalParcelas } : null,
    }));
}
