import { db } from "@/lib/db";
import { sugerir } from "@/services/importacao/sugestoes";

/**
 * Sugere categoria e fornecedor para os itens que ainda não passaram por isso.
 * Não é Server Action — quem chama já autenticou e definiu o espaço.
 */
export async function sugerirPendentes(empresaId: string): Promise<number> {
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
  return itens.length;
}
