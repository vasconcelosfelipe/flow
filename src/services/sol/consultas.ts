/**
 * Consultas da Sol: saldos, faturas e gastos. Só leitura — nada aqui grava.
 *
 * Os totais saem prontos daqui: a Sol não soma de cabeça.
 */
import { deslocarMes } from "@/lib/dates";
import { db } from "@/lib/db";
import {
  faturasDosCartoes,
  faturasEmFoco,
  mesDaFatura,
  PAGAMENTO_NO_CARTAO,
} from "@/services/banco/faturas";
import { estadoDaSincronizacao, montarCaixa } from "@/services/banco/index";
import type { EstadoDaSincronizacao } from "@/services/banco/dto";
import { comparavel } from "@/services/sol/categorias";
import { ErroDaApi } from "@/services/sol/http";

const UM_DIA_MS = 86_400_000;
const MAXIMO_DE_DIAS = 366;
const MAXIMO_DE_LANCAMENTOS = 20;

const dia = (data: Date) => data.toISOString().slice(0, 10);

/** `avisos`: o que a última busca disse, igual à caixa de entrada (banco sem atualizar, conta parada…). */
const resumoDaSincronizacao = ({ ultimaEm, falhou, atrasada, mensagens }: EstadoDaSincronizacao) => ({
  ultima_em: ultimaEm?.toISOString() ?? null,
  falhou,
  atrasada,
  avisos: mensagens,
});

/** Saldo que o banco informou na última busca. Cartão fica nas faturas. */
export async function consultarSaldos(empresaId: string) {
  const [sincronizacao, vinculos] = await Promise.all([
    estadoDaSincronizacao(empresaId),
    db.contaBanco.findMany({
      where: { empresaId, conta: { ativa: true, tipo: { not: "CARTAO" } } },
      include: { conta: { select: { nome: true, tipo: true } } },
      orderBy: { criadoEm: "asc" },
    }),
  ]);
  return {
    sincronizacao: resumoDaSincronizacao(sincronizacao),
    contas: vinculos.map((v) => ({
      nome: v.conta.nome,
      tipo: v.conta.tipo,
      saldo_centavos: v.saldoBancoCentavos,
      atualizado_em: v.bancoAtualizadoEm?.toISOString() ?? null,
    })),
    total_centavos: vinculos.reduce((soma, v) => soma + (v.saldoBancoCentavos ?? 0), 0),
  };
}

/** As mesmas faturas que a caixa de entrada mostra por cartão. */
export async function consultarFaturas(empresaId: string) {
  const [sincronizacao, vinculos, faturas] = await Promise.all([
    estadoDaSincronizacao(empresaId),
    db.contaBanco.findMany({
      where: { empresaId, conta: { ativa: true, tipo: "CARTAO" } },
      include: { conta: { select: { nome: true, diaFechamento: true } } },
      orderBy: { criadoEm: "asc" },
    }),
    faturasDosCartoes(empresaId),
  ]);
  return {
    sincronizacao: resumoDaSincronizacao(sincronizacao),
    cartoes: vinculos.map((v) => ({
      nome: v.conta.nome,
      dia_fechamento: v.conta.diaFechamento,
      faturas: faturasEmFoco(faturas.get(v.contaId) ?? []).map((f) => ({
        vencimento: dia(f.vencimento),
        total_centavos: f.totalCentavos,
        pago_centavos: f.pagoCentavos,
        situacao: f.situacao,
        pago_em: f.pagoEm ? dia(f.pagoEm) : null,
        consolidada:
          !!v.faturaConsolidada && mesDaFatura(f.vencimento) <= mesDaFatura(v.faturaConsolidada),
      })),
    })),
  };
}

