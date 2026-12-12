"use server";

import { revalidatePath } from "next/cache";

import { db } from "@/lib/db";
import { parseOfx } from "@/lib/ofx";
import { requireEscrita } from "@/lib/permissoes";
import { requireSessao } from "@/lib/sessao";
import { ehPorExtrato } from "@/services/banco/index";
import { casar } from "@/services/importacao/casamento";
import { gravarLinhas } from "@/services/importacao/nucleo";
import { sugerir } from "@/services/importacao/sugestoes";
import { mapearMovimentacao } from "@/services/movimentacoes/index";
import type {
  LinhaImportacao,
  ResultadoConfirmacao,
  ResumoImportacao,
  StatusLinhaImportacao,
} from "@/services/importacao/dto";

async function obterEmpresa() {
  const sessao = await requireSessao();
  if (!sessao.empresaAtiva) throw new Error("Sem empresa ativa");
  requireEscrita(sessao);
  return sessao.empresaAtiva.id;
}

/**
 * Lê o extrato, separa o que é novo do que já existe, e casa o que fecha uma
 * pendência em aberto (mesma conta, mesmo tipo, mesmo valor). Não grava nada
 * ainda — é a base pra tela de revisão decidir o que entra.
 *
 * Em conta ligada ao banco, também reconhece o que já entrou pela caixa de
 * entrada, para o mesmo gasto não ser lançado duas vezes.
 */
