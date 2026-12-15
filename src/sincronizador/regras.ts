/**
 * Regras puras que traduzem o que a Pluggy devolve para o domínio do Flow.
 * Sem banco e sem rede, para poder conferir contra dados reais.
 *
 * Datas de calendário nascem meia-noite UTC, como o resto do Flow.
 */
import { calcularVencimentoFatura, formatarData } from "@/lib/dates";
import type { ContaPluggy, FaturaPluggy, TransacaoPluggy } from "@/sincronizador/pluggy";

const DIA_MS = 86_400_000;

const centavos = (valor: number) => Math.round(valor * 100);
const indiceMes = (d: Date) => d.getUTCFullYear() * 12 + d.getUTCMonth();

/** `2026-12-07T…` → meia-noite UTC daquele dia (campos que já são só data). */
export function dataPura(iso: string): Date {
  return new Date(`${iso.slice(0, 10)}T00:00:00.000Z`);
}

/** Dia em que a transação aconteceu no horário de Brasília (UTC−3). */
export function diaBrasilia(iso: string): Date {
  return dataPura(new Date(new Date(iso).getTime() - 3 * 3_600_000).toISOString());
}

/**
 * Conta que costuma ter transação todo dia e de repente para: a Pluggy diz
 * que atualizou, mas os dados não andam (Santander de 08 a 12/12/2026).
 * Devolve o dia da última transação quando faz mais de `limiteDias`, só para
 * conta com média de pelo menos uma por dia nos últimos 30 dias (com 7 dias
 * de histórico, no mínimo) — conta pouco usada não gera aviso. Cartão usa 6
 * dias: compra do Santander chega normalmente com 4 a 5 dias de atraso.
 */
export function transacoesParadasDesde(
  transacoes: TransacaoPluggy[],
  agora: Date,
  limiteDias: number,
): Date | null {
  const hoje = diaBrasilia(agora.toISOString()).getTime();
  const dias = transacoes
    .map((t) => diaBrasilia(t.date).getTime())
    .filter((d) => d <= hoje && hoje - d <= 30 * DIA_MS);
  if (dias.length === 0) return null;
  const ultima = Math.max(...dias);
  const historico = (hoje - Math.min(...dias)) / DIA_MS;
  if (historico < 7 || dias.length / historico < 1) return null;
  return hoje - ultima > limiteDias * DIA_MS ? new Date(ultima) : null;
}

/** Dia `dia` do mês de índice `indice`, sem estourar para o mês seguinte. */
function diaNoMes(indice: number, dia: number): Date {
  const ano = Math.floor(indice / 12);
  const mes = indice - ano * 12;
  const ultimo = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ano, mes, Math.min(dia, ultimo)));
}

/** `2027-01` ou `2027-01-10…` → índice do mês; a Pluggy às vezes manda `0001-01`. */
function mesPrevisto(texto: string | null | undefined): number | null {
  const achado = /^(\d{4})-(\d{2})/.exec(texto ?? "");
  if (!achado || Number(achado[1]) < 2000) return null;
  return Number(achado[1]) * 12 + Number(achado[2]) - 1;
}

/** Valor na moeda da conta, com sinal, como veio da Pluggy. */
function valorNaMoedaDaConta(t: TransacaoPluggy, moedaConta = "BRL"): number {
  const estrangeira = !!t.currencyCode && t.currencyCode !== moedaConta;
  if (!estrangeira) return t.amount;
  if (t.amountInAccountCurrency == null) {
    throw new Error("Lançamento em outra moeda sem o valor convertido");
  }
  return Math.sign(t.amount) * Math.abs(t.amountInAccountCurrency);
}

export type CicloCartao = {
  inicio: Date;
  faturaConsolidada: Date | null;
  ultimaFatura: Date | null;
  diaVencimento: number | null;
  diaFechamento: number | null;
  /** Meses entre o mês previsto pelo banco e o vencimento — cada banco conta de um jeito. */
  deslocamentoPrevisao: number;
  vencimentoPorFatura: Map<string, Date>;
};

/**
 * Lê o ciclo do cartão a partir das faturas. `faturaConsolidada` guardada (de
 * uma sincronização anterior) prevalece; só é calculada no primeiro contato.
 */
