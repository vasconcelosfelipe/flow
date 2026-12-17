/**
 * Gravação das linhas revisadas — o mesmo caminho para o extrato OFX e para a
 * caixa de entrada do banco. Não é Server Action: quem chama já autenticou e
 * montou o `empresaId`.
 */
import { Prisma } from "@prisma/client";

import { calcularVencimentoFatura } from "@/lib/dates";
import { db } from "@/lib/db";
import { exigirDoEspaco } from "@/lib/pertencimento";
import type { LinhaImportacao, ResultadoConfirmacao } from "@/services/importacao/dto";

export type LinhaParaGravar = LinhaImportacao & {
  /** Número da parcela informado pelo banco. */
  numeroDaParcela?: { numero: number; total: number } | null;
  /** A outra perna da transferência também veio do banco. */
  parTransferencia?: { fitId: string; descricaoOriginal: string; data: Date } | null;
};

/** O que a linha virou, para quem chamou registrar junto, na mesma transação. */
export type EfeitoDaLinha = {
  /** `null` = ignorada, não virou lançamento. */
  movimentacaoId: string | null;
  /** Perna criada na outra conta, quando é transferência. */
  parMovimentacaoId?: string;
};

/** Falha cujo texto pode ir pra tela — o resto vira mensagem genérica e o
 * detalhe técnico fica só no log do servidor. */
export class FalhaDeLinha extends Error {}

/**
 * Fecha uma pendência com a linha do extrato. O filtro repete a condição de
 * "pendência aberta desta conta" (a mesma que a revisão usou pra oferecê-la):
 * o id vem do navegador, e sem isso daria pra alterar lançamento de outra
 * conta ou espaço, ou fechar duas vezes a mesma pendência.
 */
async function fecharPendencia(
  tx: Prisma.TransactionClient,
  filtro: { id: string; empresaId: string; contaId: string; tipo: "RECEITA" | "DESPESA" },
  dados: Prisma.MovimentacaoUncheckedUpdateManyInput,
): Promise<string> {
  const { count } = await tx.movimentacao.updateMany({
    where: { ...filtro, status: "PENDENTE", data: null },
    data: dados,
  });
  if (count !== 1) {
    throw new FalhaDeLinha("A pendência que esta linha fecharia não está mais em aberto.");
  }
  return filtro.id;
}

/**
 * Grava de verdade: linha nova vira `Movimentacao` (status CONCILIADO, já
 * que veio direto do extrato do banco); linha conciliável fecha a pendência
 * existente em vez de duplicar; linha já lançada só marca o lançamento como
 * conferido. `origemFitId` é gravado — reimportar depois não recria nada.
 *
 * Cada linha é uma transação própria: entra inteira (todas as partes de uma
 * divisão, as duas pernas de uma transferência, a chave de dedup) ou não entra
 * nada. Uma linha que falha não derruba as outras, mas volta em `falhas` pra
 * tela mostrar — nunca some em silêncio.
 *
 * Em conta de cartão, `data` é o vencimento da fatura que cobre a compra (é por
 * ela que `listarFaturaCartao` e a DRE agrupam) e `dataCompetencia` é o dia da
 * compra. O vencimento vem do banco quando ele informa; senão, do ciclo da
 * conta. Transferência (pagamento da fatura) mantém a data real nas pernas.
 */
