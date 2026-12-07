/**
 * Sugestão de categoria e fornecedor, usada pelo OFX e pela caixa de entrada
 * do banco: primeiro o histórico (local, instantâneo), depois a IA.
 */
import { db } from "@/lib/db";
import { sugerirComIA } from "@/lib/ia-categorizacao";
import { listarCategorias } from "@/services/categorias";
import { listarContatos } from "@/services/contatos";
import { normalizarDescricao, parteEspecifica } from "@/services/importacao/descricao";
import type { TipoMovimentacao } from "@/types/dominio";

/** Conjunto de trigramas (janelas de 3 caracteres) de uma string já
 * normalizada — a mesma técnica por trás do `pg_trgm` do Postgres, só que
 * calculada em memória: não precisa de extensão nenhuma no banco. Descrição
 * curta demais pra ter trigrama (ex.: "PIX") vira ela mesma um único item,
 * senão nunca teria como comparar. */
function trigramas(s: string): Set<string> {
  if (s.length < 3) return new Set(s ? [s] : []);
  const conjunto = new Set<string>();
  for (let i = 0; i <= s.length - 3; i++) conjunto.add(s.slice(i, i + 3));
  return conjunto;
}

/** Coeficiente de Dice: 2×interseção / soma dos tamanhos — 1 quando os dois
 * conjuntos são idênticos, 0 quando não compartilham nenhum trigrama.
 * Devolve a contagem bruta junto porque o score sozinho engana em conjuntos
 * pequenos (2 de 3 trigramas em comum já é 0,8). */
function similaridade(a: Set<string>, b: Set<string>): { score: number; comuns: number } {
  if (a.size === 0 || b.size === 0) return { score: 0, comuns: 0 };
  let comuns = 0;
  for (const t of a) if (b.has(t)) comuns++;
  return { score: (2 * comuns) / (a.size + b.size), comuns };
}

/** Abaixo disso, duas descrições são consideradas coincidência, não a mesma
 * origem — calibrado pra pegar abreviação/variação de grafia sem misturar
 * fornecedores diferentes que só por acaso compartilham uma palavra. Ficou
 * mais alto do que o normal pra esse tipo de comparação (0,45 já causou
 * PIX virando "Cartão de crédito" na prática) — prefere não sugerir nada a
 * sugerir errado. */
const LIMIAR_SIMILARIDADE = 0.72;

/** Descrição curta (ex.: "PIX", "TED") não tem trigramas suficientes pra um
 * score de similaridade significar algo — só entra no match por igualdade
 * exata, nunca por parecença. */
const NUCLEO_MINIMO_PARA_SIMILARIDADE = 10;

/** Mesmo passando no limiar percentual, dois conjuntos pequenos podem bater
 * essa fração só com 1-2 trigramas em comum — exige um mínimo absoluto pra
 * o score não ser inflado por coincidência. */
const TRIGRAMAS_COMUNS_MINIMOS = 4;

type HistoricoEntrada = {
  nucleo: string;
  /** Núcleo sem o começo padrão do banco: é o que se compara por parecença. */
  especifica: string;
  trigramas: Set<string>;
  tipo: string;
  categoriaId: string | null;
  contatoId: string | null;
};

/**
 * Aprendizado da conciliação: uma linha nova sem categoria/fornecedor ainda
 * herda o que a pessoa escolheu da última vez que uma descrição parecida
 * apareceu — igual (mesmo núcleo) ou só parecida (trigramas em comum acima
 * do limiar), sempre restrito ao mesmo tipo (RECEITA/DESPESA). Só olha pro
 * histórico já conciliado — é a única fonte que representa uma decisão
 * confirmada de verdade, não um rascunho de importação anterior.
 *
 * O núcleo compara sempre `descricaoOriginal` (o texto cru do banco, nunca
 * editado) — não `descricao`. Comparar contra `descricao` quebraria o match
 * assim que a pessoa renomeasse um lançamento (ex.: "PIX RECEBIDO — JOAO
 * 04/03" virar "Aluguel recebido" faria a próxima ocorrência do mesmo PIX
 * parar de casar). `descricaoOriginal` é `null` em lançamento manual (nunca
 * veio de importação) — nesse caso cai pra `descricao` mesmo, é a única
 * referência que existe.
 */
async function aprenderComHistorico(empresaId: string): Promise<HistoricoEntrada[]> {
  const historico = await db.movimentacao.findMany({
    where: { empresaId, status: "CONCILIADO", data: { not: null } },
    select: {
      descricao: true,
      descricaoOriginal: true,
      tipo: true,
      categoriaId: true,
      contatoId: true,
    },
    orderBy: { data: "desc" },
    take: 3000,
  });

  const vistos = new Set<string>();
  const entradas: HistoricoEntrada[] = [];
  for (const mov of historico) {
    if (mov.categoriaId === null && mov.contatoId === null) continue;
    const nucleo = normalizarDescricao(mov.descricaoOriginal ?? mov.descricao);
    if (!nucleo) continue;
    const chave = `${mov.tipo}::${nucleo}`;
    // Descrição repetida (mesmo núcleo) só entra uma vez — a lista já vem da
    // mais recente pra mais antiga, então a primeira é sempre a
    // categorização mais recente pra aquele "tipo" de lançamento.
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    const especifica = parteEspecifica(nucleo);
    entradas.push({
      nucleo,
      especifica,
      trigramas: trigramas(especifica),
      tipo: mov.tipo,
      categoriaId: mov.categoriaId,
      contatoId: mov.contatoId,
    });
  }
  return entradas;
}

