import { GoogleGenAI } from '@google/genai';
import { AppConfig } from '../config';
import { AppStore } from '../db/store';
import { Logger } from '../observability/logger';
import { UsageTracker } from '../observability/usageTracker';
import { detectTextLocale, resolveLocale, SpeechSegment } from '../audio/edgeTts';

export type SmartTranslateMode = 'translate' | 'meaning' | 'grammar_check' | 'pronunciation';

export interface SmartTranslateParams {
  text: string;
  targetLang?: string;
  sourceLang?: string;
  responseLang?: string;
  mode?: SmartTranslateMode;
  intendedMeaning?: string;
  regionOrContext?: string;
  register?: 'casual' | 'polite' | 'formal' | 'slang';
}

export interface SmartTranslateResult {
  mode: SmartTranslateMode;
  sourceTier: 'local_phrasebook' | 'sqlite_cache' | 'mymemory_free' | 'gemini_lite';
  sourceLang: string;
  targetLang: string;
  responseLang: string;
  translatedText?: string;
  transliteration?: string;
  replyText: string;
  speechSegments: SpeechSegment[];
  directReturn: true;
}

export interface FreeTranslateProvider {
  translate: (text: string, sourceLang: string, targetLang: string) => Promise<string | null>;
}

export interface LeanAiTranslateClient {
  generateJson: (prompt: string) => Promise<{
    text: string;
    promptTokens: number;
    outputTokens: number;
    thinkingTokens: number;
  }>;
}

const LOCALE_DISPLAY_EN: Record<string, string> = {
  'es-MX': 'Spanish',
  'es-ES': 'Spain Spanish',
  'es-US': 'Spanish',
  'fr-CA': 'Quebec French',
  'fr-FR': 'French',
  'en-CA': 'English',
  'en-US': 'English',
  'en-GB': 'British English',
  'zh-CN': 'Chinese',
  'zh-TW': 'Traditional Chinese',
  'ja-JP': 'Japanese',
  'ar-SA': 'Arabic',
  'ar-EG': 'Egyptian Arabic',
};

const LOCALE_DISPLAY_ES: Record<string, string> = {
  'es-MX': 'español',
  'es-ES': 'español de España',
  'es-US': 'español',
  'fr-CA': 'francés de Quebec',
  'fr-FR': 'francés',
  'en-CA': 'inglés',
  'en-US': 'inglés',
  'en-GB': 'inglés británico',
  'zh-CN': 'chino',
  'zh-TW': 'chino tradicional',
  'ja-JP': 'japonés',
  'ar-SA': 'árabe',
  'ar-EG': 'árabe egipcio',
};

