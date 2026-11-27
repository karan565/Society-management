BEGIN;

CREATE TYPE "UpiSessionStatus" AS ENUM ('ACTIVE', 'SUBMITTED', 'VERIFIED', 'UNVERIFIED', 'EXPIRED');

CREATE TABLE "UpiSlot" (
  "id" UUID NOT NULL,
  "payeeUpiId" VARCHAR(320) NOT NULL,
  "slot" INTEGER NOT NULL,
  "sessionId" UUID,
  "reservedUntil" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UpiSlot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UpiSlot_slot_range_check" CHECK ("slot" BETWEEN 0 AND 99)
);

CREATE TABLE "UpiPaymentSession" (
  "id" UUID NOT NULL,
  "societyId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "billId" UUID NOT NULL,
  "paymentRequestId" UUID,
  "paymentId" UUID,
  "payeeUpiId" VARCHAR(320) NOT NULL,
  "month" VARCHAR(7) NOT NULL,
  "basePaise" INTEGER NOT NULL,
  "totalPaise" INTEGER NOT NULL,
  "slot" INTEGER NOT NULL,
  "flow" VARCHAR(20) NOT NULL,
  "upiLink" TEXT NOT NULL,
  "upiLinkNoTr" TEXT NOT NULL,
  "qrDataUrl" TEXT NOT NULL,
  "status" "UpiSessionStatus" NOT NULL DEFAULT 'ACTIVE',
  "transactionId" VARCHAR(60),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "releaseAt" TIMESTAMP(3) NOT NULL,
  "submittedAt" TIMESTAMP(3),
  "verifyAt" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastCheckedAt" TIMESTAMP(3),
  "workerLeaseToken" UUID,
  "workerLeaseUntil" TIMESTAMP(3),
  "needsManualReview" BOOLEAN NOT NULL DEFAULT FALSE,
  "reviewReason" VARCHAR(80),
  CONSTRAINT "UpiPaymentSession_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UpiPaymentSession_societyId_fkey" FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "UpiPaymentSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "UpiPaymentSession_billId_fkey" FOREIGN KEY ("billId") REFERENCES "MaintenanceBill"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "UpiPaymentSession_paymentRequestId_fkey" FOREIGN KEY ("paymentRequestId") REFERENCES "PaymentRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "UpiPaymentSession_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "MaintenancePayment"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "UpiPaymentSession_slot_range_check" CHECK ("slot" BETWEEN 0 AND 99),
  CONSTRAINT "UpiPaymentSession_amounts_check" CHECK ("basePaise" > 0 AND "totalPaise" >= "basePaise" AND "totalPaise" < "basePaise" + 100)
);

CREATE TABLE "BankCredit" (
  "id" UUID NOT NULL,
  "gmailMessageId" VARCHAR(255) NOT NULL,
  "utr" VARCHAR(80) NOT NULL,
  "amountPaise" INTEGER NOT NULL,
  "senderVpa" VARCHAR(320) NOT NULL DEFAULT 'Unknown',
  "receivedAt" TIMESTAMP(3) NOT NULL,
  "consumedByPaymentId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BankCredit_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BankCredit_consumedByPaymentId_fkey" FOREIGN KEY ("consumedByPaymentId") REFERENCES "MaintenancePayment"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "UpiReview" (
  "id" UUID NOT NULL,
  "billId" UUID NOT NULL,
  "reason" VARCHAR(80) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3),
  CONSTRAINT "UpiReview_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UpiReview_billId_fkey" FOREIGN KEY ("billId") REFERENCES "MaintenanceBill"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "EmailOutbox" (
  "id" UUID NOT NULL,
  "to" VARCHAR(320) NOT NULL,
  "template" VARCHAR(80) NOT NULL,
  "payload" JSONB NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dedupeKey" VARCHAR(255) NOT NULL,
  "lastError" VARCHAR(1000),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EmailOutbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UpiSlot_payeeUpiId_slot_key" ON "UpiSlot"("payeeUpiId", "slot");
CREATE UNIQUE INDEX "UpiSlot_sessionId_key" ON "UpiSlot"("sessionId");
CREATE INDEX "UpiSlot_payeeUpiId_reservedUntil_idx" ON "UpiSlot"("payeeUpiId", "reservedUntil");
CREATE UNIQUE INDEX "UpiPaymentSession_paymentRequestId_key" ON "UpiPaymentSession"("paymentRequestId");
CREATE UNIQUE INDEX "UpiPaymentSession_paymentId_key" ON "UpiPaymentSession"("paymentId");
CREATE INDEX "UpiPaymentSession_status_verifyAt_idx" ON "UpiPaymentSession"("status", "verifyAt");
CREATE INDEX "UpiPaymentSession_status_releaseAt_idx" ON "UpiPaymentSession"("status", "releaseAt");
CREATE INDEX "UpiPaymentSession_societyId_userId_billId_status_idx" ON "UpiPaymentSession"("societyId", "userId", "billId", "status");
CREATE INDEX "UpiPaymentSession_needsManualReview_createdAt_idx" ON "UpiPaymentSession"("needsManualReview", "createdAt");
CREATE UNIQUE INDEX "UpiPaymentSession_one_live_per_bill_key"
  ON "UpiPaymentSession"("userId", "billId")
  WHERE "status" IN ('ACTIVE', 'SUBMITTED');
CREATE UNIQUE INDEX "UpiPaymentSession_transactionId_key"
  ON "UpiPaymentSession"(LOWER("transactionId"))
  WHERE "transactionId" IS NOT NULL;
CREATE UNIQUE INDEX "BankCredit_gmailMessageId_key" ON "BankCredit"("gmailMessageId");
CREATE UNIQUE INDEX "BankCredit_consumedByPaymentId_key" ON "BankCredit"("consumedByPaymentId");
CREATE UNIQUE INDEX "BankCredit_consumed_utr_key"
  ON "BankCredit"(LOWER("utr"))
  WHERE "consumedByPaymentId" IS NOT NULL;
CREATE INDEX "BankCredit_amountPaise_receivedAt_idx" ON "BankCredit"("amountPaise", "receivedAt");
CREATE INDEX "BankCredit_utr_receivedAt_idx" ON "BankCredit"("utr", "receivedAt");
CREATE UNIQUE INDEX "UpiReview_billId_key" ON "UpiReview"("billId");
CREATE INDEX "UpiReview_resolvedAt_createdAt_idx" ON "UpiReview"("resolvedAt", "createdAt");
CREATE UNIQUE INDEX "EmailOutbox_dedupeKey_key" ON "EmailOutbox"("dedupeKey");
CREATE INDEX "EmailOutbox_status_nextAttemptAt_idx" ON "EmailOutbox"("status", "nextAttemptAt");

COMMIT;
