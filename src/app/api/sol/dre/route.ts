import { consultarDre } from "@/services/sol/dre";
import { responder } from "@/services/sol/http";

export async function GET(request: Request) {
  return responder(request, (empresaId) => consultarDre(empresaId, new URL(request.url).searchParams));
}
