import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

export interface SpeechSegment {
  /** BCP-47 locale or short language code (e.g., 'es-MX', 'fr-CA', 'fr-FR', 'en-CA', 'zh-CN', 'ja-JP', 'ar-SA') */
  lang: string;
  /** Spoken text for this segment */
  text: string;
}

export interface EdgeTtsDefaults {
  defaultFrench?: string;
  defaultSpanish?: string;
  defaultEnglish?: string;
}

export interface EdgeTtsSynthesizer {
  synthesizeSegment: (text: string, lang: string) => Promise<{ buffer: Buffer; mimeType: string; voice: string }>;
}

/**
 * Neural voice map for Microsoft Edge Read Aloud ($0.00, pure JS/TS).
 * Defaults:
 * - French  -> fr-CA (Quebec French)
 * - Spanish -> es-MX (Mexican Spanish)
 * - English -> en-CA (Canadian English)
 */
export const EDGE_TTS_VOICES: Record<string, string> = {
  'fr-ca': 'fr-CA-SylvieNeural',
  'fr-fr': 'fr-FR-DeniseNeural',
  'es-mx': 'es-MX-DaliaNeural',
  'es-es': 'es-ES-ElviraNeural',
  'es-us': 'es-US-PalomaNeural',
  'en-ca': 'en-CA-ClaraNeural',
  'en-us': 'en-US-AriaNeural',
  'en-gb': 'en-GB-SoniaNeural',
  'zh-cn': 'zh-CN-XiaoxiaoNeural',
  'zh-tw': 'zh-TW-HsiaoChenNeural',
  'ja-jp': 'ja-JP-NanamiNeural',
  'ar-sa': 'ar-SA-ZariyahNeural',
  'ar-eg': 'ar-EG-SalmaNeural',
};

/**
 * Resolves any language name or BCP-47 code to a canonical locale supported by Edge TTS,
 * applying user defaults (fr-CA for French, es-MX for Spanish, en-CA for English).
 */
export function resolveLocale(rawLang: string | undefined, defaults: EdgeTtsDefaults = {}): string {
  const defaultFr = (defaults.defaultFrench || 'fr-CA').trim() || 'fr-CA';
  const defaultEs = (defaults.defaultSpanish || 'es-MX').trim() || 'es-MX';
  const defaultEn = (defaults.defaultEnglish || 'en-CA').trim() || 'en-CA';

  const norm = (rawLang || '').trim().toLowerCase().replace(/_/g, '-');
  if (!norm) return defaultEn;

  // Explicit regional matches first
  if (
    norm === 'fr-ca' ||
    norm.includes('quebec') ||
    norm.includes('québec') ||
    norm.includes('quebecois') ||
    norm.includes('québécois') ||
    norm.includes('canadian french') ||
    norm.includes('francés de quebec') ||
    norm.includes('frances de quebec')
  ) {
    return 'fr-CA';
  }
  if (
    norm === 'fr-fr' ||
    norm.includes('france') ||
    norm.includes('metropolitan') ||
    norm.includes('european french') ||
    norm.includes('francés de francia') ||
    norm.includes('frances de francia')
  ) {
    return 'fr-FR';
  }
  if (norm === 'fr' || norm === 'french' || norm === 'français' || norm === 'francais' || norm === 'francés' || norm === 'frances') {
    return defaultFr;
  }

  if (norm === 'es-es' || norm.includes('spain') || norm.includes('castilian') || norm.includes('españa') || norm.includes('espana')) {
    return 'es-ES';
  }
  if (norm === 'es-mx' || norm.includes('mexic')) {
    return 'es-MX';
  }
  if (norm === 'es-us') {
    return 'es-US';
  }
  if (norm === 'es' || norm === 'spanish' || norm === 'español' || norm === 'espanol') {
    return defaultEs;
  }

  if (norm === 'en-us' || norm.includes('american')) return 'en-US';
  if (norm === 'en-gb' || norm.includes('british') || norm.includes('uk')) return 'en-GB';
  if (norm === 'en-ca' || norm.includes('canadian')) return 'en-CA';
  if (norm === 'en' || norm === 'english' || norm === 'inglés' || norm === 'ingles' || norm === 'anglais') {
    return defaultEn;
  }

  if (norm === 'zh-tw' || norm.includes('taiwan') || norm.includes('traditional')) return 'zh-TW';
  if (
    norm === 'zh' ||
    norm === 'zh-cn' ||
    norm.startsWith('zh-') ||
    norm.includes('chinese') ||
    norm.includes('mandarin') ||
    norm.includes('chino') ||
    norm.includes('chinois')
  ) {
    return 'zh-CN';
  }

  if (
    norm === 'ja' ||
    norm === 'ja-jp' ||
    norm === 'jp' ||
    norm.includes('japanese') ||
    norm.includes('japonés') ||
    norm.includes('japones') ||
    norm.includes('japonais')
  ) {
    return 'ja-JP';
  }

  if (norm === 'ar-eg' || norm.includes('egypt')) return 'ar-EG';
  if (
    norm === 'ar' ||
    norm === 'ar-sa' ||
    norm.startsWith('ar-') ||
    norm.includes('arabic') ||
    norm.includes('árabe') ||
    norm.includes('arabe')
  ) {
    return 'ar-SA';
  }

  return defaultEn;
}

