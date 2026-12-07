/**
 * Decide o que cada linha vinda do banco é em relação ao que já está no Flow:
 * algo já lançado, o fechamento de uma pendência, ou novidade. Só sugere —
 * quem grava é a confirmação da pessoa.
 */
import type { TipoMovimentacao } from "@/types/dominio";

const JANELA_MS = 3 * 86_400_000;
/**
 * Ponta de transferência criada sem linha do banco (o outro lado ainda não
 * tinha chegado): o banco pode registrá-la dias depois, e não reconhecê-la
 * duplicaria o pagamento.
 */
export const JANELA_DA_PONTA_AVULSA_MS = 7 * 86_400_000;

type Linha = {
  id: string;
  tipo: TipoMovimentacao;
  valorCentavos: number;
  data: Date;
  vencimentoFatura?: Date | null;
};

type Candidata = {
  id: string;
  tipo: TipoMovimentacao;
  valorCentavos: number;
  data: Date | null;
  dataCompetencia: Date;
  transferenciaId?: string | null;
  origemFitId?: string | null;
};

export type Casamento<M> = { status: "JA_LANCADA" | "CONCILIAVEL"; movimentacao: M };

/**
 * Distância em dias entre a linha e um lançamento já registrado, ou `null` se
 * não pode ser o mesmo. Compra de cartão digitada à mão guarda o vencimento
 * nas duas datas, então vale também a mesma fatura.
 */
function distancia(linha: Linha, mov: Candidata): number | null {
  const dia = linha.data.getTime();
  const perto = Math.min(
    Math.abs(mov.dataCompetencia.getTime() - dia),
    mov.data ? Math.abs(mov.data.getTime() - dia) : Infinity,
  );
  const pontaAvulsa = !!mov.transferenciaId && !mov.origemFitId;
  if (perto <= (pontaAvulsa ? JANELA_DA_PONTA_AVULSA_MS : JANELA_MS)) return perto;
  const fatura = linha.vencimentoFatura?.getTime();
  const manualDaMesmaFatura =
    fatura !== undefined &&
    mov.data?.getTime() === fatura &&
    mov.dataCompetencia.getTime() === fatura;
  return manualDaMesmaFatura ? JANELA_MS + 1 : null;
}

/**
 * Cada lançamento ou pendência só casa com uma linha. "Já lançado" vem antes
 * de "fecha pendência": tem a data como evidência, e o contrário quitaria a
 * parcela do mês seguinte quando a deste já foi registrada à mão.
 *
 * `pendencias` precisa vir ordenada por vencimento — com valores iguais
 * (parcelamento), fecha a mais antiga.
 */
export function casar<L extends Candidata, P extends Candidata>(
  linhas: Linha[],
  jaLancadas: L[],
  pendencias: P[],
): Map<string, Casamento<L | P>> {
  const resultado = new Map<string, Casamento<L | P>>();
  const mesma = (a: Linha, b: Candidata) => a.tipo === b.tipo && a.valorCentavos === b.valorCentavos;

  // Os pares mais próximos primeiro, para duas compras iguais não trocarem de par.
  const pares = linhas
    .flatMap((linha) =>
      jaLancadas
        .filter((mov) => mesma(linha, mov))
        .map((mov) => ({ linha, mov, d: distancia(linha, mov) })),
    )
    .filter((p): p is { linha: Linha; mov: L; d: number } => p.d !== null)
    .sort((a, b) => a.d - b.d);

  const usadas = new Set<string>();
  for (const { linha, mov } of pares) {
    if (resultado.has(linha.id) || usadas.has(mov.id)) continue;
    resultado.set(linha.id, { status: "JA_LANCADA", movimentacao: mov });
    usadas.add(mov.id);
  }

  for (const linha of linhas) {
    if (resultado.has(linha.id)) continue;
    const pendencia = pendencias.find((p) => !usadas.has(p.id) && mesma(linha, p));
    if (!pendencia) continue;
    resultado.set(linha.id, { status: "CONCILIAVEL", movimentacao: pendencia });
    usadas.add(pendencia.id);
  }
  return resultado;
}
