import { revalidatePath } from "next/cache";

import { listarPendencias } from "@/services/sol/conciliacao";
import { responder } from "@/services/sol/http";

export async function GET(request: Request) {
  return responder(request, async (empresaId) => {
    const pedido = Number(new URL(request.url).searchParams.get("limite") ?? 5);
    const limite = Number.isInteger(pedido) ? Math.min(Math.max(pedido, 1), 20) : 5;
    const resposta = await listarPendencias(empresaId, limite);
    revalidatePath("/caixa-de-entrada");
    return resposta;
  });
}
