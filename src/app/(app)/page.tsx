import { Container } from "@/components/layout/container";
import { EmpresaSwitcherChip } from "@/components/layout/empresa-switcher";
import { PeriodPicker } from "@/components/shared/period-picker";
import { AtalhoCaixa } from "@/features/banco/atalho-caixa";
import { CartaoDespesasCategoria } from "@/features/dashboard/cartao-despesas-categoria";
import { CartaoResultado } from "@/features/dashboard/cartao-resultado";
import { CartaoSaldo } from "@/features/dashboard/cartao-saldo";
import { CartoesFaturas } from "@/features/dashboard/cartoes-faturas";
import { CartoesPendencias } from "@/features/dashboard/cartoes-pendencias";
import { ListaAlertas } from "@/features/dashboard/lista-alertas";
import { ResumoPeriodo } from "@/features/dashboard/resumo-periodo";
import { UltimasMovimentacoes } from "@/features/dashboard/ultimas-movimentacoes";
import { hojeNoBrasil, resolverPeriodoDeParams } from "@/lib/dates";
import { requireSessao } from "@/lib/sessao";
import { contarAguardando } from "@/services/banco";
import { cartoesDoInicio } from "@/services/banco/faturas";
import { obterResumoDashboard } from "@/services/dashboard";

type Props = {
  searchParams: Promise<{ periodo?: string; de?: string; ate?: string }>;
};

/**
 * Raio e sobreposição das quatro emendas azul/branco, sempre no mesmo par.
 *
 * As duas medidas precisam bater: com a sobreposição menor que o raio, o arco
 * nunca fecha por completo e a curva sai torta. Iguais, o arco fecha inteiro —
 * é o mesmo efeito de "folha puxada por cima" que apps premium usam nas
 * transições de fundo.
 *
 * `relative z-{n}` crescente em cada emenda não é estético — é o que garante
 * que cada seção pinte por cima da anterior na faixa de sobreposição. Sem um
 * z-index explícito, o CSS pinta elemento `position: relative` sempre depois
 * de um `static`, não importa a ordem no HTML: numa emenda em que o arco
 * pertence ao lado que veio antes, isso funciona por acaso; na emenda em que
 * o arco pertence ao lado que vem depois, o elemento de cima cobre a curva
 * inteira e ela some — foi exatamente o que aconteceu acima de "Últimas
 * movimentações".
 */
const RAIO_EMENDA = "rounded-t-[2rem]";
/** Última emenda: quem possui a curva se inverte — o escuro desce sobre o claro. */
const RAIO_EMENDA_INFERIOR = "rounded-b-[2rem]";
const SOBREPOSICAO_EMENDA = "-mt-8";

/**
 * `z-index` de cada seção, nomeado pelo valor — não pela posição no DOM.
 *
 * Na última emenda quem possui a curva se inverte (o escuro desce sobre o
 * claro em vez do claro subir sobre o escuro), então a terceira seção da
 * página precisa do `z-index` mais alto de todos, não do terceiro mais alto.
 * Nomear por posição ("camada 3", "camada 4") seria enganoso justamente onde
 * mais importa acertar — por isso os nomes são o próprio valor.
 *
 * As classes ficam escritas por extenso, uma a uma. O Tailwind decide quais
 * regras CSS gerar lendo o código-fonte como texto — ele não executa
 * `` `z-${n * 10}` ``, então essa forma nunca produziria a string "z-20" em
 * lugar nenhum do arquivo, e a classe existiria na tag sem existir no CSS.
 */
const Z10 = "relative z-10";
const Z20 = "relative z-20";
const Z30 = "relative z-30";
const Z40 = "relative z-40";

/** Curva + sobreposição — só as seções 2, 3 e 4 emendam na anterior. */
const EMENDA = `${SOBREPOSICAO_EMENDA} ${RAIO_EMENDA}`;

/**
 * Ordem da tela = ordem das perguntas de quem abre o app:
 * quanto tenho → o que devo e me devem → como o período está fechando →
 * a composição disso → o que aconteceu por último → o que precisa de ação.
 *
 * O fundo alterna escuro/claro três vezes: escuro no topo (saudação, período,
 * saldo), claro numa faixa de cards (a pagar/receber, resultado, resumo),
 * escuro de novo atrás de "Últimas movimentações", e claro outra vez antes de
 * "Precisa de atenção". Só a primeira zona escura carrega o brilho da marca
 * (`textura-noite`) — a segunda usa só a malha (`textura-noite-eco`), porque
 * duas zonas com brilho próprio competem como dois heróis em vez de lerem
 * como a mesma atmosfera voltando à tona.
 */