export function lerCiclo(
  conta: ContaPluggy,
  faturas: FaturaPluggy[],
  transacoes: TransacaoPluggy[],
  inicio: Date,
  faturaConsolidadaGravada?: Date | null,
): CicloCartao {
  const ordenadas = [...faturas].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const vencimentoPorFatura = new Map(ordenadas.map((f) => [f.id, dataPura(f.dueDate)]));
  const ultima = ordenadas.at(-1);
  const comFechamento = ordenadas.filter((f) => f.billClosingDate).at(-1);

  const diferencas = new Map<number, number>();
  for (const t of transacoes) {
    const vencimento = vencimentoPorFatura.get(t.creditCardMetadata?.billId ?? "");
    const previsto = mesPrevisto(t.creditCardMetadata?.billForecastDate);
    if (!vencimento || previsto === null) continue;
    const diferenca = indiceMes(vencimento) - previsto;
    diferencas.set(diferenca, (diferencas.get(diferenca) ?? 0) + 1);
  }
  const deslocamentoPrevisao = [...diferencas].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;

  // Faturas que fecharam até os primeiros dias do mês de início cobrem o que
  // veio antes dele: entram consolidadas, sem compra por compra.
  const limiteFechamento = inicio.getTime() + 5 * DIA_MS;
  const faturaConsolidada =
    faturaConsolidadaGravada !== undefined
      ? faturaConsolidadaGravada
      : (ordenadas
          .filter((f) =>
            f.billClosingDate
              ? dataPura(f.billClosingDate).getTime() < limiteFechamento
              : dataPura(f.dueDate).getTime() < inicio.getTime() + 15 * DIA_MS,
          )
          .map((f) => dataPura(f.dueDate))
          .at(-1) ?? null);

  const dueInformado = conta.creditData?.balanceDueDate;
  return {
    inicio,
    faturaConsolidada,
    ultimaFatura: ultima ? dataPura(ultima.dueDate) : null,
    diaVencimento: ultima
      ? dataPura(ultima.dueDate).getUTCDate()
      : dueInformado
        ? dataPura(dueInformado).getUTCDate()
        : null,
    diaFechamento: comFechamento ? dataPura(comFechamento.billClosingDate!).getUTCDate() : null,
    deslocamentoPrevisao,
    vencimentoPorFatura,
  };
}

/** Em qual fatura (data de vencimento) a transação do cartão cai. */
export function vencimentoDaTransacao(t: TransacaoPluggy, ciclo: CicloCartao): Date | null {
  const daFatura = ciclo.vencimentoPorFatura.get(t.creditCardMetadata?.billId ?? "");
  if (daFatura) return daFatura;
  if (!ciclo.diaVencimento) return null;

  const proximaAberta = ciclo.ultimaFatura
    ? diaNoMes(indiceMes(ciclo.ultimaFatura) + 1, ciclo.diaVencimento)
    : null;
  const dia = diaBrasilia(t.date);
  const previsto = mesPrevisto(t.creditCardMetadata?.billForecastDate);

  const calculado =
    previsto !== null
      ? diaNoMes(previsto + ciclo.deslocamentoPrevisao, ciclo.diaVencimento)
      : ciclo.diaFechamento
        ? calcularVencimentoFatura(dia, ciclo.diaFechamento, ciclo.diaVencimento)
        : proximaAberta;

  // Sem fatura ainda, não pode cair numa que já fechou. A exceção é resíduo
  // antigo sem previsão: fica no ciclo antigo, e por isso nem é importado.
  const residuoAntigo = previsto === null && dia < ciclo.inicio;
  if (calculado && ciclo.ultimaFatura && calculado <= ciclo.ultimaFatura && !residuoAntigo) {
    return proximaAberta;
  }
  return calculado;
}

/** Crédito no cartão cujo valor é o total de uma fatura = pagamento dela. */
function ehPagamentoDeFatura(t: TransacaoPluggy, faturas: FaturaPluggy[]): boolean {
  return t.amount < 0 && faturas.some((f) => centavos(f.totalAmount) === centavos(-t.amount));
}

export type LancamentoDoBanco = {
  pluggyId: string;
  data: Date;
  vencimentoFatura: Date | null;
  tipo: "RECEITA" | "DESPESA";
  valorCentavos: number;
  descricao: string;
  categoriaBanco: string | null;
  parcela: number | null;
  totalParcelas: number | null;
  provisorio: boolean;
};

/** Transações da conta que devem virar item da caixa de entrada. */
export function selecionarLancamentos(
  conta: ContaPluggy,
  transacoes: TransacaoPluggy[],
  inicio: Date,
  ciclo: CicloCartao | null,
  faturas: FaturaPluggy[] = [],
): LancamentoDoBanco[] {
  const lancamentos: LancamentoDoBanco[] = [];

  for (const t of transacoes) {
    const dia = diaBrasilia(t.date);
    const vencimento = ciclo ? vencimentoDaTransacao(t, ciclo) : null;

    if (dia < inicio) {
      // Antes do início só entra, no cartão, o que ainda vai ser cobrado numa
      // fatura posterior à última consolidada.
      if (!ciclo?.faturaConsolidada || !vencimento || vencimento <= ciclo.faturaConsolidada) continue;
      if (ehPagamentoDeFatura(t, faturas)) continue;
    }

    const valor = valorNaMoedaDaConta(t, conta.currencyCode);
    if (centavos(valor) === 0) continue;
    // No banco, positivo é entrada; no cartão, positivo é compra.
    const entrada = conta.type === "CREDIT" ? valor < 0 : valor > 0;

    lancamentos.push({
      pluggyId: t.id,
      data: dia,
      vencimentoFatura: vencimento,
      tipo: entrada ? "RECEITA" : "DESPESA",
      valorCentavos: Math.abs(centavos(valor)),
      descricao: (t.descriptionRaw || t.description || "Sem descrição").trim(),
      categoriaBanco: t.category ?? null,
      parcela: t.creditCardMetadata?.installmentNumber ?? null,
      totalParcelas: t.creditCardMetadata?.totalInstallments ?? null,
      provisorio: t.status === "PENDING",
    });
  }
  return lancamentos;
}