export async function processarArquivoOfx(
  conteudo: string,
  nomeArquivo: string,
  contaId: string,
): Promise<ResumoImportacao> {
  const empresaId = await obterEmpresa();
  const conta = await db.conta.findFirstOrThrow({
    where: { id: contaId, empresaId },
    include: { vinculoBanco: true },
  });

  const { transacoes } = parseOfx(conteudo);
  if (transacoes.length === 0) {
    throw new Error("Não encontrei nenhum lançamento neste arquivo. Confira se é um OFX de extrato bancário.");
  }

  const fitIds = transacoes.map((t) => t.fitId);
  const incluir = { categoria: true, conta: true, contato: true } as const;

  const [existentes, ignoradas, pendencias, jaLancadas, naCaixa] = await Promise.all([
    // Só CONCILIADO conta como "já importada" — é o único status que deveria
    // ter origemFitId de verdade. Uma movimentação que saiu de CONCILIADO (por
    // desfazer, por exclusão, ou por edição direta do status) não deve travar
    // a linha do extrato pra sempre, mesmo que o origemFitId antigo não tenha
    // sido limpo em algum caminho de código passado.
    db.movimentacao.findMany({
      where: { contaId, origemFitId: { in: fitIds }, status: "CONCILIADO" },
      select: { origemFitId: true },
    }),
    // Linhas marcadas "ignorar permanentemente" numa importação anterior —
    // não viraram lançamento, só a chave de dedup.
    db.importacaoLinha.findMany({
      where: { contaId, fitId: { in: fitIds } },
      select: { fitId: true },
    }),
    // `orderBy` é obrigatório aqui: quando duas ou mais pendências têm o
    // mesmo valor (parcelas de um parcelamento, por exemplo, todas com o
    // mesmo valorCentavos), o casamento pega a PRIMEIRA da lista — sem
    // ordenar por vencimento, a ordem do Postgres não é garantida (pode até
    // mudar entre importações), e uma parcela futura pode fechar antes da
    // parcela vencida hoje, deixando a que realmente venceu presa em aberto
    // mesmo depois do pagamento ser reconhecido.
    db.movimentacao.findMany({
      where: { empresaId, contaId, status: "PENDENTE", data: null },
      include: incluir,
      orderBy: { dataVencimento: "asc" },
    }),
    // Lançamentos feitos à mão ou vindos do banco, sem chave de outro OFX.
    conta.vinculoBanco
      ? db.movimentacao.findMany({
          where: {
            empresaId,
            contaId,
            status: { in: ["PAGO", "CONCILIADO"] },
            data: { not: null },
            divisaoId: null,
            // Conta por extrato: o que veio de outro OFX é outra transação,
            // como na caixa de entrada.
            ...(ehPorExtrato(conta.vinculoBanco)
              ? { origemFitId: null }
              : { OR: [{ origemFitId: null }, { lancamentosBanco: { some: {} } }] }),
          },
          include: incluir,
        })
      : [],
    // Extrato que a Sol já enviou: a linha espera na caixa de entrada, e
    // lançá-la aqui também duplicaria.
    conta.vinculoBanco
      ? db.lancamentoBanco.findMany({
          where: {
            contaBancoId: conta.vinculoBanco.id,
            pluggyId: { in: [...fitIds, ...fitIds.map((f) => `ofx:${contaId}:${f}`)] },
          },
          select: { pluggyId: true },
        })
      : [],
  ]);

  const fitIdsExistentes = new Set([
    ...existentes.map((e) => e.origemFitId),
    // A chave da caixa pode levar o prefixo da conta (FITID igual em outra).
    ...naCaixa.map((i) => i.pluggyId.replace(`ofx:${contaId}:`, "")),
  ]);
  const fitIdsIgnorados = new Set(ignoradas.map((i) => i.fitId));
  const situacaoAnterior = (fitId: string): StatusLinhaImportacao | null =>
    fitIdsExistentes.has(fitId) ? "DUPLICADA" : fitIdsIgnorados.has(fitId) ? "IGNORADA" : null;

  const casamentos = casar(
    transacoes
      .filter((t) => !situacaoAnterior(t.fitId))
      .map((t) => ({ id: t.fitId, tipo: t.tipo, valorCentavos: t.valorCentavos, data: t.data })),
    jaLancadas,
    pendencias,
  );

  // Só linha nova de fato precisa de sugestão — a que casou herda categoria e
  // fornecedor do lançamento com que casou.
  const sugestoes = await sugerir(
    empresaId,
    transacoes
      .filter((t) => !situacaoAnterior(t.fitId) && !casamentos.has(t.fitId))
      .map((t) => ({ id: t.fitId, descricao: t.descricao, tipo: t.tipo })),
  );

  const linhas: LinhaImportacao[] = transacoes.map((t) => {
    const casamento = casamentos.get(t.fitId);
    const status = situacaoAnterior(t.fitId) ?? casamento?.status ?? "NOVA";
    const sugestao = status === "NOVA" ? sugestoes.get(t.fitId) : undefined;

    return {
      id: t.fitId,
      // Sempre o texto cru do banco: sugerir outro nome por cima (do
      // histórico) escondia o que era o lançamento original e, quando o
      // match errava, a pessoa não tinha como saber. Categoria/fornecedor
      // continuam sugeridos; o nome só a pessoa muda, à mão.
      descricao: t.descricao,
      descricaoOriginal: t.descricao,
      data: t.data,
      valorCentavos: t.valorCentavos,
      tipo: t.tipo,
      status,
      // Sugestão automática de categoria fica pra uma próxima etapa — por
      // enquanto a pessoa categoriza depois, em Movimentações.
      categoriaSugerida: null,
      conciliaCom: casamento ? mapearMovimentacao(casamento.movimentacao) : null,
      incluir: status !== "DUPLICADA" && status !== "IGNORADA",
      ignorarPermanentemente: false,
      categoriaId: casamento?.movimentacao.categoriaId ?? sugestao?.categoriaId ?? null,
      contatoId: casamento?.movimentacao.contatoId ?? sugestao?.contatoId ?? null,
      origemSugestao: sugestao?.origem ?? null,
      ehTransferencia: false,
      contaTransferenciaId: null,
      divisao: null,
    };
  });

  return {
    arquivoNome: nomeArquivo,
    conta: { id: conta.id, nome: conta.nome, cor: conta.cor, tipo: conta.tipo },
    linhas,
    // Mesma lista já buscada acima pra casar `CONCILIAVEL` — o editor de
    // divisão de uma linha reaproveita, não faz query nova.
    pendenciasAbertas: pendencias.map((p) => mapearMovimentacao(p)),
  };
}

/** Grava as linhas revisadas — a regra está em `gravarLinhas`. */
export async function confirmarImportacao(input: {
  nomeArquivo: string;
  contaId: string;
  linhas: LinhaImportacao[];
}): Promise<ResultadoConfirmacao> {
  const empresaId = await obterEmpresa();
  const conta = await db.conta.findFirst({ where: { id: input.contaId, empresaId } });
  if (!conta) throw new Error("Conta não encontrada neste espaço.");

  const resultado = await gravarLinhas({
    empresaId,
    conta,
    nomeArquivo: input.nomeArquivo,
    formato: "OFX",
    // Fatura, parcela e par só existem para o que vem do banco: o que chegar
    // do navegador nesses campos é descartado.
    linhas: input.linhas.map((l) => ({
      ...l,
      vencimentoFatura: null,
      numeroDaParcela: null,
      parTransferencia: null,
    })),
  });

  revalidatePath("/movimentacoes");
  revalidatePath("/");

  return resultado;
}
