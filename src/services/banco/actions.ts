"use server";

import { revalidatePath } from "next/cache";

import { db } from "@/lib/db";
import { requireEscrita } from "@/lib/permissoes";
import { requireSessao } from "@/lib/sessao";
import { confirmarNaCaixa } from "@/services/banco/confirmacao";
import { temPluggy } from "@/services/banco/index";
import { sugerirPendentes } from "@/services/banco/sugestoes-caixa";
import type { LinhaImportacao, ResultadoConfirmacao } from "@/services/importacao/dto";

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

/** Leva para os lançamentos o que a pessoa marcou numa conta. */
export async function confirmarCaixa(input: {
  contaBancoId: string;
  linhas: LinhaImportacao[];
}): Promise<ResultadoConfirmacao> {
  const empresaId = await obterEmpresa();
  const resultado = await confirmarNaCaixa({
    empresaId,
    contaBancoId: input.contaBancoId,
    escolhas: input.linhas,
  });
  revalidar();
  return resultado;
}

/** "Atualizar agora": só deixa o pedido — quem tem as chaves é o sincronizador. */
export async function pedirSincronizacao() {
  const empresaId = await obterEmpresa();
  if (!(await temPluggy(empresaId))) throw new Error("Este espaço não tem banco ligado.");
  const aberta = await db.sincronizacao.findFirst({
    where: { empresaId, situacao: { in: ["PEDIDA", "RODANDO"] } },
  });
  if (!aberta) await db.sincronizacao.create({ data: { empresaId, manual: true } });
  revalidatePath("/caixa-de-entrada");
}

/** Sugere categoria e fornecedor para os itens que ainda não passaram por isso. */
export async function sugerirNaCaixa(): Promise<number> {
  const empresaId = await obterEmpresa();
  const quantidade = await sugerirPendentes(empresaId);
  revalidatePath("/caixa-de-entrada");
  return quantidade;
}

export async function dispensarAviso(id: string) {
  const empresaId = await obterEmpresa();
  await db.lancamentoBanco.updateMany({
    where: { id, contaBanco: { empresaId } },
    data: { aviso: null },
  });
  revalidatePath("/caixa-de-entrada");
}
