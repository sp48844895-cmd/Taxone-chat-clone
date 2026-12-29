-- A statement line that pairs with an entry already in the books. Additive only.
ALTER TYPE "StatementTxnStatus" ADD VALUE IF NOT EXISTS 'MATCHED';
