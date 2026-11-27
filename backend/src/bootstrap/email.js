import { prisma } from '../db.js';
import { configureReceiptLinks } from '../modules/upi-payments/index.js';

/**
 * Starts the optional email-notification worker and the public receipt-PDF route.
 * Returns the worker handle (with `.stop()`), or undefined when email is not configured/installed.
 */
export async function startOptionalEmail(registerPublicRoute) {
  if (!process.env.EMAIL_FROM) return undefined;
  try {
    const [emailModule, receiptModule] = await Promise.all([
      import('../modules/email-notifications/index.js'),
      import('../modules/email-notifications/receipts.js')
    ]);
    const emailConfig = emailModule.resolveEmailConfig();
    configureReceiptLinks((details) => receiptModule.createReceiptLink(emailConfig, details.receiptNo, details.userId));
    registerPublicRoute(emailModule.createReceiptPdfRouter({ prisma, config: emailConfig }));
    return await emailModule.startEmailWorker({ prisma, config: emailConfig });
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') {
      console.warn('Email notifications are not installed; UPI verification will continue without email delivery.');
      return undefined;
    }
    throw error;
  }
}
