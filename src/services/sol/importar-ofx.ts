/**
 * Extrato OFX enviado pela Sol (`POST /api/sol/importar-ofx`). Não lança nada:
 * as transações novas viram itens da caixa de entrada, como os da Pluggy, e a
 * conciliação segue por `/pendencias` e `/confirmar` (ou pela tela).
 *
 * A conta sai do próprio arquivo (`BANKID`/`ACCTID`) e fica ligada por um
 * `ContaBanco` com `pluggyContaId = "ofx:<BANKID>:<ACCTID>"`, que o
 * sincronizador nunca lê. O item guarda o FITID do banco como chave — a mesma
 * que a importação pela tela grava em `origemFitId` —, então mandar o mesmo
 * período de novo, pela Sol ou pela tela, não duplica.
 *
 * Contrato: `Sol-Agent/docs/API-SOL-PUSH.md`.
 */
import { db } from "@/lib/db";
import { decodificarOfx, lerCabecalhoOfx, parseOfx, type TransacaoOfx } from "@/lib/ofx";
import { contarAguardando } from "@/services/banco/index";
import { comparavel } from "@/services/sol/categorias";
import { ErroDaApi } from "@/services/sol/http";

const LIMITE_BYTES = 2 * 1024 * 1024;
const ITEM_OFX = "ofx";

const dia = (data: Date | null | undefined) => (data ? data.toISOString().slice(0, 10) : null);

/** Nome com que o banco costuma aparecer no nome da conta, pelo código. */
const BANCOS: Record<string, string> = {
  "001": "brasil",
  "033": "santander",
  "077": "inter",
  "104": "caixa",
  "208": "btg",
  "237": "bradesco",
  "260": "nubank",
  "290": "pagbank",
  "323": "mercado pago",
  "336": "c6",
  "341": "itau",
  "748": "sicredi",
  "756": "sicoob",
};

const soDigitos = (texto: string) => texto.replace(/\D/g, "");

function lerPedido(corpo: unknown) {
  const invalido = new ErroDaApi(400, "Envie nome_arquivo e conteudo_base64 (e, se quiser, conta_id).");
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) throw invalido;
  const { nome_arquivo: nome, conteudo_base64: base64, conta_id: contaId } = corpo as Record<string, unknown>;
  if (typeof base64 !== "string" || !base64.trim()) throw invalido;
  if (nome !== undefined && nome !== null && typeof nome !== "string") throw invalido;
  if (contaId !== undefined && contaId !== null && typeof contaId !== "string") throw invalido;

  const limpo = base64.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(limpo)) {
    throw new ErroDaApi(400, "O conteúdo não está em base64.");
  }
  if (limpo.length > Math.ceil(LIMITE_BYTES / 3) * 4 + 4) {
    throw new ErroDaApi(413, "O arquivo passa de 2 MB.");
  }
  const bytes = Buffer.from(limpo, "base64");
  if (bytes.length === 0) throw new ErroDaApi(400, "O arquivo está vazio.");
  if (bytes.length > LIMITE_BYTES) throw new ErroDaApi(413, "O arquivo passa de 2 MB.");

  const nomeArquivo = (nome ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 200) || "extrato.ofx";
  return { nomeArquivo, bytes, contaId: contaId || null };
}

function lerArquivo(bytes: Uint8Array) {
  const texto = decodificarOfx(bytes);
  if (!/<OFX>/i.test(texto)) {
    throw new ErroDaApi(400, "Não parece um arquivo OFX: falta a marcação <OFX>.");
  }
  if (!/<BANKACCTFROM>/i.test(texto)) {
    throw new ErroDaApi(
      400,
      /<CCACCTFROM>/i.test(texto)
        ? "Este é um extrato de cartão; por aqui só entra extrato de conta bancária."
        : "Não encontrei os dados da conta (BANKACCTFROM) no arquivo.",
    );
  }
  const cabecalho = lerCabecalhoOfx(texto);
  const blocos = texto.match(/<STMTTRN>/gi)?.length ?? 0;
  const { transacoes } = parseOfx(texto);
  if (blocos > 0 && transacoes.length === 0) {
    throw new ErroDaApi(400, "Não consegui ler nenhum lançamento do arquivo (faltam data, valor ou FITID).");
  }
  if (!/<BANKTRANLIST>/i.test(texto)) {
    throw new ErroDaApi(400, "O arquivo não tem a lista de lançamentos (BANKTRANLIST).");
  }
  // `parseOfx` devolve a data no fuso do servidor; o banco grava dia puro.
  const comoDia = (t: TransacaoOfx): TransacaoOfx => ({
    ...t,
    data: new Date(Date.UTC(t.data.getFullYear(), t.data.getMonth(), t.data.getDate())),
  });
  return { cabecalho, transacoes: transacoes.map(comoDia) };
}

