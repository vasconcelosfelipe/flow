import Link from "next/link";
import { Clock, CreditCard } from "lucide-react";

import { AmountText } from "@/components/shared/amount-text";
import { Badge } from "@/components/ui/badge";
import { diasDeAtraso, formatarData } from "@/lib/dates";
import type { FaturaAPagar } from "@/services/banco/faturas";

/**
 * Faturas de cartão fechadas e não pagas, no topo das contas a pagar.
 *
 * Não são lançamentos (a despesa é cada compra): a linha leva à fatura, e
 * some sozinha quando o pagamento aparece. Mesmo desenho do
 * `TransactionRow` de uma pendência — ícone tracejado, valor esmaecido.
 */
export function FaturasAPagar({ faturas }: { faturas: FaturaAPagar[] }) {
  if (faturas.length === 0) return null;

  return (
    <section>
      <div className="mb-1.5 px-1">
        <h2 className="text-micro font-medium text-ink-muted">
          Faturas fechadas
        </h2>
      </div>
      <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-card">
        {faturas.map((f) => {
          const atraso = diasDeAtraso(f.vencimento);
          const parcial = f.restanteCentavos < f.totalCentavos;
          return (
            <Link
              key={`${f.contaId}-${f.vencimento.toISOString()}`}
              href={`/contas/${f.contaId}/fatura?vencimento=${f.vencimento.toISOString().slice(0, 10)}`}
              className="flex min-h-11 items-center gap-3 px-4 py-4 transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-brand focus-visible:outline-none"
            >
              <span
                className="grid size-11 shrink-0 place-items-center rounded-xl border border-dashed"
                style={{ borderColor: f.cor, color: f.cor }}
              >
                <CreditCard className="size-4.5" aria-hidden="true" />
              </span>

              <span className="min-w-0 flex-1 space-y-1">
                <span className="block min-w-0 truncate text-corpo font-medium text-ink">
                  Fatura {f.cartao}
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="text-nano text-ink-muted">
                    Vence {formatarData(f.vencimento)}
                    {parcial && " · paga em parte"}
                  </span>
                  <span className="flex shrink-0 items-center gap-0.5 text-nano text-ink-muted">
                    <Clock className="size-3" aria-hidden="true" />A pagar
                  </span>
                  {atraso > 0 && (
                    <Badge variant="destructive" className="shrink-0">
                      {atraso}d atrasado
                    </Badge>
                  )}
                </span>
              </span>

              <AmountText
                centavos={-f.restanteCentavos}
                className="shrink-0 opacity-60"
              />
            </Link>
          );
        })}
      </div>
    </section>
  );
}
