/**
 * Uma passada do sincronizador: lê a Pluggy e atualiza contas e caixa de
 * entrada. Não cria lançamento nenhum — isso só acontece na revisão da pessoa.
 *
 * O cliente da Pluggy vem de fora para poder rodar contra dados de teste.
 */
import { db } from "@/lib/db";
import { formatarData } from "@/lib/dates";
import { formatarMoeda } from "@/lib/money";
import type { ClientePluggy, ContaPluggy, ItemPluggy } from "@/sincronizador/pluggy";
import {
  faturasConsolidadas,
  lerCiclo,
  nomeDaConta,
  saldoInicial,
  selecionarLancamentos,
  tipoDaConta,
  type LancamentoDoBanco,
  transacoesParadasDesde,
} from "@/sincronizador/regras";
import type { LancamentoBanco } from "@prisma/client";

/** Primeiro dia que a Pluggy traz como lançamento (combinado em 07/12/2026). */
export const INICIO_IMPORTACAO = new Date("2026-12-01T00:00:00.000Z");

const DIA_MS = 86_400_000;
const HORA_MS = 3_600_000;

export type ResumoSincronizacao = {
  novas: number;
  atualizadas: number;
  removidas: number;
  /** Coisas que a pessoa precisa saber, mas que não impediram a leitura. */
  avisos: string[];
  /** O que não foi lido — a sincronização conta como falha. */
  erros: string[];
};

export async function sincronizar({
  cliente,
  espacoId,
  itemIds,
  agora = new Date(),
}: {
  cliente: ClientePluggy;
  espacoId: string;
  itemIds: string[];
  agora?: Date;
}): Promise<ResumoSincronizacao> {
  const espaco = await db.empresa.findUnique({ where: { id: espacoId } });
  // Trava de segurança: conta bancária pessoal nunca entra em espaço de empresa.
  if (!espaco || !espaco.ativa || espaco.tipo !== "PESSOA_FISICA") {
    throw new Error("O espaço configurado para o banco não existe ou não é pessoal.");
  }

  const resumo: ResumoSincronizacao = { novas: 0, atualizadas: 0, removidas: 0, avisos: [], erros: [] };

  for (const [indice, itemId] of itemIds.entries()) {
    let rotulo = `Conexão ${indice + 1}`;
    try {
      const item = await cliente.item(itemId);
      const contas = await cliente.contas(itemId);
      if (contas[0]) rotulo = nomeDaConta({ ...contas[0], type: "BANK", subtype: "CHECKING_ACCOUNT" }, contas);
      resumo.avisos.push(...avisosDoItem(item, rotulo, agora));

      for (const conta of contas) {
        try {
          await sincronizarConta({ cliente, espacoId, item, conta, contas, agora, resumo });
        } catch (erro) {
          console.error(`[sincronizador] falha em uma conta de ${rotulo}:`, erro);
          resumo.erros.push(`${nomeDaConta(conta, contas)}: ${mensagem(erro)}`);
        }
      }
    } catch (erro) {
      console.error(`[sincronizador] falha em ${rotulo}:`, erro);
      resumo.erros.push(`${rotulo}: ${mensagem(erro)}`);
    }
  }
  return resumo;
}

/** Texto curto para a tela; detalhe técnico fica no log do serviço. */
function mensagem(erro: unknown): string {
  if (erro instanceof Error && /^(Pluggy|Lançamento|O espaço|Esta conta)/.test(erro.message)) return erro.message;
  return "não foi possível ler agora";
}

function avisosDoItem(item: ItemPluggy, rotulo: string, agora: Date): string[] {
  const avisos: string[] = [];
  if (item.status && !["UPDATED", "UPDATING"].includes(item.status)) {
    avisos.push(`${rotulo}: a conexão com o banco precisa de atenção no Meu Pluggy.`);
  } else if (item.lastUpdatedAt && agora.getTime() - Date.parse(item.lastUpdatedAt) > 30 * HORA_MS) {
    avisos.push(`${rotulo}: o banco não atualiza desde ${formatarData(new Date(item.lastUpdatedAt))}.`);
  }
  if (item.consentExpiresAt && Date.parse(item.consentExpiresAt) - agora.getTime() < 30 * DIA_MS) {
    avisos.push(`${rotulo}: a autorização vence em ${formatarData(new Date(item.consentExpiresAt))}.`);
  }
  return avisos;
}

