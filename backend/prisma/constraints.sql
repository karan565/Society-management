-- DB rules Prisma's schema cannot express. Run once after `prisma db push` (safe to re-run).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UpiSlot_slot_range_check') THEN
    ALTER TABLE "UpiSlot" ADD CONSTRAINT "UpiSlot_slot_range_check" CHECK ("slot" BETWEEN 0 AND 99);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UpiPaymentSession_slot_range_check') THEN
    ALTER TABLE "UpiPaymentSession" ADD CONSTRAINT "UpiPaymentSession_slot_range_check" CHECK ("slot" BETWEEN 0 AND 99);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UpiPaymentSession_amounts_check') THEN
    ALTER TABLE "UpiPaymentSession" ADD CONSTRAINT "UpiPaymentSession_amounts_check"
      CHECK ("basePaise" > 0 AND "totalPaise" >= "basePaise" AND "totalPaise" < "basePaise" + 100);
  END IF;
END $$;

-- One live (ACTIVE/SUBMITTED) QR session per resident per bill.
CREATE UNIQUE INDEX IF NOT EXISTS "UpiPaymentSession_one_live_per_bill_key"
  ON "UpiPaymentSession"("userId", "billId") WHERE "status" IN ('ACTIVE', 'SUBMITTED');
-- A transaction id / UTR can be claimed only once (case-insensitive).
CREATE UNIQUE INDEX IF NOT EXISTS "UpiPaymentSession_transactionId_key"
  ON "UpiPaymentSession"(LOWER("transactionId")) WHERE "transactionId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "BankCredit_consumed_utr_key"
  ON "BankCredit"(LOWER("utr")) WHERE "consumedByPaymentId" IS NOT NULL;
