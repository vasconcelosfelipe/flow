/**
 * Situação das faturas dos cartões ligados ao banco: o que cada uma soma e
 * quanto dela já foi pago — antes do vencimento, no todo ou em parte. Os
 * pagamentos quitam sempre a fatura mais antiga ainda aberta.
 *
 * Só leitura: não grava nada e não muda lançamento.
 */
import { diasDeAtraso, formatarData } from "@/lib/dates";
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
