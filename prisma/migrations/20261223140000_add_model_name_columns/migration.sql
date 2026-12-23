-- Repairs migration drift.
--
-- VoucherLine.modelName and StockItem.modelName are declared in schema.prisma but were never
-- added by any migration, so a database created from migrations alone lacked both columns and
-- the first voucher save failed with P2022 (column does not exist). That made a fresh deploy
-- -- the Render blueprint, or any rebuild from migrations -- produce a broken database.
--
-- IF NOT EXISTS keeps this a no-op on environments where the columns were already added out
-- of band, which is the case on the existing production database.
ALTER TABLE "VoucherLine" ADD COLUMN IF NOT EXISTS "modelName" TEXT NOT NULL DEFAULT '';
ALTER TABLE "StockItem" ADD COLUMN IF NOT EXISTS "modelName" TEXT NOT NULL DEFAULT '';
