import { revalidatePath } from "next/cache";

import { desfazerItem } from "@/services/sol/conciliacao";
import { responder } from "@/services/sol/http";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return responder(request, async (empresaId) => {
    const resposta = await desfazerItem(empresaId, (await params).id);
    for (const rota of ["/caixa-de-entrada", "/movimentacoes", "/contas", "/"]) revalidatePath(rota);
    return resposta;
  });
}
