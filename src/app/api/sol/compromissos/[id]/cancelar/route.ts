import { revalidatePath } from "next/cache";

import { cancelarCompromisso } from "@/services/sol/compromissos";
import { responder } from "@/services/sol/http";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return responder(request, async (empresaId) => {
    const texto = await request.text();
    let corpo: unknown = {};
    try {
      corpo = texto.trim() ? JSON.parse(texto) : {};
    } catch {
      corpo = null;
    }
    const resposta = await cancelarCompromisso(empresaId, (await params).id, corpo);
    for (const rota of ["/movimentacoes", "/caixa-de-entrada", "/"]) revalidatePath(rota);
    return resposta;
  });
}
