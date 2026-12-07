-- AlterTable
ALTER TABLE "acoes_sol" ADD COLUMN     "categoriaCriadaId" TEXT,
ALTER COLUMN "lancamentoBancoId" DROP NOT NULL;
