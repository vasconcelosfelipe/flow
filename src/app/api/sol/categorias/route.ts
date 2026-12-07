import { revalidatePath } from "next/cache";

import { criarCategoriaSol } from "@/services/sol/categorias";
import { listarCategoriasSol } from "@/services/sol/conciliacao";
import { responder } from "@/services/sol/http";

export async function GET(request: Request) {
  return responder(request, listarCategoriasSol);
}

export async function POST(request: Request) {
  return responder(
    request,
    async (empresaId) => {
      const categoria = await criarCategoriaSol(empresaId, await request.json().catch(() => null));
      revalidatePath("/categorias");
      revalidatePath("/caixa-de-entrada");
      return categoria;
    },
    201,
  );
}
