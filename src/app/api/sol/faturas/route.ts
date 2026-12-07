import { consultarFaturas } from "@/services/sol/consultas";
import { responder } from "@/services/sol/http";

export async function GET(request: Request) {
  return responder(request, consultarFaturas);
}
