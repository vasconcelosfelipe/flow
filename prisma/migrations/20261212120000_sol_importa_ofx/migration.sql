-- AlterTable
ALTER TABLE "importacoes" ADD COLUMN     "origem" TEXT,
ADD COLUMN     "contaId" TEXT,
ADD COLUMN     "periodoDe" DATE,
ADD COLUMN     "periodoAte" DATE,
ADD COLUMN     "novas" INTEGER,
ADD COLUMN     "repetidas" INTEGER,
ADD COLUMN     "saldoFinalCentavos" INTEGER,
ADD COLUMN     "saldoEm" DATE;

-- AlterTable
ALTER TABLE "lancamentos_banco" ADD COLUMN     "importacaoId" TEXT;

-- DropIndex
DROP INDEX "importacoes_empresaId_idx";

-- CreateIndex
CREATE INDEX "importacoes_empresaId_criadoEm_idx" ON "importacoes"("empresaId", "criadoEm");

-- AddForeignKey
ALTER TABLE "lancamentos_banco" ADD CONSTRAINT "lancamentos_banco_importacaoId_fkey" FOREIGN KEY ("importacaoId") REFERENCES "importacoes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