function normalizeLookup(input: string): string {
  return (input || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[¿?¡!.,'"“”‘’()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface LocalPhraseEntry {
  /** Normalized source phrase variants */
  keys: string[];
  translations: Partial<Record<string, { text: string; transliteration?: string }>>;
}

/**
 * Tier 1: Curated local offline phrasebook ($0.00, <1ms).
 * Covers high-frequency greetings, travel phrases, and everyday expressions across
 * es-MX, en-CA, fr-CA (Quebec French), fr-FR, zh-CN, ja-JP, and ar-SA.
 */
const LOCAL_PHRASEBOOK: LocalPhraseEntry[] = [
  {
    keys: ['merry christmas', 'feliz navidad', 'joyeux noel'],
    translations: {
      'es-MX': { text: 'Feliz Navidad' },
      'es-ES': { text: 'Feliz Navidad' },
      'en-CA': { text: 'Merry Christmas' },
      'fr-CA': { text: 'Joyeux Noël' },
      'fr-FR': { text: 'Joyeux Noël' },
      'zh-CN': { text: '圣诞快乐', transliteration: 'Shèngdàn kuàilè' },
      'ja-JP': { text: 'メリークリスマス', transliteration: 'Merī Kurisumasu' },
      'ar-SA': { text: 'عيد ميلاد مجيد', transliteration: 'Eid Milad Majid' },
    },
  },
  {
    keys: ['happy new year', 'feliz ano nuevo', 'bonne annee'],
    translations: {
      'es-MX': { text: 'Feliz Año Nuevo' },
      'en-CA': { text: 'Happy New Year' },
      'fr-CA': { text: 'Bonne année' },
      'fr-FR': { text: 'Bonne année' },
      'zh-CN': { text: '新年快乐', transliteration: 'Xīnnián kuàilè' },
      'ja-JP': { text: 'あけましておめでとうございます', transliteration: 'Akemashite omedetō gozaimasu' },
      'ar-SA': { text: 'سنة جديدة سعيدة', transliteration: 'Sana jadida saida' },
    },
  },
  {
    keys: [
      'where can i find the subway',
      'where is the subway',
      'donde esta el metro',
      'donde puedo encontrar el metro',
      'ou est le metro',
    ],
    translations: {
      'es-MX': { text: '¿Dónde está el metro?' },
      'en-CA': { text: 'Where can I find the subway?' },
      'fr-CA': { text: 'Où est le métro ?' },
      'fr-FR': { text: 'Où est le métro ?' },
      'zh-CN': { text: '请问地铁在哪里？', transliteration: 'Qǐngwèn dìtiě zài nǎlǐ?' },
      'ja-JP': { text: '地下鉄はどこですか？', transliteration: 'Chikatetsu wa doko desu ka?' },
      'ar-SA': { text: 'أين أجد المترو؟', transliteration: 'Ayna ajid al-metro?' },
    },
  },
  {
    keys: [
      'no se hablar frances',
      'no hablo frances',
      'i dont speak french',
      'i do not speak french',
      'i cant speak french',
    ],
    translations: {
      'fr-CA': { text: 'Je ne parle pas français.' },
      'fr-FR': { text: 'Je ne parle pas français.' },
      'en-CA': { text: "I don't speak French." },
      'es-MX': { text: 'No sé hablar francés.' },
      'zh-CN': { text: '我不会说法语。', transliteration: 'Wǒ bù huì shuō Fǎyǔ.' },
      'ja-JP': { text: 'フランス語は話せません。', transliteration: 'Furansugo wa hanasemasen.' },
      'ar-SA': { text: 'لا أتحدث الفرنسية.', transliteration: 'La atahaddath al-faransiya.' },
    },
  },
  {
    keys: ['thank you', 'thanks', 'gracias', 'merci'],
    translations: {
      'es-MX': { text: 'Gracias' },
      'en-CA': { text: 'Thank you' },
      'fr-CA': { text: 'Merci beaucoup' },
      'fr-FR': { text: 'Merci' },
      'zh-CN': { text: '谢谢', transliteration: 'Xièxie' },
      'ja-JP': { text: 'ありがとうございます', transliteration: 'Arigatō gozaimasu' },
      'ar-SA': { text: 'شكراً', transliteration: 'Shukran' },
    },
  },
  {
    keys: ['where is the bathroom', 'where is the washroom', 'donde esta el bano', 'ou sont les toilettes'],
    translations: {
      'es-MX': { text: '¿Dónde está el baño?' },
      'en-CA': { text: 'Where is the washroom?' },
      'en-US': { text: 'Where is the restroom?' },
      'fr-CA': { text: 'Où sont les toilettes ?' },
      'fr-FR': { text: 'Où sont les toilettes ?' },
      'zh-CN': { text: '洗手间在哪里？', transliteration: 'Xǐshǒujiān zài nǎlǐ?' },
      'ja-JP': { text: 'トイレはどこですか？', transliteration: 'Toire wa doko desu ka?' },
      'ar-SA': { text: 'أين الحمام؟', transliteration: 'Ayna al-hammam?' },
    },
  },
  {
    keys: ['how much does this cost', 'how much is this', 'cuanto cuesta esto', 'combien ca coute'],
    translations: {
      'es-MX': { text: '¿Cuánto cuesta esto?' },
      'en-CA': { text: 'How much does this cost?' },
      'fr-CA': { text: 'Combien ça coûte ?' },
      'fr-FR': { text: 'Combien ça coûte ?' },
      'zh-CN': { text: '这个多少钱？', transliteration: 'Zhège duōshao qián?' },
      'ja-JP': { text: 'これはいくらですか？', transliteration: 'Kore wa ikura desu ka?' },
      'ar-SA': { text: 'بكم هذا؟', transliteration: 'Bikam hadha?' },
    },
  },
  {
    keys: ['excuse me', 'disculpe', 'perdon', 'excusez-moi'],
    translations: {
      'es-MX': { text: 'Disculpe' },
      'en-CA': { text: 'Excuse me' },
      'fr-CA': { text: 'Excusez-moi' },
      'fr-FR': { text: 'Excusez-moi' },
      'zh-CN': { text: '不好意思', transliteration: 'Bù hǎoyìsi' },
      'ja-JP': { text: 'すみません', transliteration: 'Sumimasen' },
      'ar-SA': { text: 'عفواً', transliteration: 'Afwan' },
    },
  },
];

interface LocalSlangEntry {
  keys: string[];
  meaningEn: string;
  meaningEs: string;
  exampleLang: string;
  exampleText?: string;
}

/**
 * Tier 1: Curated local slang & regional expression dictionary ($0.00, <1ms).
 * Includes Canadian English, Quebec French (fr-CA), and Mexican Spanish (es-MX) staples.
 */
const LOCAL_SLANG_DICTIONARY: LocalSlangEntry[] = [
  {
    keys: ['double double', 'a double double'],
    meaningEn: 'In Canadian slang (especially at Tim Hortons), a "double-double" is a coffee with two creams and two sugars.',
    meaningEs: 'En jerga canadiense (sobre todo en Tim Hortons), un "double-double" es un café con dos cremas y dos azúcares.',
    exampleLang: 'en-CA',
  },
  {
    keys: ['loonie', 'a loonie'],
    meaningEn: 'In Canadian slang, a "loonie" is the Canadian one-dollar coin, named after the loon bird on it.',
    meaningEs: 'En jerga canadiense, un "loonie" es la moneda de un dólar canadiense.',
    exampleLang: 'en-CA',
  },
  {
    keys: ['toonie', 'a toonie'],
    meaningEn: 'In Canadian slang, a "toonie" is the Canadian two-dollar coin.',
    meaningEs: 'En jerga canadiense, un "toonie" es la moneda de dos dólares canadienses.',
    exampleLang: 'en-CA',
  },
  {
    keys: ['tuque', 'toque', 'a tuque'],
    meaningEn: 'In Canadian English and Quebec French, a "tuque" is a warm knitted winter hat (beanie).',
    meaningEs: 'En Canadá y Quebec, una "tuque" es un gorro tejido de invierno.',
    exampleLang: 'en-CA',
  },
  {
    keys: ['depanneur', 'un depanneur', 'dep'],
    meaningEn: 'In Quebec French, a "dépanneur" (or "dep") is a neighborhood convenience store or corner store.',
    meaningEs: 'En francés de Quebec, un "dépanneur" es una tienda de conveniencia o tiendita de la esquina.',
    exampleLang: 'fr-CA',
    exampleText: 'dépanneur',
  },
  {
    keys: ['cest correct', 'c est correct'],
    meaningEn: 'In Quebec French, "c\'est correct" means "it\'s fine", "no problem", or "that\'s okay".',
    meaningEs: 'En francés de Quebec, "c\'est correct" significa "está bien" o "no hay problema".',
    exampleLang: 'fr-CA',
    exampleText: "C'est correct.",
  },
  {
    keys: ['char', 'mon char', 'un char'],
    meaningEn: 'In Quebec French slang, "char" means a car (instead of "voiture").',
    meaningEs: 'En francés de Quebec, "char" significa coche o carro (en vez de "voiture").',
    exampleLang: 'fr-CA',
    exampleText: 'mon char',
  },
  {
    keys: ['chido', 'que chido'],
    meaningEn: 'In Mexican Spanish slang, "chido" means cool, great, or awesome.',
    meaningEs: 'En español de México, "chido" significa genial, padre o muy bueno.',
    exampleLang: 'es-MX',
    exampleText: 'qué chido',
  },
  {
    keys: ['ahorita'],
    meaningEn: 'In Mexican Spanish, "ahorita" literally means "right now", though in context it can mean soon or in a little while.',
    meaningEs: 'En español de México, "ahorita" significa ahora mismo o en un momento, según el contexto.',
    exampleLang: 'es-MX',
    exampleText: 'ahorita',
  },
];

interface LocalGrammarEntry {
  phraseKeys: string[];
  targetLang: string;
  replyEn: string;
  replyEs: string;
  correctedText: string;
}

const LOCAL_GRAMMAR_CHECKS: LocalGrammarEntry[] = [
  {
    phraseKeys: ['what is my length', 'whats my length', 'what is your length'],
    targetLang: 'en-CA',
    replyEn: 'No, "length" is for objects. For a person\'s height, say: "How tall am I?"',
    replyEs: 'No, "length" es para objetos. Para preguntar tu estatura en inglés, se dice: "How tall am I?"',
    correctedText: 'How tall am I?',
  },
  {
    phraseKeys: ['i have 20 years', 'i have 25 years', 'i have 30 years', 'how many years do you have'],
    targetLang: 'en-CA',
    replyEn: 'In English, use "to be" for age instead of "have". Say: "I am ... years old" or "How old are you?"',
    replyEs: 'En inglés se usa "to be" para la edad, no "have". Di: "I am ... years old" o "How old are you?"',
    correctedText: 'How old are you?',
  },
];

/**
 * Tier 2: Free keyless HTTP Machine Translation via MyMemory public API ($0.00).
 * Anonymous free quota is ~5,000 chars/day — ideal for quick occasional smartwatch queries.
 */
export class MyMemoryFreeTranslateProvider implements FreeTranslateProvider {
  async translate(text: string, sourceLang: string, targetLang: string): Promise<string | null> {
    const src = sourceLang.split('-')[0].toLowerCase() || 'en';
    const tgt = targetLang.toLowerCase().startsWith('zh')
      ? 'zh-CN'
      : targetLang.split('-')[0].toLowerCase();

    if (src === tgt) return text;

    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(
      `${src}|${tgt}`
    )}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        responseStatus?: number;
        responseData?: { translatedText?: string };
      };
      if (data.responseStatus && data.responseStatus !== 200) return null;
      const translated = (data.responseData?.translatedText || '').trim();
      if (!translated || /^MYMEMORY WARNING/i.test(translated)) return null;
      return translated;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Deterministic text fast-path parser for common translation, slang meaning, and grammar check queries.
 * Works for English and Spanish queries on /api/text-turn to avoid full LLM agent overhead.
 */
export function tryParseDirectTranslationQuery(
  rawQuery: string,
  defaults: { defaultFrench?: string; defaultSpanish?: string; defaultEnglish?: string } = {}
): SmartTranslateParams | null {
  const q = (rawQuery || '').trim();
  if (!q || q.length < 8) return null;

  const responseLang = detectTextLocale(q, defaults);

  // 1. Grammar check (Spanish): "está bien dicho "X" en inglés si quiero decir "Y""
  const esGrammar =
    /^(?:¿\s*)?(?:est[aá]\s+bien\s+dicho|se\s+dice\s+bien|es\s+correcto\s+decir)\s+["'“](.+?)["'”]\s+en\s+([a-záéíóúñ\s-]+?)(?:,?\s+si\s+quiero\s+decir\s+["'“]?(.+?)["'”]?)?[?？]?$/i.exec(
      q
    );
  if (esGrammar) {
    return {
      mode: 'grammar_check',
      text: esGrammar[1].trim(),
      targetLang: resolveLocale(esGrammar[2].trim(), defaults),
      intendedMeaning: esGrammar[3]?.trim(),
      responseLang,
    };
  }

  // 2. Grammar check (English): "is it correct to say "X" in French if I mean "Y""
  const enGrammar =
    /^(?:is\s+it\s+(?:correct|right|natural)\s+to\s+say)\s+["'“](.+?)["'”]\s+in\s+([a-z\s-]+?)(?:,?\s+(?:if|when)\s+i\s+(?:mean|want\s+to\s+say)\s+["'“]?(.+?)["'”]?)?[?？]?$/i.exec(
      q
    );
  if (enGrammar) {
    return {
      mode: 'grammar_check',
      text: enGrammar[1].trim(),
      targetLang: resolveLocale(enGrammar[2].trim(), defaults),
      intendedMeaning: enGrammar[3]?.trim(),
      responseLang,
    };
  }

  // 3. Meaning / slang (English): "what does "a double double" mean in Canadian slang?"
  const enMeaning =
    /^what\s+does\s+["'“]?(.+?)["'”]?\s+mean(?:\s+in\s+([a-z\s-]+?))?[?？]?$/i.exec(q);
  if (enMeaning) {
    const context = enMeaning[2]?.trim();
    return {
      mode: 'meaning',
      text: enMeaning[1].trim(),
      regionOrContext: context,
      targetLang: context ? resolveLocale(context, defaults) : responseLang,
      responseLang,
    };
  }

  // 4. Meaning / slang (Spanish): "¿qué significa "a double double" en jerga canadiense?"
  const esMeaning =
    /^(?:¿\s*)?qu[eé]\s+significa\s+["'“]?(.+?)["'”]?(?:\s+en\s+([a-záéíóúñ\s-]+?))?[?？]?$/i.exec(q);
  if (esMeaning) {
    const context = esMeaning[2]?.trim();
    return {
      mode: 'meaning',
      text: esMeaning[1].trim(),
      regionOrContext: context,
      targetLang: context ? resolveLocale(context, defaults) : responseLang,
      responseLang,
    };
  }

  // 5. Direct translation (English): "how to say / how can I say / translate "X" in/to <lang>"
  const enTranslate =
    /^(?:how\s+(?:to|do\s+you|can\s+i|do\s+i)\s+say|translate)\s+["'“]?(.+?)["'”]?\s+(?:in|to|into)\s+([a-z\s-]+?)[?？]?$/i.exec(
      q
    );
  if (enTranslate) {
    return {
      mode: 'translate',
      text: enTranslate[1].trim(),
      targetLang: resolveLocale(enTranslate[2].trim(), defaults),
      responseLang,
    };
  }

  // 6. Direct translation (Spanish): "cómo puedo decir / cómo se dice / traduce "X" en/al <lang>"
  const esTranslate =
    /^(?:¿\s*)?(?:c[oó]mo\s+(?:puedo\s+decir|se\s+dice|digo)|traduce)\s+["'“]?(.+?)["'”]?\s+(?:en|al|a)\s+([a-záéíóúñ\s-]+?)[?？]?$/i.exec(
      q
    );
  if (esTranslate) {
    return {
      mode: 'translate',
      text: esTranslate[1].trim(),
      targetLang: resolveLocale(esTranslate[2].trim(), defaults),
      responseLang,
    };
  }

  return null;
}

export class SmartTranslateService {
  private genaiClient: GoogleGenAI | null;
  private freeProvider: FreeTranslateProvider;
  private leanAiClient: LeanAiTranslateClient | null;

  constructor(
    private config: AppConfig,
    private store: AppStore,
    private usageTracker: UsageTracker,
    private logger: Logger,
    injectedFreeProvider?: FreeTranslateProvider,
    injectedLeanAiClient?: LeanAiTranslateClient
  ) {
    this.freeProvider = injectedFreeProvider ?? new MyMemoryFreeTranslateProvider();
    this.genaiClient = this.config.geminiApiKey
      ? new GoogleGenAI({ apiKey: this.config.geminiApiKey })
      : null;

    if (injectedLeanAiClient) {
      this.leanAiClient = injectedLeanAiClient;
    } else if (this.genaiClient) {
      const ai = this.genaiClient;
      const model = this.config.geminiModel;
      this.leanAiClient = {
        generateJson: async (prompt: string) => {
          const response = await ai.models.generateContent({
            model,
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            config: {
              temperature: 0.2,
              maxOutputTokens: 180,
              thinkingConfig: { thinkingBudget: 0 },
              responseMimeType: 'application/json',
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
      this.leanAiClient = null;
    }
  }

  private getDefaults() {
    return {
      defaultFrench: this.config.translateDefaultFrench,
      defaultSpanish: this.config.translateDefaultSpanish,
      defaultEnglish: this.config.translateDefaultEnglish,
    };
  }

  async handle(
    params: SmartTranslateParams,
    ctx: { traceId: string; sessionId: string }
  ): Promise<SmartTranslateResult> {
    const defaults = this.getDefaults();
    const mode: SmartTranslateMode = params.mode || 'translate';
    const rawText = (params.text || '').trim();
    const responseLang = resolveLocale(
      params.responseLang || detectTextLocale(rawText, defaults),
      defaults
    );
    const sourceLang = resolveLocale(
      params.sourceLang || detectTextLocale(rawText, defaults),
      defaults
    );
    const targetLang = resolveLocale(params.targetLang || responseLang, defaults);

    const cacheKey = `smart_translate:${mode}:${sourceLang}:${targetLang}:${responseLang}:${normalizeLookup(
      rawText
    )}:${normalizeLookup(params.intendedMeaning || '')}:${normalizeLookup(params.regionOrContext || '')}:${
      params.register || ''
    }`;

    // TIER 1A: Persistent SQLite cache ($0.00, 30-day TTL)
    if (this.config.cacheEnabled) {
      const cached = this.store.getCache<SmartTranslateResult>(cacheKey);
      if (cached && cached.replyText) {
        this.usageTracker.recordCacheHit({
          traceId: ctx.traceId,
          sessionId: ctx.sessionId,
          source: 'smart_translate:sqlite_cache',
          detail: `${mode}:${targetLang}`,
        });
        return { ...cached, sourceTier: 'sqlite_cache', directReturn: true };
      }
    }

    // TIER 1B: Curated offline phrasebook / slang / grammar table ($0.00, <1ms)
    const localResult = this.tryLocalLookup({
      mode,
      text: rawText,
      sourceLang,
      targetLang,
      responseLang,
    });
    if (localResult) {
      this.usageTracker.recordCacheHit({
        traceId: ctx.traceId,
        sessionId: ctx.sessionId,
        source: 'smart_translate:local_phrasebook',
        detail: `${mode}:${targetLang}`,
      });
      return localResult;
    }

    // TIER 2: Free keyless 3rd-party HTTP MT (MyMemory, $0.00) for literal translations
    // Skip for slang/meaning/grammar_check where nuance is required
    if (mode === 'translate' && this.config.translateFreeApiEnabled && params.register !== 'slang') {
      const start = Date.now();
      const translated = await this.freeProvider.translate(rawText, sourceLang, targetLang);
      if (translated) {
        const result = this.buildTranslationReply({
          sourceTier: 'mymemory_free',
          sourceLang,
          targetLang,
          responseLang,
          translatedText: translated,
        });
        this.usageTracker.recordToolCall({
          traceId: ctx.traceId,
          sessionId: ctx.sessionId,
          toolName: 'smart_translate:mymemory_free',
          latencyMs: Date.now() - start,
          status: 'ok',
          detail: `${sourceLang}->${targetLang}`,
        });
        this.saveToCache(cacheKey, result);
        return result;
      }
    }

    // TIER 3: Budget-gated lean Gemini 3.5 Flash-Lite query (ONLY paid provider allowed)
    return this.runLeanGeminiFallback(
      {
        mode,
        text: rawText,
        sourceLang,
        targetLang,
        responseLang,
        intendedMeaning: params.intendedMeaning,
        regionOrContext: params.regionOrContext,
        register: params.register,
      },
      cacheKey,
      ctx
    );
  }

  private tryLocalLookup(params: {
    mode: SmartTranslateMode;
    text: string;
    sourceLang: string;
    targetLang: string;
    responseLang: string;
  }): SmartTranslateResult | null {
    const norm = normalizeLookup(params.text);
    const isSpanishReply = params.responseLang.toLowerCase().startsWith('es');

    if (params.mode === 'translate') {
      const match = LOCAL_PHRASEBOOK.find((entry) => entry.keys.includes(norm));
      if (match) {
        const targetEntry = match.translations[params.targetLang];
        if (targetEntry) {
          return this.buildTranslationReply({
            sourceTier: 'local_phrasebook',
            sourceLang: params.sourceLang,
            targetLang: params.targetLang,
            responseLang: params.responseLang,
            translatedText: targetEntry.text,
            transliteration: targetEntry.transliteration,
          });
        }
      }
    }

    if (params.mode === 'meaning') {
      const slang = LOCAL_SLANG_DICTIONARY.find((entry) => entry.keys.includes(norm));
      if (slang) {
        const replyText = isSpanishReply ? slang.meaningEs : slang.meaningEn;
        const speechSegments: SpeechSegment[] = [{ lang: params.responseLang, text: replyText }];
        return {
          mode: 'meaning',
          sourceTier: 'local_phrasebook',
          sourceLang: params.sourceLang,
          targetLang: params.targetLang,
          responseLang: params.responseLang,
          replyText,
          speechSegments,
          directReturn: true,
        };
      }
    }

    if (params.mode === 'grammar_check') {
      const grammar = LOCAL_GRAMMAR_CHECKS.find((entry) => entry.phraseKeys.includes(norm));
      if (grammar) {
        const replyText = isSpanishReply ? grammar.replyEs : grammar.replyEn;
        const intro = isSpanishReply
          ? 'No, en inglés natural se dice:'
          : 'Not quite. Naturally you would say:';
        const speechSegments: SpeechSegment[] =
          params.responseLang.split('-')[0] === grammar.targetLang.split('-')[0]
            ? [{ lang: params.responseLang, text: replyText }]
            : [
                { lang: params.responseLang, text: intro },
                { lang: grammar.targetLang, text: grammar.correctedText },
              ];
        return {
          mode: 'grammar_check',
          sourceTier: 'local_phrasebook',
          sourceLang: params.sourceLang,
          targetLang: grammar.targetLang,
          responseLang: params.responseLang,
          translatedText: grammar.correctedText,
          replyText,
          speechSegments,
          directReturn: true,
        };
      }
    }

    return null;
  }

  private buildTranslationReply(params: {
    sourceTier: SmartTranslateResult['sourceTier'];
    sourceLang: string;
    targetLang: string;
    responseLang: string;
    translatedText: string;
    transliteration?: string;
  }): SmartTranslateResult {
    const isSpanishReply = params.responseLang.toLowerCase().startsWith('es');
    const langLabel = isSpanishReply
      ? LOCALE_DISPLAY_ES[params.targetLang] || params.targetLang
      : LOCALE_DISPLAY_EN[params.targetLang] || params.targetLang;

    const intro = isSpanishReply ? `En ${langLabel} se dice:` : `In ${langLabel}, say:`;
    const displayTarget = params.transliteration
      ? `${params.translatedText} (${params.transliteration})`
      : params.translatedText;
    const replyText = `${intro} ${displayTarget}`;

    const speechSegments: SpeechSegment[] = [
      { lang: params.responseLang, text: intro },
      { lang: params.targetLang, text: params.translatedText },
    ];

    return {
      mode: 'translate',
      sourceTier: params.sourceTier,
      sourceLang: params.sourceLang,
      targetLang: params.targetLang,
      responseLang: params.responseLang,
      translatedText: params.translatedText,
      transliteration: params.transliteration,
      replyText,
      speechSegments,
      directReturn: true,
    };
  }

  private async runLeanGeminiFallback(
    params: {
      mode: SmartTranslateMode;
      text: string;
      sourceLang: string;
      targetLang: string;
      responseLang: string;
      intendedMeaning?: string;
      regionOrContext?: string;
      register?: string;
    },
    cacheKey: string,
    ctx: { traceId: string; sessionId: string }
  ): Promise<SmartTranslateResult> {
    const budget = this.usageTracker.checkBudget(ctx.traceId, ctx.sessionId);
    if (!budget.allowed) {
      const msg = budget.reason || 'Budget limit reached.';
      return {
        mode: params.mode,
        sourceTier: 'gemini_lite',
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        responseLang: params.responseLang,
        replyText: msg,
        speechSegments: [{ lang: params.responseLang, text: msg }],
        directReturn: true,
      };
    }

    if (!this.leanAiClient) {
      const msg = 'Gemini API key is not configured for nuanced language lookup.';
      return {
        mode: params.mode,
        sourceTier: 'gemini_lite',
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        responseLang: params.responseLang,
        replyText: msg,
        speechSegments: [{ lang: params.responseLang, text: msg }],
        directReturn: true,
      };
    }

    const prompt = `You are a concise multilingual language coach for a smartwatch.
Task mode: ${params.mode}
Input phrase: "${params.text}"
Source locale: ${params.sourceLang}
Target locale: ${params.targetLang} (use Quebec French for fr-CA, Mexican Spanish for es-MX)
Reply explanation language: ${params.responseLang}
${params.intendedMeaning ? `User intended meaning: "${params.intendedMeaning}"` : ''}
${params.regionOrContext ? `Region/context: "${params.regionOrContext}"` : ''}
${params.register ? `Register: ${params.register}` : ''}

Return ONLY valid JSON with these fields:
{
  "replyText": "1-2 short watch-friendly sentences in ${params.responseLang}, including target phrase and romanization/pinyin if zh-CN/ja-JP/ar-SA",
  "translatedText": "the exact target phrase in ${params.targetLang} (or empty string if meaning-only)",
  "transliteration": "pinyin/romaji/transliteration if applicable, else empty string",
  "speechSegments": [
    { "lang": "${params.responseLang}", "text": "short spoken explanation or intro" },
    { "lang": "${params.targetLang}", "text": "exact target phrase to pronounce natively" }
  ]
}`;

    const start = Date.now();
    try {
      const aiRes = await this.leanAiClient.generateJson(prompt);
      this.usageTracker.recordGeminiCall({
        traceId: ctx.traceId,
        sessionId: ctx.sessionId,
        model: this.config.geminiModel,
        promptTokens: aiRes.promptTokens,
        outputTokens: aiRes.outputTokens,
        thinkingTokens: aiRes.thinkingTokens,
        latencyMs: Date.now() - start,
        status: 'ok',
        detail: `smart_translate:${params.mode}:${params.targetLang}`,
      });

      const parsed = JSON.parse(aiRes.text) as {
        replyText?: string;
        translatedText?: string;
        transliteration?: string;
        speechSegments?: SpeechSegment[];
      };

      const replyText = (parsed.replyText || parsed.translatedText || 'Done.').trim();
      const speechSegments =
        Array.isArray(parsed.speechSegments) && parsed.speechSegments.length > 0
          ? parsed.speechSegments.filter((s) => s && typeof s.text === 'string' && s.text.trim())
          : [{ lang: params.responseLang, text: replyText }];

      const result: SmartTranslateResult = {
        mode: params.mode,
        sourceTier: 'gemini_lite',
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        responseLang: params.responseLang,
        translatedText: parsed.translatedText || undefined,
        transliteration: parsed.transliteration || undefined,
        replyText,
        speechSegments,
        directReturn: true,
      };

      this.saveToCache(cacheKey, result);
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn('Lean Gemini smart_translate fallback failed', {
        trace_id: ctx.traceId,
        error: msg,
      });
      this.usageTracker.recordGeminiCall({
        traceId: ctx.traceId,
        sessionId: ctx.sessionId,
        model: this.config.geminiModel,
        promptTokens: 0,
        outputTokens: 0,
        latencyMs: Date.now() - start,
        status: 'error',
        detail: `smart_translate_error:${msg}`,
      });
      const fallbackText = `Sorry, I couldn't complete that translation right now.`;
      return {
        mode: params.mode,
        sourceTier: 'gemini_lite',
        sourceLang: params.sourceLang,
        targetLang: params.targetLang,
        responseLang: params.responseLang,
        replyText: fallbackText,
        speechSegments: [{ lang: params.responseLang, text: fallbackText }],
        directReturn: true,
      };
    }
  }

  private saveToCache(cacheKey: string, result: SmartTranslateResult): void {
    if (!this.config.cacheEnabled) return;
    this.store.setCache(cacheKey, 'smart_translate', result, this.config.translateCacheTtlSec);
  }
}
