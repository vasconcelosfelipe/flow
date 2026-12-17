/**
 * Leva para os lançamentos itens da caixa de entrada. Usado pela tela e pela
 * API da Sol — quem chama já autenticou e definiu o espaço. Não é Server Action.
 */
import type { Prisma } from "@prisma/client";

import { db } from "@/lib/db";
import { reaprenderNaCaixa } from "@/services/banco/sugestoes-caixa";
import { podemSerPar, type Ponta } from "@/services/banco/transferencias";
import type { LinhaImportacao, ResultadoConfirmacao } from "@/services/importacao/dto";
import {
  FalhaDeLinha,
  gravarLinhas,
  type EfeitoDaLinha,
  type LinhaParaGravar,
} from "@/services/importacao/nucleo";

/**
 * De `escolhas` só valem as decisões (descrição, categoria, transferência…):
 * data, valor, tipo e fatura são relidos da caixa de entrada.
 */
export async function confirmarNaCaixa({
  empresaId,
  contaBancoId,
  escolhas,
  aoConfirmar,
}: {
  empresaId: string;
  contaBancoId: string;
  escolhas: LinhaImportacao[];
  /** Roda na mesma transação da gravação, depois de o item ser marcado. */
  aoConfirmar?: (
    tx: Prisma.TransactionClient,
    linha: LinhaParaGravar,
    efeito: EfeitoDaLinha,
  ) => Promise<void>;
}): Promise<ResultadoConfirmacao> {
  const vinculo = await db.contaBanco.findFirst({
    where: { id: contaBancoId, empresaId },
    include: { conta: true },
  });
  if (!vinculo) throw new Error("Conta não encontrada neste espaço.");

  const itens = await db.lancamentoBanco.findMany({
    where: {
      contaBancoId: vinculo.id,
      pluggyId: { in: escolhas.map((l) => l.id) },
      situacao: "AGUARDANDO",
      removidoEm: null,
    },
  });
  const porId = new Map(itens.map((i) => [i.pluggyId, i]));

  const outras = await db.contaBanco.findMany({
    where: { empresaId, id: { not: vinculo.id } },
    include: { conta: true, lancamentos: { where: { situacao: "AGUARDANDO", removidoEm: null } } },
  });
  const paresUsados = new Set<string>();

  /** O item da outra conta que é a outra ponta desta transferência. */
  function acharPar(item: (typeof itens)[number], contaId: string) {
    const outra = outras.find((o) => o.contaId === contaId);
    if (!outra) return null;
    const ponta = (l: typeof item, v: { contaId: string; conta: { tipo: string } }): Ponta => ({
      id: l.id,
      contaId: v.contaId,
      cartao: v.conta.tipo === "CARTAO",
      tipo: l.tipo,
      valorCentavos: l.valorCentavos,
      data: l.data,
    });
    const par = outra.lancamentos
      .filter((l) => !paresUsados.has(l.pluggyId) && podemSerPar(ponta(item, vinculo!), ponta(l, outra)))
      .sort((a, b) => Math.abs(+a.data - +item.data) - Math.abs(+b.data - +item.data))[0];
    if (!par) return null;
    paresUsados.add(par.pluggyId);
    return { fitId: par.pluggyId, descricaoOriginal: par.descricao, data: par.data };
  }

  const linhas: LinhaParaGravar[] = [];
  let jaResolvidas = 0;
  for (const escolha of escolhas) {
    const item = porId.get(escolha.id);
    if (!item) {
      // Resolvida em outra tela (ex.: como a outra ponta de uma transferência).
      jaResolvidas++;
      continue;
    }
    const transferencia =
      !escolha.ignorarPermanentemente && escolha.ehTransferencia ? escolha.contaTransferenciaId : null;
    linhas.push({
      id: item.pluggyId,
      descricao: escolha.descricao.trim() || (transferencia ? "" : item.descricao),
      descricaoOriginal: item.descricao,
      data: item.data,
      valorCentavos: item.valorCentavos,
      tipo: item.tipo,
      status: escolha.status,
      categoriaSugerida: null,
      conciliaCom: escolha.conciliaCom,
      baixaPeloValorDoBanco: escolha.baixaPeloValorDoBanco,
      incluir: escolha.incluir,
      ignorarPermanentemente: escolha.ignorarPermanentemente,
      categoriaId: escolha.categoriaId,
      contatoId: escolha.contatoId,
      origemSugestao: null,
      ehTransferencia: !!transferencia,
      contaTransferenciaId: transferencia,
      divisao: escolha.divisao,
      vencimentoFatura: item.vencimentoFatura,
      numeroDaParcela:
        item.parcela && item.totalParcelas && item.totalParcelas > 1
          ? { numero: item.parcela, total: item.totalParcelas }
          : null,
      parTransferencia: transferencia ? acharPar(item, transferencia) : null,
    });
  }

  const resultado = await gravarLinhas({
    empresaId,
    conta: vinculo.conta,
    nomeArquivo: `Banco — ${vinculo.conta.nome}`,
    formato: "PLUGGY",
    linhas,
    // Na mesma transação da gravação: item e lançamento mudam juntos.
    aoGravar: async (tx, linha, efeito) => {
      const marcar = async (pluggyId: string, movimentacaoId: string | null) => {
        const { count } = await tx.lancamentoBanco.updateMany({
          where: { pluggyId, situacao: "AGUARDANDO" },
          data: { situacao: movimentacaoId ? "CONFIRMADO" : "IGNORADO", movimentacaoId },
        });
        if (count !== 1) throw new FalhaDeLinha("Este lançamento já foi resolvido em outra tela.");
      };
      await marcar(linha.id, efeito.movimentacaoId);
      if (linha.parTransferencia && efeito.parMovimentacaoId) {
        await marcar(linha.parTransferencia.fitId, efeito.parMovimentacaoId);
      }
      await aoConfirmar?.(tx, linha, efeito);
    },
  });
  resultado.duplicadas += jaResolvidas;
  await reaprenderNaCaixa(empresaId);

  return resultado;
}
