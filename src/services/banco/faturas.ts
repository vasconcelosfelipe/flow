/**
 * Situação das faturas dos cartões ligados ao banco: o que cada uma soma e
 * quanto dela já foi pago — antes do vencimento, no todo ou em parte. Os
 * pagamentos quitam sempre a fatura mais antiga ainda aberta.
 *
 * Só leitura: não grava nada e não muda lançamento.
 */
import { diasDeAtraso, formatarData, hojeNoBrasil } from "@/lib/dates";
import { db } from "@/lib/db";
import { formatarMoeda } from "@/lib/money";
import { JANELA_DA_PONTA_AVULSA_MS } from "@/services/importacao/casamento";

export type SituacaoDaFatura = {
  vencimento: Date;
  totalCentavos: number;
  pagoCentavos: number;
  /** Dia do pagamento que mais recentemente abateu esta fatura. */
  pagoEm: Date | null;
  situacao: "PAGA" | "PARCIAL" | "ABERTA";
};

type ItemDoCartao = {
  tipo: "RECEITA" | "DESPESA";
  valorCentavos: number;
  data: Date;
  vencimentoFatura: Date | null;
  descricao: string;
  /** Já virou lançamento. */
  lancado: boolean;
  /** …e esse lançamento é uma transferência. */
  transferencia: boolean;
};

type Pagamento = { data: Date; valorCentavos: number };

/** Crédito no cartão com estes termos é pagamento; os demais são estornos. */
export const PAGAMENTO_NO_CARTAO = /\bPA?G(AMEN)?TO\b/i;

/** Faturas se agrupam por mês: o dia pode variar entre banco e ciclo. */
export const mesDaFatura = (vencimento: Date) => vencimento.toISOString().slice(0, 7);

export function calcularFaturas(
  itens: ItemDoCartao[],
  /** Pagamentos lançados no cartão que o banco ainda não mostrou nele. */
  lancadosAMais: Pagamento[],
  inicio: Date,
): SituacaoDaFatura[] {
  const ehPagamento = (i: ItemDoCartao) =>
    i.tipo === "RECEITA" && (i.transferencia || PAGAMENTO_NO_CARTAO.test(i.descricao));

  const porMes = new Map<string, { vencimento: Date; totalCentavos: number }>();
  for (const item of itens) {
    if (!item.vencimentoFatura || ehPagamento(item)) continue;
    const mes = mesDaFatura(item.vencimentoFatura);
    const fatura = porMes.get(mes) ?? { vencimento: item.vencimentoFatura, totalCentavos: 0 };
    fatura.totalCentavos += item.tipo === "DESPESA" ? item.valorCentavos : -item.valorCentavos;
    porMes.set(mes, fatura);
  }

  const doBanco = itens.filter((i) => ehPagamento(i) && i.data >= inicio);
  // O mesmo pagamento pode estar lançado e ainda esperando na caixa: conta uma vez.
  const sobras = [...lancadosAMais];
  for (const item of doBanco.filter((i) => !i.lancado)) {
    const igual = sobras.findIndex(
      (p) =>
        p.valorCentavos === item.valorCentavos &&
        Math.abs(+p.data - +item.data) <= JANELA_DA_PONTA_AVULSA_MS,
    );
    if (igual >= 0) sobras.splice(igual, 1);
  }
  const pagamentos = [...doBanco, ...sobras]
    .map((p) => ({ data: p.data, resto: p.valorCentavos }))
    .sort((a, b) => +a.data - +b.data);

  let proximo = 0;
  return [...porMes.values()]
    .filter((f) => f.totalCentavos > 0)
    .sort((a, b) => +a.vencimento - +b.vencimento)
    .map((fatura) => {
      let pagoCentavos = 0;
      let pagoEm: Date | null = null;
      while (pagoCentavos < fatura.totalCentavos && proximo < pagamentos.length) {
        const pagamento = pagamentos[proximo];
        const usa = Math.min(pagamento.resto, fatura.totalCentavos - pagoCentavos);
        pagoCentavos += usa;
        pagamento.resto -= usa;
        pagoEm = pagamento.data;
        if (pagamento.resto === 0) proximo++;
      }
      return {
        ...fatura,
        pagoCentavos,
        pagoEm,
        situacao:
          pagoCentavos >= fatura.totalCentavos ? "PAGA" : pagoCentavos > 0 ? "PARCIAL" : "ABERTA",
      };
    });
}

/** As que importam agora: de um mês atrás em diante, até três. */
export function faturasEmFoco(faturas: SituacaoDaFatura[], hoje = new Date()) {
  return faturas.filter((f) => +f.vencimento >= +hoje - 31 * 86_400_000).slice(0, 3);
}

export function textoDaFatura(fatura: SituacaoDaFatura, hoje = new Date()): string {
  if (fatura.situacao === "PAGA") return `Paga em ${formatarData(fatura.pagoEm!)}`;
  if (fatura.situacao === "PARCIAL") {
    return `Paga em parte: faltam ${formatarMoeda(fatura.totalCentavos - fatura.pagoCentavos)}`;
  }
  return diasDeAtraso(fatura.vencimento, hoje) > 0
    ? "Venceu sem pagamento identificado"
    : "Em aberto";
}