export function resolveEdgeVoice(rawLang: string | undefined, defaults: EdgeTtsDefaults = {}): { locale: string; voice: string } {
  const locale = resolveLocale(rawLang, defaults);
  const key = locale.toLowerCase();
  const voice = EDGE_TTS_VOICES[key] || EDGE_TTS_VOICES['en-ca'];
  return { locale, voice };
}

/**
 * Lightweight heuristic script/language detector for general non-translation replies
 * when Edge TTS is used as the primary $0.00 TTS engine.
 */
export function detectTextLocale(text: string, defaults: EdgeTtsDefaults = {}): string {
  const sample = (text || '').trim();
  if (!sample) return resolveLocale('en', defaults);

  // Non-Latin scripts first (unambiguous)
  if (/[\u0600-\u06FF\u0750-\u077F]/.test(sample)) return 'ar-SA';
  if (/[\u3040-\u309F\u30A0-\u30FF]/.test(sample)) return 'ja-JP';
  if (/[\u4E00-\u9FFF]/.test(sample)) return 'zh-CN';

  const lower = ` ${sample.toLowerCase()} `;
  // Spanish markers
  if (
    /[¿¡ñ]/.test(sample) ||
    /\b(hola|gracias|buenos días|buenas tardes|se dice|significa|español|puedo|quiero|está bien|cómo|qué|dónde|por favor)\b/i.test(
      lower
    )
  ) {
    return resolveLocale('es', defaults);
  }
  // French markers
  if (
    /[çœæ]/.test(sample) ||
    /\b(bonjour|merci|s'il vous plaît|je ne|c'est|québec|français|comment|pouvez|parler|voici|bienvenue)\b/i.test(lower)
  ) {
    return resolveLocale('fr', defaults);
  }

  return resolveLocale('en', defaults);
}

/**
 * Pure-JS Microsoft Edge Neural TTS client ($0.00, Termux ARM64 compatible).
 * Uses short-lived WebSocket connections per synthesis call with strict timeouts.
 */
export class DefaultEdgeTtsSynthesizer implements EdgeTtsSynthesizer {
  constructor(private defaults: EdgeTtsDefaults = {}) {}

  async synthesizeSegment(
    text: string,
    lang: string
  ): Promise<{ buffer: Buffer; mimeType: string; voice: string }> {
    const clean = text.trim();
    if (!clean) {
      throw new Error('Cannot synthesize empty TTS segment.');
    }

    const { voice } = resolveEdgeVoice(lang, this.defaults);
    const tts = new MsEdgeTTS({
      connectionTimeoutMs: 8000,
      synthesisTimeoutMs: 12000,
    });

    try {
      await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(clean);
      const chunks: Buffer[] = [];

      await new Promise<void>((resolve, reject) => {
        audioStream.on('data', (chunk: Buffer | Uint8Array) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        audioStream.on('end', () => resolve());
        audioStream.on('error', (err: Error) => reject(err));
      });

      const buffer = Buffer.concat(chunks);
      if (buffer.length === 0) {
        throw new Error(`Edge TTS returned empty audio stream for voice ${voice}.`);
      }

      return { buffer, mimeType: 'audio/mpeg', voice };
    } finally {
      try {
        tts.close();
      } catch {
        // Non-fatal cleanup
      }
    }
  }
}
