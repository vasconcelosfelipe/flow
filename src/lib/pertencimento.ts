import { db } from "@/lib/db";

type Ids = (string | null | undefined)[];

/**
 * Argumento de Server Action vem do navegador — um id de conta, categoria ou
 * fornecedor não prova que aquilo é do espaço ativo. Toda gravação que recebe
 * um desses ids passa por aqui antes; sem isso, quem escreve num espaço
 * conseguiria pendurar lançamento no cadastro de outro.
 *
 * Vazio/`null` passa (campo opcional não preenchido). Não filtra por
 * ativo/inativo: lançamento antigo continua editável com cadastro arquivado.
 */
export async function exigirDoEspaco(
  empresaId: string,
  referencias: { contas?: Ids; categorias?: Ids; contatos?: Ids },
): Promise<void> {
  const unicos = (ids: Ids = []) => [...new Set(ids.filter((id): id is string => !!id))];
  const contas = unicos(referencias.contas);
  const categorias = unicos(referencias.categorias);
  const contatos = unicos(referencias.contatos);

  const [totalContas, totalCategorias, totalContatos] = await Promise.all([
    contas.length ? db.conta.count({ where: { id: { in: contas }, empresaId } }) : 0,
    categorias.length ? db.categoria.count({ where: { id: { in: categorias }, empresaId } }) : 0,
    contatos.length ? db.contato.count({ where: { id: { in: contatos }, empresaId } }) : 0,
  ]);

  if (totalContas !== contas.length) throw new Error("Conta não encontrada neste espaço.");
  if (totalCategorias !== categorias.length) throw new Error("Categoria não encontrada neste espaço.");
  if (totalContatos !== contatos.length) throw new Error("Fornecedor não encontrado neste espaço.");
}
