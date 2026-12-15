"use server";

import { writeFile } from "node:fs/promises";
import { requireSessao } from "@/lib/sessao";

/**
 * TEMPORÁRIO — recebe a chave do Passaporte da Pluggy para um teste.
 *
 * A chave não vai para o banco nem para o log: fica num arquivo dentro do
 * container (some em qualquer reinício), de onde é levada por SSH ao
 * ambiente do sincronizador e apagada. Nunca devolvida para a tela.
 */
export type EstadoChave = { ok: boolean; mensagem: string } | null;

const ARQUIVO = "/tmp/chave-passaporte.env";

export async function guardarChavePassaporte(
  _anterior: EstadoChave,
  dados: FormData,
): Promise<EstadoChave> {
  const sessao = await requireSessao();
  if (!sessao.usuario.adminPlataforma) return { ok: false, mensagem: "Sem permissão." };

  // Copiar no celular costuma trazer quebra de linha, espaço comum ou
  // invisível no meio — chave nunca tem espaço, então tudo isso sai.
  const limpar = (v: FormDataEntryValue | null) =>
    String(v ?? "").replace(/[\s​-‍⁠﻿]/g, "");
  const id = limpar(dados.get("clientId"));
  const segredo = limpar(dados.get("segredo"));

  if (!segredo) return { ok: false, mensagem: "Cole o Client Secret ou o código." };
  if (id.length > 500 || segredo.length > 2000) {
    return { ok: false, mensagem: "O texto colado é grande demais. Confira e cole de novo." };
  }

  await writeFile(ARQUIVO, `PASSAPORTE_CLIENT_ID=${id}\nPASSAPORTE_SEGREDO=${segredo}\n`, {
    mode: 0o600,
  });
  return { ok: true, mensagem: "Guardado. Pode avisar o Claude." };
}
