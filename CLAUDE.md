@AGENTS.md

# Flow — guia do projeto

Gestão financeira empresarial (PWA, pt-BR). Mantenha atualizado quando uma
convenção mudar — objetivo é não redescobrir decisões a cada conversa.

## Stack

Next.js 16 (App Router, Turbopack, Server Actions) + Better Auth (adapter
Prisma) + Prisma/PostgreSQL + Tailwind v4 + shadcn/ui (Radix) + vaul. Deploy
via Docker Compose em VPS OVH (não Vercel).

## Estrutura

```
src/app/(app)/<rota>/page.tsx   Server Component: busca dados, monta a página
src/features/<domínio>/*.tsx    Client Components: forms, listas, modais
src/services/<domínio>/index.ts    queries | actions.ts "use server" | dto.ts
src/components/ui/              primitivos shadcn
src/components/shared/          compostos (ResponsiveModal, AmountText…)
src/lib/                        money.ts, dates.ts, ofx.ts, icones.ts, utils.ts
prisma/schema.prisma            fonte da verdade do domínio
```

Página busca no servidor, repassa props mapeadas (client nunca chama `db`
direto). Mutação sempre via Server Action terminando em
`revalidatePath(...)` das rotas afetadas.

## Domínio

- **Dinheiro = centavos (`Int`)**, nunca `Decimal`/`Float`. Formatar via
  `lib/money.ts`; exibir com `<AmountText>` (decide cor/fonte/acessibilidade).
- **Datas de calendário puro** (`data`, `dataVencimento`, `dataCompetencia`,
  `@db.Date`) nascem meia-noite UTC. Toda exibição passa por `lib/dates.ts`
  (`comoCalendario()` interno) — sem isso, fuso atrás de UTC (Brasil) mostra
  o dia anterior. Função de data nova precisa passar por `comoCalendario()`.
- **DRE 100% orientada a dado**: `LinhaDre` é cadastro fixo global;
  `Categoria.linhaDreId` decide a composição, o serviço só soma — nunca
  hardcode categoria no relatório. `PESSOA_FISICA` não usa essa cascata
  (ver "Espaço" abaixo).
- **Status de movimentação**: `PREVISTO → PENDENTE → PAGO → CONCILIADO` +
  `CANCELADO` (soft-delete, nunca apaga a linha). `CONCILIADO` = casada com
  extrato importado — bloqueie edição/exclusão até desfazer conciliação.
- **Fornecedor/cliente = `Contato`** (`Movimentacao.contatoId`) — nunca texto
  livre solto.
- **Id vindo do cliente não é confiável**: toda Server Action que grava
  `contaId`/`categoriaId`/`contatoId` chama antes `exigirDoEspaco`
  (`lib/pertencimento.ts`).
- **Cartão**: `data` = vencimento da fatura (`calcularVencimentoFatura`),
  `dataCompetencia` = dia da compra (na importação; a compra manual ainda
  grava o vencimento nos dois). A fatura lista por `data` e ignora
  transferência (que é o pagamento dela).
- **OFX** (`lib/ofx.ts`): parse SGML tolerante (CHARSET do header mente,
  conteúdo real é UTF-8). Dedup por `origemFitId`
  (`@@unique([contaId, origemFitId])`). Linha `CONCILIAVEL` fecha uma
  `PENDENTE` existente (mesma conta/tipo/valor) em vez de duplicar.
  `descricaoOriginal` grava o texto cru do banco (nunca editado) —
  conciliação/aprendizado por trigrama compara contra ele, não contra
  `descricao` (editável), senão renomear um lançamento quebra o match da
  próxima ocorrência parecida.

## Banco (Pluggy)

- Só o espaço **pessoal**. O serviço `sincronizador` (`src/sincronizador/`,
  mesmo repositório, container próprio sem porta) é o único que tem as chaves
  (`.env.sincronizador` na VPS — nunca no `.env` do app). Só `POST /auth` e
  `GET`.
- Desde 15/12/2026 as chaves são do **Passaporte** (passport.pluggy.ai →
  Acesso via API), não de app do Dashboard. `PLUGGY_ITEM_IDS` = id de cada
  conexão da Carteira (fim do endereço `/connections/<id>`; a API não lista).
  Conexão nova só aparece se marcada em "Conexões na API". Os ids de conta e
  de transação são os mesmos da chave antiga. Ninguém consegue atualizar pela
  API (`MEU_PLUGGY_ITEM_UPDATE_NOT_ALLOWED`): só o botão "Atualizar" da
  Carteira ou a rodada diária. O segredo vence em 180 dias
  (`PLUGGY_SEGREDO_VENCE_EM`); "Gerar novo secret" mata o anterior na hora.