type ContaDoEspaco = { id: string; nome: string; tipo: string; ultimos_digitos: string | null };

async function contasParaEscolher(empresaId: string): Promise<ContaDoEspaco[]> {
  const contas = await db.conta.findMany({
    where: { empresaId, ativa: true, tipo: { not: "CARTAO" } },
    include: { vinculoBanco: { select: { pluggyContaId: true } } },
    orderBy: { criadoEm: "asc" },
  });
  return contas.map((c) => {
    const numero = c.vinculoBanco?.pluggyContaId.startsWith("ofx:")
      ? c.vinculoBanco.pluggyContaId.split(":")[2]
      : soDigitos(c.nome).length >= 4
        ? soDigitos(c.nome)
        : null;
    return { id: c.id, nome: c.nome, tipo: c.tipo, ultimos_digitos: numero ? numero.slice(-4) : null };
  });
}

/**
 * A conta do espaço a que o extrato pertence. Já ligada: a mesma de sempre.
 * Primeira vez: `conta_id`, ou a única conta corrente/poupança cujo nome cita o
 * banco ou os últimos dígitos do número.
 */
async function acharConta(
  empresaId: string,
  chave: string | null,
  cabecalho: ReturnType<typeof lerCabecalhoOfx>,
  contaIdPedida: string | null,
) {
  const ligada = chave
    ? await db.contaBanco.findUnique({ where: { pluggyContaId: chave }, include: { conta: true } })
    : null;
  if (ligada && ligada.empresaId !== empresaId) {
    throw new ErroDaApi(422, "Este extrato é de uma conta que não está neste espaço.", {
      contas: await contasParaEscolher(empresaId),
    });
  }

  if (contaIdPedida) {
    const conta = await db.conta.findFirst({
      where: { id: contaIdPedida, empresaId, ativa: true },
      include: { vinculoBanco: true },
    });
    if (!conta || conta.tipo === "CARTAO") {
      throw new ErroDaApi(422, "Conta não encontrada neste espaço (ou é cartão).", {
        contas: await contasParaEscolher(empresaId),
      });
    }
    if (ligada && ligada.contaId !== conta.id) {
      throw new ErroDaApi(422, `Este extrato já está ligado à conta “${ligada.conta.nome}”.`, {
        contas: await contasParaEscolher(empresaId),
      });
    }
    if (conta.vinculoBanco && conta.vinculoBanco.pluggyContaId !== chave) {
      throw new ErroDaApi(422, `A conta “${conta.nome}” já recebe lançamentos de outra origem.`, {
        contas: await contasParaEscolher(empresaId),
      });
    }
    return { conta, vinculo: conta.vinculoBanco };
  }

  if (ligada) {
    if (!ligada.conta.ativa) {
      throw new ErroDaApi(422, `A conta “${ligada.conta.nome}” deste extrato está desativada.`, {
        contas: await contasParaEscolher(empresaId),
      });
    }
    const { conta, ...vinculo } = ligada;
    return { conta, vinculo };
  }

  const banco = BANCOS[cabecalho.bancoId ?? ""];
  const finais = soDigitos(cabecalho.contaNumero ?? "").slice(-4);
  const tipos = cabecalho.contaTipo?.toUpperCase() === "SAVINGS" ? ["POUPANCA"] : ["CORRENTE"];
  const livres = await db.conta.findMany({
    where: { empresaId, ativa: true, tipo: { in: tipos as ("CORRENTE" | "POUPANCA")[] }, vinculoBanco: null },
  });
  const candidatas = livres.filter((c) => {
    const nome = comparavel(c.nome);
    const citaBanco = !!banco && new RegExp(`(^|[^a-z])${banco}([^a-z]|$)`).test(nome);
    const citaNumero = finais.length === 4 && soDigitos(c.nome).endsWith(finais);
    return citaBanco || citaNumero;
  });
  if (candidatas.length !== 1) {
    throw new ErroDaApi(
      422,
      candidatas.length === 0
        ? "Não sei a que conta este extrato pertence. Envie conta_id com uma destas."
        : "Mais de uma conta pode ser deste extrato. Envie conta_id com uma destas.",
      { contas: await contasParaEscolher(empresaId) },
    );
  }
  return { conta: candidatas[0], vinculo: null };
}

