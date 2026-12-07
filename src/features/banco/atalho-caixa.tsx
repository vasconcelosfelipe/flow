import Link from "next/link";
import { ChevronRight, Inbox } from "lucide-react";

/** Atalho para a caixa de entrada; chama atenção quando há o que revisar. */
export function AtalhoCaixa({ quantidade }: { quantidade: number }) {
  return (
    <Link
      href="/caixa-de-entrada"
      className="flex items-center gap-3 rounded-2xl border border-line bg-surface p-4 shadow-card"
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-wash text-brand">
        <Inbox className="size-5" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-corpo font-medium text-ink">Caixa de entrada do banco</span>
        <span className="block text-micro text-ink-muted">
          {quantidade === 0
            ? "Nada esperando revisão"
            : `${quantidade} ${quantidade === 1 ? "lançamento esperando" : "lançamentos esperando"} revisão`}
        </span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
    </Link>
  );
}
