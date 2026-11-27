import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';

import { config } from './config.js';
import { prisma } from './db.js';
import { asyncHandler } from './lib/http.js';
import { corsMiddleware } from './middleware/cors.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { noStore } from './middleware/noStore.js';
import { internalUpiRoutes } from './modules/upi-payments/index.js';
import apiRoutes from './routes/index.js';

export const app = express();

/** Routers registered at startup by optional modules (e.g. email receipt PDFs) under /api/public. */
const optionalPublicRoutes = [];
export function registerOptionalPublicRoute(router) {
  optionalPublicRoutes.push(router);
}

app.set('trust proxy', config.trustProxy);
app.disable('x-powered-by');
app.use(helmet());
// Internal cron endpoints are mounted before CORS on purpose (server-to-server calls).
app.use('/api/internal/upi', internalUpiRoutes);
app.use(corsMiddleware);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(noStore);

app.get(
  '/api/health',
  asyncHandler(async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', database: 'connected' });
  })
);

app.use('/api', apiRoutes);
app.use('/api/public', (req, res, next) => {
  let routeIndex = 0;
  const dispatch = (error) => {
    if (error) return next(error);
    const route = optionalPublicRoutes[routeIndex++];
    if (!route) return next();
    return route(req, res, dispatch);
  };
  dispatch();
});
app.use(notFoundHandler);
app.use(errorHandler);
