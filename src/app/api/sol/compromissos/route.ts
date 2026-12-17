import { revalidatePath } from "next/cache";

import { criarCompromissos, listarCompromissos } from "@/services/sol/compromissos";
import { responder } from "@/services/sol/http";

export async function GET(request: Request) {
  return responder(request, (empresaId) =>
    listarCompromissos(empresaId, new URL(request.url).searchParams),
  );
}

export async function POST(request: Request) {
  return responder(request, async (empresaId) => {
    const corpo = await request.json().catch(() => null);
    const resposta = await criarCompromissos(empresaId, corpo);
    for (const rota of ["/movimentacoes", "/caixa-de-entrada", "/"]) revalidatePath(rota);
    return resposta;
  }, 201);
}
