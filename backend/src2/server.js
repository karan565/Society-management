import { app, registerOptionalPublicRoute } from './app.js';
import { config } from './config.js';
import { prisma } from './db.js';
import { configureReceiptLinks, initializeUpiModule, startUpiWorkers } from './modules/upi-payments/index.js';

let server;
let stopUpiWorker;
let emailWorker;

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received; closing the API.`);
  stopUpiWorker?.();
  emailWorker?.stop();
  if (!server) {
    await prisma.$disconnect();
    return;
  }
  server.close(async (error) => {
    if (error) {
      console.error('HTTP server shutdown failed.', error);
      process.exitCode = 1;
    }
    await prisma.$disconnect();
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

async function start() {
  await prisma.$connect();
  await initializeUpiModule();
  stopUpiWorker = startUpiWorkers();
  if (process.env.EMAIL_FROM) {
    try {
      const emailModule = await import('./modules/email-notifications/index.js');
      const receiptModule = await import('./modules/email-notifications/receipts.js');
      const { resolveEmailConfig } = emailModule;
      const emailConfig = resolveEmailConfig();
      configureReceiptLinks((details) =>
        receiptModule.createReceiptLink(emailConfig, details.receiptNo, details.userId)
      );
      registerOptionalPublicRoute(emailModule.createReceiptPdfRouter({ prisma, config: emailConfig }));
      emailWorker = await emailModule.startEmailWorker({ prisma, config: emailConfig });
    } catch (error) {
      if (error?.code === 'ERR_MODULE_NOT_FOUND') {
        console.warn('Email notifications are not installed; UPI verification will continue without email delivery.');
      } else {
        throw error;
      }
    }
  }
  server = app.listen(config.port, () => {
    console.log(`Society Management API listening on port ${config.port}`);
  });
}

start().catch(async (error) => {
  console.error('Unable to start the Society Management API.', error);
  process.exitCode = 1;
  await prisma.$disconnect();
});
