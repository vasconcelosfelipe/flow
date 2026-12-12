/**
 * Leitura da caixa de entrada do banco. Recalcula os casamentos a cada visita,
 * porque dependem do que já foi lançado desde a última.
 */
import { formatarData } from "@/lib/dates";
import { db } from "@/lib/db";
import type { CaixaDeEntrada, ContaDaCaixa, EstadoDaSincronizacao } from "@/services/banco/dto";
import {
  cartaoPagoPor,
  faturasDosCartoes,
  faturasEmFoco,
  mesDaFatura,
  textoDaFatura,
} from "@/services/banco/faturas";
import { sugerirTransferencias, type Ponta } from "@/services/banco/transferencias";
import { casar } from "@/services/importacao/casamento";
import type { LinhaImportacao } from "@/services/importacao/dto";
import { mapearMovimentacao } from "@/services/movimentacoes/index";

const aguardando = { situacao: "AGUARDANDO", removidoEm: null } as const;

/** O espaço tem integração com banco? Só o sincronizador cria esses registros. */
export async function temBanco(empresaId: string): Promise<boolean> {
  const [contas, execucoes] = await Promise.all([
    db.contaBanco.count({ where: { empresaId } }),
    db.sincronizacao.count({ where: { empresaId } }),
  ]);
  return contas + execucoes > 0;
}

export async function contarAguardando(empresaId: string): Promise<number> {
  return db.lancamentoBanco.count({
    where: { ...aguardando, contaBanco: { empresaId, conta: { ativa: true } } },
  });
}

/** Conta ligada por extrato OFX enviado pela Sol, não pela Pluggy. */
export const ehPorExtrato = (v: { pluggyContaId: string }) => v.pluggyContaId.startsWith("ofx:");

/** O espaço tem alguma conta lida pela Pluggy? Só aí existe "Atualizar agora". */
export async function temPluggy(empresaId: string): Promise<boolean> {
  const contas = await db.contaBanco.count({
    where: { empresaId, NOT: { pluggyContaId: { startsWith: "ofx:" } } },
  });
  return contas > 0;
}

export async function estadoDaSincronizacao(empresaId: string): Promise<EstadoDaSincronizacao> {
  const [emAndamento, ultima, ultimaBoa, pelaPluggy] = await Promise.all([
    db.sincronizacao.count({ where: { empresaId, situacao: { in: ["PEDIDA", "RODANDO"] } } }),
    db.sincronizacao.findFirst({
      where: { empresaId, situacao: { in: ["OK", "ERRO"] } },
      orderBy: { criadaEm: "desc" },
    }),
    db.sincronizacao.findFirst({
      where: { empresaId, situacao: "OK" },
      orderBy: { criadaEm: "desc" },
    }),
    temPluggy(empresaId),
  ]);
  return {
    pelaPluggy,
    emAndamento: emAndamento > 0,
    ultimaEm: ultima?.terminadaEm ?? null,
    falhou: ultima?.situacao === "ERRO",
    mensagens: ultima?.mensagem?.split("\n") ?? [],
    atrasada: !!ultima && (!ultimaBoa || Date.now() - ultimaBoa.criadaEm.getTime() > 36 * 3_600_000),
  };
}

