import { consultarGastos } from "@/services/sol/consultas";
import { responder } from "@/services/sol/http";

export async function GET(request: Request) {
  return responder(request, (empresaId) =>
    consultarGastos(empresaId, new URL(request.url).searchParams),
  );
}
