/**
 * Leitura do texto que o banco manda, para reconhecer o mesmo gasto de novo.
 * Funções puras.
 */

/** Cartão em colunas fixas: estabelecimento (23), cidade (14) e país. */
const COLUNAS_DO_CARTAO = /^(.{23}).{14}BRA$/;

/**
 * O "núcleo" que se repete entre ocorrências do mesmo lançamento: os extratos
 * variam só nos números (data, id, parcela) e, no cartão, às vezes trazem a
 * cidade e às vezes não.
 */
export function normalizarDescricao(descricao: string): string {
  return (COLUNAS_DO_CARTAO.exec(descricao)?.[1] ?? descricao)
    .toUpperCase()
    .replace(/\d+/g, "")
    .replace(/[^\p{L}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Começo padrão do banco: diz a forma de pagamento, não com quem foi. */
const PREFIXO_DO_BANCO =
  /^(PIX (ENVIADO|RECEBIDO)|(TED|DOC) (ENVIAD|RECEBID)[AO]|TRANSFER[EÊ]NCIA (ENVIADA|RECEBIDA)|PAGAMENTO DE BOLETO( OUTROS BANCOS)?|PAGAMENTO EFETUADO|DEBITO VISA ELECTRON BRASIL|COMPRA NO D[EÉ]BITO)\b\s*/;

/** O que sobra do núcleo sem o começo padrão: o nome de quem pagou ou recebeu. */
export function parteEspecifica(nucleo: string): string {
  return nucleo.replace(PREFIXO_DO_BANCO, "");
}

/** Intermediadores e textos que escondem compras diferentes sob o mesmo nome. */
const GENERICOS = /^(PAGAR ME|PIX MARKETPLACE|PAGAMENTO ON LINE|FATURA CONSOLIDADA)\b/;

/**
 * Chave para juntar itens iguais, ou `null` quando o texto é curto ou genérico
 * demais para afirmar que é o mesmo gasto.
 */
export function chaveDeIguais(descricao: string): string | null {
  const nucleo = normalizarDescricao(descricao);
  const especifica = parteEspecifica(nucleo);
  if (especifica.replace(/\s/g, "").length < 4 || GENERICOS.test(especifica)) return null;
  return nucleo;
}
