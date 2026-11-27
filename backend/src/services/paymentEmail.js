import { prisma } from '../db.js';
import { PAYMENT_METHOD_TO_UI } from '../lib/mappings.js';

/**
 * Queues the "payment received" email (with signed PDF receipt link) for a paid bill, whatever the
 * method or who accepted it. Never throws and never blocks the payment: failures are only logged.
 * Skipped when email is not configured (EMAIL_FROM unset), matching when the email worker starts.
 * Deduplicated per receipt number by the outbox, so the UPI auto-verify path cannot double-send.
 */
export async function queueAcceptedPaymentEmail(bill) {
    if (!process.env.EMAIL_FROM || !bill?.receiptNo || !bill.resident?.email) return;
    try {
        const [society, { queuePaymentEvent }] = await Promise.all([
            prisma.society.findUnique({ where: { id: bill.societyId }, select: { name: true } }),
            import('../modules/email-notifications/index.js')
        ]);
        await queuePaymentEvent(prisma, 'payment_verified', {
            to: bill.resident.email,
            residentName: bill.resident.name,
            societyName: society?.name ?? '',
            month: bill.month,
            amount: Number(bill.amount),
            method: PAYMENT_METHOD_TO_UI[bill.paymentMethod] ?? '',
            utr: bill.paymentReference || '—',
            receiptNo: bill.receiptNo,
            paidAt: (bill.paidAt ?? new Date()).toISOString(),
            userId: bill.userId
        });
    } catch (error) {
        if (error?.code === 'ERR_MODULE_NOT_FOUND') return;
        console.error('Payment email could not be queued:', error?.message || error);
    }
}
