import { revalidatePath } from "next/cache";

import { ErroDaApi, responder } from "@/services/sol/http";
import { importarOfxSol } from "@/services/sol/importar-ofx";

/** 2 MB em base64, com folga para o resto do JSON. */
const LIMITE_CORPO = 3 * 1024 * 1024;

export async function POST(request: Request) {
  return responder(request, async (empresaId) => {
    const tamanho = Number(request.headers.get("content-length") ?? 0);
    if (tamanho > LIMITE_CORPO) throw new ErroDaApi(413, "O arquivo passa de 2 MB.");
    const texto = await request.text();
    if (texto.length > LIMITE_CORPO) throw new ErroDaApi(413, "O arquivo passa de 2 MB.");
    let corpo: unknown = null;
    try {
      corpo = JSON.parse(texto);
    } catch {
      throw new ErroDaApi(400, "O corpo precisa ser JSON.");
    }
    const resposta = await importarOfxSol(empresaId, corpo);
    for (const rota of ["/caixa-de-entrada", "/movimentacoes", "/contas", "/"]) revalidatePath(rota);
    return resposta;
  });
}
