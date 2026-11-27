import cors from 'cors';

import { config } from '../config.js';
import { AppError } from '../lib/http.js';

export const corsMiddleware = cors({
  credentials: true,
  origin(origin, callback) {
    if (!origin || config.frontendOrigins.includes(origin)) {
      callback(null, true);
      return;
    }
    callback(new AppError(403, 'This origin is not allowed to use the API.', 'ORIGIN_NOT_ALLOWED'));
  }
});