async function sincronizarConta({
  cliente,
  espacoId,
  item,
  conta,
  contas,
  agora,
  resumo,
}: {
  cliente: ClientePluggy;
  espacoId: string;
  item: ItemPluggy;
  conta: ContaPluggy;
  contas: ContaPluggy[];
  agora: Date;
  resumo: ResumoSincronizacao;
}) {
  const vinculo = await db.contaBanco.findUnique({
    where: { pluggyContaId: conta.id },
    include: { conta: true },
  });
  if (vinculo && vinculo.empresaId !== espacoId) {
    throw new Error("Esta conta do banco já está ligada a outro espaço.");
  }
  // Conta desativada na tela de contas deixa de ser sincronizada.
  if (vinculo && !vinculo.conta.ativa) return;

  const cartao = conta.type === "CREDIT";
  const inicio = vinculo?.inicio ?? INICIO_IMPORTACAO;
  // No cartão, parcela e compra de fatura ainda aberta podem ter data antiga.
  const desde = new Date(inicio.getTime() - (cartao ? 400 : 1) * DIA_MS).toISOString().slice(0, 10);

  const transacoes = await cliente.transacoes(conta.id, desde);
  const parada = transacoesParadasDesde(transacoes, agora, cartao ? 6 : 3);
  if (parada) {
    resumo.avisos.push(
      `${nomeDaConta(conta, contas)}: nenhuma transação nova desde ${formatarData(parada)}. ` +
        `O banco pode estar travado — toque em "Atualizar" no Passaporte.`,
    );
  }
  const faturas = cartao ? await cliente.faturas(conta.id) : [];
  const ciclo = cartao
    ? lerCiclo(conta, faturas, transacoes, inicio, vinculo ? vinculo.faturaConsolidada : undefined)
    : null;
  const consolidadas = ciclo ? faturasConsolidadas(conta, transacoes, ciclo, faturas) : [];
  const lancamentos = [
    ...consolidadas,
    ...selecionarLancamentos(conta, transacoes, inicio, ciclo, faturas),
  ];

  const contaBancoId =
    vinculo?.id ??
    (
      await db.$transaction(async (tx) => {
        const nome = nomeDaConta(conta, contas);
        const nova = await tx.conta.create({
          data: {
            empresaId: espacoId,
            nome,
            tipo: tipoDaConta(conta),
            cor: /santander/i.test(nome) ? "#EF4444" : /inter\b/i.test(nome) ? "#F97316" : "#2563EB",
            saldoInicial: saldoInicial(conta, transacoes, inicio),
            diaFechamento: ciclo?.diaFechamento ?? null,
            diaVencimentoFatura: ciclo?.diaVencimento ?? null,
          },
        });
        return tx.contaBanco.create({
          data: {
            empresaId: espacoId,
            contaId: nova.id,
            pluggyContaId: conta.id,
            pluggyItemId: item.id,
            inicio,
            faturaConsolidada: ciclo?.faturaConsolidada ?? null,
          },
        });
      })
    ).id;

  await atualizarCaixa({
    contaBancoId,
    lancamentos,
    idsNoBanco: new Set([...transacoes, ...consolidadas.map((c) => ({ id: c.pluggyId }))].map((t) => t.id)),
    listaVazia: transacoes.length === 0,
    agora,
    resumo,
  });

  await db.contaBanco.update({
    where: { id: contaBancoId },
    data: {
      pluggyItemId: item.id,
      saldoBancoCentavos: Math.round(conta.balance * 100),
      bancoAtualizadoEm: item.lastUpdatedAt ? new Date(item.lastUpdatedAt) : agora,
    },
  });
}

const mesmoDia = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
const nucleo = (texto: string) => texto.toUpperCase().replace(/[^\p{L}]/gu, "");

