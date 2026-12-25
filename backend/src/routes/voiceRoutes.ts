import { Router } from 'express';
import multer from 'multer';
import { AppConfig } from '../config';
import { AudioPipeline } from '../audio/audioPipeline';
import { isPronunciationQuery, SttService } from '../audio/sttProvider';
import { GeminiAgentHarness } from '../agent/geminiAgent';
import { Logger } from '../observability/logger';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max
});

export function createVoiceRoutes(
  config: AppConfig,
  audioPipeline: AudioPipeline,
  agent: GeminiAgentHarness,
  logger: Logger,
  sttService?: SttService
): Router {
  const router = Router();

  /**
   * POST /api/voice-turn
   * Accepts either:
   *  - multipart/form-data with field "audio" + optional "sessionId", "ttsEnabled"
   *  - application/json with { audioBase64, fileName, sessionId, ttsEnabled }
   */
  router.post('/voice-turn', upload.single('audio'), async (req, res) => {
    const traceId = (res.locals.traceId as string) || 'unknown';
    try {
      let rawBuffer: Buffer | null = null;
      let originalName = 'recording.opus';

      if (req.file?.buffer) {
        rawBuffer = req.file.buffer;
        originalName = req.file.originalname || originalName;
      } else if (typeof req.body?.audioBase64 === 'string' && req.body.audioBase64.length > 0) {
        rawBuffer = Buffer.from(req.body.audioBase64, 'base64');
        originalName = typeof req.body.fileName === 'string' ? req.body.fileName : originalName;
      }

      if (!rawBuffer || rawBuffer.length === 0) {
        res.status(400).json({ error: 'Missing audio payload (multipart file "audio" or JSON "audioBase64").', traceId });
        return;
      }

      const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined;
      const pendingActionId =
        typeof req.body?.pendingActionId === 'string' && req.body.pendingActionId.trim()
          ? req.body.pendingActionId.trim()
          : undefined;
      const ttsEnabled = req.body?.ttsEnabled !== false && req.body?.ttsEnabled !== 'false';

      logger.info('Processing voice turn', {
        trace_id: traceId,
        session_id: sessionId || 'new',
        pending_action_id: pendingActionId || null,
        audio_bytes: rawBuffer.length,
        tts_enabled: ttsEnabled,
      });

      const converted = await audioPipeline.convertToWavForGemini(rawBuffer, originalName, traceId);

      let result;
      if (pendingActionId) {
        result = await agent.handleVoiceHitlResponse({
          traceId,
          sessionId,
          actionId: pendingActionId,
          audioBuffer: converted.buffer,
          audioMimeType: converted.mimeType,
        });
      } else {
        // Optional cost-first STT step (local whisper-cli $0 -> schema-free lean Gemini STT ~150 tokens)
        // so watch voice turns hit $0.00 fast-paths (convert_units, smart_translate, query_cache).
        // Pronunciation coaching queries bypass text-only mode and send raw WAV audio to Gemini.
        const stt = sttService
          ? await sttService.transcribe(converted.buffer, converted.mimeType, {
              traceId,
              sessionId: sessionId || 'pending',
            })
          : null;

        if (stt?.text && !isPronunciationQuery(stt.text)) {
          logger.info('Voice turn transcribed via STT fast-path', {
            trace_id: traceId,
            provider: stt.provider,
            transcript_len: stt.text.length,
          });
          result = await agent.runTurn({
            traceId,
            sessionId,
            userText: stt.text,
          });
        } else {
          result = await agent.runTurn({
            traceId,
            sessionId,
            userText: stt?.text,
            audioBuffer: converted.buffer,
            audioMimeType: converted.mimeType,
          });
        }
      }

      let audioUrl: string | null = null;
      let audioId: string | null = null;
      let audioBase64: string | null = null;
      if (ttsEnabled && result.replyText && result.status !== 'error' && result.status !== 'budget_blocked') {
        const tts = await audioPipeline.synthesizeSpeechMp3(
          result.replyText,
          traceId,
          result.sessionId,
          result.speechSegments
        );
        if (tts) {
          audioId = tts.audioId;
          audioUrl = `${config.publicBaseUrl}/api/audio/${tts.audioId}`;
          audioBase64 = tts.audioBase64 || null;
        }
      }

      res.json({
        ...result,
        audioId,
        audioUrl,
        audioBase64,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('Voice turn failed', { trace_id: traceId, error: msg });
      res.status(500).json({ error: msg, traceId });
    }
  });

  /**
   * POST /api/text-turn
   * Useful for quick testing without microphone hardware (e.g., simulator or curl).
   */
  router.post('/text-turn', async (req, res) => {
    const traceId = (res.locals.traceId as string) || 'unknown';
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined;
    const ttsEnabled = req.body?.ttsEnabled !== false;

    if (!text) {
      res.status(400).json({ error: 'Missing "text" field.', traceId });
      return;
    }

    try {
      const result = await agent.runTurn({ traceId, sessionId, userText: text });
      let audioUrl: string | null = null;
      let audioId: string | null = null;
      let audioBase64: string | null = null;
      if (ttsEnabled && result.replyText && result.status !== 'error' && result.status !== 'budget_blocked') {
        const tts = await audioPipeline.synthesizeSpeechMp3(
          result.replyText,
          traceId,
          result.sessionId,
          result.speechSegments
        );
        if (tts) {
          audioId = tts.audioId;
          audioUrl = `${config.publicBaseUrl}/api/audio/${tts.audioId}`;
          audioBase64 = tts.audioBase64 || null;
        }
      }
      res.json({ ...result, audioId, audioUrl, audioBase64 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('Text turn failed', { trace_id: traceId, error: msg });
      res.status(500).json({ error: msg, traceId });
    }
  });

  /**
   * GET /api/audio/:id
   * Serves cached compact MP3 files to the Zepp Side Service downloader.
   */
  router.get('/audio/:id', (req, res) => {
    const filePath = audioPipeline.getCachedAudioPath(req.params.id);
    if (!filePath) {
      res.status(404).json({ error: 'Audio clip not found or expired.' });
      return;
    }
    res.setHeader('Content-Type', 'audio/mpeg');
    res.sendFile(filePath);
  });

  return router;
}