/** Por conta de cartão. Só os cartões que vêm do banco. */
export async function faturasDosCartoes(
  empresaId: string,
): Promise<Map<string, SituacaoDaFatura[]>> {
  const cartoes = await db.contaBanco.findMany({
    where: { empresaId, conta: { tipo: "CARTAO", ativa: true } },
    include: {
      lancamentos: {
        where: { removidoEm: null },
        include: { movimentacao: { select: { transferenciaId: true } } },
      },
      conta: {
        select: {
          movimentacoes: {
            where: {
              status: { in: ["PAGO", "CONCILIADO"] },
              tipo: "RECEITA",
              transferenciaId: { not: null },
              data: { not: null },
              lancamentosBanco: { none: {} },
            },
            select: { valorCentavos: true, data: true },
          },
        },
      },
    },
  });

  return new Map(
    cartoes.map((c) => [
      c.contaId,
      calcularFaturas(
        c.lancamentos.map((l) => ({
          ...l,
          lancado: !!l.movimentacaoId,
          transferencia: !!l.movimentacao?.transferenciaId,
        })),
        c.conta.movimentacoes.map((m) => ({ data: m.data!, valorCentavos: m.valorCentavos })),
        c.inicio,
      ),
    ]),
  );
}

/**
 * Dia em que fecha a fatura que vence em `vencimento`: no mesmo mês, se o
 * fechamento vem antes do vencimento (fecha 3, vence 10); senão no mês
 * anterior (fecha 30, vence 7). Sem dia de fechamento, uma semana antes.
 */
export function fechamentoDaFatura(vencimento: Date, diaFechamento: number | null): Date {
  if (!diaFechamento) return new Date(+vencimento - 7 * 86_400_000);
  const ano = vencimento.getUTCFullYear();
  const mes = vencimento.getUTCMonth() - (vencimento.getUTCDate() < diaFechamento ? 1 : 0);
  const ultimo = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ano, mes, Math.min(diaFechamento, ultimo)));
}

/** Fatura que já fechou e ainda não foi paga por inteiro: uma conta a pagar. */
export type FaturaAPagar = {
  contaId: string;
  cartao: string;
  cor: string;
  vencimento: Date;
  fechamento: Date;
  totalCentavos: number;
  /** O que falta pagar: o total menos o que já foi pago. */
  restanteCentavos: number;
};

/**
 * Faturas fechadas e não quitadas de todos os cartões do espaço. Calculadas,
 * nunca gravadas: a compra já é a despesa, então a fatura não vira
 * lançamento — contaria o gasto duas vezes. Ela some sozinha quando o
 * pagamento aparece (no banco, ou lançado como transferência para o cartão
 * sem banco) e o valor acompanha compra que chega atrasada.
 *
 * Pagamento já agendado (transferência a pagar para o cartão, perto do
 * vencimento) sai do restante: ele mesmo já é a conta a pagar.
 *
 * O dia do fechamento já conta como fechada. Só olha um mês para trás do
 * vencimento, como os cartões do Início: fatura mais velha que isso sem
 * pagamento é quase sempre paga antes do começo do histórico.
 */
export async function faturasAPagar(empresaId: string, agora = new Date()): Promise<FaturaAPagar[]> {
  const hoje = hojeNoBrasil(agora);
  const [cartoes, doBanco, agendados] = await Promise.all([
    db.conta.findMany({
      where: { empresaId, tipo: "CARTAO", ativa: true },
      select: {
        id: true,
        nome: true,
        cor: true,
        diaFechamento: true,
        vinculoBanco: { select: { id: true } },
        movimentacoes: {
          where: {
            status: { not: "CANCELADO" },
            data: { not: null },
            // Pagamento só conta depois de feito.
            OR: [{ transferenciaId: null }, { status: { in: ["PAGO", "CONCILIADO"] } }],
          },
          select: { tipo: true, valorCentavos: true, data: true, descricao: true, transferenciaId: true },
        },
      },
      orderBy: { criadoEm: "asc" },
    }),
    faturasDosCartoes(empresaId),
    // Pagamento do cartão já lançado como transferência a pagar: ele é a
    // conta a pagar. Sem descontar, a fatura apareceria duas vezes.
    db.movimentacao.findMany({
      where: {
        empresaId,
        tipo: "RECEITA",
        status: { in: ["PENDENTE", "PREVISTO"] },
        transferenciaId: { not: null },
        conta: { tipo: "CARTAO" },
      },
      select: { contaId: true, valorCentavos: true, data: true, dataVencimento: true },
    }),
  ]);
  const MARGEM_MS = 5 * 86_400_000;
  const agendadoPara = (contaId: string, fechamento: Date, vencimento: Date) =>
    agendados
      .filter((a) => {
        const quando = a.dataVencimento ?? a.data;
        return (
          a.contaId === contaId &&
          quando !== null &&
          +quando >= +fechamento - MARGEM_MS &&
          +quando <= +vencimento + MARGEM_MS
        );
      })
      .reduce((t, a) => t + a.valorCentavos, 0);

  return cartoes
    .flatMap((cartao) => {
      // Sem banco, a fatura sai dos lançamentos: compra no dia do vencimento,
      // pagamento = transferência para o cartão.
      const faturas = cartao.vinculoBanco
        ? (doBanco.get(cartao.id) ?? [])
        : calcularFaturas(
            cartao.movimentacoes.map((m) => ({
              tipo: m.tipo,
              valorCentavos: m.valorCentavos,
              data: m.data!,
              vencimentoFatura: m.data,
              descricao: m.descricao,
              lancado: true,
              transferencia: !!m.transferenciaId,
            })),
            [],
            new Date(0),
          );
      return faturasEmFoco(faturas, hoje)
        .map((f) => {
          const fechamento = fechamentoDaFatura(f.vencimento, cartao.diaFechamento);
          return {
            contaId: cartao.id,
            cartao: cartao.nome,
            cor: cartao.cor,
            vencimento: f.vencimento,
            fechamento,
            totalCentavos: f.totalCentavos,
            restanteCentavos:
              f.totalCentavos - f.pagoCentavos - agendadoPara(cartao.id, fechamento, f.vencimento),
          };
        })
        .filter((f) => f.restanteCentavos > 0 && +f.fechamento <= +hoje);
    })
    .sort((a, b) => +a.vencimento - +b.vencimento);
}

