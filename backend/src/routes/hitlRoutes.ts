import { Router } from 'express';
import { AppConfig } from '../config';
import { AppStore } from '../db/store';
import { AudioPipeline } from '../audio/audioPipeline';
import { GeminiAgentHarness } from '../agent/geminiAgent';
import { HitlDecision } from '../agent/hitlEngine';
import { Logger } from '../observability/logger';

const VALID_DECISIONS = new Set<HitlDecision>(['confirm', 'always_approve', 'cancel']);

export function createHitlRoutes(
  config: AppConfig,
  store: AppStore,
  audioPipeline: AudioPipeline,
  agent: GeminiAgentHarness,
  logger: Logger
): Router {
  const router = Router();

  router.post('/resolve', async (req, res) => {
    const traceId = (res.locals.traceId as string) || 'unknown';
    const actionId = typeof req.body?.actionId === 'string' ? req.body.actionId : '';
    const decision = req.body?.decision as HitlDecision;
    const ttsEnabled = req.body?.ttsEnabled !== false;

    if (!actionId || !VALID_DECISIONS.has(decision)) {
      res.status(400).json({
        error: 'Required fields: actionId (string) and decision ("confirm" | "always_approve" | "cancel").',
        traceId,
      });
      return;
    }

    try {
      const result = await agent.resolveHitlAndContinue({ traceId, actionId, decision });
      let audioUrl: string | null = null;
      let audioId: string | null = null;
      let audioBase64: string | null = null;
      if (ttsEnabled && result.replyText && result.status !== 'error' && result.status !== 'budget_blocked') {
        const tts = await audioPipeline.synthesizeSpeechMp3(result.replyText, traceId, result.sessionId);
        if (tts) {
          audioId = tts.audioId;
          audioUrl = `${config.publicBaseUrl}/api/audio/${tts.audioId}`;
          audioBase64 = tts.audioBase64 || null;
        }
      }
      res.json({ ...result, audioId, audioUrl, audioBase64 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('HITL resolve failed', { trace_id: traceId, action_id: actionId, error: msg });
      res.status(400).json({ error: msg, traceId });
    }
  });

  router.get('/rules', (_req, res) => {
    res.json({ rules: store.listHitlRules() });
  });

  router.delete('/rules', (_req, res) => {
    const deletedCount = store.clearAllHitlRules();
    res.json({ deletedCount });
  });

  router.delete('/rules/:toolName', (req, res) => {
    const deleted = store.deleteHitlRule(req.params.toolName);
    res.json({ deleted, toolName: req.params.toolName });
  });

  return router;
}
