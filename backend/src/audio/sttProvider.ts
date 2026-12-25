import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { GoogleGenAI } from '@google/genai';
import { AppConfig } from '../config';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';

const execFileAsync = promisify(execFile);

export interface SttResult {
  text: string;
  provider: 'whisper_cli' | 'gemini_lite';
}

export interface LocalWhisperRunner {
  isAvailable: () => boolean;
  transcribeWav: (wavBuffer: Buffer) => Promise<string | null>;
}

export interface LeanGeminiSttClient {
  transcribeAudio: (
    audioBuffer: Buffer,
    mimeType: string
  ) => Promise<{
    text: string;
    promptTokens: number;
    outputTokens: number;
    thinkingTokens: number;
  }>;
}

/**
 * Returns true if the spoken request is asking for audio pronunciation feedback.
 * Those turns must bypass text-only fast-paths and pass the raw WAV audio to Gemini
 * so Gemini can actually hear the user's spoken phonetics.
 */
export function isPronunciationQuery(transcript: string): boolean {
  const norm = (transcript || '').trim().toLowerCase();
  if (!norm) return false;
  return (
    /\b(pronunc\w*|pronounc\w*|accent|acento|how did i say|did i say .* (right|correctly|well)|am i saying|lo dije bien|lo pronunc\w*|est-ce que j'ai bien prononc\w*)/i.test(
      norm
    )
  );
}

function resolveWhisperPaths(config: Pick<AppConfig, 'whisperCliPath' | 'whisperModelPath'>): {
  binPath: string | null;
  modelPath: string | null;
} {
  const home = os.homedir();
  const binCandidates = [
    config.whisperCliPath,
    path.join(home, 'whisper.cpp', 'build', 'bin', 'whisper-cli'),
    path.join(home, 'whisper.cpp', 'main'),
  ].filter(Boolean);

  const modelCandidates = [
    config.whisperModelPath,
    path.join(home, 'whisper.cpp', 'models', 'ggml-tiny.bin'),
    path.join(home, 'whisper.cpp', 'models', 'ggml-base.bin'),
    path.join(home, 'whisper.cpp', 'models', 'ggml-tiny.en.bin'),
  ].filter(Boolean);

  const binPath = binCandidates.find((p) => fs.existsSync(p)) || null;
  const modelPath = modelCandidates.find((p) => fs.existsSync(p)) || null;
  return { binPath, modelPath };
}

class DefaultLocalWhisperRunner implements LocalWhisperRunner {
  private sttTempDir: string;

  constructor(private config: Pick<AppConfig, 'dataDir' | 'whisperCliPath' | 'whisperModelPath'>) {
    this.sttTempDir = path.join(this.config.dataDir, 'audio-cache');
    fs.mkdirSync(this.sttTempDir, { recursive: true });
  }

  isAvailable(): boolean {
    const { binPath, modelPath } = resolveWhisperPaths(this.config);
    return Boolean(binPath && modelPath);
  }

  async transcribeWav(wavBuffer: Buffer): Promise<string | null> {
    const { binPath, modelPath } = resolveWhisperPaths(this.config);
    if (!binPath || !modelPath) return null;

    const id = crypto.randomUUID();
    const wavPath = path.join(this.sttTempDir, `stt_${id}.wav`);
    fs.writeFileSync(wavPath, wavBuffer);
    try {
      const { stdout } = await execFileAsync(
        binPath,
        ['-m', modelPath, '-f', wavPath, '-l', 'auto', '-nt', '-np'],
        { timeout: 10000 }
      );
      const cleaned = stdout
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return cleaned || null;
    } finally {
      try {
        if (fs.existsSync(wavPath)) fs.unlinkSync(wavPath);
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

/**
 * Cost-first Speech-to-Text pre-processor for watch voice turns:
 *  1. Local offline whisper-cli ($0.00, 0 tokens) if installed on Termux/Linux
 *  2. Ultra-lean schema-free Gemini Flash-Lite transcription (~150 tokens vs ~4,254 full-agent tokens, 96% cheaper)
 *     so deterministic fast-paths (smart_translate, convert_units, query_cache) execute without the 29-tool agent loop!
 */
export class SttService {
  private whisperRunner: LocalWhisperRunner;
  private geminiStt: LeanGeminiSttClient | null;

  constructor(
    private config: AppConfig,
    private usageTracker: UsageTracker,
    private logger: Logger,
    injectedWhisper?: LocalWhisperRunner,
    injectedGeminiStt?: LeanGeminiSttClient
  ) {
    this.whisperRunner = injectedWhisper ?? new DefaultLocalWhisperRunner(config);
    if (injectedGeminiStt) {
      this.geminiStt = injectedGeminiStt;
    } else if (this.config.geminiApiKey) {
      const ai = new GoogleGenAI({ apiKey: this.config.geminiApiKey });
      const model = this.config.geminiModel;
      this.geminiStt = {
        transcribeAudio: async (audioBuffer: Buffer, mimeType: string) => {
          const response = await ai.models.generateContent({
            model,
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    inlineData: {
                      mimeType,
                      data: audioBuffer.toString('base64'),
                    },
                  },
                  {
                    text: 'Transcribe this short voice request verbatim in its original spoken language(s). Return ONLY the transcript text with standard punctuation, no commentary.',
                  },
                ],
              },
            ],
            config: {
              temperature: 0,
              maxOutputTokens: 96,
              thinkingConfig: { thinkingBudget: 0 },
            },
          });
          const usage = response.usageMetadata;
          return {
            text: (response.text || '').trim(),
            promptTokens: usage?.promptTokenCount ?? 0,
            outputTokens: usage?.candidatesTokenCount ?? 0,
            thinkingTokens: usage?.thoughtsTokenCount ?? 0,
          };
        },
      };
    } else {
      this.geminiStt = null;
    }
  }