export async function gravarLinhas({
  empresaId,
  conta,
  nomeArquivo,
  formato,
  linhas,
  aoGravar,
}: {
  empresaId: string;
  conta: {
    id: string;
    tipo: string;
    diaFechamento: number | null;
    diaVencimentoFatura: number | null;
  };
  nomeArquivo: string;
  formato: "OFX" | "PLUGGY";
  linhas: LinhaParaGravar[];
  aoGravar?: (
    tx: Prisma.TransactionClient,
    linha: LinhaParaGravar,
    efeito: EfeitoDaLinha,
  ) => Promise<void>;
}): Promise<ResultadoConfirmacao> {
  const cicloCartao =
    conta.tipo === "CARTAO" && conta.diaFechamento && conta.diaVencimentoFatura
      ? { fechamento: conta.diaFechamento, vencimento: conta.diaVencimentoFatura }
      : null;

  const importacao = await db.importacao.create({
    data: { empresaId, nomeArquivo, formato, totalLinhas: linhas.length },
  });

  const resultado: ResultadoConfirmacao = {
    criadas: 0,
    conciliadas: 0,
    ignoradas: 0,
    duplicadas: 0,
    falhas: [],
  };

  for (const linha of linhas) {
    try {
      const partes = linha.divisao ?? [];
      await exigirDoEspaco(empresaId, {
        contas: [linha.ehTransferencia ? linha.contaTransferenciaId : null],
        categorias: [linha.categoriaId, ...partes.map((p) => p.categoriaId)],
        contatos: [linha.contatoId, ...partes.map((p) => p.contatoId)],
      });

      const dataCaixa =
        linha.vencimentoFatura ??
        (cicloCartao
          ? calcularVencimentoFatura(linha.data, cicloCartao.fechamento, cicloCartao.vencimento)
          : linha.data);
      // Pendência fechada mantém a competência que já tinha; no cartão ela
      // passa a ser o dia da compra, que só o extrato sabe.
      const competenciaAoFechar =
        cicloCartao || linha.vencimentoFatura ? { dataCompetencia: linha.data } : {};
      const alvo = { empresaId, contaId: conta.id, tipo: linha.tipo };

      // O que a linha fez, contado só depois da transação confirmar.
      const feito = await db.$transaction(async (tx) => {
        const registrar = (dados: { movimentacaoId?: string; contaId?: string; fitId?: string }) =>
          tx.importacaoLinha.create({ data: { importacaoId: importacao.id, ...dados } });
        const concluir = async (
          efeito: EfeitoDaLinha,
          contagem: { criadas?: number; conciliadas?: number; ignoradas?: number },
        ) => {
          await aoGravar?.(tx, linha, efeito);
          return { criadas: 0, conciliadas: 0, ignoradas: 0, ...contagem };
        };

        if (linha.ignorarPermanentemente) {
          // Não vira lançamento nenhum — só grava a chave de dedup, pra esta
          // linha nunca mais aparecer como candidata numa reimportação futura.
          await registrar({ contaId: conta.id, fitId: linha.id });
          return concluir({ movimentacaoId: null }, { ignoradas: 1 });
        }

        if (linha.status === "JA_LANCADA" && linha.conciliaCom) {
          // Mesmo gasto que já estava no Flow: não cria nada, só confere.
          const mov = await tx.movimentacao.findFirst({
            where: {
              ...alvo,
              id: linha.conciliaCom.id,
              valorCentavos: linha.valorCentavos,
              status: { in: ["PAGO", "CONCILIADO"] },
            },
          });
          if (!mov) {
            throw new FalhaDeLinha("O lançamento que esta linha confirmaria mudou ou não existe mais.");
          }
          await tx.movimentacao.update({
            where: { id: mov.id },
            data: {
              status: "CONCILIADO",
              ...(mov.origemFitId
                ? {}
                : {
                    origemFitId: linha.id,
                    descricaoOriginal: mov.descricaoOriginal ?? linha.descricaoOriginal,
                  }),
            },
          });
          // Já tinha chave de outra origem: guarda a desta como "resolvida".
          await registrar(
            mov.origemFitId && mov.origemFitId !== linha.id
              ? { movimentacaoId: mov.id, contaId: conta.id, fitId: linha.id }
              : { movimentacaoId: mov.id },
          );
          return concluir({ movimentacaoId: mov.id }, { conciliadas: 1 });
        }

        if (linha.ehTransferencia && linha.contaTransferenciaId) {
          // Um crédito/débito do extrato que na verdade é dinheiro migrando
          // entre contas da própria empresa — vira as duas pernas de uma
          // transferência em vez de um lançamento comum. DESPESA = saiu desta
          // conta rumo à outra; RECEITA = entrou nesta vinda da outra.
          const outraContaId = linha.contaTransferenciaId;
          const contaOrigemId = linha.tipo === "DESPESA" ? conta.id : outraContaId;
          const contaDestinoId = linha.tipo === "DESPESA" ? outraContaId : conta.id;

          const [contaOrigem, contaDestino] = await Promise.all([
            tx.conta.findFirstOrThrow({ where: { id: contaOrigemId, empresaId } }),
            tx.conta.findFirstOrThrow({ where: { id: contaDestinoId, empresaId } }),
          ]);

          const comum = {
            empresaId,
            valorCentavos: linha.valorCentavos,
            status: "CONCILIADO" as const,
            transferenciaId: crypto.randomUUID(),
          };
          // Texto cru do banco e `origemFitId` (chave de dedup) em cada perna
          // que tem linha de extrato; a que não tem é sintética.
          const doExtrato = (contaId: string) => {
            const par = linha.parTransferencia;
            const origem =
              contaId === conta.id
                ? { descricaoOriginal: linha.descricaoOriginal, origemFitId: linha.id, data: linha.data }
                : par
                  ? { descricaoOriginal: par.descricaoOriginal, origemFitId: par.fitId, data: par.data }
                  : { descricaoOriginal: null, origemFitId: null, data: linha.data };
            return { ...origem, dataCompetencia: origem.data };
          };

          const movOrigem = await tx.movimentacao.create({
            data: {
              ...comum,
              ...doExtrato(contaOrigemId),
              contaId: contaOrigemId,
              descricao: linha.descricao || `Transferência para ${contaDestino.nome}`,
              tipo: "DESPESA",
            },
          });
          const movDestino = await tx.movimentacao.create({
            data: {
              ...comum,
              ...doExtrato(contaDestinoId),
              contaId: contaDestinoId,
              descricao: linha.descricao || `Transferência de ${contaOrigem.nome}`,
              tipo: "RECEITA",
            },
          });

          const desta = contaOrigemId === conta.id ? movOrigem : movDestino;
          const outra = contaOrigemId === conta.id ? movDestino : movOrigem;
          await registrar({ movimentacaoId: desta.id });
          return concluir({ movimentacaoId: desta.id, parMovimentacaoId: outra.id }, { criadas: 1 });
        }

        if (partes.length > 0) {
          // Um pagamento único do extrato cobrindo várias despesas: cada parte
          // vira seu próprio lançamento (ou fecha uma pendência existente),
          // todas ligadas por `divisaoId` — é o que permite desfazer a
          // conciliação em cascata depois (ver `desfazerConciliacao`).
          if (partes.reduce((soma, p) => soma + p.valorCentavos, 0) !== linha.valorCentavos) {
            throw new FalhaDeLinha("As partes da divisão não somam o valor da linha.");
          }
          const divisaoId = crypto.randomUUID();
          const ids: string[] = [];
          let fechadas = 0;
          for (const parte of partes) {
            const campos = {
              categoriaId: parte.categoriaId,
              contatoId: parte.contatoId,
              descricao: parte.descricao,
              status: "CONCILIADO" as const,
              data: dataCaixa,
              divisaoId,
            };
            if (parte.fechaPendenciaId) {
              ids.push(
                await fecharPendencia(
                  tx,
                  { ...alvo, id: parte.fechaPendenciaId },
                  { ...campos, ...competenciaAoFechar },
                ),
              );
              fechadas++;
            } else {
              const mov = await tx.movimentacao.create({
                data: {
                  ...alvo,
                  ...campos,
                  valorCentavos: parte.valorCentavos,
                  dataCompetencia: linha.data,
                },
              });
              ids.push(mov.id);
            }
          }
          // `origemFitId` (chave de dedup) só numa das partes — as outras
          // ficam null, senão a constraint [contaId, origemFitId] rejeitaria.
          await tx.movimentacao.update({ where: { id: ids[0] }, data: { origemFitId: linha.id } });
          for (const movimentacaoId of ids) await registrar({ movimentacaoId });
          return concluir(
            { movimentacaoId: ids[0] },
            { criadas: ids.length - fechadas, conciliadas: fechadas },
          );
        }

        if (linha.status === "CONCILIAVEL" && linha.conciliaCom) {
          // Baixa pelo valor do banco: a pendência pode estar em outra conta
          // e com outro valor; o pago vale, e o previsto fica guardado.
          const pendencia = linha.baixaPeloValorDoBanco
            ? await tx.movimentacao.findFirst({
                where: { id: linha.conciliaCom.id, empresaId, tipo: linha.tipo, status: "PENDENTE", data: null },
              })
            : null;
          if (linha.baixaPeloValorDoBanco && !pendencia) {
            throw new FalhaDeLinha("A pendência que esta linha fecharia não está mais em aberto.");
          }
          const ajuste = pendencia
            ? {
                contaId: conta.id,
                valorCentavos: linha.valorCentavos,
                valorPrevistoCentavos:
                  pendencia.valorPrevistoCentavos ??
                  (pendencia.valorCentavos !== linha.valorCentavos ? pendencia.valorCentavos : null),
              }
            : {};
          const id = await fecharPendencia(
            tx,
            { ...alvo, contaId: pendencia?.contaId ?? alvo.contaId, id: linha.conciliaCom.id },
            {
              ...ajuste,
              status: "CONCILIADO",
              data: dataCaixa,
              ...competenciaAoFechar,
              origemFitId: linha.id,
              categoriaId: linha.categoriaId,
              contatoId: linha.contatoId,
              descricao: linha.descricao,
              // Pendência nasceu manual, sem descrição de banco — agora que
              // uma linha de extrato está fechando ela, passa a ter uma.
              descricaoOriginal: linha.descricaoOriginal,
            },
          );
          await registrar({ movimentacaoId: id });
          return concluir({ movimentacaoId: id }, { conciliadas: 1 });
        }

        const parcela = linha.numeroDaParcela;
        const mov = await tx.movimentacao.create({
          data: {
            ...alvo,
            categoriaId: linha.categoriaId,
            contatoId: linha.contatoId,
            descricao: linha.descricao,
            descricaoOriginal: linha.descricaoOriginal,
            valorCentavos: linha.valorCentavos,
            status: "CONCILIADO",
            data: dataCaixa,
            dataCompetencia: linha.data,
            origemFitId: linha.id,
            ...(parcela ? { numeroParcela: parcela.numero, totalParcelas: parcela.total } : {}),
          },
        });
        await registrar({ movimentacaoId: mov.id });
        return concluir({ movimentacaoId: mov.id }, { criadas: 1 });
      });

      resultado.criadas += feito.criadas;
      resultado.conciliadas += feito.conciliadas;
      resultado.ignoradas += feito.ignoradas;
    } catch (erro) {
      // Só a chave de dedup (contaId + origemFitId) significa "já importado" —
      // acontece se o mesmo extrato foi confirmado entre a revisão e agora.
      if (erro instanceof Prisma.PrismaClientKnownRequestError && erro.code === "P2002") {
        resultado.duplicadas++;
        continue;
      }
      console.error(`[importar] falha na linha ${linha.id} da importação ${importacao.id}:`, erro);
      resultado.falhas.push({
        descricao: linha.descricaoOriginal,
        data: linha.data,
        valorCentavos: linha.valorCentavos,
        tipo: linha.tipo,
        motivo: erro instanceof FalhaDeLinha ? erro.message : "Não foi possível gravar.",
      });
    }
  }

  if (formato === "OFX") {
    const datas = linhas.map((l) => l.data.getTime());
    await db.importacao.update({
      where: { id: importacao.id },
      data: {
        origem: "tela",
        contaId: conta.id,
        periodoDe: datas.length ? new Date(Math.min(...datas)) : null,
        periodoAte: datas.length ? new Date(Math.max(...datas)) : null,
        novas: resultado.criadas + resultado.conciliadas,
        repetidas: resultado.duplicadas,
      },
    });
  }

  return resultado;
}