/** `de` e `ate` obrigatórios; recusa parâmetro fora da lista. */
export function lerPeriodo(params: URLSearchParams, aceitos: string[]) {
  // Filtro com nome errado, se ignorado, devolveria o total inteiro como se fosse o filtrado.
  const estranho = [...params.keys()].find((chave) => !aceitos.includes(chave));
  if (estranho) throw new ErroDaApi(400, `Parâmetro desconhecido. Use: ${aceitos.join(", ")}.`);

  const lerDia = (nome: "de" | "ate") => {
    const texto = params.get(nome) ?? "";
    const data = new Date(`${texto}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(texto) || Number.isNaN(+data) || dia(data) !== texto) {
      throw new ErroDaApi(400, `Envie ${nome} no formato AAAA-MM-DD.`);
    }
    return data;
  };
  const de = lerDia("de");
  const ate = lerDia("ate");
  if (de > ate || (+ate - +de) / UM_DIA_MS >= MAXIMO_DE_DIAS) {
    throw new ErroDaApi(400, `O período vai de "de" até "ate", com no máximo ${MAXIMO_DE_DIAS} dias.`);
  }
  return { de, ate };
}

function lerFiltro(params: URLSearchParams) {
  const { de, ate } = lerPeriodo(params, ["de", "ate", "categoria_id", "busca", "regime"]);

  const regime = params.get("regime") || "compra";
  if (regime !== "compra" && regime !== "vencimento") {
    throw new ErroDaApi(400, "O regime é compra ou vencimento.");
  }

  const busca = comparavel(params.get("busca") ?? "");
  if (busca && (busca.length < 2 || busca.length > 60)) {
    throw new ErroDaApi(400, "A busca precisa ter de 2 a 60 caracteres.");
  }

  return { de, ate, regime, busca, categoriaId: params.get("categoria_id") || null } as const;
}

/**
 * O dia em que um gasto de cartão conta, no regime de compra.
 *
 * Parcela não tem data de compra confiável: o banco manda a da compra original
 * enquanto ela é futura e a do ciclo depois de faturada. E a fatura consolidada
 * é datada no vencimento. Nos dois casos vale o dia 1 do mês anterior ao
 * vencimento da fatura.
 */
function diaDoGasto(gasto: {
  cartao: boolean;
  parcelado: boolean;
  compra: Date;
  vencimento: Date;
}): Date {
  const { cartao, parcelado, compra, vencimento } = gasto;
  return cartao && (parcelado || +compra === +vencimento) ? deslocarMes(vencimento, -1) : compra;
}

export async function consultarGastos(empresaId: string, params: URLSearchParams) {
  const { de, ate, regime, busca, categoriaId } = lerFiltro(params);

  let categorias: Set<string> | null = null;
  if (categoriaId) {
    const doFiltro = await db.categoria.findMany({
      where: {
        empresaId,
        tipo: "DESPESA",
        OR: [{ id: categoriaId }, { categoriaPaiId: categoriaId }],
      },
      select: { id: true },
    });
    if (!doFiltro.some((c) => c.id === categoriaId)) {
      throw new ErroDaApi(400, "Categoria de despesa não encontrada neste espaço.");
    }
    categorias = new Set(doFiltro.map((c) => c.id));
  }

  const noPeriodo = (data: Date) => data >= de && data <= ate;

  const [movimentacoes, caixa] = await Promise.all([
    db.movimentacao.findMany({
      where: {
        empresaId,
        status: { in: ["PAGO", "CONCILIADO"] },
        // Transferência (inclusive o pagamento da fatura) não é gasto.
        transferenciaId: null,
        AND: [
          // Receita só interessa no cartão: é o estorno.
          { OR: [{ tipo: "DESPESA" }, { tipo: "RECEITA", conta: { tipo: "CARTAO" } }] },
          regime === "vencimento"
            ? { data: { gte: de, lte: ate } }
            : {
                // O vencimento pode ficar até dois meses depois do mês em que conta.
                OR: [
                  { dataCompetencia: { gte: de, lte: ate } },
                  { data: { gte: de, lte: new Date(+ate + 70 * UM_DIA_MS) } },
                ],
              },
        ],
      },
      include: {
        conta: { select: { nome: true, tipo: true } },
        categoria: { include: { categoriaPai: { select: { id: true, nome: true } } } },
        contato: { select: { nome: true } },
        lancamentosBanco: { select: { parcela: true, totalParcelas: true } },
      },
    }),
    montarCaixa(empresaId),
  ]);

  const textoDaParcela = (numero: number | null, total: number | null) =>
    numero && total && total > 1 ? `Parcela ${numero} de ${total}` : null;
  const parcelaDe = (m: (typeof movimentacoes)[number]) =>
    textoDaParcela(m.numeroParcela, m.totalParcelas) ??
    textoDaParcela(m.lancamentosBanco[0]?.parcela ?? null, m.lancamentosBanco[0]?.totalParcelas ?? null);
  // Numa divisão, só uma das partes guarda a ligação com o banco.
  const parcelaDaDivisao = new Map(
    movimentacoes.flatMap((m) => {
      const parcela = m.divisaoId && parcelaDe(m);
      return parcela ? [[m.divisaoId!, parcela] as const] : [];
    }),
  );

  const doPeriodo = movimentacoes
    .map((m) => {
      const parcela = parcelaDe(m) ?? parcelaDaDivisao.get(m.divisaoId ?? "") ?? null;
      const caixaEm = m.data ?? m.dataCompetencia;
      return {
        m,
        parcela,
        dia:
          regime === "vencimento"
            ? caixaEm
            : diaDoGasto({
                cartao: m.conta.tipo === "CARTAO",
                parcelado: !!parcela,
                compra: m.dataCompetencia,
                vencimento: caixaEm,
              }),
      };
    })
    .filter((item) => noPeriodo(item.dia));

  const aguardando = caixa.contas
    .flatMap((c) => c.linhas.map((linha) => ({ cartao: c.conta.tipo === "CARTAO", linha })))
    // Transferência não é gasto, e o já lançado está somado acima.
    .filter(
      ({ linha }) =>
        linha.tipo === "DESPESA" && !linha.contaTransferenciaId && linha.status !== "JA_LANCADA",
    )
    .filter(({ cartao, linha }) => {
      const vencimento = linha.vencimentoFatura;
      if (!vencimento) return noPeriodo(linha.data);
      return noPeriodo(
        regime === "vencimento"
          ? vencimento
          : diaDoGasto({ cartao, parcelado: !!linha.parcela, compra: linha.data, vencimento }),
      );
    });

  const temConsolidada =
    doPeriodo.some(({ m }) => m.origemFitId?.startsWith("fatura:")) ||
    aguardando.some(({ linha }) => linha.id.startsWith("fatura:"));

  const casaComABusca = (...textos: (string | null | undefined)[]) =>
    !busca || textos.some((texto) => texto && comparavel(texto).includes(busca));

  const filtrados = doPeriodo.filter(
    ({ m }) =>
      (!categorias || categorias.has(m.categoriaId ?? "")) &&
      casaComABusca(m.descricao, m.descricaoOriginal, m.contato?.nome),
  );
  const despesas = filtrados.filter(({ m }) => m.tipo === "DESPESA");
  // Estorno não tem categoria de despesa: com filtro de categoria, nenhum abate
  // (as categorias filtradas são só de despesa, então a receita já saiu acima).
  const estornos = filtrados.filter(
    ({ m }) => m.tipo === "RECEITA" && !PAGAMENTO_NO_CARTAO.test(m.descricaoOriginal ?? m.descricao),
  );

  const soma = (itens: typeof filtrados) => itens.reduce((s, { m }) => s + m.valorCentavos, 0);

  // Sem filtro, a subcategoria soma na principal; filtrando, aparece detalhada.
  const porCategoria = new Map<string | null, { nome: string; total: number }>();
  for (const { m } of despesas) {
    const grupo = (!categorias && m.categoria?.categoriaPai) || m.categoria;
    const atual = porCategoria.get(grupo?.id ?? null) ?? {
      nome: grupo?.nome ?? "Sem categoria",
      total: 0,
    };
    atual.total += m.valorCentavos;
    porCategoria.set(grupo?.id ?? null, atual);
  }

  const pendentes = aguardando.filter(({ linha }) => casaComABusca(linha.descricao));
  const totalDeEstornos = soma(estornos);

  return {
    de: dia(de),
    ate: dia(ate),
    regime,
    sincronizacao: resumoDaSincronizacao(caixa.sincronizacao),
    total_centavos: soma(despesas) - totalDeEstornos,
    estornos_centavos: totalDeEstornos,
    quantidade: despesas.length,
    por_categoria: [...porCategoria]
      .map(([id, { nome, total }]) => ({ categoria_id: id, nome, total_centavos: total }))
      .sort((a, b) => b.total_centavos - a.total_centavos),
    pendentes: {
      quantidade: pendentes.length,
      total_centavos: pendentes.reduce((s, { linha }) => s + linha.valorCentavos, 0),
    },
    lancamentos: despesas
      .sort((a, b) => +b.dia - +a.dia || b.m.valorCentavos - a.m.valorCentavos)
      .slice(0, MAXIMO_DE_LANCAMENTOS)
      .map(({ m, parcela, dia: quando }) => ({
        data: dia(quando),
        conta: m.conta.nome,
        descricao: m.descricao || m.descricaoOriginal,
        categoria: m.categoria?.nome ?? null,
        valor_centavos: m.valorCentavos,
        parcela,
      })),
    tem_consolidada: temConsolidada,
  };
}
