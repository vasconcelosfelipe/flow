/**
 * A DRE para a Sol (`GET /api/sol/dre`). Só leitura. A conta é a mesma da tela
 * (`montarDre`), então os números não têm como divergir; aqui só se escolhe o
 * recorte de datas e se põe o período anterior ao lado.
 *
 * É a DRE por caixa: cada lançamento conta no dia em que foi pago.
 */
import { db } from "@/lib/db";
import { calcularMargem } from "@/lib/money";
import { montarDre } from "@/services/dre";
import type { ItemLinhaDre } from "@/services/dre/dto";
import { listarLinhasDre } from "@/services/linhas-dre";
import { lerPeriodo } from "@/services/sol/consultas";
import { ErroDaApi } from "@/services/sol/http";

const dia = (data: Date) => data.toISOString().slice(0, 10);
const utc = (ano: number, mes: number, numero: number) => new Date(Date.UTC(ano, mes, numero));
const UM_DIA_MS = 86_400_000;

type Intervalo = { de: Date; ate: Date };

/** As linhas na ordem da tela. As que não têm `campo` são os grupos do cadastro. */
const CASCATA = [
  { chave: "RECEITA_BRUTA", tipo: "grupo" },
  { chave: "DEDUCOES", tipo: "grupo" },
  { chave: "RECEITA_LIQUIDA", tipo: "subtotal", nome: "Receita líquida", campo: "receitaLiquida" },
  { chave: "CUSTOS", tipo: "grupo" },
  { chave: "MARGEM_CONTRIBUICAO", tipo: "subtotal", nome: "Margem de contribuição", campo: "margemContribuicao" },
  { chave: "DESPESAS_OPERACIONAIS", tipo: "grupo" },
  { chave: "RESULTADO_OPERACIONAL", tipo: "resultado", nome: "Resultado operacional", campo: "resultadoOperacional" },
  { chave: "OUTRAS_RECEITAS_DESPESAS", tipo: "grupo" },
  { chave: "TRIBUTOS_LUCRO", tipo: "grupo" },
  { chave: "RESULTADO_LIQUIDO", tipo: "resultado", nome: "Resultado líquido", campo: "resultadoLiquido" },
] as const;

/** Os meses do período, o primeiro e o último cortados nas datas pedidas. */
function mesesDoPeriodo({ de, ate }: Intervalo): Intervalo[] {
  const meses: Intervalo[] = [];
  for (let inicio = de; inicio <= ate; ) {
    const fimDoMes = utc(inicio.getUTCFullYear(), inicio.getUTCMonth() + 1, 0);
    meses.push({ de: inicio, ate: fimDoMes < ate ? fimDoMes : ate });
    inicio = new Date(+fimDoMes + UM_DIA_MS);
  }
  return meses;
}

/**
 * O período imediatamente anterior. Começando no dia 1, compara com os mesmos
 * meses de antes (novembro com outubro; 1 a 13 de dezembro com 1 a 13 de
 * novembro). Nos demais, com o mesmo número de dias logo antes.
 */
function periodoAnterior({ de, ate }: Intervalo): Intervalo {
  const vespera = new Date(+de - UM_DIA_MS);
  if (de.getUTCDate() !== 1) {
    return { de: new Date(+de - (+ate - +de) - UM_DIA_MS), ate: vespera };
  }
  const quantos = mesesDoPeriodo({ de, ate }).length;
  const inicio = utc(de.getUTCFullYear(), de.getUTCMonth() - quantos, 1);
  const fechaOMes = new Date(+ate + UM_DIA_MS).getUTCDate() === 1;
  if (fechaOMes) return { de: inicio, ate: vespera };
  const mes = ate.getUTCMonth() - quantos;
  const ultimo = utc(ate.getUTCFullYear(), mes + 1, 0).getUTCDate();
  return { de: inicio, ate: utc(ate.getUTCFullYear(), mes, Math.min(ate.getUTCDate(), ultimo)) };
}

const somar = (valores: number[]) => valores.reduce((a, b) => a + b, 0);
/** `3750` pontos-base → `37.5`; sem base (receita bruta zero), `null`. */
const percentual = (valor: number, base: number) => {
  const pontos = calcularMargem(valor, base);
  return pontos === null ? null : pontos / 100;
};