/**
 * Saldo na véspera do início, em centavos. Banco: saldo atual menos o que se
 * movimentou desde então. Cartão: zero — a dívida que ele trazia entra como
 * as faturas consolidadas (`faturasConsolidadas`).
 */
export function saldoInicial(
  conta: ContaPluggy,
  transacoes: TransacaoPluggy[],
  inicio: Date,
): number {
  if (conta.type === "CREDIT") return 0;
  const desdeOInicio = transacoes
    .filter((t) => diaBrasilia(t.date) >= inicio)
    .reduce((soma, t) => soma + centavos(valorNaMoedaDaConta(t, conta.currencyCode)), 0);
  return centavos(conta.balance) - desdeOInicio;
}

/**
 * Faturas que vencem a partir do início mas fecharam antes dele entram como uma
 * linha só cada, datada no vencimento, sem detalhar as compras (decisão de
 * 07/12/2026: o detalhamento começa na fatura seguinte). Já paga antes do
 * início não entra. O que dela tem data posterior ao início vem item a item e é
 * descontado do total.
 */
export function faturasConsolidadas(
  conta: ContaPluggy,
  transacoes: TransacaoPluggy[],
  ciclo: CicloCartao,
  faturas: FaturaPluggy[],
): LancamentoDoBanco[] {
  const linhas: LancamentoDoBanco[] = [];
  for (const fatura of faturas) {
    const vencimento = dataPura(fatura.dueDate);
    if (!ciclo.faturaConsolidada || vencimento > ciclo.faturaConsolidada || vencimento < ciclo.inicio) continue;

    const fechamento = fatura.billClosingDate ? dataPura(fatura.billClosingDate) : null;
    const pagaAntes = transacoes.some((t) => {
      const dia = diaBrasilia(t.date);
      return (
        centavos(-t.amount) === centavos(fatura.totalAmount) &&
        dia < ciclo.inicio &&
        (!fechamento || dia >= fechamento)
      );
    });
    if (pagaAntes) continue;

    const itemAItem = transacoes
      .filter((t) => t.creditCardMetadata?.billId === fatura.id && diaBrasilia(t.date) >= ciclo.inicio)
      .filter((t) => !ehPagamentoDeFatura(t, faturas))
      .reduce((soma, t) => soma + centavos(valorNaMoedaDaConta(t, conta.currencyCode)), 0);
    const valor = centavos(fatura.totalAmount) - itemAItem;
    if (valor === 0) continue;

    linhas.push({
      pluggyId: `fatura:${fatura.id}`,
      data: vencimento,
      vencimentoFatura: vencimento,
      tipo: valor > 0 ? "DESPESA" : "RECEITA",
      valorCentavos: Math.abs(valor),
      descricao: `Fatura consolidada, vencimento ${formatarData(vencimento)}`,
      categoriaBanco: null,
      parcela: null,
      totalParcelas: null,
      provisorio: false,
    });
  }
  return linhas;
}

/** "BANCO INTER" → "Inter"; "Banco Santander Pessoa Física" → "Santander". */
function nomeDoBanco(nome: string): string {
  const limpo = nome
    .replace(/\b(banco|pessoa\s+f[ií]sica|conta\s+corrente|s\.?a\.?)(?![\p{L}])/giu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (limpo || nome.trim())
    .toLocaleLowerCase("pt-BR")
    .replace(/(^|\s)(\p{L})/gu, (_, antes: string, letra: string) => antes + letra.toLocaleUpperCase("pt-BR"));
}

export function tipoDaConta(conta: ContaPluggy): "CORRENTE" | "POUPANCA" | "CARTAO" {
  if (conta.type === "CREDIT") return "CARTAO";
  return conta.subtype === "SAVINGS_ACCOUNT" ? "POUPANCA" : "CORRENTE";
}

/** Nome inicial da conta no Flow; a pessoa renomeia à vontade depois. */
export function nomeDaConta(conta: ContaPluggy, contasDoItem: ContaPluggy[]): string {
  const corrente = contasDoItem.find((c) => c.subtype === "CHECKING_ACCOUNT");
  const banco = nomeDoBanco(corrente?.marketingName || corrente?.name || conta.marketingName || conta.name);
  const tipo = tipoDaConta(conta);
  if (tipo === "CARTAO") return `Cartão ${banco}`;
  return tipo === "POUPANCA" ? `Poupança ${banco}` : banco;
}
