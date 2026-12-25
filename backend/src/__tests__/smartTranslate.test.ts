import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config';
import { AppStore } from '../db/store';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';
import { HitlEngine } from '../agent/hitlEngine';
import { GeminiAgentHarness, LlmClient } from '../agent/geminiAgent';
import { UnifiedToolRouter } from '../tools/toolRouter';
import {
  detectTextLocale,
  EdgeTtsSynthesizer,
  resolveEdgeVoice,
  resolveLocale,
} from '../audio/edgeTts';
import { AudioPipeline } from '../audio/audioPipeline';
import {
  FreeTranslateProvider,
  LeanAiTranslateClient,
  SmartTranslateService,
  tryParseDirectTranslationQuery,
} from '../tools/smartTranslate';

function makeTestDeps(overrides: Partial<ReturnType<typeof loadConfig>> = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'amazfit-translate-test-'));
  const config = {
    ...loadConfig(),
    dataDir: tmpDir,
    logDir: tmpDir,
    geminiApiKey: 'test-key',
    cacheEnabled: true,
    dailyBudgetUsd: 1.0,
    monthlyBudgetUsd: 10.0,
    budgetHardStop: true,
    ttsProvider: 'auto' as const,
    translateDefaultFrench: 'fr-CA',
    translateDefaultSpanish: 'es-MX',
    translateDefaultEnglish: 'en-CA',
    ...overrides,
  };
  const logger = new Logger(tmpDir, 'error');
  const store = new AppStore(':memory:');
  const usageTracker = new UsageTracker(store, config, logger);
  return { tmpDir, config, logger, store, usageTracker };
}

describe('Multilingual Locale & Edge TTS Voice Defaults (fr-CA, es-MX, en-CA)', () => {
  it('resolves French to fr-CA and Spanish to es-MX by default, while honoring explicit regional variants', () => {
    expect(resolveLocale('french')).toBe('fr-CA');
    expect(resolveLocale('francés')).toBe('fr-CA');
    expect(resolveLocale('Quebec French')).toBe('fr-CA');
    expect(resolveLocale('France French')).toBe('fr-FR');
    expect(resolveLocale('fr-FR')).toBe('fr-FR');

    expect(resolveLocale('Spanish')).toBe('es-MX');
    expect(resolveLocale('español')).toBe('es-MX');
    expect(resolveLocale('Spain Spanish')).toBe('es-ES');

    expect(resolveLocale('English')).toBe('en-CA');
    expect(resolveLocale('Chinese')).toBe('zh-CN');
    expect(resolveLocale('Japanese')).toBe('ja-JP');
    expect(resolveLocale('Arabic')).toBe('ar-SA');

    expect(resolveEdgeVoice('fr').voice).toBe('fr-CA-SylvieNeural');
    expect(resolveEdgeVoice('fr-FR').voice).toBe('fr-FR-DeniseNeural');
    expect(resolveEdgeVoice('es').voice).toBe('es-MX-DaliaNeural');
    expect(resolveEdgeVoice('en').voice).toBe('en-CA-ClaraNeural');
    expect(resolveEdgeVoice('zh').voice).toBe('zh-CN-XiaoxiaoNeural');
    expect(resolveEdgeVoice('ja').voice).toBe('ja-JP-NanamiNeural');
    expect(resolveEdgeVoice('ar').voice).toBe('ar-SA-ZariyahNeural');
  });

  it('detects scripts and Spanish/French/English text accurately', () => {
    expect(detectTextLocale('¿Cómo puedo decir hola?')).toBe('es-MX');
    expect(detectTextLocale("C'est correct, merci beaucoup")).toBe('fr-CA');
    expect(detectTextLocale('请问地铁在哪里？')).toBe('zh-CN');
    expect(detectTextLocale('地下鉄はどこですか？')).toBe('ja-JP');
    expect(detectTextLocale('أين أجد المترو؟')).toBe('ar-SA');
    expect(detectTextLocale('How to say hello?')).toBe('en-CA');
  });
});