- Ele cria as contas (`ContaBanco` liga à `Conta`) e enche a caixa de entrada
  (`LancamentoBanco`). **Nunca cria `Movimentacao`**: isso é só pela revisão em
  `/caixa-de-entrada`. Roda às 09:00 de Brasília (o Meu Pluggy atualiza 24 h depois
  da última vez; o dono aperta "Atualizar" na Carteira por volta das 5h para
  manter o horário de manhã, e a Sol consulta as pendências logo depois);
  "Atualizar agora" apenas grava um pedido em `Sincronizacao`.
- OFX e caixa de entrada gravam pelo mesmo `services/importacao/nucleo.ts` e
  casam por `casamento.ts` — regra nova de gravação entra ali.
- `origemFitId` de lançamento do banco é o id da Pluggy. Excluir ou desfazer
  conciliação devolve o item à caixa (`devolverParaCaixa`).
- Cartão: o vencimento vem da fatura da Pluggy; o corte inicial é por fatura
  (`faturaConsolidada`), não por data — compra antiga pode cair na fatura
  aberta. As faturas de dezembro/2026 entram como uma linha só cada.
- Situação da fatura (`banco/faturas.ts`) é calculada, nunca gravada: totais e
  pagamentos vêm do banco, e o pagamento quita a fatura mais antiga aberta.
  Saída da conta que paga cartão é sugerida como transferência, nunca gasto.
- Fatura fechada e não paga é conta a pagar (`faturasAPagar`), também calculada:
  entra no "A pagar" do Início e no topo de `/movimentacoes?status=PENDENTE`,
  nunca vira lançamento (a compra já é a despesa). Some quando o pagamento
  aparece; transferência a pagar para o cartão perto do vencimento desconta.
  Cartão sem banco usa os lançamentos (compra na data do vencimento).
- Melhor data de compra = próximo dia de fechamento (no Inter, a compra desse
  dia já cai na fatura seguinte; no Santander não foi comprovado).
- Regras em `sincronizador/regras.ts` (puras). Não há como testar sem dados:
  rode o `sincronizar` contra um banco descartável.
- Confirmar ou desfazer refaz as sugestões da fila pelo histórico, sem IA
  (`reaprenderNaCaixa`). A comparação de descrições (`importacao/descricao.ts`)
  tira o começo padrão do banco e a cidade do cartão: sem isso, nomes
  diferentes parecem iguais.

## API da Sol (`/api/sol`)

- Consultas `saldos`, `faturas` e `gastos` (`services/sol/consultas.ts`) só
  leem. Gasto "por compra": à vista no dia da compra; parcela e fatura
  consolidada no mês anterior ao vencimento (a data que o banco dá à parcela
  muda quando ela é faturada). A tela continua agrupando pelo vencimento.
- `GET /dre` (`services/sol/dre.ts`): a DRE da tela (`montarDre`, por caixa)
  num recorte de datas, com o período anterior. Não recalcular linha nenhuma
  ali — mudança de regra entra em `services/dre`.

- `/compromissos` (`services/sol/compromissos.ts`): a Sol lança contas a pagar
  e a receber (pendências comuns, série por `grupoParcelamento`, semanal,
  quinzenal ou mensal, `criadoPor: "SOL"`), e pode alterar e cancelar qualquer
  pendência em aberto, inclusive da tela (decisão do Felipe, 16/12/2026).
  `GET /pendencias` traz `candidatos` (±25% ou R$ 50; de 10 dias antes a 45
  depois do vencimento) e `confirmar` aceita `baixar_compromisso_id`: a baixa
  vale o valor e a conta do banco, na mesma categoria, e o previsto fica em
  `Movimentacao.valorPrevistoCentavos` (`baixaPeloValorDoBanco` no núcleo).
  A tela ainda não sugere candidatos.
- Agente externo que concilia a caixa de entrada. Contrato em
  `Sol-Agent/docs/API-SOL.md` — mudança de formato se combina antes com a
  sessão da Sol.
- Sem sessão: o middleware libera o prefixo e **toda rota passa por
  `responder`** (`services/sol/http.ts`), que confere o token (só o hash fica
  no `.env`) e fixa o espaço. Sem `SOL_TOKEN_HASH` a API está desligada.