/** O que ainda pode mudar o número, ou ficou fora dele, no período. */
async function ressalvas(empresaId: string, { de, ate }: Intervalo) {
  const noPeriodo = { gte: de, lte: ate };
  const [naCaixa, emAberto, pagos, ultimo] = await Promise.all([
    db.lancamentoBanco.findMany({
      where: {
        contaBanco: { empresaId },
        situacao: "AGUARDANDO",
        removidoEm: null,
        // Compra de cartão conta no vencimento da fatura, como na DRE.
        OR: [{ vencimentoFatura: noPeriodo }, { vencimentoFatura: null, data: noPeriodo }],
      },
      select: { tipo: true, valorCentavos: true },
    }),
    db.movimentacao.findMany({
      where: {
        empresaId,
        status: { in: ["PENDENTE", "PREVISTO"] },
        data: null,
        transferenciaId: null,
        dataVencimento: noPeriodo,
      },
      select: { tipo: true, valorCentavos: true },
    }),
    db.movimentacao.findMany({
      where: { empresaId, status: { in: ["PAGO", "CONCILIADO"] }, transferenciaId: null, data: noPeriodo },
      select: {
        tipo: true,
        valorCentavos: true,
        categoria: { select: { nome: true, linhaDreId: true } },
      },
    }),
    db.movimentacao.findFirst({
      where: { empresaId, status: { in: ["PAGO", "CONCILIADO"] }, data: { not: null } },
      orderBy: { data: "desc" },
      select: { data: true },
    }),
  ]);

  const resumo = (itens: { tipo: string; valorCentavos: number }[]) => ({
    quantidade: itens.length,
    despesas_centavos: somar(itens.filter((i) => i.tipo === "DESPESA").map((i) => i.valorCentavos)),
    receitas_centavos: somar(itens.filter((i) => i.tipo === "RECEITA").map((i) => i.valorCentavos)),
  });
  const fora = pagos.filter((m) => !m.categoria?.linhaDreId);

  return {
    pendencias: { aguardando_na_caixa: resumo(naCaixa), em_aberto: resumo(emAberto) },
    fora_da_dre: {
      ...resumo(fora),
      categorias: [...new Set(fora.map((m) => m.categoria?.nome ?? "Sem categoria"))],
    },
    dados_ate: ultimo?.data ? dia(ultimo.data) : null,
  };
}

export async function consultarDre(empresaId: string, params: URLSearchParams) {
  const periodo = lerPeriodo(params, ["de", "ate", "por_mes", "regime"]);
  const regime = params.get("regime") || "caixa";
  if (regime !== "caixa") {
    throw new ErroDaApi(400, "A DRE do Flow é por caixa (data do pagamento).");
  }
  const porMes = params.get("por_mes") === "1";

  const espaco = await db.empresa.findUniqueOrThrow({ where: { id: empresaId }, select: { tipo: true } });
  if (espaco.tipo === "PESSOA_FISICA") {
    throw new ErroDaApi(400, "Espaço pessoal não tem DRE. Use /gastos.");
  }

  const anterior = periodoAnterior(periodo);
  const colunas = porMes ? mesesDoPeriodo(periodo) : [periodo];
  const n = colunas.length;
  // A última coluna é o período anterior: assim as categorias dos dois se alinham.
  const todas = [...colunas, anterior];

  const [dre, cadastro, avisos] = await Promise.all([
    montarDre(
      empresaId,
      todas.map((c) => c.de),
      (data) => todas.findIndex((c) => data >= c.de && data <= c.ate),
    ),
    listarLinhasDre(),
    ressalvas(empresaId, periodo),
  ]);

  const atual = (valores: number[]) => somar(valores.slice(0, n));
  const colunasDe = (valores: number[]) => (porMes ? { por_mes_centavos: valores.slice(0, n) } : {});
  const zeros = todas.map(() => 0);
  const receitaBruta = atual(dre.receitaBruta);

  const valoresDe = (valores: number[]) => ({
    valor_centavos: atual(valores),
    anterior_centavos: valores[n],
    ...colunasDe(valores),
  });
  const categoria = (item: ItemLinhaDre) => {
    const comSubcategorias = item.subitens.reduce(
      (soma, sub) => soma.map((v, i) => v + sub.valores[i]),
      item.valores,
    );
    return {
      categoria_id: item.categoriaId,
      nome: item.nome,
      tipo: item.tipo,
      ...valoresDe(item.valores),
      total_com_subcategorias_centavos: atual(comSubcategorias),
      subcategorias: item.subitens.map((sub) => ({
        categoria_id: sub.categoriaId,
        nome: sub.nome,
        tipo: sub.tipo,
        ...valoresDe(sub.valores),
      })),
    };
  };

  const linhas = CASCATA.map((linha) => {
    const grupo = "campo" in linha ? undefined : dre.linhas.find((l) => l.id === linha.chave);
    const valores = "campo" in linha ? dre[linha.campo] : (grupo?.valores ?? zeros);
    return {
      chave: linha.chave,
      nome: "nome" in linha ? linha.nome : (cadastro.find((l) => l.id === linha.chave)?.nome ?? linha.chave),
      tipo: linha.tipo,
      ...valoresDe(valores),
      percentual_receita_bruta: percentual(atual(valores), receitaBruta),
      categorias: (grupo?.itens ?? [])
        .map(categoria)
        .sort((a, b) => b.total_com_subcategorias_centavos - a.total_com_subcategorias_centavos),
    };
  });

  return {
    de: dia(periodo.de),
    ate: dia(periodo.ate),
    regime,
    periodo_anterior: { de: dia(anterior.de), ate: dia(anterior.ate) },
    ...(porMes && { meses: colunas.map((c) => ({ de: dia(c.de), ate: dia(c.ate) })) }),
    receita_bruta_centavos: receitaBruta,
    resultado_operacional_centavos: atual(dre.resultadoOperacional),
    resultado_liquido_centavos: atual(dre.resultadoLiquido),
    margem_contribuicao_sobre_receita_liquida: percentual(
      atual(dre.margemContribuicao),
      atual(dre.receitaLiquida),
    ),
    linhas,
    ...avisos,
  };
}
