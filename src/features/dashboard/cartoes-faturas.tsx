import Link from "next/link";
import { CreditCard } from "lucide-react";

import { AmountText } from "@/components/shared/amount-text";
import { SectionTitle } from "@/components/shared/section-title";
import { formatarData, formatarMesAno, melhorDiaDeCompra } from "@/lib/dates";
import { formatarMoeda } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { CartaoDoInicio, SituacaoDaFatura } from "@/services/banco/faturas";

const nomeDoMes = (data: Date) => formatarMesAno(data).split(" ")[0].toLowerCase();

/** `hoje` e o vencimento são datas-calendário: a diferença é exata em dias. */
const diasAte = (data: Date, hoje: Date) => Math.round((+data - +hoje) / 86_400_000);

function situacaoDe(fatura: SituacaoDaFatura, hoje: Date) {
  if (fatura.situacao === "PAGA") {
    return { rotulo: "Paga", classe: "bg-positive-wash text-positive-text" };
  }
  if (diasAte(fatura.vencimento, hoje) < 0) {
    return { rotulo: "Vencida", classe: "bg-negative-wash text-negative-text" };
  }
  return {
    rotulo: fatura.situacao === "PARCIAL" ? "Paga em parte" : "Em aberto",
    classe: "bg-attention-wash text-attention-text",
  };
}

function textoDoVencimento(fatura: SituacaoDaFatura, hoje: Date) {
  const data = formatarData(fatura.vencimento);
  if (fatura.situacao === "PAGA") {
    return `Vencimento ${data} · paga em ${formatarData(fatura.pagoEm!)}`;
  }
  const dias = diasAte(fatura.vencimento, hoje);
  if (dias === 0) return `Vence hoje, ${data}`;
  if (dias < 0) return `Venceu em ${data}`;
  return `Vence em ${data} · ${dias === 1 ? "amanhã" : `em ${dias} dias`}`;
}

/**
 * Uma fatura em destaque por cartão do banco: a que falta pagar ou, com tudo
 * quitado, a última. O total é o que o banco informa, inclusive o que ainda
 * espera conciliação. Sem cartão ligado ao banco, a seção não aparece.
 */
export function CartoesFaturas({ cartoes, hoje }: { cartoes: CartaoDoInicio[]; hoje: Date }) {
  if (cartoes.length === 0) return null;

  return (
    <section>
      <SectionTitle>Faturas dos cartões</SectionTitle>
      <ul className="space-y-3">
        {cartoes.map((cartao) => (
          <li key={cartao.contaId}>
            <Cartao cartao={cartao} hoje={hoje} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Cartao({ cartao, hoje }: { cartao: CartaoDoInicio; hoje: Date }) {
  const { destaque, proxima, diaFechamento } = cartao;
  const situacao = destaque && situacaoDe(destaque, hoje);
  const parcial = destaque?.situacao === "PARCIAL";
  const melhorDia = diaFechamento ? melhorDiaDeCompra(diaFechamento, hoje) : null;

  return (
    <Link
      href={
        destaque
          ? `/contas/${cartao.contaId}/fatura?vencimento=${destaque.vencimento.toISOString().slice(0, 10)}`
          : `/contas/${cartao.contaId}/fatura`
      }
      className="block rounded-2xl border border-line bg-surface p-4 shadow-card transition-shadow hover:shadow-raised focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:outline-none"
    >
      <div className="flex items-center gap-2">
        <span
          className="grid size-7 shrink-0 place-items-center rounded-lg"
          style={{ backgroundColor: `${cartao.cor}1a`, color: cartao.cor }}
        >
          <CreditCard className="size-4" aria-hidden="true" />
        </span>
        <p className="min-w-0 flex-1 truncate text-corpo font-medium text-ink">{cartao.nome}</p>
        {situacao && (
          <span
            className={cn("shrink-0 rounded-full px-2 py-0.5 text-nano font-semibold", situacao.classe)}
          >
            {situacao.rotulo}
          </span>
        )}
      </div>

      {destaque ? (
        <div className="mt-3">
          <p className="text-micro text-ink-muted">
            Fatura de {nomeDoMes(destaque.vencimento)}
            {parcial && " · falta pagar"}
          </p>
          <AmountText
            centavos={
              parcial ? destaque.totalCentavos - destaque.pagoCentavos : destaque.totalCentavos
            }
            tom="neutro"
            tamanho="lg"
            className="mt-0.5 block"
          />
          <p className="mt-0.5 text-micro text-ink-muted">{textoDoVencimento(destaque, hoje)}</p>
        </div>
      ) : (
        <p className="mt-3 text-micro text-ink-muted">Nenhuma fatura informada pelo banco.</p>
      )}

      {(melhorDia || proxima) && (
        <dl className="mt-3 space-y-1 border-t border-line pt-3 text-micro">
          {melhorDia && (
            <div className="flex justify-between gap-3">
              <dt className="text-ink-muted">Melhor data de compra</dt>
              <dd className="shrink-0 font-semibold text-ink">
                {+melhorDia === +hoje ? "Hoje" : formatarData(melhorDia)}
              </dd>
            </div>
          )}
          {proxima && (
            <div className="flex justify-between gap-3">
              <dt className="text-ink-muted">Fatura de {nomeDoMes(proxima.vencimento)}</dt>
              <dd className="shrink-0 font-mono text-ink-muted">
                {formatarMoeda(proxima.totalCentavos)}
              </dd>
            </div>
          )}
        </dl>
      )}
    </Link>
  );
}
