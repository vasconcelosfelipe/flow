import { db } from "@/lib/db";
import { reaprenderNaCaixa } from "@/services/banco/sugestoes-caixa";

/**
 * Lançamento excluído ou com a conciliação desfeita: o item do banco que o
 * originou volta a esperar revisão, para não sumir sem ninguém perceber.
 * Não é Server Action — quem chama já conferiu o espaço dos ids.
 */
export async function devolverParaCaixa(movimentacaoIds: string[]) {
  const where = { movimentacaoId: { in: movimentacaoIds }, situacao: "CONFIRMADO" as const };
  const afetado = await db.lancamentoBanco.findFirst({
    where,
    select: { contaBanco: { select: { empresaId: true } } },
  });
  if (!afetado) return;
  await db.lancamentoBanco.updateMany({
    where,
    data: { situacao: "AGUARDANDO", movimentacaoId: null, aviso: null, confirmadoPor: null },
  });
  await reaprenderNaCaixa(afetado.contaBanco.empresaId);
}