export type CartaoDoInicio = {
  contaId: string;
  nome: string;
  cor: string;
  diaFechamento: number | null;
  /** A mais antiga ainda sem quitar; com tudo pago, a mais recente. */
  destaque: SituacaoDaFatura | null;
  /** A que vem depois do destaque. */
  proxima: SituacaoDaFatura | null;
};

/** Os cartões do banco com a fatura que pede atenção agora. */
export async function cartoesDoInicio(empresaId: string): Promise<CartaoDoInicio[]> {
  const [vinculos, faturas] = await Promise.all([
    db.contaBanco.findMany({
      where: { empresaId, conta: { tipo: "CARTAO", ativa: true } },
      include: { conta: { select: { nome: true, cor: true, diaFechamento: true } } },
      orderBy: { criadoEm: "asc" },
    }),
    faturasDosCartoes(empresaId),
  ]);
  return vinculos.map((v) => {
    const emFoco = faturasEmFoco(faturas.get(v.contaId) ?? []);
    const destaque = emFoco.find((f) => f.situacao !== "PAGA") ?? emFoco.at(-1) ?? null;
    return {
      contaId: v.contaId,
      nome: v.conta.nome,
      cor: v.conta.cor,
      diaFechamento: v.conta.diaFechamento,
      destaque,
      proxima: destaque ? (emFoco[emFoco.indexOf(destaque) + 1] ?? null) : null,
    };
  });
}

/** Texto que só pagamento de cartão costuma ter. */
const PAGAMENTO_DE_CARTAO =
  /CART[AÃ]O( DE)? CR[EÉ]D|FATURA( DO| DE)? CART|PAGAMENTO EFETUADO.*PAGAMENTO FATURA/i;
/** Menção mais fraca: só vale se o valor também for o de uma fatura. */
const MENCIONA_CARTAO = /\b(FATURA|CART[AÃ]O|CART[OÕ]ES)\b/i;
const NAO_E_PAGAMENTO = /SEGURO|ANUIDADE/i;

/**
 * Uma saída da conta que parece pagar a fatura de um cartão: devolve o cartão.
 * Serve para sugerir transferência antes de o próprio cartão registrar o
 * recebimento — lançada como gasto, a compra contaria duas vezes.
 */
export function cartaoPagoPor(
  saida: { descricao: string; valorCentavos: number },
  /** Conexão (instituição) da conta de onde o dinheiro saiu. */
  conexao: string,
  cartoes: { contaId: string; conexao: string; faturas: SituacaoDaFatura[] }[],
): string | null {
  const { descricao, valorCentavos } = saida;
  const forte = PAGAMENTO_DE_CARTAO.test(descricao);
  if (NAO_E_PAGAMENTO.test(descricao) || (!forte && !MENCIONA_CARTAO.test(descricao))) return null;

  const peloValor = cartoes.filter((c) =>
    c.faturas.some(
      (f) => f.situacao !== "PAGA" && f.totalCentavos - f.pagoCentavos === valorCentavos,
    ),
  );
  const mesmoBanco = (lista: typeof cartoes) => lista.filter((c) => c.conexao === conexao);
  if (peloValor.length > 0) return (mesmoBanco(peloValor)[0] ?? peloValor[0]).contaId;

  // Pagamento parcial: o valor não bate, vale o cartão do mesmo banco.
  const doBanco = mesmoBanco(cartoes);
  return forte && doBanco.length === 1 ? doBanco[0].contaId : null;
}