describe('Direct Translation Fast-Path Parser (All 5 User Examples)', () => {
  it('parses all user translation, slang, and grammar check examples', () => {
    const q1 = tryParseDirectTranslationQuery('how to say "merry Christmas" in Spanish?');
    expect(q1).toMatchObject({ mode: 'translate', text: 'merry Christmas', targetLang: 'es-MX' });

    const q2 = tryParseDirectTranslationQuery('how can I say "where can I find the subway?" In Chinese?');
    expect(q2).toMatchObject({
      mode: 'translate',
      text: 'where can I find the subway?',
      targetLang: 'zh-CN',
    });

    const q3 = tryParseDirectTranslationQuery('what does "a double double" mean in Canadian slang?');
    expect(q3).toMatchObject({
      mode: 'meaning',
      text: 'a double double',
      regionOrContext: 'Canadian slang',
    });

    const q4 = tryParseDirectTranslationQuery(
      'esta bien dicho "what is my length?" En inglés, si quiero decir "qué tan alto soy?"'
    );
    expect(q4).toMatchObject({
      mode: 'grammar_check',
      text: 'what is my length?',
      targetLang: 'en-CA',
      intendedMeaning: 'qué tan alto soy?',
      responseLang: 'es-MX',
    });

    const q5 = tryParseDirectTranslationQuery('cómo puedo decir "no sé hablar francés " en francés?');
    expect(q5).toMatchObject({
      mode: 'translate',
      text: 'no sé hablar francés',
      targetLang: 'fr-CA',
      responseLang: 'es-MX',
    });
  });
});