export async function montarCaixa(empresaId: string): Promise<CaixaDeEntrada> {
  const incluir = { categoria: true, conta: true, contato: true } as const;
  const [vinculos, sincronizacao, avisos, daSol] = await Promise.all([
    db.contaBanco.findMany({
      where: { empresaId, conta: { ativa: true } },
      include: {
        conta: {
          include: {
            movimentacoes: {
              where: { status: { in: ["PAGO", "CONCILIADO"] } },
              select: { tipo: true, valorCentavos: true },
            },
          },
        },
        lancamentos: { where: aguardando, orderBy: [{ data: "asc" }, { criadoEm: "asc" }] },
      },
      orderBy: { criadoEm: "asc" },
    }),
    estadoDaSincronizacao(empresaId),
    db.lancamentoBanco.findMany({
      where: { aviso: { not: null }, contaBanco: { empresaId } },
      include: { contaBanco: { include: { conta: { select: { nome: true } } } } },
      orderBy: { data: "desc" },
    }),
    db.lancamentoBanco.findMany({
      where: {
        contaBanco: { empresaId },
        confirmadoPor: "SOL",
        situacao: "CONFIRMADO",
        atualizadoEm: { gte: new Date(Date.now() - 7 * 86_400_000) },
      },
      include: {
        contaBanco: { include: { conta: { select: { nome: true } } } },
        movimentacao: { include: { categoria: true } },
      },
      orderBy: { atualizadoEm: "desc" },
      take: 50,
    }),
  ]);

  const extratosDaSol = await db.importacao.findMany({
    where: { empresaId, origem: "sol", criadoEm: { gte: new Date(Date.now() - 7 * 86_400_000) } },
    orderBy: { criadoEm: "desc" },
    take: 20,
  });
  const criadas = await db.acaoSol.findMany({
    where: {
      empresaId,
      categoriaCriadaId: { not: null },
      criadaEm: { gte: new Date(Date.now() - 7 * 86_400_000) },
    },
    select: { categoriaCriadaId: true },
  });
  const categoriasDaSol = await db.categoria.findMany({
    where: { empresaId, ativa: true, id: { in: criadas.map((a) => a.categoriaCriadaId!) } },
    orderBy: { nome: "asc" },
    select: { nome: true },
  });

  const nomeDaConta = new Map(vinculos.map((v) => [v.contaId, v.conta.nome]));
  const faturas = await faturasDosCartoes(empresaId);
  const cartoes = vinculos
    .filter((v) => v.conta.tipo === "CARTAO")
    .map((v) => ({ contaId: v.contaId, conexao: v.pluggyItemId, faturas: faturas.get(v.contaId) ?? [] }));

  const casadas = await Promise.all(
    vinculos.map(async (v) => {
      const [pendencias, jaLancadas] = await Promise.all([
        db.movimentacao.findMany({
          where: { empresaId, contaId: v.contaId, status: "PENDENTE", data: null },
          include: incluir,
          orderBy: { dataVencimento: "asc" },
        }),
        db.movimentacao.findMany({
          where: {
            empresaId,
            contaId: v.contaId,
            status: { in: ["PAGO", "CONCILIADO"] },
            data: { not: null },
            divisaoId: null,
            // Já ligado a outro item do banco não pode ser o mesmo gasto.
            lancamentosBanco: { none: {} },
            // Conta por extrato: o que veio de outro OFX do mesmo banco tem
            // outro FITID, então é outra transação (a repetida nem entra).
            ...(ehPorExtrato(v) ? { origemFitId: null } : {}),
          },
          include: incluir,
        }),
      ]);
      return { v, pendencias, casamentos: casar(v.lancamentos, jaLancadas, pendencias) };
    }),
  );

  // Transferência só se sugere entre itens que ninguém mais explicou.
  const pontas: Ponta[] = casadas.flatMap(({ v, casamentos }) =>
    v.lancamentos
      .filter((l) => !casamentos.has(l.id))
      .map((l) => ({
        id: l.id,
        contaId: v.contaId,
        cartao: v.conta.tipo === "CARTAO",
        tipo: l.tipo,
        valorCentavos: l.valorCentavos,
        data: l.data,
      })),
  );
  const pares = sugerirTransferencias(pontas);

  const contas: ContaDaCaixa[] = casadas.map(({ v, pendencias, casamentos }) => {
    const linhas: LinhaImportacao[] = v.lancamentos.map((l) => {
      const casamento = casamentos.get(l.id);
      const par = pares.get(l.id);
      const cartaoPago =
        !casamento && !par && v.conta.tipo !== "CARTAO" && l.tipo === "DESPESA"
          ? cartaoPagoPor(l, v.pluggyItemId, cartoes)
          : null;
      const nova = !casamento && !par && !cartaoPago;
      // A linha única da fatura é o gasto dela, e não o pagamento.
      const faturaDaLinha =
        l.pluggyId.startsWith("fatura:") && l.tipo === "DESPESA" && l.vencimentoFatura
          ? faturas.get(v.contaId)?.find((f) => mesDaFatura(f.vencimento) === mesDaFatura(l.vencimentoFatura!))
          : null;
      return {
        // O id do banco é a chave de dedup gravada em `origemFitId`.
        id: l.pluggyId,
        descricao: l.descricao,
        descricaoOriginal: l.descricao,
        data: l.data,
        valorCentavos: l.valorCentavos,
        tipo: l.tipo,
        status: casamento?.status ?? "NOVA",
        categoriaSugerida: null,
        conciliaCom: casamento ? mapearMovimentacao(casamento.movimentacao) : null,
        incluir: true,
        ignorarPermanentemente: false,
        categoriaId: casamento ? casamento.movimentacao.categoriaId : nova ? l.categoriaSugeridaId : null,
        contatoId: casamento ? casamento.movimentacao.contatoId : nova ? l.contatoSugeridoId : null,
        origemSugestao:
          nova && (l.categoriaSugeridaId || l.contatoSugeridoId)
            ? (l.origemSugestao as "ia" | "trigrama" | null)
            : null,
        ehTransferencia: !!par || !!cartaoPago,
        contaTransferenciaId: par?.contaId ?? cartaoPago,
        divisao: null,
        vencimentoFatura: l.vencimentoFatura,
        parcela: l.totalParcelas && l.totalParcelas > 1 ? `Parcela ${l.parcela} de ${l.totalParcelas}` : null,
        provisorio: l.provisorio,
        observacao: par
          ? `Parece transferência: o mesmo valor aparece em ${nomeDaConta.get(par.contaId)} em ${formatarData(par.data)}.`
          : cartaoPago
            ? `Parece o pagamento da fatura de ${nomeDaConta.get(cartaoPago)}. Confirme como transferência, não como gasto.`
            : null,
        avisoFatura: faturaDaLinha
          ? `Este é o gasto da fatura, não uma conta a pagar. ${textoDaFatura(faturaDaLinha)}.`
          : null,
      };
    });

    const comSinal = (m: { tipo: string; valorCentavos: number }) =>
      m.tipo === "RECEITA" ? m.valorCentavos : -m.valorCentavos;
    const cartao = v.conta.tipo === "CARTAO";

    return {
      id: v.id,
      conta: { id: v.conta.id, nome: v.conta.nome, cor: v.conta.cor, tipo: v.conta.tipo },
      linhas,
      faturas: faturasEmFoco(faturas.get(v.contaId) ?? []).map((f) => ({
        ...f,
        texto: textoDaFatura(f),
      })),
      pendenciasAbertas: pendencias.map((p) => mapearMovimentacao(p)),
      conferencia:
        cartao || v.saldoBancoCentavos === null
          ? null
          : {
              bancoCentavos: v.saldoBancoCentavos,
              flowCentavos:
                v.conta.saldoInicial +
                v.conta.movimentacoes.reduce((s, m) => s + comSinal(m), 0) +
                // O que já está lançado e só falta conferir não soma de novo.
                v.lancamentos
                  .filter((l) => casamentos.get(l.id)?.status !== "JA_LANCADA")
                  .reduce((s, l) => s + comSinal(l), 0),
            },
      ciclo: cartao
        ? { fechamento: v.conta.diaFechamento, vencimento: v.conta.diaVencimentoFatura }
        : null,
    };
  });

  return {
    contas,
    sincronizacao,
    avisos: avisos.map((a) => ({
      id: a.id,
      contaNome: a.contaBanco.conta.nome,
      descricao: a.descricao,
      data: a.data,
      texto: a.aviso!,
    })),
    feitosPelaSol: daSol.map((l) => ({
      id: l.id,
      contaNome: l.contaBanco.conta.nome,
      descricao: l.descricao,
      data: l.data,
      tipo: l.tipo,
      valorCentavos: l.valorCentavos,
      decisao: l.movimentacao?.transferenciaId
        ? "Transferência entre contas"
        : (l.movimentacao?.categoria?.nome ?? "Sem categoria"),
    })),
    categoriasDaSol: categoriasDaSol.map((c) => c.nome),
    importacoesDaSol: extratosDaSol.map((i) => ({
      id: i.id,
      em: i.criadoEm,
      arquivo: i.nomeArquivo,
      contaNome: vinculos.find((v) => v.contaId === i.contaId)?.conta.nome ?? null,
      de: i.periodoDe,
      ate: i.periodoAte,
      novas: i.novas ?? 0,
      repetidas: i.repetidas ?? 0,
    })),
    faltamSugestoes: casadas.some(({ v, casamentos }) =>
      v.lancamentos.some((l) => !l.sugeridoEm && !casamentos.has(l.id) && !pares.has(l.id)),
    ),
  };
}
