/**
 * O que a Sol pode fazer: ver a caixa de entrada, confirmar um item (também
 * dando baixa numa conta a pagar pelo valor do banco) e desfazer o que ela
 * mesma confirmou. Não apaga e não ignora. Contas a pagar: `compromissos.ts`.
 *
 * Contrato: `Sol-Agent/docs/API-SOL.md`. Usa a mesma leitura e a mesma
 * gravação da tela, para as duas nunca divergirem.
 */
import type { Prisma } from "@prisma/client";

import { db } from "@/lib/db";
import { confirmarNaCaixa } from "@/services/banco/confirmacao";
import { mesDaFatura } from "@/services/banco/faturas";
import { contarAguardando, montarCaixa } from "@/services/banco/index";
import { reaprenderNaCaixa, sugerirPendentes } from "@/services/banco/sugestoes-caixa";
import { chaveDeIguais } from "@/services/importacao/descricao";
import type { LinhaImportacao } from "@/services/importacao/dto";
import type { MovimentacaoResumo } from "@/services/movimentacoes/dto";
import { candidatosDe, PENDENCIA_ABERTA, pendenciasAbertas } from "@/services/sol/compromissos";
import { ErroDaApi } from "@/services/sol/http";

const dia = (data: Date) => data.toISOString().slice(0, 10);

export async function listarPendencias(empresaId: string, limite: number) {
  // Falha na sugestão não pode impedir a lista.
  await sugerirPendentes(empresaId).catch((e) => console.error("[api-sol] sugestão falhou:", e));

  const [caixa, categorias, ids, abertas] = await Promise.all([
    montarCaixa(empresaId),
    db.categoria.findMany({ where: { empresaId, ativa: true } }),
    db.lancamentoBanco.findMany({
      where: { contaBanco: { empresaId }, situacao: "AGUARDANDO", removidoEm: null },
      select: { id: true, pluggyId: true },
    }),
    pendenciasAbertas(empresaId),
  ]);
  const idDoItem = new Map(ids.map((i) => [i.pluggyId, i.id]));
  const categoriaPorId = new Map(categorias.map((c) => [c.id, c]));
  const nomeDaConta = new Map(caixa.contas.map((c) => [c.conta.id, c.conta.nome]));

  const todas = caixa.contas
    .flatMap((c) => c.linhas.map((linha) => ({ conta: c.conta, linha })))
    .sort((a, b) => +a.linha.data - +b.linha.data);

  // Iguais: mesmo tipo e mesmo texto do banco, em toda a fila (não só no
  // limite pedido). O que tem casamento ou transferência se resolve um a um.
  const grupos = new Map<string, typeof todas>();
  const chaveDoGrupo = ({ linha }: (typeof todas)[number]) => {
    if (linha.conciliaCom || linha.contaTransferenciaId) return null;
    const chave = chaveDeIguais(linha.descricao);
    return chave && `${linha.tipo}::${chave}`;
  };
  for (const entrada of todas) {
    const chave = chaveDoGrupo(entrada);
    if (chave) grupos.set(chave, [...(grupos.get(chave) ?? []), entrada]);
  }
  const iguaisDe = (entrada: (typeof todas)[number]) =>
    (grupos.get(chaveDoGrupo(entrada) ?? "") ?? [])
      .filter((outra) => outra !== entrada)
      .slice(0, 20)
      .map(({ conta, linha }) => ({
        id: idDoItem.get(linha.id),
        data: dia(linha.data),
        conta: conta.nome,
        valor_centavos: linha.valorCentavos,
        parcela: linha.parcela ?? null,
      }));

  const faturaDe = (contaId: string, vencimento: Date) => {
    const fatura = caixa.contas
      .find((c) => c.conta.id === contaId)
      ?.faturas.find((f) => mesDaFatura(f.vencimento) === mesDaFatura(vencimento));
    return (
      fatura && {
        fatura: {
          vencimento: dia(fatura.vencimento),
          situacao: fatura.situacao,
          total_centavos: fatura.totalCentavos,
          pago_centavos: fatura.pagoCentavos,
          pago_em: fatura.pagoEm ? dia(fatura.pagoEm) : null,
        },
      }
    );
  };

  const { ultimaEm, falhou, atrasada, mensagens } = caixa.sincronizacao;
  return {
    total: todas.length,
    sincronizacao: { ultima_em: ultimaEm?.toISOString() ?? null, falhou, atrasada, avisos: mensagens },
    itens: todas.slice(0, limite).map((entrada) => {
      const { conta, linha } = entrada;
      const iguais = iguaisDe(entrada);
      const sugerida = linha.origemSugestao ? categoriaPorId.get(linha.categoriaId ?? "") : undefined;
      return {
        id: idDoItem.get(linha.id),
        conta: conta.nome,
        conta_tipo: conta.tipo,
        data: dia(linha.data),
        tipo: linha.tipo,
        valor_centavos: linha.valorCentavos,
        descricao: linha.descricao,
        parcela: linha.parcela ?? null,
        provisorio: !!linha.provisorio,
        vencimento_fatura: linha.vencimentoFatura ? dia(linha.vencimentoFatura) : null,
        sugestao:
          sugerida && sugerida.tipo === linha.tipo
            ? { categoria_id: sugerida.id, categoria: sugerida.nome }
            : null,
        casamento: linha.conciliaCom
          ? { tipo: linha.status, descricao: linha.conciliaCom.descricao }
          : null,
        transferencia: linha.contaTransferenciaId
          ? { conta_id: linha.contaTransferenciaId, conta: nomeDaConta.get(linha.contaTransferenciaId) }
          : null,
        // O que bate exato já vem em `casamento`; aqui, valor ou data diferentes.
        candidatos:
          linha.status === "JA_LANCADA" ? [] : candidatosDe(linha, abertas, linha.conciliaCom?.id),
        ...(iguais.length > 0 && { iguais }),
        ...(linha.vencimentoFatura && faturaDe(conta.id, linha.vencimentoFatura)),
      };
    }),
  };
}

