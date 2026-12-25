import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile, execFileSync } from 'child_process';
import { promisify } from 'util';
import { GoogleGenAI } from '@google/genai';
import { AppConfig } from '../config';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';
import { wrapZeppOpusToOgg, extractOggToZeppOpus } from './zeppOpusToOgg';
import { formatTtsText } from '../utils/timeAndText';
import {
  DefaultEdgeTtsSynthesizer,
  detectTextLocale,
  EdgeTtsSynthesizer,
  SpeechSegment,
} from './edgeTts';

export type { SpeechSegment };

const execFileAsync = promisify(execFile);

export interface ResolveFfmpegOptions {
  explicitPath?: string;
  platform?: NodeJS.Platform;
  hasSystemFfmpeg?: () => boolean;
  loadStaticFfmpeg?: () => string | null;
}

function defaultHasSystemFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function defaultLoadStaticFfmpeg(): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const staticPath = require('ffmpeg-static') as string | null;
    if (staticPath && fs.existsSync(staticPath)) {
      return staticPath;
    }
  } catch {
    // Optional dependency may be skipped on platforms like Android Termux
  }
  return null;
}

/**
 * Resolves the ffmpeg binary to use for audio transcoding.
 * Priority:
 *  1. Explicit FFMPEG_PATH env override
 *  2. System `ffmpeg` on PATH (always preferred on Android/Termux and Docker)
 *  3. Optional `ffmpeg-static` binary (Windows/macOS dev convenience)
 *  4. Fallback to 'ffmpeg'
 */
export function resolveFfmpegPath(options: ResolveFfmpegOptions = {}): string {
  const explicit = (options.explicitPath ?? process.env.FFMPEG_PATH ?? '').trim();
  if (explicit) {
    return explicit;
  }

  const platform = options.platform ?? process.platform;
  if (platform === 'android') {
    return 'ffmpeg';
  }

  const hasSystem = options.hasSystemFfmpeg ?? defaultHasSystemFfmpeg;
  if (hasSystem()) {
    return 'ffmpeg';
  }

  const loadStatic = options.loadStaticFfmpeg ?? defaultLoadStaticFfmpeg;
  const staticPath = loadStatic();
  if (staticPath) {
    return staticPath;
  }

  return 'ffmpeg';
}

export interface TtsResult {
  audioId: string;
  filePath: string;
  mimeType: string;
  sizeBytes: number;
  audioBase64: string;
  provider?: 'edge' | 'gemini';
}

export class AudioPipeline {
  private audioCacheDir: string;
  private ffmpegBin: string;
  private genaiClient: GoogleGenAI | null;
  private edgeTts: EdgeTtsSynthesizer;

  constructor(
    private config: AppConfig,
    private logger: Logger,
    private usageTracker: UsageTracker,
    injectedEdgeTts?: EdgeTtsSynthesizer
  ) {
    this.audioCacheDir = path.join(this.config.dataDir, 'audio-cache');
    fs.mkdirSync(this.audioCacheDir, { recursive: true });
    this.ffmpegBin = resolveFfmpegPath({ explicitPath: this.config.ffmpegPath });
    this.genaiClient = this.config.geminiApiKey
      ? new GoogleGenAI({ apiKey: this.config.geminiApiKey })
      : null;
    this.edgeTts =
      injectedEdgeTts ??
      new DefaultEdgeTtsSynthesizer({
        defaultFrench: this.config.translateDefaultFrench,
        defaultSpanish: this.config.translateDefaultSpanish,
        defaultEnglish: this.config.translateDefaultEnglish,
      });
    this.logger.debug('AudioPipeline initialized', {
      ffmpeg_bin: this.ffmpegBin,
      tts_provider: this.config.ttsProvider,
    });
  }

