import { revalidatePath } from "next/cache";

import { confirmarItem } from "@/services/sol/conciliacao";
import { responder } from "@/services/sol/http";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return responder(request, async (empresaId) => {
    const corpo = await request.json().catch(() => null);
    const resposta = await confirmarItem(empresaId, (await params).id, corpo);
    for (const rota of ["/caixa-de-entrada", "/movimentacoes", "/contas", "/"]) revalidatePath(rota);
    return resposta;
  });
}
