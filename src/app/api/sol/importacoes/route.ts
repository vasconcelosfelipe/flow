import { responder } from "@/services/sol/http";
import { listarImportacoes } from "@/services/sol/importar-ofx";

export async function GET(request: Request) {
  return responder(request, (empresaId) => {
    const pedido = Number(new URL(request.url).searchParams.get("limite") ?? 5);
    const limite = Number.isInteger(pedido) ? Math.min(Math.max(pedido, 1), 50) : 5;
    return listarImportacoes(empresaId, limite);
  });
}