- Só confirma e desfaz o que ela mesma confirmou (`AcaoSol`), cria categoria
  (10 por dia, sem repetir nome) e lança/altera/cancela compromissos (100
  lançamentos por dia). Não criar rota que edite, apague ou ignore sem pedido
  do usuário.
- Token: `deploy/gerar-token-sol.sh` na VPS; nunca imprimir o valor.
- **Um token por espaço** (`Sol-Agent/docs/API-SOL-PUSH.md`): pares do `.env`
  com o mesmo sufixo — `SOL_TOKEN_HASH`/`SOL_ESPACO_ID` (pessoal, só aceita
  `PESSOA_FISICA`) e `SOL_TOKEN_HASH_PUSH`/`SOL_ESPACO_ID_PUSH` (gerado por
  `deploy/gerar-token-sol-espaco.sh PUSH <id>`). Cada token só vê o seu espaço.
- `POST /importar-ofx` (`services/sol/importar-ofx.ts`): o extrato vira itens
  da caixa de entrada, nunca lançamento. A conta fica ligada por um
  `ContaBanco` com `pluggyContaId = "ofx:<BANKID>:<ACCTID>"` e
  `pluggyItemId = "ofx"` (o sincronizador não lê; sem Pluggy a tela esconde
  "Atualizar agora"). O item guarda o FITID cru, igual ao `origemFitId` da tela
  — dedup cruza as duas origens. FITID do Inter é data + sequência do dia:
  repete entre contas (ganha prefixo `ofx:<contaId>:`) e pode renumerar dia
  aberto (dedup tolera mesmo dia/valor/tipo/texto). `Importacao.origem`
  ("tela"/"sol") + conta/período/novas/repetidas; `LancamentoBanco.importacaoId`
  marca o que veio de cada extrato.

## Espaço: empresarial vs. pessoal

`Empresa.tipo: TipoEmpresa` (`EMPRESA`/`PESSOA_FISICA`, rótulos
"Empresarial"/"Pessoal") — só editável no Console (`formulario-empresa.tsx`,
admin-only). `empresaAtiva.tipo` chega em toda página via `requireSessao()`.

**Regra fixa: nunca componente/tela separada para o caso pessoal.** Um único
componente recebe `tipoEspaco: TipoEmpresa` e esconde/troca só os campos que
não fazem sentido pro tipo pessoal (`{tipoEspaco !== "PESSOA_FISICA" && ...}`)
— nunca `FormularioXPessoal` ao lado de `FormularioX`, nunca rota irmã tipo
`/dre` vs `/resumo`. Exemplos: `FormularioCategoria` esconde "Linha da DRE";
`/dre/page.tsx` é rota única que decide `montarDre` vs
`montarResumoDespesasPorCategoria`; `BottomNav`/`DesktopRail` só trocam o
`rotulo` do destino. Ao adicionar tela nova com comportamento pessoa-física
diferente: assuma mesmo componente + prop nova, não componente irmão.

Formulário que cria categoria "no meio do caminho" (o "+ Nova categoria" no
seletor, usado em vários fluxos) precisa herdar o tipo Receita/Despesa do
lançamento que abriu o seletor via prop `tipoPadrao` — sem isso a categoria
nasce sempre Despesa mesmo dentro de um fluxo de Receita.

## Sistema de design

Tokens semânticos em `globals.css`, nunca cor solta: `bg-canvas`/`bg-surface`/
`text-ink`/`text-ink-muted`/`border-line`; `positive`/`negative`/`attention`
com par `-text` (tipografia, WCAG AA) e `-wash` (fundo de chip/ícone). Zona
`night`/`night-raised` só numa área-herói por tela (topo do Início).

Escala tipográfica própria — **nunca `text-sm`/`text-lg` do Tailwind puro**:
`text-nano` (11px) → `text-micro` (13px) → `text-corpo` (15px, padrão) →
`text-titulo` (22px) → `text-figure` (30px) → `text-hero` (44px). Registrada
em `lib/utils.ts` (`extendTailwindMerge`) — tamanho novo precisa registrar lá
também, senão `twMerge` trata como cor de texto e descarta.

Toque mobile: `Button` `default`/`sm` = `h-10`/`h-9`, `lg` = `h-11` (usar
`lg` em botão de confirmação de modal/form). `Input`/`SelectTrigger` = `h-11`.
Exclusão final = `bg-negative text-white` sólido, não a variante `destructive`
(só wash claro, reservada a estado secundário/hover).

