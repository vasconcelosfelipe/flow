import type { Centavos } from "@/lib/money";
import type { LinhaImportacao } from "@/services/importacao/dto";
import type { ContaResumo, MovimentacaoResumo } from "@/services/movimentacoes/dto";

/** Uma conta ligada ao banco, com o que está esperando revisão nela. */
export type ContaDaCaixa = {
  /** Id do vínculo (`ContaBanco`) — é o que a confirmação recebe. */
  id: string;
  conta: ContaResumo;
  linhas: LinhaImportacao[];
  pendenciasAbertas: MovimentacaoResumo[];
  /** Conta corrente e poupança: o saldo do banco e o que o Flow teria depois
   * de confirmar tudo. `null` em cartão, onde os dois não são comparáveis. */
  conferencia: { bancoCentavos: Centavos; flowCentavos: Centavos } | null;
  /** Cartão: dias para a pessoa conferir. */
  ciclo: { fechamento: number | null; vencimento: number | null } | null;
};

export type AvisoDoBanco = {
  id: string;
  contaNome: string;
  descricao: string;
  data: Date;
  texto: string;
};

/** O que a Sol confirmou pela API nos últimos dias, para a pessoa conferir. */
export type FeitoPelaSol = {
  id: string;
  contaNome: string;
  descricao: string;
  data: Date;
  tipo: "RECEITA" | "DESPESA";
  valorCentavos: Centavos;
  /** O que ela decidiu, em palavras. */
  decisao: string;
};

export type EstadoDaSincronizacao = {
  /** Há um pedido esperando ou rodando. */
  emAndamento: boolean;
  /** Momento da última tentativa concluída. */
  ultimaEm: Date | null;
  falhou: boolean;
  mensagens: string[];
  /** Faz mais de um dia e meio que nenhuma dá certo. */
  atrasada: boolean;
};

export type CaixaDeEntrada = {
  contas: ContaDaCaixa[];
  avisos: AvisoDoBanco[];
  feitosPelaSol: FeitoPelaSol[];
  /** Nomes das categorias que a Sol criou nos últimos 7 dias. */
  categoriasDaSol: string[];
  sincronizacao: EstadoDaSincronizacao;
  /** Há itens para os quais ainda não se tentou sugerir categoria. */
  faltamSugestoes: boolean;
};
