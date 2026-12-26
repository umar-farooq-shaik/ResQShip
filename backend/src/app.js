import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env } from './config/env.js';
import { createWebhookRouter } from './routes/webhooks.js';
import { createSimulatorRouter } from './routes/simulator.js';
import { createOpsRouter } from './routes/ops.js';
import { createAuthMiddleware, requireRole } from './middleware/auth.js';

export function createApp({
  syncService = null,
  conversationService = null,
  writeBackService = null,
  pincodeService = null,
  messagingProvider = null,
  voiceProvider = null,
  rateLimiter = null,
  db = null,
  authClient = null,
  authMiddleware = null,
  webhookSecret = env.TMS_WEBHOOK_SECRET,
} = {}) {
  const app = express();

  app.use(helmet());
  app.use(cors({ origin: env.FRONTEND_ORIGIN, credentials: true }));
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'resqship-backend' });
  });

  // Webhook uses shared-secret verification (no user JWT)
  app.use('/api/v1/webhooks', createWebhookRouter({ syncService, webhookSecret }));

  // Mandatory JWT verification + RBAC gate for all business API routes
  const requireAuth = authMiddleware || createAuthMiddleware({ authClient, db });

  app.use(
    '/api/v1/simulator',
    requireAuth,
    (req, res, next) =>
      req.method === 'POST'
        ? requireRole('ops_agent', 'admin')(req, res, next)
        : requireRole('viewer', 'ops_agent', 'admin')(req, res, next),
    createSimulatorRouter({ conversationService, db })
  );

  app.use(
    '/api/v1',
    requireAuth,
    createOpsRouter({
      db,
      writeBackService,
      pincodeService,
      messagingProvider,
      voiceProvider,
      syncService,
      rateLimiter,
    })
  );

  app.use((err, _req, res, _next) => {
    const status = err.statusCode || 500;
    res.status(status).json({
      error: {
        code: err.code || 'INTERNAL_ERROR',
        message: err.message || 'Internal server error',
      },
    });
  });

  return app;
}