/** Acha a melhor pista pro histórico pra uma descrição nova: primeiro tenta
 * bater exato (núcleo idêntico), senão pega a entrada mais parecida acima do
 * limiar. Restrito ao mesmo tipo — RECEITA nunca sugere categoria/fornecedor
 * de uma DESPESA parecida por coincidência de texto. `descricao` aqui é
 * sempre o texto cru do extrato novo (`t.descricao`), nunca editado. */
function encontrarAprendizado(
  descricao: string,
  tipo: string,
  historico: HistoricoEntrada[],
): { categoriaId: string | null; contatoId: string | null } | null {
  const nucleo = normalizarDescricao(descricao);
  if (!nucleo) return null;

  const doTipo = historico.filter((h) => h.tipo === tipo);

  const exato = doTipo.find((h) => h.nucleo === nucleo);
  if (exato) {
    return { categoriaId: exato.categoriaId, contatoId: exato.contatoId };
  }

  // Parecença só pelo nome: "PIX ENVIADO" ou "PAGAMENTO DE BOLETO" em comum
  // faria pessoas diferentes parecerem a mesma. Nome curto demais só vale pelo
  // match exato acima (foi assim que um PIX virou "Cartão de crédito").
  const especifica = parteEspecifica(nucleo);
  if (especifica.length < NUCLEO_MINIMO_PARA_SIMILARIDADE) return null;

  const trigramasDaLinha = trigramas(especifica);
  let melhor: HistoricoEntrada | null = null;
  let melhorScore = LIMIAR_SIMILARIDADE;
  for (const h of doTipo) {
    if (h.especifica.length < NUCLEO_MINIMO_PARA_SIMILARIDADE) continue;
    const { score, comuns } = similaridade(trigramasDaLinha, h.trigramas);
    if (comuns >= TRIGRAMAS_COMUNS_MINIMOS && score > melhorScore) {
      melhorScore = score;
      melhor = h;
    }
  }
  return melhor
    ? { categoriaId: melhor.categoriaId, contatoId: melhor.contatoId }
    : null;
}

export type Sugestao = {
  categoriaId: string | null;
  contatoId: string | null;
  origem: "ia" | "trigrama";
};

/** Só o que o histórico explica: local, sem custo e sem IA. */
export async function sugerirPeloHistorico(
  empresaId: string,
  linhas: { id: string; descricao: string; tipo: TipoMovimentacao }[],
): Promise<Map<string, Sugestao>> {
  const historico = await aprenderComHistorico(empresaId);
  const sugestoes = new Map<string, Sugestao>();
  for (const linha of linhas) {
    const r = encontrarAprendizado(linha.descricao, linha.tipo, historico);
    if (r && (r.categoriaId !== null || r.contatoId !== null)) {
      sugestoes.set(linha.id, { ...r, origem: "trigrama" });
    }
  }
  return sugestoes;
}

/**
 * Devolve só o que conseguiu sugerir. `dica` (a categoria que o banco deu)
 * vai junto apenas na pergunta à IA — nunca decide nada sozinha.
 */
export async function sugerir(
  empresaId: string,
  linhas: { id: string; descricao: string; tipo: TipoMovimentacao; dica?: string | null }[],
): Promise<Map<string, Sugestao>> {
  if (linhas.length === 0) return new Map();

  const [sugestoes, categorias, contatos] = await Promise.all([
    sugerirPeloHistorico(empresaId, linhas),
    listarCategorias(empresaId),
    listarContatos(empresaId),
  ]);

  // Trigrama primeiro — é local, instantâneo, sem custo de rede. Só quem
  // sobra sem match vai pra IA: reduz o tanto de linha por chamada (menos
  // tempo de resposta) e o número de lotes, sem perder cobertura, já que a
  // IA continua sendo a segunda tentativa pra tudo que o trigrama não pegou.
  const paraIA = linhas.filter((linha) => !sugestoes.has(linha.id));
  console.log(
    `[sugestoes] ${linhas.length} linha(s): ${sugestoes.size} por trigrama, ${paraIA.length} pra IA.`,
  );

  const TAMANHO_LOTE_IA = 25;
  const lotes: (typeof linhas)[] = [];
  for (let i = 0; i < paraIA.length; i += TAMANHO_LOTE_IA) {
    lotes.push(paraIA.slice(i, i + TAMANHO_LOTE_IA));
  }

  const opcoesCategorias = categorias.map((c) => ({ id: c.id, nome: c.nome, tipo: c.tipo }));
  const opcoesContatos = contatos.map((c) => ({ id: c.id, nome: c.nome }));
  const resultados = await Promise.all(
    lotes.map((lote) =>
      sugerirComIA({
        linhas: lote.map((l) => ({
          id: l.id,
          descricao: l.dica ? `${l.descricao} (categoria no banco: ${l.dica})` : l.descricao,
          tipo: l.tipo,
        })),
        categorias: opcoesCategorias,
        contatos: opcoesContatos,
      }),
    ),
  );

  for (const s of resultados.flatMap((r) => r ?? [])) {
    // IA "respondeu" mas não achou nada não conta como sugestão.
    if (s.categoriaId === null && s.contatoId === null) continue;
    sugestoes.set(s.id, { categoriaId: s.categoriaId, contatoId: s.contatoId, origem: "ia" });
  }
  return sugestoes;
}
