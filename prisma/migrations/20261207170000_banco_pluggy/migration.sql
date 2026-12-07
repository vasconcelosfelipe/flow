-- CreateEnum
CREATE TYPE "SituacaoLancamentoBanco" AS ENUM ('AGUARDANDO', 'CONFIRMADO', 'IGNORADO');

-- CreateEnum
CREATE TYPE "SituacaoSincronizacao" AS ENUM ('PEDIDA', 'RODANDO', 'OK', 'ERRO');

-- CreateTable
CREATE TABLE "contas_banco" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "contaId" TEXT NOT NULL,
    "pluggyContaId" TEXT NOT NULL,
    "pluggyItemId" TEXT NOT NULL,
    "inicio" DATE NOT NULL,
    "faturaConsolidada" DATE,
    "saldoBancoCentavos" INTEGER,
    "bancoAtualizadoEm" TIMESTAMP(3),
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "contas_banco_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lancamentos_banco" (
    "id" TEXT NOT NULL,
    "contaBancoId" TEXT NOT NULL,
    "pluggyId" TEXT NOT NULL,
    "data" DATE NOT NULL,
    "vencimentoFatura" DATE,
    "tipo" "TipoMovimentacao" NOT NULL,
    "valorCentavos" INTEGER NOT NULL,
    "descricao" TEXT NOT NULL,
    "categoriaBanco" TEXT,
    "parcela" INTEGER,
    "totalParcelas" INTEGER,
    "provisorio" BOOLEAN NOT NULL DEFAULT false,
    "removidoEm" TIMESTAMP(3),
    "situacao" "SituacaoLancamentoBanco" NOT NULL DEFAULT 'AGUARDANDO',
    "movimentacaoId" TEXT,
    "aviso" TEXT,
    "categoriaSugeridaId" TEXT,
    "contatoSugeridoId" TEXT,
    "origemSugestao" TEXT,
    "sugeridoEm" TIMESTAMP(3),
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lancamentos_banco_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sincronizacoes" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "manual" BOOLEAN NOT NULL DEFAULT false,
    "situacao" "SituacaoSincronizacao" NOT NULL DEFAULT 'PEDIDA',
    "criadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "iniciadaEm" TIMESTAMP(3),
    "terminadaEm" TIMESTAMP(3),
    "novas" INTEGER NOT NULL DEFAULT 0,
    "atualizadas" INTEGER NOT NULL DEFAULT 0,
    "removidas" INTEGER NOT NULL DEFAULT 0,
    "mensagem" TEXT,

    CONSTRAINT "sincronizacoes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "contas_banco_contaId_key" ON "contas_banco"("contaId");

-- CreateIndex
CREATE UNIQUE INDEX "contas_banco_pluggyContaId_key" ON "contas_banco"("pluggyContaId");

-- CreateIndex
CREATE INDEX "contas_banco_empresaId_idx" ON "contas_banco"("empresaId");

-- CreateIndex
CREATE UNIQUE INDEX "lancamentos_banco_pluggyId_key" ON "lancamentos_banco"("pluggyId");

-- CreateIndex
CREATE INDEX "lancamentos_banco_contaBancoId_situacao_idx" ON "lancamentos_banco"("contaBancoId", "situacao");

-- CreateIndex
CREATE INDEX "lancamentos_banco_movimentacaoId_idx" ON "lancamentos_banco"("movimentacaoId");

-- CreateIndex
CREATE INDEX "sincronizacoes_empresaId_criadaEm_idx" ON "sincronizacoes"("empresaId", "criadaEm");

-- AddForeignKey
ALTER TABLE "contas_banco" ADD CONSTRAINT "contas_banco_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "empresas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contas_banco" ADD CONSTRAINT "contas_banco_contaId_fkey" FOREIGN KEY ("contaId") REFERENCES "contas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lancamentos_banco" ADD CONSTRAINT "lancamentos_banco_contaBancoId_fkey" FOREIGN KEY ("contaBancoId") REFERENCES "contas_banco"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lancamentos_banco" ADD CONSTRAINT "lancamentos_banco_movimentacaoId_fkey" FOREIGN KEY ("movimentacaoId") REFERENCES "movimentacoes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sincronizacoes" ADD CONSTRAINT "sincronizacoes_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "empresas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