describe('SmartTranslateService 3-Tier Cost Cascade', () => {
  it('Tier 1: solves phrasebook, Canadian slang, and common grammar checks locally at $0.00 with zero network/AI calls', async () => {
    const { config, store, usageTracker, logger } = makeTestDeps();
    const freeProvider: FreeTranslateProvider = { translate: vi.fn(async () => 'SHOULD_NOT_CALL') };
    const leanAi: LeanAiTranslateClient = {
      generateJson: vi.fn(async () => ({
        text: '{}',
        promptTokens: 100,
        outputTokens: 50,
        thinkingTokens: 0,
      })),
    };

    const service = new SmartTranslateService(config, store, usageTracker, logger, freeProvider, leanAi);
    const ctx = { traceId: 't1', sessionId: 's1' };

    const r1 = await service.handle({ mode: 'translate', text: 'merry Christmas', targetLang: 'es', responseLang: 'en-CA' }, ctx);
    expect(r1.sourceTier).toBe('local_phrasebook');
    expect(r1.replyText).toContain('Feliz Navidad');
    expect(r1.speechSegments).toEqual([
      { lang: 'en-CA', text: 'In Spanish, say:' },
      { lang: 'es-MX', text: 'Feliz Navidad' },
    ]);

    const r2 = await service.handle(
      { mode: 'translate', text: 'where can I find the subway?', targetLang: 'Chinese', responseLang: 'en-CA' },
      ctx
    );
    expect(r2.sourceTier).toBe('local_phrasebook');
    expect(r2.replyText).toContain('请问地铁在哪里？');
    expect(r2.speechSegments[1]).toEqual({ lang: 'zh-CN', text: '请问地铁在哪里？' });

    const r3 = await service.handle({ mode: 'meaning', text: 'a double double', responseLang: 'en-CA' }, ctx);
    expect(r3.sourceTier).toBe('local_phrasebook');
    expect(r3.replyText.toLowerCase()).toContain('two creams');

    const r4 = await service.handle(
      {
        mode: 'grammar_check',
        text: 'what is my length?',
        targetLang: 'en',
        intendedMeaning: 'qué tan alto soy?',
        responseLang: 'es-MX',
      },
      ctx
    );
    expect(r4.sourceTier).toBe('local_phrasebook');
    expect(r4.replyText).toContain('How tall am I?');
    expect(r4.speechSegments[1]).toEqual({ lang: 'en-CA', text: 'How tall am I?' });

    const r5 = await service.handle(
      { mode: 'translate', text: 'no sé hablar francés', targetLang: 'francés', responseLang: 'es-MX' },
      ctx
    );
    expect(r5.sourceTier).toBe('local_phrasebook');
    expect(r5.targetLang).toBe('fr-CA');
    expect(r5.replyText).toContain('Je ne parle pas français.');
    expect(r5.speechSegments).toEqual([
      { lang: 'es-MX', text: 'En francés de Quebec se dice:' },
      { lang: 'fr-CA', text: 'Je ne parle pas français.' },
    ]);

    expect(freeProvider.translate).not.toHaveBeenCalled();
    expect(leanAi.generateJson).not.toHaveBeenCalled();
    expect(usageTracker.getSummary().daily.estimated_cost_usd).toBe(0);
    store.close();
  });

  it('Tier 2: uses free keyless MyMemory provider for unseen literal translations and caches in SQLite ($0.00)', async () => {
    const { config, store, usageTracker, logger } = makeTestDeps();
    const freeProvider: FreeTranslateProvider = {
      translate: vi.fn(async () => 'Le train est en retard.'),
    };
    const leanAi: LeanAiTranslateClient = {
      generateJson: vi.fn(async () => ({
        text: '{}',
        promptTokens: 100,
        outputTokens: 50,
        thinkingTokens: 0,
      })),
    };

    const service = new SmartTranslateService(config, store, usageTracker, logger, freeProvider, leanAi);
    const ctx = { traceId: 't2', sessionId: 's2' };

    const first = await service.handle(
      { mode: 'translate', text: 'the train is late', targetLang: 'fr', responseLang: 'en-CA' },
      ctx
    );
    expect(first.sourceTier).toBe('mymemory_free');
    expect(first.targetLang).toBe('fr-CA');
    expect(first.replyText).toContain('Le train est en retard.');
    expect(freeProvider.translate).toHaveBeenCalledTimes(1);
    expect(leanAi.generateJson).not.toHaveBeenCalled();

    // Repeat call hits SQLite cache with zero network calls
    const second = await service.handle(
      { mode: 'translate', text: 'the train is late', targetLang: 'fr', responseLang: 'en-CA' },
      ctx
    );
    expect(second.sourceTier).toBe('sqlite_cache');
    expect(freeProvider.translate).toHaveBeenCalledTimes(1);
    expect(usageTracker.getSummary().daily.estimated_cost_usd).toBe(0);
    store.close();
  });

  it('Tier 3: falls back to budget-gated lean Gemini for unseen slang/nuance and caches result', async () => {
    const { config, store, usageTracker, logger } = makeTestDeps();
    const freeProvider: FreeTranslateProvider = { translate: vi.fn(async () => null) };
    const leanAi: LeanAiTranslateClient = {
      generateJson: vi.fn(async () => ({
        text: JSON.stringify({
          replyText: 'In Quebec French, "tiguidou" means everything is great or all good.',
          translatedText: 'tiguidou',
          transliteration: '',
          speechSegments: [
            { lang: 'en-CA', text: 'In Quebec French, it means everything is great:' },
            { lang: 'fr-CA', text: 'tiguidou' },
          ],
        }),
        promptTokens: 120,
        outputTokens: 45,
        thinkingTokens: 0,
      })),
    };

    const service = new SmartTranslateService(config, store, usageTracker, logger, freeProvider, leanAi);
    const ctx = { traceId: 't3', sessionId: 's3' };

    const first = await service.handle(
      { mode: 'meaning', text: 'tiguidou', regionOrContext: 'Quebec French', responseLang: 'en-CA' },
      ctx
    );
    expect(first.sourceTier).toBe('gemini_lite');
    expect(first.replyText).toContain('tiguidou');
    expect(first.speechSegments[1].lang).toBe('fr-CA');
    expect(leanAi.generateJson).toHaveBeenCalledTimes(1);

    // Repeat hits SQLite cache — zero additional Gemini calls
    const second = await service.handle(
      { mode: 'meaning', text: 'tiguidou', regionOrContext: 'Quebec French', responseLang: 'en-CA' },
      ctx
    );
    expect(second.sourceTier).toBe('sqlite_cache');
    expect(leanAi.generateJson).toHaveBeenCalledTimes(1);
    store.close();
  });
});

