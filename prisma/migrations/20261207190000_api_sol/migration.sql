-- AlterTable
ALTER TABLE "lancamentos_banco" ADD COLUMN     "confirmadoPor" TEXT;

-- CreateTable
CREATE TABLE "acoes_sol" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "lancamentoBancoId" TEXT NOT NULL,
    "parLancamentoId" TEXT,
    "escolha" JSONB NOT NULL,
    "desfazer" JSONB NOT NULL,
    "criadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "desfeitaEm" TIMESTAMP(3),

    CONSTRAINT "acoes_sol_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "acoes_sol_empresaId_criadaEm_idx" ON "acoes_sol"("empresaId", "criadaEm");

-- CreateIndex
CREATE INDEX "acoes_sol_lancamentoBancoId_idx" ON "acoes_sol"("lancamentoBancoId");

-- AddForeignKey
ALTER TABLE "acoes_sol" ADD CONSTRAINT "acoes_sol_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "empresas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "acoes_sol" ADD CONSTRAINT "acoes_sol_lancamentoBancoId_fkey" FOREIGN KEY ("lancamentoBancoId") REFERENCES "lancamentos_banco"("id") ON DELETE CASCADE ON UPDATE CASCADE;
