/**
 * Processo do serviço `sincronizador`: sem porta, só conversa com o banco de
 * dados e com a Pluggy. Roda uma vez por dia e quando alguém toca em
 * "Atualizar agora" (que apenas grava um pedido em `sincronizacoes`).
 */
import { db } from "@/lib/db";
import { criarClientePluggy } from "@/sincronizador/pluggy";
import { sincronizar } from "@/sincronizador/sincronizar";

const INTERVALO_MS = 30_000;
const HORA_MS = 3_600_000;
/**
 * 09:00 em Brasília. A atualização diária do Meu Pluggy acontece 24 h depois
 * da anterior e vai atrasando uns minutos por dia; o dono aperta "Atualizar"
 * na Carteira de madrugada (por volta das 5h) para que ela fique pela manhã.
 * A Sol confere as pendências logo depois das 9h.
 */
const HORARIO_UTC_DIARIO = { hora: 12, minuto: 0 };

const config = {
  clientId: process.env.PLUGGY_CLIENT_ID?.trim(),
  clientSecret: process.env.PLUGGY_CLIENT_SECRET?.trim(),
  itemIds: (process.env.PLUGGY_ITEM_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean),
  espacoId: process.env.PLUGGY_ESPACO_ID?.trim(),
  /** Opcional (AAAA-MM-DD): o segredo da Pluggy vence e a API não avisa. */
  segredoVenceEm: process.env.PLUGGY_SEGREDO_VENCE_EM?.trim(),
};

const faltando = [
  !config.clientId && "PLUGGY_CLIENT_ID",
  !config.clientSecret && "PLUGGY_CLIENT_SECRET",
  config.itemIds.length === 0 && "PLUGGY_ITEM_IDS",
  !config.espacoId && "PLUGGY_ESPACO_ID",
].filter(Boolean);

/** Último horário diário que já passou. */
function inicioDoCiclo(agora: Date): Date {
  const hoje = new Date(agora);
  hoje.setUTCHours(HORARIO_UTC_DIARIO.hora, HORARIO_UTC_DIARIO.minuto, 0, 0);
  return hoje <= agora ? hoje : new Date(hoje.getTime() - 24 * HORA_MS);
}

/** Pedido manual pendente ou a passada diária que ainda não deu certo. */
async function proximaExecucao(espacoId: string) {
  const pedida = await db.sincronizacao.findFirst({
    where: { empresaId: espacoId, situacao: "PEDIDA" },
    orderBy: { criadaEm: "asc" },
  });
  if (pedida) return pedida;

  const agora = new Date();
  const ciclo = inicioDoCiclo(agora);
  const feita = await db.sincronizacao.findFirst({
    where: { empresaId: espacoId, situacao: "OK", criadaEm: { gte: ciclo } },
  });
  if (feita) return null;
  // Falhou há pouco: espera uma hora antes de insistir. Só conta o que é deste
  // ciclo — um "Atualizar agora" de antes do horário não adia a passada diária.
  const recente = await db.sincronizacao.findFirst({
    where: {
      empresaId: espacoId,
      criadaEm: { gte: new Date(Math.max(ciclo.getTime(), agora.getTime() - HORA_MS)) },
    },
  });
  if (recente) return null;
  return db.sincronizacao.create({ data: { empresaId: espacoId } });
}

async function executar(id: string) {
  await db.sincronizacao.update({ where: { id }, data: { situacao: "RODANDO", iniciadaEm: new Date() } });
  try {
    const cliente = await criarClientePluggy(config.clientId!, config.clientSecret!);
    const r = await sincronizar({ cliente, espacoId: config.espacoId!, itemIds: config.itemIds });

    const vence = config.segredoVenceEm ? Date.parse(config.segredoVenceEm) : NaN;
    if (vence - Date.now() < 30 * 24 * HORA_MS) {
      r.avisos.push("O segredo de acesso à Pluggy está para vencer.");
    }

    await db.sincronizacao.update({
      where: { id },
      data: {
        situacao: r.erros.length > 0 ? "ERRO" : "OK",
        terminadaEm: new Date(),
        novas: r.novas,
        atualizadas: r.atualizadas,
        removidas: r.removidas,
        mensagem: [...r.erros, ...r.avisos].join("\n") || null,
      },
    });
    console.log(
      `[sincronizador] ${r.erros.length > 0 ? "com falhas" : "ok"}: ` +
        `${r.novas} nova(s), ${r.atualizadas} atualizada(s), ${r.removidas} removida(s)` +
        (r.erros.length + r.avisos.length > 0 ? ` — ${[...r.erros, ...r.avisos].join(" | ")}` : ""),
    );
  } catch (erro) {
    console.error("[sincronizador] a sincronização falhou:", erro);
    const texto = erro instanceof Error && /^(Pluggy|O espaço)/.test(erro.message) ? erro.message : "Não foi possível sincronizar.";
    await db.sincronizacao.update({
      where: { id },
      data: { situacao: "ERRO", terminadaEm: new Date(), mensagem: texto },
    });
  }
}

async function volta() {
  if (faltando.length > 0) {
    // Sem chaves não há o que ler, mas um pedido na tela não pode ficar mudo.
    await db.sincronizacao.updateMany({
      where: { situacao: "PEDIDA" },
      data: { situacao: "ERRO", terminadaEm: new Date(), mensagem: "O acesso ao banco ainda não foi configurado no servidor." },
    });
    return;
  }
  const proxima = await proximaExecucao(config.espacoId!);
  if (proxima) await executar(proxima.id);
}

async function principal() {
  console.log(
    faltando.length > 0
      ? `[sincronizador] parado: falta configurar ${faltando.join(", ")}`
      : `[sincronizador] ligado, ${config.itemIds.length} conexão(ões)`,
  );

  let limpou = false;
  for (;;) {
    try {
      if (!limpou) {
        // Sobrou "rodando" de um processo que caiu no meio.
        await db.sincronizacao.updateMany({
          where: { situacao: "RODANDO" },
          data: { situacao: "ERRO", terminadaEm: new Date(), mensagem: "A sincronização foi interrompida." },
        });
        limpou = true;
      }
      await volta();
    } catch (erro) {
      // Banco de dados fora do ar ou migração ainda não aplicada: tenta de novo.
      console.error("[sincronizador] erro:", erro instanceof Error ? erro.message : erro);
    }
    await new Promise((resolver) => setTimeout(resolver, INTERVALO_MS));
  }
}

for (const sinal of ["SIGTERM", "SIGINT"] as const) process.on(sinal, () => process.exit(0));

void principal();