describe('GeminiAgentHarness Fast-Path & Turn-2 Short-Circuit', () => {
  it('bypasses main LLM on text translation queries and short-circuits Turn 2 on voice smart_translate calls', async () => {
    const { config, store, usageTracker, logger } = makeTestDeps();
    const smartTranslate = new SmartTranslateService(config, store, usageTracker, logger);
    const noopWorkspace = { execute: vi.fn(async () => ({ ok: true })) };
    const router = new UnifiedToolRouter(
      config,
      store,
      usageTracker,
      logger,
      noopWorkspace,
      undefined,
      undefined,
      smartTranslate
    );
    const hitl = new HitlEngine(store, logger, router);
    const mockLlm: LlmClient = {
      generateContent: vi.fn(async () => ({
        functionCalls: [
          {
            name: 'smart_translate',
            args: {
              mode: 'translate',
              text: 'no sé hablar francés',
              targetLang: 'fr-CA',
              responseLang: 'es-MX',
            },
          },
        ],
        usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 25 },
      })),
    };

    const agent = new GeminiAgentHarness(
      config,
      store,
      hitl,
      router,
      usageTracker,
      logger,
      router,
      mockLlm,
      smartTranslate
    );

    // 1. Text turn fast-path -> 0 main LLM calls!
    const textTurn = await agent.runTurn({
      traceId: 'text-1',
      userText: 'how to say "merry Christmas" in Spanish?',
    });
    expect(textTurn.status).toBe('completed');
    expect(textTurn.replyText).toContain('Feliz Navidad');
    expect(textTurn.speechSegments?.length).toBe(2);
    expect(mockLlm.generateContent).not.toHaveBeenCalled();

    // 2. Voice turn -> LLM calls smart_translate -> short-circuits Turn 2 (only 1 LLM call, not 2!)
    const voiceTurn = await agent.runTurn({
      traceId: 'voice-1',
      audioBuffer: Buffer.from('RIFF0000WAVE'),
      audioMimeType: 'audio/wav',
    });
    expect(voiceTurn.status).toBe('completed');
    expect(voiceTurn.replyText).toContain('Je ne parle pas français.');
    expect(voiceTurn.speechSegments).toEqual([
      { lang: 'es-MX', text: 'En francés de Quebec se dice:' },
      { lang: 'fr-CA', text: 'Je ne parle pas français.' },
    ]);
    expect(mockLlm.generateContent).toHaveBeenCalledTimes(1);
    store.close();
  });
});

describe('AudioPipeline Multilingual Edge TTS + Watch MP3 Stitching', () => {
  it('stitches bilingual speechSegments into a single watch-safe MP3 at $0.00 cost', async () => {
    const { tmpDir, config, store, usageTracker, logger } = makeTestDeps();

    // Check if system ffmpeg is available in this environment
    let hasFfmpeg = false;
    try {
      execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 3000 });
      hasFfmpeg = true;
    } catch {
      hasFfmpeg = false;
    }
    if (!hasFfmpeg) {
      store.close();
      return;
    }

    // Generate a tiny valid 0.15s silent MP3 buffer via ffmpeg to serve as mock Edge TTS clip
    const sampleMp3Path = path.join(tmpDir, 'sample.mp3');
    execFileSync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=24000:cl=mono',
      '-t',
      '0.15',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '48k',
      sampleMp3Path,
    ]);
    const sampleMp3 = fs.readFileSync(sampleMp3Path);

    const calls: Array<{ text: string; lang: string }> = [];
    const mockEdge: EdgeTtsSynthesizer = {
      synthesizeSegment: async (text, lang) => {
        calls.push({ text, lang });
        return { buffer: sampleMp3, mimeType: 'audio/mpeg', voice: resolveEdgeVoice(lang).voice };
      },
    };

    const pipeline = new AudioPipeline(config, logger, usageTracker, mockEdge);
    const tts = await pipeline.synthesizeSpeechMp3(
      'En francés de Quebec se dice: Je ne parle pas français.',
      'tts-1',
      'sess-1',
      [
        { lang: 'es-MX', text: 'En francés de Quebec se dice:' },
        { lang: 'fr-CA', text: 'Je ne parle pas français.' },
      ]
    );

    expect(tts).not.toBeNull();
    expect(tts?.provider).toBe('edge');
    expect(tts?.mimeType).toBe('audio/mpeg');
    expect((tts?.sizeBytes ?? 0) > 100).toBe(true);
    expect(calls).toEqual([
      { lang: 'es-MX', text: 'En francés de Quebec se dice:' },
      { lang: 'fr-CA', text: 'Je ne parle pas français.' },
    ]);
    // Verify $0.00 cost recorded as free_tts
    expect(usageTracker.getSummary().daily.estimated_cost_usd).toBe(0);
    const traces = usageTracker.getRecentTraces(5);
    expect(traces[0].event_type).toBe('free_tts');
    expect(traces[0].model_or_tool).toContain('es-MX-DaliaNeural');
    expect(traces[0].model_or_tool).toContain('fr-CA-SylvieNeural');
    store.close();
  });
});