async function atualizarCaixa({
  contaBancoId,
  lancamentos,
  idsNoBanco,
  listaVazia,
  agora,
  resumo,
}: {
  contaBancoId: string;
  lancamentos: LancamentoDoBanco[];
  idsNoBanco: Set<string>;
  listaVazia: boolean;
  agora: Date;
  resumo: ResumoSincronizacao;
}) {
  const existentes = await db.lancamentoBanco.findMany({ where: { contaBancoId } });
  const porId = new Map(existentes.map((e) => [e.pluggyId, e]));
  // O banco às vezes troca o id (principalmente quando o provisório consolida).
  const sumidos = new Set(existentes.filter((e) => !idsNoBanco.has(e.pluggyId)));

  for (const lancamento of lancamentos) {
    let atual = porId.get(lancamento.pluggyId);

    if (!atual) {
      const antigo = [...sumidos].find(
        (e) =>
          e.tipo === lancamento.tipo &&
          e.valorCentavos === lancamento.valorCentavos &&
          Math.abs(e.data.getTime() - lancamento.data.getTime()) <= 3 * DIA_MS &&
          (nucleo(e.descricao) === nucleo(lancamento.descricao) ||
            (e.provisorio && mesmoDia(e.data, lancamento.data))),
      );
      if (antigo) {
        sumidos.delete(antigo);
        atual = antigo;
        if (antigo.movimentacaoId) {
          await db.movimentacao.updateMany({
            where: { id: antigo.movimentacaoId, origemFitId: antigo.pluggyId },
            data: { origemFitId: lancamento.pluggyId },
          });
        }
      }
    }

    if (!atual) {
      await db.lancamentoBanco.create({ data: { contaBancoId, ...lancamento } });
      resumo.novas++;
      continue;
    }

    const mudou =
      atual.pluggyId !== lancamento.pluggyId ||
      !mesmoDia(atual.data, lancamento.data) ||
      !mesmoDia(atual.vencimentoFatura, lancamento.vencimentoFatura) ||
      atual.valorCentavos !== lancamento.valorCentavos ||
      atual.tipo !== lancamento.tipo ||
      atual.descricao !== lancamento.descricao ||
      atual.provisorio !== lancamento.provisorio ||
      atual.removidoEm !== null;
    if (!mudou && atual.categoriaBanco === lancamento.categoriaBanco) continue;

    const aviso =
      atual.situacao === "CONFIRMADO" ? await refletirNoLancamento(atual, lancamento) : null;
    await db.lancamentoBanco.update({
      where: { id: atual.id },
      data: { ...lancamento, removidoEm: null, ...(aviso ? { aviso } : {}) },
    });
    if (mudou) resumo.atualizadas++;
  }

  // Lista vazia com itens guardados é mais provável falha do banco do que tudo
  // ter sumido. E o que é antigo sai do histórico que a Pluggy guarda.
  if (listaVazia) return;
  for (const sumido of sumidos) {
    if (sumido.removidoEm || agora.getTime() - sumido.data.getTime() > 60 * DIA_MS) continue;
    await db.lancamentoBanco.update({
      where: { id: sumido.id },
      data: {
        removidoEm: agora,
        ...(sumido.situacao === "CONFIRMADO"
          ? { aviso: "O banco deixou de mostrar este lançamento. Confira no extrato." }
          : {}),
      },
    });
    resumo.removidas++;
  }
}

/**
 * O banco mudou algo que já virou lançamento. Ajusta só o que a pessoa não
 * mexeu; o resto vira aviso, para ela decidir.
 */
async function refletirNoLancamento(
  anterior: LancamentoBanco,
  novo: LancamentoDoBanco,
): Promise<string | null> {
  if (!anterior.movimentacaoId) return null;
  const mov = await db.movimentacao.findUnique({ where: { id: anterior.movimentacaoId } });
  if (!mov || mov.status === "CANCELADO") return null;

  // Data de caixa: no cartão é o vencimento da fatura; no banco, o próprio dia.
  const caixaAntes = anterior.vencimentoFatura ?? anterior.data;
  const caixaDepois = novo.vencimentoFatura ?? novo.data;
  const dados: { data?: Date; dataCompetencia?: Date; valorCentavos?: number } = {};
  if (!mesmoDia(caixaAntes, caixaDepois) && mesmoDia(mov.data, caixaAntes)) dados.data = caixaDepois;
  if (!mesmoDia(anterior.data, novo.data) && mesmoDia(mov.dataCompetencia, anterior.data)) {
    dados.dataCompetencia = novo.data;
  }

  let aviso: string | null = null;
  if (anterior.valorCentavos !== novo.valorCentavos || anterior.tipo !== novo.tipo) {
    const intocado =
      mov.valorCentavos === anterior.valorCentavos &&
      anterior.tipo === novo.tipo &&
      !mov.divisaoId &&
      !mov.transferenciaId;
    if (intocado) dados.valorCentavos = novo.valorCentavos;
    else {
      aviso = `O banco mudou o valor de ${formatarMoeda(anterior.valorCentavos)} para ${formatarMoeda(novo.valorCentavos)}. Ajuste o lançamento.`;
    }
  }

  if (Object.keys(dados).length > 0) {
    await db.movimentacao.update({ where: { id: mov.id }, data: dados });
  }
  return aviso;
}