export async function listarCategoriasSol(empresaId: string) {
  const categorias = await db.categoria.findMany({
    where: { empresaId, ativa: true },
    include: { categoriaPai: { select: { nome: true } } },
    orderBy: { nome: "asc" },
  });
  return {
    categorias: categorias.map((c) => ({
      id: c.id,
      nome: c.nome,
      tipo: c.tipo,
      pai: c.categoriaPai?.nome ?? null,
    })),
  };
}

export async function listarContasSol(empresaId: string) {
  const contas = await db.conta.findMany({
    where: { empresaId, ativa: true },
    orderBy: { criadoEm: "asc" },
    select: { id: true, nome: true, tipo: true },
  });
  return { contas };
}

type Escolha =
  | { categoria_id: string }
  | { transferencia_conta_id: string }
  | { aceitar_casamento: true }
  | { baixar_compromisso_id: string };

function lerEscolha(corpo: unknown): Escolha {
  const invalido = new ErroDaApi(
    400,
    "Envie exatamente um destes: categoria_id, transferencia_conta_id, aceitar_casamento ou baixar_compromisso_id.",
  );
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) throw invalido;
  const entradas = Object.entries(corpo);
  if (entradas.length !== 1) throw invalido;
  const [chave, valor] = entradas[0];
  if (chave === "aceitar_casamento" && valor === true) return { aceitar_casamento: true };
  if (typeof valor !== "string" || !valor) throw invalido;
  if (chave === "categoria_id") return { categoria_id: valor };
  if (chave === "transferencia_conta_id") return { transferencia_conta_id: valor };
  if (chave === "baixar_compromisso_id") return { baixar_compromisso_id: valor };
  throw invalido;
}

/** Como o lançamento era antes, para desfazer um casamento sem cancelá-lo. */
type Restauracao = {
  id: string;
  status: "PREVISTO" | "PENDENTE" | "PAGO" | "CONCILIADO" | "CANCELADO";
  data: string | null;
  dataCompetencia: string;
  origemFitId: string | null;
  categoriaId: string | null;
  contatoId: string | null;
  descricao: string;
  descricaoOriginal: string | null;
  /** Só na baixa pelo valor do banco (ações antigas não têm). */
  valorCentavos?: number;
  valorPrevistoCentavos?: number | null;
  contaId?: string;
};

type ComoDesfazer = {
  criadas: string[];
  restaurar: Restauracao | null;
  /** `atualizadoEm` logo após confirmar: mudou depois, não se desfaz por aqui. */
  versoes: Record<string, string>;
};

async function buscarItem(empresaId: string, itemId: string) {
  const item = await db.lancamentoBanco.findFirst({
    where: { id: itemId, contaBanco: { empresaId } },
    include: { contaBanco: true },
  });
  if (!item) throw new ErroDaApi(404, "Item não encontrado.");
  return item;
}

