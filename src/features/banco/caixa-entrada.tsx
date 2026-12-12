"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CircleAlert, CircleCheck, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { AmountText } from "@/components/shared/amount-text";
import { Button } from "@/components/ui/button";
import { PassoRevisao } from "@/features/importar/passo-revisao";
import { formatarData } from "@/lib/dates";
import { formatarMoeda } from "@/lib/money";
import { cn } from "@/lib/utils";
import {
  confirmarCaixa,
  dispensarAviso,
  pedirSincronizacao,
  sugerirNaCaixa,
} from "@/services/banco/actions";
import type { CaixaDeEntrada as Caixa, ContaDaCaixa } from "@/services/banco/dto";
import type { CategoriaCompleta } from "@/services/categorias/dto";
import type { ContatoCompleto } from "@/services/contatos/dto";
import type { AjusteLinha, FalhaImportacao, LinhaImportacao } from "@/services/importacao/dto";
import type { LinhaDreOpcao } from "@/services/linhas-dre/dto";
import type { TipoEmpresa } from "@/types/dominio";

/** Hora de relógio, sempre de Brasília — servidor e navegador mostram igual. */
function quando(data: Date): string {
  return data.toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * O que veio do banco e ainda não é lançamento, conta por conta. As escolhas
 * da pessoa ficam por cima dos dados do servidor, para sugestões e
 * atualizações chegarem sem apagar o que ela já mexeu.
 */
export function CaixaEntrada({
  caixa,
  contas,
  categorias: categoriasIniciais,
  contatos: contatosIniciais,
  linhasDre,
  tipoEspaco,
}: {
  caixa: Caixa;
  contas: { id: string; nome: string }[];
  categorias: CategoriaCompleta[];
  contatos: ContatoCompleto[];
  linhasDre: LinhaDreOpcao[];
  tipoEspaco: TipoEmpresa;
}) {
  const router = useRouter();
  const [contaId, setContaId] = useState(
    () => (caixa.contas.find((c) => c.linhas.length > 0) ?? caixa.contas[0])?.id ?? "",
  );
  const [edicoes, setEdicoes] = useState<Record<string, Partial<LinhaImportacao>>>({});
  const [categorias, setCategorias] = useState(categoriasIniciais);
  const [contatos, setContatos] = useState(contatosIniciais);
  const [confirmando, setConfirmando] = useState(false);
  const [falhas, setFalhas] = useState<FalhaImportacao[]>([]);
  const [sugerindo, setSugerindo] = useState(false);
  const [pedindo, iniciarPedido] = useTransition();
  const jaSugeriu = useRef(false);

  const conta = caixa.contas.find((c) => c.id === contaId) ?? caixa.contas[0];
  const linhas = conta?.linhas.map((l) => ({ ...l, ...edicoes[l.id] })) ?? [];
  const emAndamento = caixa.sincronizacao.emAndamento;

  // Categoria sugerida chega depois da tela: a lista abre sem esperar a IA.
  useEffect(() => {
    if (!caixa.faltamSugestoes || jaSugeriu.current) return;
    jaSugeriu.current = true;
    setSugerindo(true);
    sugerirNaCaixa()
      .catch(() => toast.error("Não consegui sugerir categorias agora."))
      .finally(() => setSugerindo(false));
  }, [caixa.faltamSugestoes]);

  // Enquanto o sincronizador trabalha, a tela se atualiza sozinha.
  useEffect(() => {
    if (!emAndamento) return;
    jaSugeriu.current = false;
    const intervalo = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(intervalo);
  }, [emAndamento, router]);

  function ajustar(id: string, ajuste: Partial<LinhaImportacao>) {
    setEdicoes((atual) => ({ ...atual, [id]: { ...atual[id], ...ajuste } }));
  }
  const linha = (id: string) => linhas.find((l) => l.id === id)!;

  async function confirmar() {
    if (!conta) return;
    setConfirmando(true);
    setFalhas([]);
    try {
      const r = await confirmarCaixa({
        contaBancoId: conta.id,
        linhas: linhas.filter((l) => l.incluir || l.ignorarPermanentemente),
      });
      setFalhas(r.falhas);
      const partes = [
        r.criadas > 0 && `${r.criadas} ${r.criadas === 1 ? "lançado" : "lançados"}`,
        r.conciliadas > 0 && `${r.conciliadas} ${r.conciliadas === 1 ? "conferido" : "conferidos"}`,
        r.ignoradas > 0 && `${r.ignoradas} ${r.ignoradas === 1 ? "ignorado" : "ignorados"}`,
        r.duplicadas > 0 && `${r.duplicadas} já ${r.duplicadas === 1 ? "resolvido" : "resolvidos"}`,
      ].filter(Boolean);
      if (r.falhas.length > 0) toast.error("Alguns lançamentos não entraram.");
      else toast.success(partes.join(", ") || "Nada a gravar.");
      router.refresh();
    } catch {
      toast.error("Não consegui concluir. Tente de novo.");
    } finally {
      setConfirmando(false);
    }
  }

  function atualizarAgora() {
    iniciarPedido(async () => {
      try {
        await pedirSincronizacao();
        router.refresh();
      } catch {
        toast.error("Não consegui pedir a atualização.");
      }
    });
  }

  return (
    <div className="space-y-4">
      {/* Sem Pluggy, os itens só chegam pelo extrato que a Sol envia. */}
      {caixa.sincronizacao.pelaPluggy && (
        <Sincronizacao
          estado={caixa.sincronizacao}
          ocupado={pedindo || emAndamento}
          aoAtualizar={atualizarAgora}
        />
      )}

      {caixa.importacoesDaSol.length > 0 && (
        <details className="rounded-2xl border border-line bg-surface shadow-card">
          <summary className="cursor-pointer p-4 text-corpo font-medium text-ink">
            Extratos enviados pela Sol nos últimos 7 dias ({caixa.importacoesDaSol.length})
          </summary>
          <ul className="divide-y divide-line border-t border-line">
            {caixa.importacoesDaSol.map((i) => (
              <li key={i.id} className="px-4 py-3">
                <p className="truncate text-micro text-ink">{i.arquivo}</p>
                <p className="text-nano text-ink-muted">
                  {[
                    i.contaNome,
                    i.de && i.ate && `${formatarData(i.de)} a ${formatarData(i.ate)}`,
                    `${i.novas} ${i.novas === 1 ? "nova" : "novas"}`,
                    i.repetidas > 0 && `${i.repetidas} já ${i.repetidas === 1 ? "existia" : "existiam"}`,
                    `enviado em ${quando(i.em)}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}

      {caixa.avisos.length > 0 && (
        <ul className="divide-y divide-line rounded-2xl border border-line bg-surface shadow-card">
          {caixa.avisos.map((aviso) => (
            <li key={aviso.id} className="flex items-start gap-3 p-4">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-attention-text" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-micro font-medium text-ink">{aviso.descricao}</p>
                <p className="text-nano text-ink-muted">
                  {aviso.contaNome} · {formatarData(aviso.data)}
                </p>
                <p className="mt-1 text-micro text-ink">{aviso.texto}</p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => dispensarAviso(aviso.id).then(() => router.refresh())}
              >
                Entendi
              </Button>
            </li>
          ))}
        </ul>
      )}

      {caixa.categoriasDaSol.length > 0 && (
        <p className="rounded-2xl border border-line bg-surface p-4 text-micro text-ink-muted shadow-card">
          Categorias criadas pela Sol nos últimos 7 dias:{" "}
          <span className="font-medium text-ink">{caixa.categoriasDaSol.join(", ")}</span>
        </p>
      )}

      {caixa.feitosPelaSol.length > 0 && (
        <details className="rounded-2xl border border-line bg-surface shadow-card">
          <summary className="cursor-pointer p-4 text-corpo font-medium text-ink">
            Confirmados pela Sol nos últimos 7 dias ({caixa.feitosPelaSol.length})
          </summary>
          <ul className="divide-y divide-line border-t border-line">
            {caixa.feitosPelaSol.map((f) => (
              <li key={f.id} className="flex items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-micro text-ink">{f.descricao}</p>
                  <p className="text-nano text-ink-muted">
                    {f.contaNome} · {formatarData(f.data)} · {f.decisao}
                  </p>
                </div>
                <AmountText
                  centavos={f.tipo === "DESPESA" ? -f.valorCentavos : f.valorCentavos}
                  tamanho="sm"
                  className="shrink-0"
                />
              </li>
            ))}
          </ul>
        </details>
      )}

      {falhas.length > 0 && (
        <div role="alert" className="rounded-2xl border border-line bg-surface p-4 shadow-card">
          <p className="text-micro font-semibold text-negative-text">
            {falhas.length} {falhas.length === 1 ? "linha não entrou" : "linhas não entraram"}
          </p>
          <ul className="mt-2 divide-y divide-line">
            {falhas.map((f, i) => (
              <li key={i} className="py-2">
                <p className="truncate text-micro text-ink">{f.descricao}</p>
                <p className="text-nano text-ink-muted">
                  {formatarData(f.data)} · {formatarMoeda(f.valorCentavos)} · {f.motivo}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!conta ? (
        <p className="rounded-2xl border border-line bg-surface p-6 text-center text-corpo text-ink-muted shadow-card">
          As contas aparecem aqui depois da primeira leitura do banco.
        </p>
      ) : (
        <>
          <div className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4">
            {caixa.contas.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setContaId(c.id)}
                aria-pressed={c.id === conta.id}
                className={cn(
                  "flex h-10 shrink-0 items-center gap-2 rounded-full border px-3 text-micro font-medium",
                  c.id === conta.id
                    ? "border-brand bg-brand-wash text-brand"
                    : "border-line bg-surface text-ink",
                )}
              >
                <span className="size-2 rounded-full" style={{ backgroundColor: c.conta.cor }} />
                {c.conta.nome}
                <span className="text-ink-muted">{c.linhas.length}</span>
              </button>
            ))}
          </div>

          {sugerindo && (
            <p className="text-micro text-ink-muted" role="status">
              Sugerindo categorias…
            </p>
          )}

          {linhas.length === 0 ? (
            <div className="space-y-4">
              <ResumoDaConta conta={conta} />
              <div className="flex flex-col items-center rounded-2xl border border-line bg-surface p-6 text-center shadow-card">
                <CircleCheck className="size-8 text-positive-text" aria-hidden="true" />
                <p className="mt-2 text-corpo text-ink">Nada esperando revisão nesta conta.</p>
              </div>
            </div>
          ) : (
            <PassoRevisao
              key={conta.id}
              cabecalho={<ResumoDaConta conta={conta} />}
              avisoCartao="O pagamento da fatura é uma transferência da conta que pagou. Confirme só de um lado: o outro é resolvido junto."
              verbo="Confirmar"
              contaAtualId={conta.conta.id}
              contaAtualNome={conta.conta.nome}
              contaEhCartao={conta.conta.tipo === "CARTAO"}
              linhas={linhas}
              pendenciasAbertas={conta.pendenciasAbertas}
              contas={contas}
              categorias={categorias}
              contatos={contatos}
              linhasDre={linhasDre}
              tipoEspaco={tipoEspaco}
              confirmando={confirmando}
              aoAlternarLinha={(id) =>
                ajustar(id, { incluir: !linha(id).incluir, ignorarPermanentemente: false })
              }
              aoAtualizarLinha={(id: string, ajuste: AjusteLinha) => ajustar(id, ajuste)}
              aoAlternarIgnorarPermanentemente={(id) => {
                const ignorar = !linha(id).ignorarPermanentemente;
                ajustar(id, { ignorarPermanentemente: ignorar, incluir: !ignorar });
              }}
              aoCriarCategoria={(categoria) => setCategorias((atual) => [...atual, categoria])}
              aoCriarContato={(contato) => setContatos((atual) => [...atual, contato])}
              aoConfirmar={confirmar}
            />
          )}
        </>
      )}
    </div>
  );
}

function Sincronizacao({
  estado,
  ocupado,
  aoAtualizar,
}: {
  estado: Caixa["sincronizacao"];
  ocupado: boolean;
  aoAtualizar: () => void;
}) {
  const problema = estado.falhou || estado.atrasada;
  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-card">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-micro text-ink-muted">Leitura do banco</p>
          <p className="text-corpo font-medium text-ink">
            {ocupado
              ? "Atualizando…"
              : estado.ultimaEm
                ? `${estado.falhou ? "Falhou" : "Atualizado"} em ${quando(estado.ultimaEm)}`
                : "Ainda não houve leitura"}
          </p>
        </div>
        <Button variant="outline" onClick={aoAtualizar} disabled={ocupado}>
          <RefreshCw className={cn("size-4", ocupado && "animate-spin")} aria-hidden="true" />
          Atualizar agora
        </Button>
      </div>
      {(estado.mensagens.length > 0 || estado.atrasada) && (
        <ul
          className={cn(
            "mt-3 space-y-1 rounded-xl p-3 text-micro",
            problema ? "bg-negative-wash text-negative-text" : "bg-attention-wash text-attention-text",
          )}
        >
          {estado.atrasada && <li>Há mais de um dia sem uma leitura completa.</li>}
          {estado.mensagens.map((m, i) => (
            <li key={i}>{m}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Conferência do saldo (banco) ou o ciclo do cartão. */
function ResumoDaConta({ conta }: { conta: ContaDaCaixa }) {
  if (conta.ciclo) {
    return (
      <div className="rounded-2xl border border-line bg-surface shadow-card">
        <div className="flex items-center gap-3 p-4">
          <p className="min-w-0 flex-1 text-micro text-ink-muted">
            Fecha dia <strong className="text-ink">{conta.ciclo.fechamento ?? "—"}</strong>, vence dia{" "}
            <strong className="text-ink">{conta.ciclo.vencimento ?? "—"}</strong>. Confira o fechamento.
          </p>
          <Button asChild variant="outline" size="sm">
            <Link href="/contas">Ajustar</Link>
          </Button>
        </div>
        {conta.faturas.length > 0 && (
          <ul className="divide-y divide-line border-t border-line">
            {conta.faturas.map((f) => (
              <li key={f.vencimento.toISOString()} className="flex items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-micro text-ink">Fatura de {formatarData(f.vencimento)}</p>
                  <p
                    className={cn(
                      "text-nano",
                      f.situacao === "PAGA" ? "text-positive-text" : "text-ink-muted",
                    )}
                  >
                    {f.texto}
                  </p>
                </div>
                <AmountText centavos={f.totalCentavos} tamanho="sm" tom="neutro" className="shrink-0" />
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  if (!conta.conferencia) return null;

  const { bancoCentavos, flowCentavos } = conta.conferencia;
  const bate = bancoCentavos === flowCentavos;
  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-card">
      <div className="flex items-center justify-between gap-3">
        <span className="text-micro text-ink-muted">Saldo no banco</span>
        <AmountText centavos={bancoCentavos} tamanho="sm" />
      </div>
      <p className={cn("mt-1 text-micro", bate ? "text-positive-text" : "text-attention-text")}>
        {bate
          ? conta.linhas.length > 0
            ? "Confirmando tudo, o Flow fica com esse mesmo saldo."
            : "Bate com o Flow."
          : `O Flow ficaria com ${formatarMoeda(flowCentavos)}. Diferença de ${formatarMoeda(Math.abs(bancoCentavos - flowCentavos))}.`}
      </p>
    </div>
  );
}
