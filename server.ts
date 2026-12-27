import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HealthResponse } from './src/types.ts';
import {
  createAuthRouter,
  createEvalUserAndToken,
  evalTokenRequestSchema,
  requireAuth,
} from './server/auth.ts';
import type { AuthenticatedRequest } from './server/auth.ts';
import { createAgentRouter } from './server/agent.ts';
import { createCommerceRouter } from './server/commerceRoutes.ts';
import { createEvalRunsRouter } from './server/evalRoutes.ts';
import {
  connectMongo,
  getCollectionCounts,
  getDb,
  getDbName,
  getLastMongoError,
  isMongoConfigured,
  isMongoConnected,
} from './server/db.ts';
import { handleMcpRequest } from './server/mcp.ts';
import { seedDatabase } from './server/seed.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const HOST = '0.0.0.0';

const app = express();
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', async (_req, res) => {
  if (isMongoConfigured() && !isMongoConnected()) {
    try {
      await connectMongo();
    } catch {
      // Surface connection state cleanly via health payload
    }
  }
  const counts = await getCollectionCounts().catch(() => null);
  const payload: HealthResponse = {
    status: 'ok',
    step: '4/6 Genie chat agent',
    mongodb_configured: isMongoConfigured(),
    mongodb_connected: isMongoConnected(),
    mongodb_error: getLastMongoError(),
    db_name: getDbName(),
    counts,
  };
  res.json(payload);
});

app.post('/api/eval/token', async (req, res) => {
  const parsed = evalTokenRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message ?? 'Invalid eval token request.',
    });
    return;
  }
  try {
    const { token } = await createEvalUserAndToken(parsed.data);
    res.status(201).json({ token });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to create eval token.';
    const status = message.includes('MONGODB_URI') ? 503 : 500;
    res.status(status).json({ error: message });
  }
});

app.use('/api/auth', createAuthRouter());
app.use('/api/commerce', createCommerceRouter());
app.use('/api/agent', createAgentRouter());
app.use('/api/eval-runs', createEvalRunsRouter());

app.all('/mcp', (req, res) => {
  void handleMcpRequest(req, res);
});

app.post('/api/seed', requireAuth, async (_req: AuthenticatedRequest, res) => {
  try {
    const db = await getDb();
    const result = await seedDatabase(db, __dirname);
    res.json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Seed failed.';
    const status = message.includes('MONGODB_URI') ? 503 : 500;
    res.status(status).json({ error: message });
  }
});

async function bootstrapDatabase(): Promise<void> {
  if (!isMongoConfigured()) {
    console.warn('[Twiggy Genie] MONGODB_URI not set. Add it in Settings > Secrets to enable Atlas auth and seeding.');
    return;
  }
  try {
    const db = await connectMongo();
    const counts = await getCollectionCounts();
    if (!counts || counts.restaurants === 0 || counts.dishes === 0 || counts.intents === 0) {
      const seeded = await seedDatabase(db, __dirname);
      console.log('[Twiggy Genie] Seeded MongoDB Atlas:', seeded.counts);
    } else {
      console.log('[Twiggy Genie] Connected to MongoDB Atlas:', counts);
    }
  } catch (err) {
    console.error('[Twiggy Genie] MongoDB connection error:', err instanceof Error ? err.message : err);
  }
}

async function start(): Promise<void> {
  await bootstrapDatabase();

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: {
        middlewareMode: true,
        host: HOST,
        port: PORT,
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`Twiggy Genie server listening on http://${HOST}:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
