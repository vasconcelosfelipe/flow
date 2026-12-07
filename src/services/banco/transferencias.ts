/**
 * Reconhece as duas pontas de um mesmo dinheiro entre contas próprias —
 * inclusive o pagamento da fatura (saída da corrente, crédito no cartão).
 */

const JANELA_MS = 3 * 86_400_000;

export type Ponta = {
  id: string;
  contaId: string;
  cartao: boolean;
  tipo: "RECEITA" | "DESPESA";
  valorCentavos: number;
  data: Date;
};

export function podemSerPar(a: Ponta, b: Ponta): boolean {
  const saida = a.tipo === "DESPESA" ? a : b;
  const entrada = a.tipo === "DESPESA" ? b : a;
  return (
    a.contaId !== b.contaId &&
    a.tipo !== b.tipo &&
    a.valorCentavos === b.valorCentavos &&
    // Compra no cartão nunca é "dinheiro indo para outra conta".
    !saida.cartao &&
    entrada.tipo === "RECEITA" &&
    Math.abs(a.data.getTime() - b.data.getTime()) <= JANELA_MS
  );
}

/** Pares um para um, os de datas mais próximas primeiro. */
export function sugerirTransferencias(pontas: Ponta[]): Map<string, Ponta> {
  const saidas = pontas.filter((p) => p.tipo === "DESPESA");
  const entradas = pontas.filter((p) => p.tipo === "RECEITA");
  const candidatos = saidas
    .flatMap((s) => entradas.filter((e) => podemSerPar(s, e)).map((e) => [s, e] as const))
    .sort((x, y) => Math.abs(+x[0].data - +x[1].data) - Math.abs(+y[0].data - +y[1].data));

  const pares = new Map<string, Ponta>();
  for (const [saida, entrada] of candidatos) {
    if (pares.has(saida.id) || pares.has(entrada.id)) continue;
    pares.set(saida.id, entrada);
    pares.set(entrada.id, saida);
  }
  return pares;
}
