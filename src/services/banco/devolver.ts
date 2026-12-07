import { db } from "@/lib/db";

/**
 * Lançamento excluído ou com a conciliação desfeita: o item do banco que o
 * originou volta a esperar revisão, para não sumir sem ninguém perceber.
 * Não é Server Action — quem chama já conferiu o espaço dos ids.
 */
export async function devolverParaCaixa(movimentacaoIds: string[]) {
  await db.lancamentoBanco.updateMany({
    where: { movimentacaoId: { in: movimentacaoIds }, situacao: "CONFIRMADO" },
    data: { situacao: "AGUARDANDO", movimentacaoId: null, aviso: null, confirmadoPor: null },
  });
}