export async function importarOfxSol(empresaId: string, corpo: unknown) {
  const pedido = lerPedido(corpo);
  const { cabecalho, transacoes } = lerArquivo(pedido.bytes);
  const numero = cabecalho.contaNumero?.replace(/\s+/g, "") || null;
  const chave = cabecalho.bancoId && numero ? `ofx:${cabecalho.bancoId}:${numero}` : null;
  if (!chave && !pedido.contaId) {
    throw new ErroDaApi(400, "O arquivo não diz de que conta é (faltam BANKID e ACCTID). Envie conta_id.");
  }
  const { conta } = await acharConta(empresaId, chave, cabecalho, pedido.contaId);

  const datas = transacoes.map((t) => t.data.getTime());
  const periodoDe = cabecalho.inicio ?? (datas.length ? new Date(Math.min(...datas)) : null);
  const periodoAte = cabecalho.fim ?? (datas.length ? new Date(Math.max(...datas)) : null);

  const resultado = await db.$transaction(
    async (tx) => {
      // Um extrato de cada vez por espaço: dois envios juntos não duplicam.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ofx:${empresaId}`}))`;

      const vinculo =
        (await tx.contaBanco.findUnique({ where: { contaId: conta.id } })) ??
        (await tx.contaBanco.create({
          data: {
            empresaId,
            contaId: conta.id,
            pluggyContaId: chave ?? `ofx:conta:${conta.id}`,
            pluggyItemId: ITEM_OFX,
            inicio: periodoDe ?? new Date(new Date().toISOString().slice(0, 10)),
          },
        }));
      if (!vinculo.pluggyContaId.startsWith("ofx:")) {
        throw new ErroDaApi(422, `A conta “${conta.nome}” já recebe lançamentos do banco pela Pluggy.`);
      }

      // O FITID é a chave; se outra conta já usa o mesmo (o do Inter é data +
      // sequência), este ganha o prefixo da conta.
      const fitIds = [...new Set(transacoes.map((t) => t.fitId))];
      const prefixada = (fitId: string) => `ofx:${conta.id}:${fitId}`;
      const emUso = await tx.lancamentoBanco.findMany({
        where: { pluggyId: { in: [...fitIds, ...fitIds.map(prefixada)] } },
        select: { pluggyId: true, contaBancoId: true },
      });
      const deOutraConta = new Set(
        emUso.filter((i) => i.contaBancoId !== vinculo.id).map((i) => i.pluggyId),
      );
      const chaveDe = (fitId: string) => (deOutraConta.has(fitId) ? prefixada(fitId) : fitId);
      const chaves = new Set(fitIds.map(chaveDe));

      const [itens, lancados, ignorados] = await Promise.all([
        tx.lancamentoBanco.findMany({
          where: { contaBancoId: vinculo.id },
          select: { pluggyId: true, data: true, tipo: true, valorCentavos: true, descricao: true },
        }),
        tx.movimentacao.findMany({
          where: { contaId: conta.id, origemFitId: { not: null } },
          select: { origemFitId: true, dataCompetencia: true, tipo: true, valorCentavos: true, descricaoOriginal: true },
        }),
        tx.importacaoLinha.findMany({
          where: { contaId: conta.id, fitId: { in: [...chaves] } },
          select: { fitId: true },
        }),
      ]);
      const conhecidas = new Set<string>([
        ...itens.map((i) => i.pluggyId),
        ...lancados.map((m) => m.origemFitId!),
        ...ignorados.map((i) => i.fitId!),
      ]);

      // O banco pode renumerar o dia (extrato tirado com o dia ainda aberto):
      // mesmo dia, valor, tipo e texto, com uma chave que não está mais no
      // arquivo, é a mesma transação.
      const sobras = [
        ...itens.map((i) => ({ chave: i.pluggyId, data: i.data, tipo: i.tipo, valor: i.valorCentavos, texto: i.descricao })),
        ...lancados.map((m) => ({
          chave: m.origemFitId!,
          data: m.dataCompetencia,
          tipo: m.tipo,
          valor: m.valorCentavos,
          texto: m.descricaoOriginal,
        })),
      ].filter((s) => !chaves.has(s.chave));
      const usadas = new Set<string>();
      const renumerada = (t: TransacaoOfx) => {
        const sobra = sobras.find(
          (s) =>
            !usadas.has(s.chave) &&
            s.data.getTime() === t.data.getTime() &&
            s.tipo === t.tipo &&
            s.valor === t.valorCentavos &&
            s.texto === t.descricao,
        );
        if (sobra) usadas.add(sobra.chave);
        return !!sobra;
      };

      const vistas = new Set<string>();
      const novas: TransacaoOfx[] = [];
      let repetidas = 0;
      for (const t of transacoes) {
        const chaveDoItem = chaveDe(t.fitId);
        if (vistas.has(chaveDoItem) || conhecidas.has(chaveDoItem) || renumerada(t)) {
          repetidas++;
        } else {
          novas.push({ ...t, fitId: chaveDoItem });
        }
        vistas.add(chaveDoItem);
      }

      const importacao = await tx.importacao.create({
        data: {
          empresaId,
          nomeArquivo: pedido.nomeArquivo,
          formato: "OFX",
          totalLinhas: transacoes.length,
          origem: "sol",
          contaId: conta.id,
          periodoDe,
          periodoAte,
          novas: novas.length,
          repetidas,
          saldoFinalCentavos: cabecalho.saldo?.centavos ?? null,
          saldoEm: cabecalho.saldo?.em ?? null,
        },
      });
      if (novas.length > 0) {
        await tx.lancamentoBanco.createMany({
          data: novas.map((t) => ({
            contaBancoId: vinculo.id,
            pluggyId: t.fitId,
            importacaoId: importacao.id,
            data: t.data,
            tipo: t.tipo,
            valorCentavos: t.valorCentavos,
            descricao: t.descricao,
          })),
        });
      }

      // Saldo do banco para a conferência da caixa — nunca volta a um mais velho.
      const saldo = cabecalho.saldo;
      const saldoEm = saldo ? (saldo.em ?? periodoAte ?? new Date()) : null;
      if (saldo && saldoEm && (!vinculo.bancoAtualizadoEm || saldoEm >= vinculo.bancoAtualizadoEm)) {
        await tx.contaBanco.update({
          where: { id: vinculo.id },
          data: { saldoBancoCentavos: saldo.centavos, bancoAtualizadoEm: saldoEm },
        });
      }
      return { importacao, novas: novas.length, repetidas };
    },
    { timeout: 30_000 },
  );

  console.info(
    `[api-sol] OFX importado: espaço ${empresaId}, conta ${conta.id}, importação ${resultado.importacao.id}, ` +
      `${resultado.novas} novas, ${resultado.repetidas} repetidas.`,
  );

  return {
    ok: true,
    importacao_id: resultado.importacao.id,
    conta: conta.nome,
    periodo: { de: dia(periodoDe), ate: dia(periodoAte) },
    novas: resultado.novas,
    repetidas: resultado.repetidas,
    pendentes: await contarAguardando(empresaId),
    saldo_final_centavos: cabecalho.saldo?.centavos ?? null,
    saldo_em: dia(cabecalho.saldo?.em),
  };
}

