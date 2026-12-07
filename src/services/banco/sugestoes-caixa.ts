import { db } from "@/lib/db";
import { sugerir, sugerirPeloHistorico } from "@/services/importacao/sugestoes";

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

/**
 * Depois de confirmar ou desfazer, o histórico mudou: refaz o que está na fila.
 * O histórico vale mais que o palpite da IA; sugestão que vinha de um histórico
 * que deixou de existir volta a ser pedida. Nunca lança erro — a confirmação já
 * está gravada.
 */
export async function reaprenderNaCaixa(empresaId: string): Promise<void> {
  try {
    const itens = await db.lancamentoBanco.findMany({
      where: {
        contaBanco: { empresaId },
        situacao: "AGUARDANDO",
        removidoEm: null,
        sugeridoEm: { not: null },
      },
    });
    if (itens.length === 0) return;
    const aprendidas = await sugerirPeloHistorico(empresaId, itens);

    for (const item of itens) {
      const aprendida = aprendidas.get(item.id);
      const daIA = item.origemSugestao === "ia";
      let dados;
      if (aprendida) {
        // O que o histórico não sabe, o palpite da IA continua preenchendo.
        dados = {
          categoriaSugeridaId: aprendida.categoriaId ?? (daIA ? item.categoriaSugeridaId : null),
          contatoSugeridoId: aprendida.contatoId ?? (daIA ? item.contatoSugeridoId : null),
          origemSugestao: aprendida.categoriaId || !daIA ? "trigrama" : "ia",
        };
        if (
          dados.categoriaSugeridaId === item.categoriaSugeridaId &&
          dados.contatoSugeridoId === item.contatoSugeridoId &&
          dados.origemSugestao === item.origemSugestao
        ) {
          continue;
        }
      } else if (item.origemSugestao === "trigrama") {
        dados = {
          sugeridoEm: null,
          categoriaSugeridaId: null,
          contatoSugeridoId: null,
          origemSugestao: null,
        };
      } else {
        continue;
      }
      // Só se continua na fila: pode ter sido confirmado enquanto isso.
      await db.lancamentoBanco.updateMany({
        where: { id: item.id, situacao: "AGUARDANDO" },
        data: dados,
      });
    }
  } catch (erro) {
    console.error("[sugestoes] não consegui reaprender:", erro);
  }
}
