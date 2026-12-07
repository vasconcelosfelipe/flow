import { listarCategoriasSol } from "@/services/sol/conciliacao";
import { responder } from "@/services/sol/http";

export async function GET(request: Request) {
  return responder(request, listarCategoriasSol);
}