  getActiveMode(): 'whisper_cli' | 'gemini_lite' | 'off' {
    if (this.config.sttProvider === 'off') return 'off';
    if (this.config.sttProvider === 'whisper_cli') {
      return this.whisperRunner.isAvailable() ? 'whisper_cli' : 'off';
    }
    if (this.config.sttProvider === 'auto' && this.whisperRunner.isAvailable()) {
      return 'whisper_cli';
    }
    return this.geminiStt ? 'gemini_lite' : 'off';
  }

  async transcribe(
    audioBuffer: Buffer,
    audioMimeType: string,
    ctx: { traceId: string; sessionId: string }
  ): Promise<SttResult | null> {
    const mode = this.config.sttProvider || 'auto';
    if (mode === 'off') return null;

    // 1. Local offline whisper-cli ($0.00)
    if ((mode === 'auto' || mode === 'whisper_cli') && this.whisperRunner.isAvailable()) {
      const start = Date.now();
      try {
        const text = await this.whisperRunner.transcribeWav(audioBuffer);
        if (text) {
          this.usageTracker.recordFreeSttCall({
            traceId: ctx.traceId,
            sessionId: ctx.sessionId,
            model: 'whisper-cli',
            audioBytesIn: audioBuffer.length,
            latencyMs: Date.now() - start,
            status: 'ok',
            detail: text.slice(0, 80),
          });
          return { text, provider: 'whisper_cli' };
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn('Local whisper-cli STT failed', { trace_id: ctx.traceId, error: msg });
        this.usageTracker.recordFreeSttCall({
          traceId: ctx.traceId,
          sessionId: ctx.sessionId,
          model: 'whisper-cli',
          audioBytesIn: audioBuffer.length,
          latencyMs: Date.now() - start,
          status: 'error',
          detail: msg,
        });
      }
      if (mode === 'whisper_cli') return null;
    }

    // 2. Ultra-lean schema-free Gemini transcription (~150 tokens vs ~4,254 full agent)
    if ((mode === 'auto' || mode === 'gemini_lite') && this.geminiStt) {
      const budget = this.usageTracker.checkBudget(ctx.traceId, ctx.sessionId);
      if (!budget.allowed) return null;

      const start = Date.now();
      try {
        const res = await this.geminiStt.transcribeAudio(audioBuffer, audioMimeType);
        this.usageTracker.recordGeminiCall({
          traceId: ctx.traceId,
          sessionId: ctx.sessionId,
          model: `${this.config.geminiModel}:stt`,
          promptTokens: res.promptTokens,
          outputTokens: res.outputTokens,
          thinkingTokens: res.thinkingTokens,
          audioBytesIn: audioBuffer.length,
          latencyMs: Date.now() - start,
          status: 'ok',
          detail: 'stt_fast_path',
        });
        if (res.text) {
          return { text: res.text, provider: 'gemini_lite' };
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn('Lean Gemini STT failed; falling back to direct multimodal audio turn', {
          trace_id: ctx.traceId,
          error: msg,
        });
      }
    }

    return null;
  }
}
