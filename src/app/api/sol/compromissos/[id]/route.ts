import { revalidatePath } from "next/cache";

import { alterarCompromisso } from "@/services/sol/compromissos";
import { responder } from "@/services/sol/http";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return responder(request, async (empresaId) => {
    const corpo = await request.json().catch(() => null);
    const resposta = await alterarCompromisso(empresaId, (await params).id, corpo);
    for (const rota of ["/movimentacoes", "/caixa-de-entrada", "/"]) revalidatePath(rota);
    return resposta;
  });
}