  /**
   * Converts uploaded watch audio (.opus, .ogg, .wav, .mp3) into a clean 16kHz mono WAV
   * for reliable ingestion by Gemini multimodal audio input.
   */
  async convertToWavForGemini(
    inputBuffer: Buffer,
    originalName: string,
    traceId: string
  ): Promise<{ buffer: Buffer; mimeType: string }> {
    const ext = path.extname(originalName || '.opus').toLowerCase() || '.opus';

    // If already standard WAV, pass through directly
    if (ext === '.wav' && inputBuffer.subarray(0, 4).toString('ascii') === 'RIFF') {
      return { buffer: inputBuffer, mimeType: 'audio/wav' };
    }

    // Zepp OS @zos/media codec.OPUS writes raw `opus_demo` framed packets (not OggS).
    // Wrap into a standard RFC 7845 Ogg/Opus container so FFmpeg and Gemini decode it cleanly.
    let workingBuffer = inputBuffer;
    let workingExt = ext;
    if (ext === '.opus' || ext === '.ogg') {
      this.logger.info('Inspecting uploaded watch audio header', {
        trace_id: traceId,
        bytes: inputBuffer.length,
        head_hex: inputBuffer.subarray(0, 32).toString('hex'),
      });
      const oggWrapped = wrapZeppOpusToOgg(inputBuffer, 16000, 1);
      if (oggWrapped) {
        workingBuffer = oggWrapped;
        workingExt = '.ogg';
        this.logger.info('Wrapped Zepp OS opus_demo recording into Ogg/Opus', {
          trace_id: traceId,
          raw_bytes: inputBuffer.length,
          ogg_bytes: oggWrapped.length,
        });
      }
    }

    const tempId = crypto.randomUUID();
    const inPath = path.join(this.audioCacheDir, `in_${tempId}${workingExt}`);
    const outPath = path.join(this.audioCacheDir, `in_${tempId}.wav`);

    fs.writeFileSync(inPath, workingBuffer);
    try {
      await execFileAsync(
        this.ffmpegBin,
        ['-y', '-i', inPath, '-ar', '16000', '-ac', '1', '-f', 'wav', outPath],
        { timeout: 15000 }
      );
      const wavBuffer = fs.readFileSync(outPath);
      this.logger.debug('Audio converted to WAV for Gemini', {
        trace_id: traceId,
        in_bytes: workingBuffer.length,
        out_bytes: wavBuffer.length,
      });
      return { buffer: wavBuffer, mimeType: 'audio/wav' };
    } catch (err) {
      this.logger.warn('ffmpeg conversion failed; falling back to Ogg/raw payload', {
        trace_id: traceId,
        error: err instanceof Error ? err.message : String(err),
      });
      const fallbackMime = workingExt === '.mp3' ? 'audio/mp3' : 'audio/ogg';
      return { buffer: workingBuffer, mimeType: fallbackMime };
    } finally {
      this.safeUnlink(inPath);
      this.safeUnlink(outPath);
    }
  }

  /**
   * Generates a compact MP3 (mono, low bitrate) for fast BLE transfer and playback
   * on the Amazfit Balance speaker via @zos/media PLAYER.
   *
   * Cost-first cascade:
   *  1. Free Edge Neural TTS ($0.00, supports bilingual speechSegments with native fr-CA/es-MX/zh-CN/ja-JP/ar-SA voices)
   *  2. Gemini TTS fallback (only when TTS_PROVIDER is 'auto' or 'gemini', strictly gated by UsageTracker budget)
   */
  async synthesizeSpeechMp3(
    text: string,
    traceId: string,
    sessionId: string,
    speechSegments?: SpeechSegment[]
  ): Promise<TtsResult | null> {
    const cleanText = formatTtsText(text, this.config.maxTtsChars);
    const normalizedSegments = this.normalizeSpeechSegments(speechSegments, cleanText);
    if (!cleanText && normalizedSegments.length === 0) {
      return null;
    }

    const providerMode = this.config.ttsProvider || 'auto';

    // 1. Free Edge Neural TTS ($0.00) — primary when providerMode is 'auto' or 'edge'
    if (providerMode === 'auto' || providerMode === 'edge') {
      const edgeResult = await this.synthesizeWithEdgeTts(normalizedSegments, traceId, sessionId);
      if (edgeResult) {
        return edgeResult;
      }
      if (providerMode === 'edge') {
        return null;
      }
      this.logger.warn('Edge TTS failed; falling back to Gemini TTS', { trace_id: traceId });
    }

    // 2. Gemini TTS fallback (budget-gated)
    return this.synthesizeWithGeminiTts(cleanText, traceId, sessionId);
  }

