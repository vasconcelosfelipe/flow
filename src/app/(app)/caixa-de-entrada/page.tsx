import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft } from "lucide-react";

import { Container } from "@/components/layout/container";
import { CaixaEntrada } from "@/features/banco/caixa-entrada";
import { requireSessao } from "@/lib/sessao";
import { montarCaixa, temBanco } from "@/services/banco";
import { listarCategorias } from "@/services/categorias";
import { listarContas } from "@/services/contas";
import { listarContatos } from "@/services/contatos";
import { listarLinhasDre } from "@/services/linhas-dre";

export default async function CaixaDeEntradaPage() {
  const { empresaAtiva } = await requireSessao();
  if (empresaAtiva.papel === "LEITOR") redirect("/sem-permissao");
  if (!(await temBanco(empresaAtiva.id))) redirect("/movimentacoes");

  const [caixa, contas, categorias, contatos, linhas] = await Promise.all([
    montarCaixa(empresaAtiva.id),
    listarContas(empresaAtiva.id),
    listarCategorias(empresaAtiva.id),
    listarContatos(empresaAtiva.id),
    listarLinhasDre(),
  ]);

  return (
    <Container className="space-y-4 pt-5">
      <Link
        href="/movimentacoes"
        className="inline-flex items-center gap-1 text-micro font-medium text-ink-muted hover:text-ink"
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        Movimentações
      </Link>

      <h1 className="text-titulo font-semibold text-ink">Caixa de entrada</h1>
      <CaixaEntrada
        // Trocar de espaço não pode carregar escolhas feitas no anterior.
        key={empresaAtiva.id}
        caixa={caixa}
        contas={contas.map((c) => ({ id: c.id, nome: c.nome }))}
        categorias={categorias}
        contatos={contatos}
        linhasDre={linhas}
        tipoEspaco={empresaAtiva.tipo}
      />
    </Container>
  );
}