/**
 * Últimos extratos do espaço, pela Sol ou pela tela. Os da tela anteriores a
 * este registro não guardavam conta nem período: saem dos lançamentos gravados.
 */
export async function listarImportacoes(empresaId: string, limite: number) {
  const importacoes = await db.importacao.findMany({
    where: { empresaId, formato: "OFX" },
    orderBy: { criadoEm: "desc" },
    take: limite,
  });

  const antigas = importacoes.filter((i) => !i.contaId || !i.periodoDe).map((i) => i.id);
  const linhas = antigas.length
    ? await db.importacaoLinha.findMany({
        where: { importacaoId: { in: antigas }, movimentacaoId: { not: null } },
        select: { importacaoId: true, movimentacao: { select: { contaId: true, dataCompetencia: true } } },
      })
    : [];
  const doArquivo = new Map<string, { contaId: string; de: Date; ate: Date; gravadas: number }>();
  for (const { importacaoId, movimentacao: m } of linhas) {
    if (!m) continue;
    const atual = doArquivo.get(importacaoId);
    doArquivo.set(importacaoId, {
      contaId: atual?.contaId ?? m.contaId,
      de: atual && atual.de < m.dataCompetencia ? atual.de : m.dataCompetencia,
      ate: atual && atual.ate > m.dataCompetencia ? atual.ate : m.dataCompetencia,
      gravadas: (atual?.gravadas ?? 0) + 1,
    });
  }

  const contaIds = importacoes.map((i) => i.contaId ?? doArquivo.get(i.id)?.contaId).filter((v): v is string => !!v);
  const contas = await db.conta.findMany({
    where: { empresaId, id: { in: contaIds } },
    select: { id: true, nome: true },
  });
  const nome = new Map(contas.map((c) => [c.id, c.nome]));

  return {
    importacoes: importacoes.map((i) => {
      const derivada = doArquivo.get(i.id);
      return {
        id: i.id,
        em: i.criadoEm.toISOString(),
        origem: i.origem ?? "tela",
        arquivo: i.nomeArquivo,
        conta: nome.get(i.contaId ?? derivada?.contaId ?? "") ?? null,
        periodo: { de: dia(i.periodoDe ?? derivada?.de), ate: dia(i.periodoAte ?? derivada?.ate) },
        novas: i.novas ?? derivada?.gravadas ?? 0,
        repetidas: i.repetidas,
      };
    }),
  };
}
