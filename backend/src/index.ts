import path from 'path';
import crypto from 'crypto';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { loadConfig } from './config';
import { Logger } from './observability/logger';
import { AppStore } from './db/store';
import { UsageTracker } from './observability/usageTracker';
import { GoogleOAuthManager } from './auth/googleOAuth';
import { AudioPipeline } from './audio/audioPipeline';
import { SttService } from './audio/sttProvider';
import { GoogleWorkspaceExecutor } from './tools/googleWorkspace';
import { SmartTranslateService } from './tools/smartTranslate';
import { WebSearchService } from './tools/webSearch';
import { McpToolManager } from './tools/mcpManager';
import { UnifiedToolRouter } from './tools/toolRouter';
import { HitlEngine } from './agent/hitlEngine';
import { GeminiAgentHarness } from './agent/geminiAgent';
import { createAuthRoutes } from './routes/authRoutes';
import { createVoiceRoutes } from './routes/voiceRoutes';
import { createHitlRoutes } from './routes/hitlRoutes';
import { createDashboardRoute, createUsageRoutes } from './routes/usageRoutes';

export function createServer() {
  const config = loadConfig();
  const logger = new Logger(config.logDir, config.logLevel);
  const store = new AppStore(path.join(config.dataDir, 'assistant.db'));
  const usageTracker = new UsageTracker(store, config, logger);
  const oauth = new GoogleOAuthManager(config, store, logger);
  const audioPipeline = new AudioPipeline(config, logger, usageTracker);
  const sttService = new SttService(config, usageTracker, logger);
  const workspaceExecutor = new GoogleWorkspaceExecutor(oauth, usageTracker, logger, config, store);
  const smartTranslate = new SmartTranslateService(config, store, usageTracker, logger);
  const webSearch = new WebSearchService(config, usageTracker, logger);
  const mcpManager = new McpToolManager(config, usageTracker, logger);
  const toolRouter = new UnifiedToolRouter(
    config,
    store,
    usageTracker,
    logger,
    workspaceExecutor,
    webSearch,
    mcpManager,
    smartTranslate
  );
  const hitl = new HitlEngine(store, logger, toolRouter);
  const agent = new GeminiAgentHarness(
    config,
    store,
    hitl,
    toolRouter,
    usageTracker,
    logger,
    toolRouter,
    undefined,
    smartTranslate
  );

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '15mb' }));

  // Trace ID & structured request logging middleware
  app.use((req: Request, res: Response, next: NextFunction) => {
    const incoming = req.header('x-trace-id');
    const traceId = incoming && incoming.trim() ? incoming.trim() : crypto.randomUUID();
    res.locals.traceId = traceId;
    res.setHeader('X-Trace-Id', traceId);

    const start = Date.now();
    res.on('finish', () => {
      logger.info('HTTP request completed', {
        trace_id: traceId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        latency_ms: Date.now() - start,
      });
    });
    next();
  });

  // Bearer token auth middleware for /api/* (and optional query token for /dashboard & /api/audio)
  const requireAuth = (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.header('authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const queryToken = typeof req.query.token === 'string' ? req.query.token : '';

    if (bearer === config.appAuthToken || queryToken === config.appAuthToken) {
      next();
      return;
    }
    res.status(401).json({ error: 'Unauthorized. Provide Authorization: Bearer <APP_AUTH_TOKEN>.' });
  };

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      platform: process.platform,
      model: config.geminiModel,
      ttsProvider: config.ttsProvider,
      ttsModel: config.geminiTtsModel,
      sttProvider: sttService.getActiveMode(),
      googleAuthorized: oauth.isAuthorized(),
      toolCount: toolRouter.getAllDeclarations().length,
      mcpServers: mcpManager.getStatus(),
      cache: store.getCacheStats(),
    });
  });

  app.use('/auth', createAuthRoutes(oauth, logger));
  app.use('/api', requireAuth, createVoiceRoutes(config, audioPipeline, agent, logger, sttService));
  app.use('/api/hitl', requireAuth, createHitlRoutes(config, store, audioPipeline, agent, logger));
  app.use('/api/usage', requireAuth, createUsageRoutes(usageTracker, store));
  app.use('/dashboard', requireAuth, createDashboardRoute(usageTracker, store));

  return { app, config, logger, store, mcpManager, toolRouter };
}

if (require.main === module) {
  const { app, config, logger, store, mcpManager } = createServer();

  // Connect configured MCP servers asynchronously (non-fatal on Termux if offline)
  mcpManager.initializeFromConfig().catch((err) => {
    logger.warn('MCP startup initialization encountered an error', {
      error: err instanceof Error ? err.message : String(err),
    });
  });

  const server = app.listen(config.port, config.host, () => {
    logger.info('Amazfit AI Assistant backend started', {
      host: config.host,
      port: config.port,
      platform: process.platform,
      model: config.geminiModel,
      tts_model: config.geminiTtsModel,
      daily_budget_usd: config.dailyBudgetUsd,
      monthly_budget_usd: config.monthlyBudgetUsd,
      cache_enabled: config.cacheEnabled,
      mcp_config: config.mcpConfigPath || 'none',
    });
  });

  const shutdown = () => {
    logger.info('Shutting down backend...');
    const forceExit = setTimeout(() => {
      logger.warn('Forced shutdown after timeout');
      process.exit(0);
    }, 5000);
    forceExit.unref();

    void mcpManager.closeAll().finally(() => {
      server.close(() => {
        store.close();
        process.exit(0);
      });
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