export async function confirmarItem(empresaId: string, itemId: string, corpo: unknown) {
  const escolha = lerEscolha(corpo);
  const item = await buscarItem(empresaId, itemId);
  const jaResolvido = new ErroDaApi(409, "Este item já foi resolvido.");
  if (item.situacao !== "AGUARDANDO" || item.removidoEm) throw jaResolvido;

  const caixa = await montarCaixa(empresaId);
  const linha = caixa.contas
    .find((c) => c.id === item.contaBancoId)
    ?.linhas.find((l) => l.id === item.pluggyId);
  if (!linha) throw jaResolvido;

  const base: LinhaImportacao = {
    ...linha,
    incluir: true,
    ignorarPermanentemente: false,
    ehTransferencia: false,
    contaTransferenciaId: null,
    divisao: null,
  };
  let decidida: LinhaImportacao;
  let restaurar: Restauracao | null = null;

  if ("aceitar_casamento" in escolha) {
    if (!linha.conciliaCom) throw new ErroDaApi(409, "Não há correspondência para aceitar neste item.");
    const antes = await db.movimentacao.findFirst({ where: { id: linha.conciliaCom.id, empresaId } });
    if (!antes) throw jaResolvido;
    restaurar = {
      id: antes.id,
      status: antes.status,
      data: antes.data?.toISOString() ?? null,
      dataCompetencia: antes.dataCompetencia.toISOString(),
      origemFitId: antes.origemFitId,
      categoriaId: antes.categoriaId,
      contatoId: antes.contatoId,
      descricao: antes.descricao,
      descricaoOriginal: antes.descricaoOriginal,
    };
    decidida = base;
  } else if ("baixar_compromisso_id" in escolha) {
    // Já registrado no Flow: dar baixa também contaria o pagamento duas vezes.
    if (linha.status === "JA_LANCADA" && linha.conciliaCom) {
      throw new ErroDaApi(
        409,
        `Este item já está lançado no Flow como “${linha.conciliaCom.descricao}”. Envie aceitar_casamento.`,
      );
    }
    const antes = await db.movimentacao.findFirst({
      where: { id: escolha.baixar_compromisso_id, empresaId },
    });
    if (!antes) throw new ErroDaApi(404, "Compromisso não encontrado.");
    const aberta = await db.movimentacao.findFirst({
      where: { id: antes.id, empresaId, ...PENDENCIA_ABERTA },
    });
    if (!aberta) throw new ErroDaApi(409, "Este compromisso não está em aberto (já pago, cancelado ou no cartão).");
    if (antes.tipo !== linha.tipo) {
      throw new ErroDaApi(400, "O compromisso é de outro tipo (receita ou despesa) que o item.");
    }
    restaurar = {
      id: antes.id,
      status: antes.status,
      data: antes.data?.toISOString() ?? null,
      dataCompetencia: antes.dataCompetencia.toISOString(),
      origemFitId: antes.origemFitId,
      categoriaId: antes.categoriaId,
      contatoId: antes.contatoId,
      descricao: antes.descricao,
      descricaoOriginal: antes.descricaoOriginal,
      valorCentavos: antes.valorCentavos,
      valorPrevistoCentavos: antes.valorPrevistoCentavos,
      contaId: antes.contaId,
    };
    // Fica com o nome e a categoria do compromisso; o texto do banco vai em descricaoOriginal.
    decidida = {
      ...base,
      status: "CONCILIAVEL",
      conciliaCom: { id: antes.id, descricao: antes.descricao } as MovimentacaoResumo,
      baixaPeloValorDoBanco: true,
      categoriaId: antes.categoriaId,
      contatoId: antes.contatoId,
      descricao: antes.descricao,
    };
  } else {
    // Categorizar o que parece já existir duplicaria o gasto ou deixaria a
    // conta em aberto.
    if (linha.conciliaCom) {
      throw new ErroDaApi(
        409,
        `Este item corresponde a “${linha.conciliaCom.descricao}”, já no Flow. Envie aceitar_casamento ou resolva na tela.`,
      );
    }
    if ("categoria_id" in escolha) {
      const categoria = await db.categoria.findFirst({
        where: { id: escolha.categoria_id, empresaId, ativa: true },
      });
      if (!categoria) throw new ErroDaApi(400, "Categoria não encontrada.");
      if (categoria.tipo !== linha.tipo) {
        throw new ErroDaApi(400, "A categoria é de outro tipo (receita ou despesa) que o item.");
      }
      // Fornecedor sugerido não vai junto: ninguém o viu nem aprovou.
      decidida = { ...base, status: "NOVA", categoriaId: categoria.id, contatoId: null };
    } else {
      const destino = await db.conta.findFirst({
        where: { id: escolha.transferencia_conta_id, empresaId, ativa: true },
      });
      if (!destino || destino.id === item.contaBanco.contaId) {
        throw new ErroDaApi(400, "Conta de transferência inválida.");
      }
      decidida = {
        ...base,
        status: "NOVA",
        categoriaId: null,
        contatoId: null,
        ehTransferencia: true,
        contaTransferenciaId: destino.id,
      };
    }
  }

  const resultado = await confirmarNaCaixa({
    empresaId,
    contaBancoId: item.contaBancoId,
    escolhas: [decidida],
    aoConfirmar: async (tx, gravada, efeito) => {
      const ids = [efeito.movimentacaoId, efeito.parMovimentacaoId].filter((v): v is string => !!v);
      const par = gravada.parTransferencia
        ? await tx.lancamentoBanco.findUnique({ where: { pluggyId: gravada.parTransferencia.fitId } })
        : null;
      const versoes = await tx.movimentacao.findMany({
        where: { id: { in: ids } },
        select: { id: true, atualizadoEm: true },
      });
      const desfazer: ComoDesfazer = {
        criadas: restaurar ? [] : ids,
        restaurar,
        versoes: Object.fromEntries(versoes.map((v) => [v.id, v.atualizadoEm.toISOString()])),
      };
      await tx.lancamentoBanco.updateMany({
        where: { id: { in: par ? [item.id, par.id] : [item.id] } },
        data: { confirmadoPor: "SOL" },
      });
      await tx.acaoSol.create({
        data: {
          empresaId,
          lancamentoBancoId: item.id,
          parLancamentoId: par?.id ?? null,
          escolha,
          desfazer: desfazer as unknown as Prisma.InputJsonValue,
        },
      });
    },
  });

  if (resultado.falhas.length > 0) throw new ErroDaApi(409, resultado.falhas[0].motivo);
  if (resultado.duplicadas > 0) throw jaResolvido;
  return { ok: true, restantes: await contarAguardando(empresaId) };
}

