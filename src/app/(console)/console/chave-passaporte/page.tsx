import { Container } from "@/components/layout/container";
import { FormularioChavePassaporte } from "@/features/console/chave-passaporte";

/**
 * TEMPORÁRIO — só para receber a chave do Passaporte da Pluggy num teste.
 * Fora do menu; o layout do Console já devolve 404 para quem não é admin.
 * Apagar depois do teste.
 */
export default function ChavePassaportePage() {
  return (
    <Container className="max-w-md space-y-4 py-6">
      <div className="space-y-1">
        <h1 className="text-titulo font-semibold text-ink">Chave do Passaporte</h1>
        <p className="text-corpo text-ink-muted">
          Cole a chave nova da Pluggy. Ela vai direto para o servidor e não aparece de novo
          nesta tela.
        </p>
      </div>
      <FormularioChavePassaporte />
    </Container>
  );
}
