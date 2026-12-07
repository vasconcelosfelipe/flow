/**
 * Criação de categoria pela Sol. Só cria: renomear, desativar e apagar
 * continuam na tela.
 */
import type { TipoMovimentacao } from "@prisma/client";

import { db } from "@/lib/db";
import { ErroDaApi } from "@/services/sol/http";

const LIMITE_EM_24H = 10;

/** Para comparar nomes sem diferenciar maiúsculas, acentos e espaços. */
export const comparavel = (nome: string) =>
  nome.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

function lerPedido(corpo: unknown) {
  const invalido = new ErroDaApi(400, "Envie nome, tipo (RECEITA ou DESPESA) e, se quiser, pai_id.");
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) throw invalido;
  const { nome, tipo, pai_id: paiId, ...resto } = corpo as Record<string, unknown>;
  if (Object.keys(resto).length > 0 || typeof nome !== "string") throw invalido;
  if (tipo !== "RECEITA" && tipo !== "DESPESA") throw invalido;
  if (paiId !== undefined && paiId !== null && typeof paiId !== "string") throw invalido;
  const limpo = nome.replace(/\s+/g, " ").trim();
  if (limpo.length < 2 || limpo.length > 40) {
    throw new ErroDaApi(400, "O nome precisa ter de 2 a 40 caracteres.");
  }
  return { nome: limpo, tipo: tipo as TipoMovimentacao, paiId: paiId || null };
}

export async function criarCategoriaSol(empresaId: string, corpo: unknown) {
  const { nome, tipo, paiId } = lerPedido(corpo);

  return db.$transaction(async (tx) => {
    // Um de cada vez por espaço: dois pedidos juntos não criam o mesmo nome.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${empresaId}))`;

    const ativas = await tx.categoria.findMany({
      where: { empresaId, ativa: true },
      include: { categoriaPai: { select: { nome: true } } },
    });

    const igual = ativas.find((c) => c.tipo === tipo && comparavel(c.nome) === comparavel(nome));
    if (igual) {
      throw new ErroDaApi(409, "Já existe uma categoria com esse nome.", {
        categoria: {
          id: igual.id,
          nome: igual.nome,
          tipo: igual.tipo,
          pai: igual.categoriaPai?.nome ?? null,
        },
      });
    }

    const pai = paiId ? ativas.find((c) => c.id === paiId) : null;
    if (paiId && (!pai || pai.categoriaPaiId || pai.tipo !== tipo)) {
      throw new ErroDaApi(400, "A categoria pai precisa ser uma categoria principal do mesmo tipo.");
    }

    const recentes = await tx.acaoSol.count({
      where: {
        empresaId,
        categoriaCriadaId: { not: null },
        criadaEm: { gte: new Date(Date.now() - 86_400_000) },
      },
    });
    if (recentes >= LIMITE_EM_24H) {
      throw new ErroDaApi(429, `Limite de ${LIMITE_EM_24H} categorias novas por dia atingido.`);
    }

    // Subcategoria herda linha da DRE, ícone e cor da mãe, como na tela.
    const categoria = await tx.categoria.create({
      data: {
        empresaId,
        nome,
        tipo,
        ...(pai && {
          categoriaPaiId: pai.id,
          linhaDreId: pai.linhaDreId,
          icone: pai.icone,
          cor: pai.cor,
        }),
      },
    });
    await tx.acaoSol.create({
      data: {
        empresaId,
        categoriaCriadaId: categoria.id,
        escolha: { criar_categoria: nome, tipo, pai_id: paiId },
        desfazer: {},
      },
    });
    return { id: categoria.id, nome: categoria.nome, tipo: categoria.tipo, pai: pai?.nome ?? null };
  });
}