export default async function InicioPage({ searchParams }: Props) {
  const params = await searchParams;
  const periodo = resolverPeriodoDeParams(params);
  const { usuario, empresaAtiva, empresas } = await requireSessao();
  const [resumo, aguardandoRevisao, cartoes] = await Promise.all([
    obterResumoDashboard(empresaAtiva.id, periodo),
    empresaAtiva.papel === "LEITOR" ? 0 : contarAguardando(empresaAtiva.id),
    cartoesDoInicio(empresaAtiva.id),
  ]);

  const rotuloPeriodo =
    params.de || params.ate || (params.periodo && params.periodo !== "mes")
      ? "Resultado do período"
      : "Resultado do mês";

  return (
    <>
      {/* iOS 27 (app instalado) ignora `black-translucent` e desenha um
          esfumado claro sobre o topo. A cor da barra de status passa a vir de
          um elemento `fixed` sólido encostado no topo (≥ 6px de altura, ≥ 80%
          da largura): esta faixa escura faz a barra ficar da cor do cabeçalho,
          com o relógio claro. Gradiente não conta — precisa ser cor sólida. Só
          no app instalado: no navegador viraria uma linha escura ao rolar. */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 z-40 hidden h-2 bg-night [@media(display-mode:standalone)]:block" />
      {/* Escuro — saudação, período e saldo, nu sobre a marca. `-mt-safe
          pt-safe` cancela o padding do `<main>` só aqui e reaplica como
          padding interno — o fundo escuro passa a se estender por trás do
          notch, em vez de deixar canvas claro aparecendo ali. */}
      <section className={`textura-noite bg-night -mt-safe pt-safe pb-12 text-night-text ${Z10}`}>
        <Container className="space-y-4 pt-3">
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 truncate text-titulo font-bold text-night-text">
              Olá, {usuario.nome} 👋
            </p>
            <EmpresaSwitcherChip empresas={empresas} ativa={empresaAtiva} />
          </div>

          <PeriodPicker tema="escuro" />

          <CartaoSaldo
            centavos={resumo.saldoTotalCentavos}
            quantidadeContas={resumo.quantidadeContas}
          />
        </Container>
      </section>

      {/* Claro — cards, movimentações e alertas. */}
      <div className={`${Z20} ${EMENDA} bg-canvas`}>
        <Container className="space-y-4 pt-7 pb-6">
          {aguardandoRevisao > 0 && <AtalhoCaixa quantidade={aguardandoRevisao} />}

          <CartoesPendencias aPagar={resumo.aPagar} aReceber={resumo.aReceber} />

          {/* Independe do período escolhido: é a situação de agora. */}
          <CartoesFaturas cartoes={cartoes} hoje={hojeNoBrasil()} />

          {/* Pessoa física não fala a língua de "lucro"/"prejuízo" — o
              card de Resultado vira participação de despesas por
              categoria, a pergunta que quem cuida das próprias finanças
              realmente faz. Mesmo princípio de "um componente, prop
              decide" do resto do produto: nunca uma tela irmã. */}
          {empresaAtiva.tipo === "PESSOA_FISICA" ? (
            <CartaoDespesasCategoria
              rotulo={rotuloPeriodo === "Resultado do mês" ? "Despesas do mês" : "Despesas do período"}
              itens={resumo.despesasPorCategoria}
            />
          ) : (
            <CartaoResultado
              rotulo={rotuloPeriodo}
              receitas={resumo.receitasCentavos}
              despesas={resumo.despesasCentavos}
              acumulado={resumo.serieAcumulada}
            />
          )}

          <ResumoPeriodo
            rotulo={rotuloPeriodo === "Resultado do mês" ? "Resumo do mês" : "Resumo do período"}
            receitas={resumo.receitasCentavos}
            despesas={resumo.despesasCentavos}
          />

          <UltimasMovimentacoes movimentacoes={resumo.ultimasMovimentacoes} />

          <ListaAlertas alertas={resumo.alertas} />
        </Container>
      </div>
    </>
  );
}