export async function desfazerItem(empresaId: string, itemId: string) {
  const item = await buscarItem(empresaId, itemId);
  const naoDa = new ErroDaApi(409, "Só dá para desfazer o que a Sol confirmou e ninguém mudou depois.");
  if (item.situacao !== "CONFIRMADO" || item.confirmadoPor !== "SOL") throw naoDa;

  const acao = await db.acaoSol.findFirst({
    where: {
      empresaId,
      desfeitaEm: null,
      OR: [{ lancamentoBancoId: item.id }, { parLancamentoId: item.id }],
    },
    orderBy: { criadaEm: "desc" },
  });
  if (!acao) throw naoDa;
  const { criadas, restaurar, versoes } = acao.desfazer as unknown as ComoDesfazer;

  await db.$transaction(async (tx) => {
    // Marca primeiro: dois pedidos ao mesmo tempo não desfazem duas vezes.
    const { count } = await tx.acaoSol.updateMany({
      where: { id: acao.id, desfeitaEm: null },
      data: { desfeitaEm: new Date() },
    });
    if (count !== 1) throw naoDa;

    for (const [id, versao] of Object.entries(versoes)) {
      const mov = await tx.movimentacao.findFirst({ where: { id, empresaId } });
      if (!mov || mov.atualizadoEm.toISOString() !== versao) throw naoDa;
    }

    await tx.movimentacao.updateMany({
      where: { id: { in: criadas }, empresaId },
      data: { status: "CANCELADO", origemFitId: null },
    });
    if (restaurar) {
      const { id, data, dataCompetencia, ...campos } = restaurar;
      await tx.movimentacao.update({
        where: { id },
        data: {
          ...campos,
          data: data ? new Date(data) : null,
          dataCompetencia: new Date(dataCompetencia),
        },
      });
    }
    await tx.lancamentoBanco.updateMany({
      where: {
        id: { in: [acao.lancamentoBancoId, acao.parLancamentoId].filter((v): v is string => !!v) },
        confirmadoPor: "SOL",
      },
      data: { situacao: "AGUARDANDO", movimentacaoId: null, confirmadoPor: null },
    });
  });
  await reaprenderNaCaixa(empresaId);

  return { ok: true };
}