`ResponsiveModal` é o único jeito de abrir modal/drawer — nunca
`Dialog`/`Drawer` do shadcn direto. Três blocos: header `shrink-0`, meio
`min-h-0 flex-1 overflow-y-auto`, rodapé `shrink-0` **em linha** (botões
`flex-1` lado a lado). Releia o comentário do arquivo antes de mexer — raiz
de uma família de bugs já resolvida (rolagem infinita, botão sumindo, modal
maior que a tela).

## PWA no iOS

Só instalável via Safari (restrição Apple). **Usuário testa app instalado
(standalone), não aba do Safari** — várias APIs se comportam diferente.

- Layout raiz usa `min-h-app-safe`, nunca `min-h-dvh` puro — `100dvh` é
  pouco confiável no standalone sem scroll próprio (causava a barra
  inferior `fixed` descolar após abrir/fechar modal).
- `Drawer` sempre com `repositionInputs={false}` — ligado, o `vaul` encolhe
  a gaveta ao abrir teclado em formulário curto.
- `noBodyStyles` do `Drawer` fica no padrão (não desligar) — trava scroll
  do fundo no Mobile Safari; já tentamos desligar e piorou. Só roda fora do
  standalone (`!isStandalone`) — checar esse detalhe ao investigar bug de
  teclado/scroll do iOS.
- `body[data-scroll-locked]` (react-remove-scroll) já neutralizado em
  `globals.css`.

## Padrões de UI

- Card de lista (`TransactionRow`): ícone à esquerda, texto truncado em
  `min-w-0 flex-1`, valor `shrink-0` à direita.
- Categoria = pílula: `rounded-full px-2 py-0.5 text-nano`, fundo = cor a
  10% (`{cor}1a`), texto = cor cheia.
- Form de modal: `space-y-1.5` por grupo, `space-y-4` entre grupos, botões
  finais `flex gap-2 pt-2` com `flex-1`. Ref: `nova-movimentacao.tsx`.
- **Nenhum campo de lista usa `Select`/popover ancorado** (lê como menu de
  contexto). Todo campo de lista é `GatilhoSelecao` (botão) +
  `SeletorListaModal` — folha cheia com busca (`buscavel={false}` desliga
  em listas curtas). `SeletorCategoriaContatoModal` é a variante que também
  cadastra item novo na hora. Única exceção: campo fora de modal (ex.:
  `PassoUpload` do wizard de importação).

## Verificação

Sem unit test — mudanças de UI verificadas ao vivo contra produção
(`https://flow.soduscore.com`) via Browser tool; limpar dado de teste (via
`psql` na VPS) depois. `npm run typecheck` obrigatório antes de deploy;
`npm run build` completo sempre que mexer em arquivo `"use server"`
(typecheck sozinho não pega toda quebra). `npm run lint` pode acusar erros
pré-existentes — não são regressão sua a menos que a linha seja código seu.

Bug de layout iOS não reproduz igual em toda parte (standalone vs. aba).
Sem iPhone real: rota de teste temporária fora de `(app)` + cookie
`better-auth.session_token` fake no navegador local (nunca produção) passa
pelo `middleware.ts`, já que a validação real é em `requireSessao()`.
Apagar a rota depois.

## Deploy

VPS OVH — `51.81.86.18`, app em `/opt/flow`, containers `flow-app-1`/
`flow-db-1`. SSH:
```bash
ssh -i "C:\Users\felip\Documents\ovh_cloud\id_ed25519" -o IdentitiesOnly=yes ubuntu@51.81.86.18
```

Deploy é via git (não rsync — README na raiz está desatualizado):
```bash
cd /opt/flow
git fetch origin && git merge --ff-only origin/main   # fetch obrigatório
bash deploy/deploy.sh                                  # build + up -d + migrations
```
`deploy.sh` aplica `prisma/migrations/*/migration.sql` via `psql` direto
(não `prisma migrate deploy`), checando `_prisma_migrations` antes — seguro
rodar de novo.

Fluxo padrão, automático após qualquer mudança sem esperar pedido: commit →
push → SSH → fetch + merge --ff-only → `deploy.sh` → verificar ao vivo →
limpar dado de teste.

## Idioma

Tudo em português (identificador, comentário, UI, commit) — não traduza pra
"seguir convenção", a convenção daqui é português.

**"Empresa" (código) vs. "espaço" (UI)**: model Prisma continua `Empresa`/
`empresaId` (não renomear, usado em centenas de arquivos). Todo texto
visível ao usuário diz "espaço", nunca "empresa".
