"use server";

import { revalidatePath } from "next/cache";

import { db } from "@/lib/db";
import { requireEscrita } from "@/lib/permissoes";
import { requireSessao } from "@/lib/sessao";
import { temBanco } from "@/services/banco/index";
import { podemSerPar, type Ponta } from "@/services/banco/transferencias";
import type { LinhaImportacao, ResultadoConfirmacao } from "@/services/importacao/dto";
import { FalhaDeLinha, gravarLinhas, type LinhaParaGravar } from "@/services/importacao/nucleo";
import { sugerir } from "@/services/importacao/sugestoes";

async function obterEmpresa() {
  const sessao = await requireSessao();
  if (!sessao.empresaAtiva) throw new Error("Sem empresa ativa");
  requireEscrita(sessao);
  return sessao.empresaAtiva.id;
}

function revalidar() {
  revalidatePath("/caixa-de-entrada");
  revalidatePath("/movimentacoes");
  revalidatePath("/contas");
  revalidatePath("/");
}

/**
 * Leva para os lançamentos o que a pessoa marcou numa conta. Do navegador só
 * valem as escolhas (descrição, categoria, transferência…): data, valor, tipo
 * e fatura são relidos da caixa de entrada.
 */
export async function confirmarCaixa(input: {
  contaBancoId: string;
  linhas: LinhaImportacao[];
}): Promise<ResultadoConfirmacao> {
  const empresaId = await obterEmpresa();
  const vinculo = await db.contaBanco.findFirst({
    where: { id: input.contaBancoId, empresaId },
    include: { conta: true },
  });
  if (!vinculo) throw new Error("Conta não encontrada neste espaço.");

  const itens = await db.lancamentoBanco.findMany({
    where: {
      contaBancoId: vinculo.id,
      pluggyId: { in: input.linhas.map((l) => l.id) },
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
  for (const escolha of input.linhas) {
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
    },
  });
  resultado.duplicadas += jaResolvidas;

  revalidar();
  return resultado;
}

/** "Atualizar agora": só deixa o pedido — quem tem as chaves é o sincronizador. */
export async function pedirSincronizacao() {
  const empresaId = await obterEmpresa();
  if (!(await temBanco(empresaId))) throw new Error("Este espaço não tem banco ligado.");
  const aberta = await db.sincronizacao.findFirst({
    where: { empresaId, situacao: { in: ["PEDIDA", "RODANDO"] } },
  });
  if (!aberta) await db.sincronizacao.create({ data: { empresaId, manual: true } });
  revalidatePath("/caixa-de-entrada");
}

/** Sugere categoria e fornecedor para os itens que ainda não passaram por isso. */
export async function sugerirNaCaixa(): Promise<number> {
  const empresaId = await obterEmpresa();
  const itens = await db.lancamentoBanco.findMany({
    where: { contaBanco: { empresaId }, situacao: "AGUARDANDO", removidoEm: null, sugeridoEm: null },
    orderBy: { data: "desc" },
    take: 200,
  });
  const sugestoes = await sugerir(
    empresaId,
    itens.map((i) => ({ id: i.id, descricao: i.descricao, tipo: i.tipo, dica: i.categoriaBanco })),
  );
  const agora = new Date();
  await db.$transaction(
    itens.map((i) => {
      const s = sugestoes.get(i.id);
      return db.lancamentoBanco.update({
        where: { id: i.id },
        data: {
          sugeridoEm: agora,
          categoriaSugeridaId: s?.categoriaId ?? null,
          contatoSugeridoId: s?.contatoId ?? null,
          origemSugestao: s?.origem ?? null,
        },
      });
    }),
  );
  revalidatePath("/caixa-de-entrada");
  return itens.length;
}

export async function dispensarAviso(id: string) {
  const empresaId = await obterEmpresa();
  await db.lancamentoBanco.updateMany({
    where: { id, contaBanco: { empresaId } },
    data: { aviso: null },
  });
  revalidatePath("/caixa-de-entrada");
}