  private normalizeSpeechSegments(
    speechSegments: SpeechSegment[] | undefined,
    fallbackText: string
  ): SpeechSegment[] {
    const defaults = {
      defaultFrench: this.config.translateDefaultFrench,
      defaultSpanish: this.config.translateDefaultSpanish,
      defaultEnglish: this.config.translateDefaultEnglish,
    };

    if (speechSegments && speechSegments.length > 0) {
      const out: SpeechSegment[] = [];
      let remaining = this.config.maxTtsChars;
      for (const seg of speechSegments) {
        if (remaining <= 0) break;
        const cleaned = formatTtsText(seg.text || '', remaining);
        if (!cleaned) continue;
        out.push({
          lang: seg.lang || detectTextLocale(cleaned, defaults),
          text: cleaned,
        });
        remaining -= cleaned.length;
      }
      if (out.length > 0) return out;
    }

    if (!fallbackText) return [];
    return [{ lang: detectTextLocale(fallbackText, defaults), text: fallbackText }];
  }

  private async synthesizeWithEdgeTts(
    segments: SpeechSegment[],
    traceId: string,
    sessionId: string
  ): Promise<TtsResult | null> {
    if (segments.length === 0) return null;
    const start = Date.now();
    const totalChars = segments.reduce((sum, s) => sum + s.text.length, 0);

    try {
      const rawClips: Array<{ buffer: Buffer; mimeType: string; voice: string }> = [];
      for (const seg of segments) {
        const clip = await this.edgeTts.synthesizeSegment(seg.text, seg.lang);
        rawClips.push(clip);
      }

      const audioId = crypto.randomUUID();
      const mp3Path = path.join(this.audioCacheDir, `${audioId}.mp3`);

      if (rawClips.length === 1) {
        await this.transcodeToCompactMp3(rawClips[0].buffer, rawClips[0].mimeType, mp3Path);
      } else {
        await this.transcodeSegmentsToCompactMp3(rawClips, mp3Path);
      }

      const mp3Buffer = fs.readFileSync(mp3Path);
      const voicesUsed = Array.from(new Set(rawClips.map((c) => c.voice))).join(',');

      this.usageTracker.recordTtsCall({
        traceId,
        sessionId,
        model: `edge-tts:${voicesUsed}`,
        charCount: totalChars,
        audioBytesOut: mp3Buffer.length,
        latencyMs: Date.now() - start,
        status: 'ok',
        detail: audioId,
        eventType: 'free_tts',
      });

      this.cleanupOldCacheFiles();

      return {
        audioId,
        filePath: mp3Path,
        mimeType: 'audio/mpeg',
        sizeBytes: mp3Buffer.length,
        audioBase64: mp3Buffer.length <= 96 * 1024 ? mp3Buffer.toString('base64') : '',
        provider: 'edge',
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn('Edge TTS synthesis failed', {
        trace_id: traceId,
        error: message,
      });
      this.usageTracker.recordTtsCall({
        traceId,
        sessionId,
        model: 'edge-tts',
        charCount: totalChars,
        audioBytesOut: 0,
        latencyMs: Date.now() - start,
        status: 'error',
        detail: message,
        eventType: 'free_tts',
      });
      return null;
    }
  }

  private async synthesizeWithGeminiTts(
    cleanText: string,
    traceId: string,
    sessionId: string
  ): Promise<TtsResult | null> {
    if (!this.config.geminiApiKey || !cleanText) {
      return null;
    }

    const budget = this.usageTracker.checkBudget(traceId, sessionId);
    if (!budget.allowed) {
      this.logger.warn('Skipping Gemini TTS synthesis due to budget hard stop', { trace_id: traceId });
      return null;
    }

    const start = Date.now();
    try {
      const ai = this.genaiClient ?? new GoogleGenAI({ apiKey: this.config.geminiApiKey });
      const response = await ai.models.generateContent({
        model: this.config.geminiTtsModel,
        contents: [{ role: 'user', parts: [{ text: cleanText }] }],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: this.config.geminiTtsVoice,
              },
            },
          },
        },
      });

      const parts = response.candidates?.[0]?.content?.parts ?? [];
      const audioPart = parts.find((p) => p.inlineData?.data);
      if (!audioPart?.inlineData?.data) {
        this.logger.warn('Gemini TTS returned no inline audio data', { trace_id: traceId });
        return null;
      }

      const rawAudio = Buffer.from(audioPart.inlineData.data, 'base64');
      const rawMime = audioPart.inlineData.mimeType || 'audio/L16;rate=24000';
      const audioId = crypto.randomUUID();
      const mp3Path = path.join(this.audioCacheDir, `${audioId}.mp3`);

      await this.transcodeToCompactMp3(rawAudio, rawMime, mp3Path);
      const mp3Buffer = fs.readFileSync(mp3Path);

      this.usageTracker.recordTtsCall({
        traceId,
        sessionId,
        model: this.config.geminiTtsModel,
        charCount: cleanText.length,
        audioBytesOut: mp3Buffer.length,
        latencyMs: Date.now() - start,
        status: 'ok',
        detail: audioId,
        eventType: 'gemini_tts',
      });

      this.cleanupOldCacheFiles();

      return {
        audioId,
        filePath: mp3Path,
        mimeType: 'audio/mpeg',
        sizeBytes: mp3Buffer.length,
        // Cap inline BLE MP3 at 96 KB (~12s of 64kbps speech)
        audioBase64: mp3Buffer.length <= 96 * 1024 ? mp3Buffer.toString('base64') : '',
        provider: 'gemini',
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn('TTS synthesis failed; watch will display text-only reply', {
        trace_id: traceId,
        error: message,
      });
      this.usageTracker.recordTtsCall({
        traceId,
        sessionId,
        model: this.config.geminiTtsModel,
        charCount: cleanText.length,
        audioBytesOut: 0,
        latencyMs: Date.now() - start,
        status: 'error',
        detail: message,
        eventType: 'gemini_tts',
      });
      return null;
    }
  }

  /**
   * Concatenates multiple language TTS clips with a brief 220ms pause between segments
   * and encodes into the exact watch-compatible MPEG-1 Layer III format (44.1kHz mono CBR, -write_xing 0, 200ms tail).
   */
  private async transcodeSegmentsToCompactMp3(
    clips: Array<{ buffer: Buffer; mimeType: string }>,
    mp3OutPath: string
  ): Promise<void> {
    const tempFiles: string[] = [];
    try {
      const inputArgs: string[] = ['-y'];
      const filterParts: string[] = [];
      const concatLabels: string[] = [];

      clips.forEach((clip, idx) => {
        const ext = clip.mimeType.includes('mpeg') || clip.mimeType.includes('mp3') ? '.mp3' : '.raw';
        const tempPath = `${mp3OutPath}.seg${idx}${ext}`;
        fs.writeFileSync(tempPath, clip.buffer);
        tempFiles.push(tempPath);

        inputArgs.push('-i', tempPath);
        const padDur = idx < clips.length - 1 ? '0.22' : '0.20';
        filterParts.push(`[${idx}:a]aresample=44100,aformat=channel_layouts=mono,apad=pad_dur=${padDur}[s${idx}]`);
        concatLabels.push(`[s${idx}]`);
      });

      const filterComplex = `${filterParts.join(';')};${concatLabels.join('')}concat=n=${clips.length}:v=0:a=1[outa]`;
      const bitrate = this.config.ttsBitrate || '48k';

      await execFileAsync(
        this.ffmpegBin,
        [
          ...inputArgs,
          '-filter_complex',
          filterComplex,
          '-map',
          '[outa]',
          '-ar',
          '44100',
          '-ac',
          '1',
          '-b:a',
          bitrate,
          '-write_xing',
          '0',
          mp3OutPath,
        ],
        { timeout: 15000 }
      );
    } finally {
      for (const f of tempFiles) {
        this.safeUnlink(f);
      }
    }
  }

  /**
   * Encodes Gemini TTS audio to 16kHz mono Ogg/Opus via FFmpeg, then unwraps into
   * Zepp OS native `opus_demo` framing so Amazfit Balance plays it natively without MP3 crashes.
   */
  private async transcodeToZeppOpus(
    rawAudio: Buffer,
    rawMime: string,
    basePath: string
  ): Promise<Buffer | null> {
    const tempIn = `${basePath}.opus.raw`;
    const tempOgg = `${basePath}.ogg`;
    fs.writeFileSync(tempIn, rawAudio);
    try {
      const isPcm = /L16|pcm/i.test(rawMime);
      const rateMatch = /rate=(\d+)/i.exec(rawMime);
      const sampleRate = rateMatch ? rateMatch[1] : '24000';

      const args = isPcm
        ? [
            '-y',
            '-f',
            's16le',
            '-ar',
            sampleRate,
            '-ac',
            '1',
            '-i',
            tempIn,
            '-c:a',
            'libopus',
            '-ar',
            '16000',
            '-ac',
            '1',
            '-b:a',
            '16k',
            '-frame_duration',
            '20',
            '-application',
            'voip',
            tempOgg,
          ]
        : [
            '-y',
            '-i',
            tempIn,
            '-c:a',
            'libopus',
            '-ar',
            '16000',
            '-ac',
            '1',
            '-b:a',
            '16k',
            '-frame_duration',
            '20',
            '-application',
            'voip',
            tempOgg,
          ];

      await execFileAsync(this.ffmpegBin, args);
      const oggBuf = fs.readFileSync(tempOgg);
      return extractOggToZeppOpus(oggBuf);
    } catch (err) {
      this.logger.warn('Failed to transcode TTS to Zepp Opus', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    } finally {
      this.safeUnlink(tempIn);
      this.safeUnlink(tempOgg);
    }
  }

  private async transcodeToCompactMp3(
    rawAudio: Buffer,
    rawMime: string,
    mp3OutPath: string
  ): Promise<void> {
    const tempIn = `${mp3OutPath}.raw`;
    fs.writeFileSync(tempIn, rawAudio);
    try {
      const isPcm = /L16|pcm/i.test(rawMime);
      const rateMatch = /rate=(\d+)/i.exec(rawMime);
      const sampleRate = rateMatch ? rateMatch[1] : '24000';

      // Encode as standard MPEG-1 Layer III (44.1kHz mono, 64kbps CBR, no VBR Xing header)
      // with 200ms trailing silence pad for clean EOF in Zepp OS RTOS hardware MP3 decoders.
      const bitrate = this.config.ttsBitrate || '48k';
      const args = isPcm
        ? [
            '-y',
            '-f',
            's16le',
            '-ar',
            sampleRate,
            '-ac',
            '1',
            '-i',
            tempIn,
            '-af',
            'apad=pad_dur=0.2',
            '-ar',
            '44100',
            '-ac',
            '1',
            '-b:a',
            bitrate,
            '-write_xing',
            '0',
            mp3OutPath,
          ]
        : [
            '-y',
            '-i',
            tempIn,
            '-af',
            'apad=pad_dur=0.2',
            '-ar',
            '44100',
            '-ac',
            '1',
            '-b:a',
            bitrate,
            '-write_xing',
            '0',
            mp3OutPath,
          ];

      await execFileAsync(this.ffmpegBin, args, { timeout: 15000 });
    } finally {
      this.safeUnlink(tempIn);
    }
  }

  getCachedAudioPath(audioId: string): string | null {
    if (!/^[a-zA-Z0-9_-]+$/.test(audioId)) return null;
    const candidate = path.join(this.audioCacheDir, `${audioId}.mp3`);
    return fs.existsSync(candidate) ? candidate : null;
  }

  private cleanupOldCacheFiles(maxAgeMs = 30 * 60 * 1000): void {
    try {
      const now = Date.now();
      for (const file of fs.readdirSync(this.audioCacheDir)) {
        if (!file.endsWith('.mp3')) continue;
        const full = path.join(this.audioCacheDir, file);
        const stat = fs.statSync(full);
        if (now - stat.mtimeMs > maxAgeMs) {
          this.safeUnlink(full);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  private safeUnlink(filePath: string): void {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Ignore cleanup errors
    }
  }
}
