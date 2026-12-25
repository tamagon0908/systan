/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type TranslationDirection = 'en_to_ja' | 'ja_to_en';
export type TranslationEngine = 'chrome_ai' | 'server_ai' | 'dictionary_ai' | 'local_vocab';
export type ChromeTranslatorStatus =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable'
  | 'unsupported';

export interface LocalVocabEntry {
  word: string;
  meaning: string;
  partOfSpeech: string;
  example: string;
  exampleTranslation: string;
}

export interface WordTranslationResult {
  translatedText: string;
  partOfSpeech: string;
  example: string;
  exampleTranslation: string;
  engine: TranslationEngine;
}

export interface BulkTranslationItemInput {
  text: string;
  direction: TranslationDirection;
}

interface DownloadProgressEventLike {
  loaded?: number;
  total?: number;
}

interface MonitorLike {
  addEventListener: (
    type: 'downloadprogress',
    listener: (event: DownloadProgressEventLike) => void
  ) => void;
}

interface BrowserTranslatorInstance {
  translate: (input: string, options?: { signal?: AbortSignal }) => Promise<string>;
  destroy?: () => void;
}

interface ModernTranslatorGlobal {
  availability: (options: {
    sourceLanguage: string;
    targetLanguage: string;
  }) => Promise<'available' | 'downloadable' | 'downloading' | 'unavailable'>;
  create: (options: {
    sourceLanguage: string;
    targetLanguage: string;
    signal?: AbortSignal;
    monitor?: (monitor: MonitorLike) => void;
  }) => Promise<BrowserTranslatorInstance>;
}

interface LegacyAiTranslatorGlobal {
  capabilities?: () => Promise<{
    available?: 'readily' | 'after-download' | 'no';
    languagePairAvailable?: (
      sourceLanguage: string,
      targetLanguage: string
    ) => 'readily' | 'after-download' | 'no';
  }>;
  create: (options: {
    sourceLanguage: string;
    targetLanguage: string;
    signal?: AbortSignal;
    monitor?: (monitor: MonitorLike) => void;
  }) => Promise<BrowserTranslatorInstance>;
}

interface LegacyTranslationGlobal {
  canTranslate?: (options: {
    sourceLanguage: string;
    targetLanguage: string;
  }) => Promise<'readily' | 'after-download' | 'no'>;
  createTranslator: (options: {
    sourceLanguage: string;
    targetLanguage: string;
    signal?: AbortSignal;
    monitor?: (monitor: MonitorLike) => void;
  }) => Promise<BrowserTranslatorInstance>;
}

const translatorCache = new Map<string, Promise<BrowserTranslatorInstance>>();
const translationResultCache = new Map<string, WordTranslationResult>();
const ALLOWED_POS = new Set(['動詞', '名詞', '形容詞', '副詞', 'その他']);

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function withPromiseTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`${label}_TIMEOUT`)), ms);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function setResultCache(
  text: string,
  direction: TranslationDirection,
  result: WordTranslationResult
): void {
  const key = `${direction}:${text.trim().toLowerCase()}`;
  if (translationResultCache.size >= 300) {
    const oldestKey = translationResultCache.keys().next().value;
    if (oldestKey) translationResultCache.delete(oldestKey);
  }
  translationResultCache.set(key, result);
}

function getResultCache(
  text: string,
  direction: TranslationDirection
): WordTranslationResult | null {
  return translationResultCache.get(`${direction}:${text.trim().toLowerCase()}`) || null;
}

function getModernTranslator(): ModernTranslatorGlobal | null {
  const g = globalThis as unknown as { Translator?: ModernTranslatorGlobal };
  if (
    g.Translator &&
    typeof g.Translator.availability === 'function' &&
    typeof g.Translator.create === 'function'
  ) {
    return g.Translator;
  }
  return null;
}

function getLegacyAiTranslator(): LegacyAiTranslatorGlobal | null {
  const g = globalThis as unknown as { ai?: { translator?: LegacyAiTranslatorGlobal } };
  if (g.ai?.translator && typeof g.ai.translator.create === 'function') {
    return g.ai.translator;
  }
  return null;
}

function getLegacyTranslationApi(): LegacyTranslationGlobal | null {
  const g = globalThis as unknown as { translation?: LegacyTranslationGlobal };
  if (g.translation && typeof g.translation.createTranslator === 'function') {
    return g.translation;
  }
  return null;
}

function directionToLanguages(direction: TranslationDirection): {
  sourceLanguage: string;
  targetLanguage: string;
} {
  return direction === 'en_to_ja'
    ? { sourceLanguage: 'en', targetLanguage: 'ja' }
    : { sourceLanguage: 'ja', targetLanguage: 'en' };
}

function mapLegacyAvailability(
  val: string | undefined
): ChromeTranslatorStatus {
  if (val === 'readily') return 'available';
  if (val === 'after-download') return 'downloadable';
  if (val === 'no') return 'unavailable';
  return 'unsupported';
}

export async function getChromeTranslatorStatus(
  direction: TranslationDirection = 'en_to_ja'
): Promise<ChromeTranslatorStatus> {
  const { sourceLanguage, targetLanguage } = directionToLanguages(direction);

  try {
    const modern = getModernTranslator();
    if (modern) {
      const status = await modern.availability({ sourceLanguage, targetLanguage });
      return status;
    }

    const legacyAi = getLegacyAiTranslator();
    if (legacyAi) {
      if (typeof legacyAi.capabilities === 'function') {
        const caps = await legacyAi.capabilities();
        const pairStatus = caps.languagePairAvailable
          ? caps.languagePairAvailable(sourceLanguage, targetLanguage)
          : caps.available;
        return mapLegacyAvailability(pairStatus);
      }
      return 'downloadable';
    }

    const legacyTranslation = getLegacyTranslationApi();
    if (legacyTranslation) {
      if (typeof legacyTranslation.canTranslate === 'function') {
        const pairStatus = await legacyTranslation.canTranslate({
          sourceLanguage,
          targetLanguage,
        });
        return mapLegacyAvailability(pairStatus);
      }
      return 'downloadable';
    }
  } catch {
    return 'unavailable';
  }

  return 'unsupported';
}

export async function getChromePairAvailability(): Promise<{
  enToJa: ChromeTranslatorStatus;
  jaToEn: ChromeTranslatorStatus;
  summary: ChromeTranslatorStatus;
}> {
  const [enToJa, jaToEn] = await Promise.all([
    getChromeTranslatorStatus('en_to_ja'),
    getChromeTranslatorStatus('ja_to_en'),
  ]);

  let summary: ChromeTranslatorStatus = 'unsupported';
  if (enToJa === 'available' && jaToEn === 'available') {
    summary = 'available';
  } else if (enToJa === 'downloading' || jaToEn === 'downloading') {
    summary = 'downloading';
  } else if (
    enToJa === 'available' ||
    jaToEn === 'available' ||
    enToJa === 'downloadable' ||
    jaToEn === 'downloadable'
  ) {
    summary = 'downloadable';
  } else if (enToJa === 'unavailable' || jaToEn === 'unavailable') {
    summary = 'unavailable';
  }

  return { enToJa, jaToEn, summary };
}

/**
 * NOTE: Never bind a per-request AbortSignal to Chrome's Translator.create(...) or
 * cached translator.translate(...). Aborting that signal permanently destroys Chrome's
 * underlying Translator session, which causes the 2nd+ translation to fail until page reload.
 */
export async function ensureChromeTranslator(
  direction: TranslationDirection,
  options?: {
    signal?: AbortSignal;
    onProgress?: (percent: number | null) => void;
    forceRecreate?: boolean;
  }
): Promise<BrowserTranslatorInstance> {
  throwIfAborted(options?.signal);

  const { sourceLanguage, targetLanguage } = directionToLanguages(direction);
  const cacheKey = `${sourceLanguage}->${targetLanguage}`;

  if (options?.forceRecreate) {
    const prevPromise = translatorCache.get(cacheKey);
    translatorCache.delete(cacheKey);
    if (prevPromise) {
      prevPromise
        .then((inst) => {
          try {
            inst.destroy?.();
          } catch {
            // Ignore cleanup errors
          }
        })
        .catch(() => undefined);
    }
  }

  const existing = translatorCache.get(cacheKey);
  if (existing) {
    try {
      return await raceWithAbort(existing, options?.signal);
    } catch (err) {
      if (options?.signal?.aborted) {
        throw err;
      }
      translatorCache.delete(cacheKey);
    }
  }

  const monitorHandler = (m: MonitorLike) => {
    options?.onProgress?.(0);
    m.addEventListener('downloadprogress', (e) => {
      if (typeof e.loaded === 'number' && typeof e.total === 'number' && e.total > 0) {
        const pct = Math.min(100, Math.max(0, Math.round((e.loaded / e.total) * 100)));
        options?.onProgress?.(pct);
      } else {
        options?.onProgress?.(null);
      }
    });
  };

  const createPromise = (async (): Promise<BrowserTranslatorInstance> => {
    const modern = getModernTranslator();
    if (modern) {
      const avail = await modern.availability({ sourceLanguage, targetLanguage });
      if (avail === 'unavailable') {
        throw new Error('CHROME_AI_UNAVAILABLE');
      }
      return modern.create({
        sourceLanguage,
        targetLanguage,
        monitor: monitorHandler,
      });
    }

    const legacyAi = getLegacyAiTranslator();
    if (legacyAi) {
      return legacyAi.create({
        sourceLanguage,
        targetLanguage,
        monitor: monitorHandler,
      });
    }

    const legacyTranslation = getLegacyTranslationApi();
    if (legacyTranslation) {
      return legacyTranslation.createTranslator({
        sourceLanguage,
        targetLanguage,
        monitor: monitorHandler,
      });
    }

    throw new Error('CHROME_AI_UNSUPPORTED');
  })();

  translatorCache.set(cacheKey, createPromise);

  createPromise.catch(() => {
    if (translatorCache.get(cacheKey) === createPromise) {
      translatorCache.delete(cacheKey);
    }
  });

  return raceWithAbort(createPromise, options?.signal);
}

export async function prepareChromeTranslators(
  onProgress?: (percent: number | null) => void
): Promise<{ enToJa: ChromeTranslatorStatus; jaToEn: ChromeTranslatorStatus }> {
  let enOk = false;
  let jaOk = false;

  try {
    await ensureChromeTranslator('en_to_ja', { onProgress });
    enOk = true;
  } catch {
    enOk = false;
  }

  try {
    await ensureChromeTranslator('ja_to_en', { onProgress });
    jaOk = true;
  } catch {
    jaOk = false;
  }

  if (!enOk && !jaOk) {
    throw new Error('CHROME_AI_PREPARE_FAILED');
  }

  const pair = await getChromePairAvailability();
  return { enToJa: pair.enToJa, jaToEn: pair.jaToEn };
}

function guessPartOfSpeech(
  englishWord: string,
  japaneseMeaning: string,
  fallback = 'その他'
): string {
  const en = englishWord.trim().toLowerCase();
  const ja = japaneseMeaning.trim();
  if (ja.startsWith('〜を') || ja.startsWith('～を') || /[するるくぐすつぬぶむう]$/.test(ja)) {
    if (/[いきしちにひみり]/.test(ja.slice(-2, -1)) || ja.endsWith('する')) {
      return '動詞';
    }
  }
  if (ja.endsWith('な') || ja.endsWith('い') || ja.endsWith('的')) {
    if (/^(?:.*(?:ous|ful|less|able|ible|ive|ic|al|ant|ent))$/i.test(en)) {
      return '形容詞';
    }
  }
  if (en.endsWith('ly') || ja.endsWith('に')) {
    if (en.endsWith('ly')) return '副詞';
  }
  if (en.endsWith('tion') || en.endsWith('ment') || en.endsWith('ness') || en.endsWith('ity')) {
    return '名詞';
  }
  return fallback;
}

function mapExternalPos(raw: string | undefined): string {
  const lower = (raw || '').toLowerCase();
  if (lower.includes('verb')) return '動詞';
  if (lower.includes('noun')) return '名詞';
  if (lower.includes('adj')) return '形容詞';
  if (lower.includes('adv')) return '副詞';
  return 'その他';
}

function findClientLocalVocabMatch(
  text: string,
  direction: TranslationDirection,
  localWords?: LocalVocabEntry[]
): WordTranslationResult | null {
  if (!localWords || localWords.length === 0) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (direction === 'en_to_ja') {
    const lower = trimmed.toLowerCase();
    const match = localWords.find((w) => w.word.trim().toLowerCase() === lower);
    if (!match) return null;
    return {
      translatedText: match.meaning.trim(),
      partOfSpeech: ALLOWED_POS.has(match.partOfSpeech) ? match.partOfSpeech : 'その他',
      example: match.example || '',
      exampleTranslation: match.exampleTranslation || '',
      engine: 'local_vocab',
    };
  }

  const normalizedJa = trimmed.replace(/^[〜～]\s*/, '').trim();
  const match = localWords.find((w) => {
    const full = w.meaning.trim();
    if (full === trimmed || full === normalizedJa) return true;
    return full.split(/[、,・/／;；]+/).some((seg) => {
      const cleanSeg = seg.replace(/^[〜～]\s*/, '').trim();
      return cleanSeg === trimmed || cleanSeg === normalizedJa;
    });
  });

  if (!match) return null;
  return {
    translatedText: match.word.trim(),
    partOfSpeech: ALLOWED_POS.has(match.partOfSpeech) ? match.partOfSpeech : 'その他',
    example: match.example || '',
    exampleTranslation: match.exampleTranslation || '',
    engine: 'local_vocab',
  };
}

async function runChromeTranslateWithRecovery(
  text: string,
  direction: TranslationDirection,
  options?: {
    signal?: AbortSignal;
    onProgress?: (percent: number | null) => void;
    allowCreateOnDownloadable?: boolean;
  }
): Promise<string | null> {
  throwIfAborted(options?.signal);

  const status = await raceWithAbort(getChromeTranslatorStatus(direction), options?.signal);
  if (status === 'unsupported' || status === 'unavailable') {
    return null;
  }
  if (
    (status === 'downloadable' || status === 'downloading') &&
    options?.allowCreateOnDownloadable === false
  ) {
    return null;
  }

  const { sourceLanguage, targetLanguage } = directionToLanguages(direction);
  const cacheKey = `${sourceLanguage}->${targetLanguage}`;

  const invokeOnce = async (forceRecreate: boolean): Promise<string> => {
    const translator = await ensureChromeTranslator(direction, {
      signal: options?.signal,
      onProgress: options?.onProgress,
      forceRecreate,
    });
    const rawTranslated = await raceWithAbort(
      withPromiseTimeout(translator.translate(text), 8000, 'CHROME_TRANSLATE'),
      options?.signal
    );
    return rawTranslated.trim();
  };

  try {
    const first = await invokeOnce(false);
    if (first) return first;
  } catch (err) {
    if (options?.signal?.aborted) {
      throw err;
    }
    // Evict potentially broken/evicted Chrome Translator instance before retrying once
    translatorCache.delete(cacheKey);
    try {
      const nextStatus = await raceWithAbort(getChromeTranslatorStatus(direction), options?.signal);
      if (nextStatus === 'available') {
        const retried = await invokeOnce(true);
        if (retried) return retried;
      }
    } catch (retryErr) {
      if (options?.signal?.aborted) {
        throw retryErr;
      }
    }
    return null;
  }

  return null;
}

async function translateViaChromeAi(
  text: string,
  direction: TranslationDirection,
  options?: {
    signal?: AbortSignal;
    onProgress?: (percent: number | null) => void;
    allowCreateOnDownloadable?: boolean;
  }
): Promise<WordTranslationResult | null> {
  const translatedText = await runChromeTranslateWithRecovery(text, direction, options);
  if (!translatedText) return null;

  const en = direction === 'en_to_ja' ? text : translatedText;
  const ja = direction === 'en_to_ja' ? translatedText : text;

  return {
    translatedText,
    partOfSpeech: guessPartOfSpeech(en, ja, 'その他'),
    example: '',
    exampleTranslation: '',
    engine: 'chrome_ai',
  };
}

function createRequestSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(new Error('REQUEST_TIMEOUT')), timeoutMs);

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason || new DOMException('Aborted', 'AbortError'));
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      window.clearTimeout(timer);
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    },
  };
}

function normalizeServerEngine(raw: unknown): TranslationEngine {
  if (raw === 'local_vocab' || raw === 'dictionary_ai' || raw === 'server_ai') {
    return raw;
  }
  return 'server_ai';
}

function isUsableBrowserMyMemoryText(
  raw: unknown,
  sourceText: string,
  direction: TranslationDirection
): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  const upper = cleaned.toUpperCase();
  if (
    upper.includes('MYMEMORY WARNING') ||
    upper.includes('QUERY LENGTH LIMIT') ||
    upper.includes('INVALID LANGUAGE PAIR')
  ) {
    return '';
  }
  if (cleaned.toLowerCase() === sourceText.trim().toLowerCase()) {
    return '';
  }
  if (direction === 'ja_to_en') {
    const stripped = cleaned.replace(/[.!?。、]+$/, '').trim();
    if (!/[a-zA-Z]/.test(stripped)) return '';
    return stripped.slice(0, 120);
  }
  return cleaned.slice(0, 200);
}

async function fetchBrowserDictionaryEnInfo(
  englishWord: string,
  callerSignal?: AbortSignal
): Promise<{ partOfSpeech: string; example: string } | null> {
  const cleaned = englishWord.trim().toLowerCase();
  if (!cleaned || /\s/.test(cleaned) || !/^[a-z-]+$/i.test(cleaned)) {
    return null;
  }
  const { signal, cleanup } = createRequestSignal(callerSignal, 4000);
  try {
    const res = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(cleaned)}`,
      { signal, headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as Array<{
      meanings?: Array<{
        partOfSpeech?: string;
        definitions?: Array<{ example?: string }>;
      }>;
    }>;
    if (!Array.isArray(data) || data.length === 0) return null;
    let pos = 'その他';
    let example = '';
    for (const entry of data) {
      for (const meaning of entry.meanings || []) {
        if (pos === 'その他' && meaning.partOfSpeech) {
          pos = mapExternalPos(meaning.partOfSpeech);
        }
        if (!example && Array.isArray(meaning.definitions)) {
          for (const def of meaning.definitions) {
            if (typeof def.example === 'string' && def.example.trim()) {
              example = def.example.trim().slice(0, 300);
              break;
            }
          }
        }
        if (pos !== 'その他' && example) break;
      }
      if (pos !== 'その他' && example) break;
    }
    return { partOfSpeech: pos, example };
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

async function translateViaBrowserDictionaryFallback(
  text: string,
  direction: TranslationDirection,
  callerSignal?: AbortSignal
): Promise<WordTranslationResult | null> {
  throwIfAborted(callerSignal);
  const trimmed = text.trim();
  if (!trimmed) return null;

  const langpair = direction === 'en_to_ja' ? 'en|ja' : 'ja|en';
  const { signal, cleanup } = createRequestSignal(callerSignal, 4500);

  let translatedText = '';
  let partOfSpeech = 'その他';
  let example = '';

  try {
    const [mmRes, enDictInfo] = await Promise.all([
      fetch(
        `https://api.mymemory.translated.net/get?q=${encodeURIComponent(trimmed)}&langpair=${encodeURIComponent(langpair)}`,
        { signal, headers: { Accept: 'application/json' } }
      ).catch(() => null),
      direction === 'en_to_ja'
        ? fetchBrowserDictionaryEnInfo(trimmed, callerSignal)
        : Promise.resolve(null),
    ]);

    if (mmRes && mmRes.ok) {
      const mmData = (await mmRes.json().catch(() => ({}))) as {
        responseData?: { translatedText?: string };
        matches?: Array<{ translation?: string }>;
      };
      translatedText = isUsableBrowserMyMemoryText(
        mmData.responseData?.translatedText,
        trimmed,
        direction
      );
      if (!translatedText && Array.isArray(mmData.matches)) {
        for (const m of mmData.matches) {
          const candidate = isUsableBrowserMyMemoryText(m.translation, trimmed, direction);
          if (candidate) {
            translatedText = candidate;
            break;
          }
        }
      }
    }

    if (!translatedText) return null;

    if (direction === 'en_to_ja' && enDictInfo) {
      partOfSpeech = enDictInfo.partOfSpeech;
      example = enDictInfo.example;
    } else if (direction === 'ja_to_en') {
      const targetDict = await fetchBrowserDictionaryEnInfo(translatedText, callerSignal);
      if (targetDict) {
        partOfSpeech = targetDict.partOfSpeech;
        example = targetDict.example;
      }
    }

    const en = direction === 'en_to_ja' ? trimmed : translatedText;
    const ja = direction === 'en_to_ja' ? translatedText : trimmed;
    if (partOfSpeech === 'その他') {
      partOfSpeech = guessPartOfSpeech(en, ja, 'その他');
    }

    return {
      translatedText,
      partOfSpeech,
      example,
      exampleTranslation: '',
      engine: 'dictionary_ai',
    };
  } finally {
    cleanup();
  }
}

async function translateViaServer(
  text: string,
  direction: TranslationDirection,
  callerSignal?: AbortSignal
): Promise<WordTranslationResult> {
  const { signal, cleanup } = createRequestSignal(callerSignal, 9500);
  try {
    const res = await fetch('/api/translate-word', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, direction }),
      signal,
    });

    const data = (await res.json().catch(() => ({}))) as Partial<WordTranslationResult> & {
      message?: string;
    };
    if (!res.ok || !data.translatedText) {
      throw new Error(data.message || '自動翻訳に失敗しました。手動で入力してください。');
    }

    return {
      translatedText: data.translatedText,
      partOfSpeech: data.partOfSpeech || 'その他',
      example: data.example || '',
      exampleTranslation: data.exampleTranslation || '',
      engine: normalizeServerEngine(data.engine),
    };
  } finally {
    cleanup();
  }
}

export async function translateSingleWord(
  text: string,
  direction: TranslationDirection,
  options?: {
    signal?: AbortSignal;
    preferChromeAi?: boolean;
    allowChromeDownload?: boolean;
    onDownloadProgress?: (percent: number | null) => void;
    localWords?: LocalVocabEntry[];
  }
): Promise<WordTranslationResult> {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('翻訳するテキストを入力してください。');
  }
  throwIfAborted(options?.signal);

  const cached = getResultCache(trimmed, direction);
  if (cached) {
    return cached;
  }

  const localMatch = findClientLocalVocabMatch(trimmed, direction, options?.localWords);
  if (localMatch) {
    setResultCache(trimmed, direction, localMatch);
    return localMatch;
  }

  const preferChromeAi = options?.preferChromeAi !== false;

  if (preferChromeAi) {
    try {
      const chromeResult = await translateViaChromeAi(trimmed, direction, {
        signal: options?.signal,
        allowCreateOnDownloadable: options?.allowChromeDownload !== false,
        onProgress: options?.onDownloadProgress,
      });
      if (chromeResult) {
        setResultCache(trimmed, direction, chromeResult);
        return chromeResult;
      }
    } catch (err) {
      if (options?.signal?.aborted) {
        throw err instanceof DOMException ? err : new DOMException('Aborted', 'AbortError');
      }
      // Fall back transparently to server / dictionary translation
    }
  }

  try {
    const serverResult = await translateViaServer(trimmed, direction, options?.signal);
    setResultCache(trimmed, direction, serverResult);
    return serverResult;
  } catch (serverErr) {
    if (options?.signal?.aborted) {
      throw serverErr instanceof DOMException
        ? serverErr
        : new DOMException('Aborted', 'AbortError');
    }
    const browserFallback = await translateViaBrowserDictionaryFallback(
      trimmed,
      direction,
      options?.signal
    );
    if (browserFallback) {
      setResultCache(trimmed, direction, browserFallback);
      return browserFallback;
    }
    throw serverErr instanceof Error
      ? serverErr
      : new Error('自動翻訳に失敗しました。手動で入力してください。');
  }
}

export async function translateWordsBulk(
  items: BulkTranslationItemInput[],
  options?: {
    signal?: AbortSignal;
    preferChromeAi?: boolean;
    onItemProgress?: (completed: number, total: number) => void;
    onDownloadProgress?: (percent: number | null) => void;
    localWords?: LocalVocabEntry[];
  }
): Promise<(WordTranslationResult | { error: string })[]> {
  if (items.length === 0) return [];
  throwIfAborted(options?.signal);

  const preferChromeAi = options?.preferChromeAi !== false;
  const results: (WordTranslationResult | { error: string })[] = new Array(items.length);

  let completed = 0;
  const pendingAfterLocal: number[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const trimmed = item.text.trim();
    const cached = getResultCache(trimmed, item.direction);
    if (cached) {
      results[i] = cached;
      completed += 1;
      options?.onItemProgress?.(completed, items.length);
      continue;
    }
    const localMatch = findClientLocalVocabMatch(trimmed, item.direction, options?.localWords);
    if (localMatch) {
      setResultCache(trimmed, item.direction, localMatch);
      results[i] = localMatch;
      completed += 1;
      options?.onItemProgress?.(completed, items.length);
      continue;
    }
    pendingAfterLocal.push(i);
  }

  const neededDirections = Array.from(
    new Set(pendingAfterLocal.map((idx) => items[idx].direction))
  );
  const chromeUsableForDir = new Map<TranslationDirection, boolean>();

  if (preferChromeAi && pendingAfterLocal.length > 0) {
    for (const dir of neededDirections) {
      throwIfAborted(options?.signal);
      try {
        const status = await raceWithAbort(getChromeTranslatorStatus(dir), options?.signal);
        if (status === 'available' || status === 'downloadable' || status === 'downloading') {
          await ensureChromeTranslator(dir, {
            signal: options?.signal,
            onProgress: options?.onDownloadProgress,
          });
          chromeUsableForDir.set(dir, true);
        } else {
          chromeUsableForDir.set(dir, false);
        }
      } catch (err) {
        if (options?.signal?.aborted) {
          throw err instanceof DOMException ? err : new DOMException('Aborted', 'AbortError');
        }
        chromeUsableForDir.set(dir, false);
      }
    }
  }

  const serverFallbackIndices: number[] = [];

  for (const idx of pendingAfterLocal) {
    throwIfAborted(options?.signal);
    const item = items[idx];
    if (preferChromeAi && chromeUsableForDir.get(item.direction)) {
      try {
        const chromeResult = await translateViaChromeAi(item.text.trim(), item.direction, {
          signal: options?.signal,
          allowCreateOnDownloadable: true,
          onProgress: options?.onDownloadProgress,
        });
        if (chromeResult) {
          setResultCache(item.text, item.direction, chromeResult);
          results[idx] = chromeResult;
          completed += 1;
          options?.onItemProgress?.(completed, items.length);
          continue;
        }
      } catch (err) {
        if (options?.signal?.aborted) {
          throw err instanceof DOMException ? err : new DOMException('Aborted', 'AbortError');
        }
      }
    }
    serverFallbackIndices.push(idx);
  }

  // Fallback to server batch API (with direct browser dictionary fallback for any failed entries)
  const CHUNK_SIZE = 20;
  for (let start = 0; start < serverFallbackIndices.length; start += CHUNK_SIZE) {
    throwIfAborted(options?.signal);
    const batchIndices = serverFallbackIndices.slice(start, start + CHUNK_SIZE);
    const payload = batchIndices.map((idx) => ({
      text: items[idx].text.trim(),
      direction: items[idx].direction,
    }));

    const browserFallbackNeeded: number[] = [];

    const { signal: batchSignal, cleanup } = createRequestSignal(options?.signal, 15000);
    try {
      const res = await fetch('/api/translate-words-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: payload }),
        signal: batchSignal,
      });

      const data = (await res.json().catch(() => ({}))) as {
        results?: Array<Partial<WordTranslationResult> & { error?: string }>;
        message?: string;
      };

      if (!res.ok || !Array.isArray(data.results)) {
        for (const idx of batchIndices) {
          browserFallbackNeeded.push(idx);
        }
      } else {
        for (let j = 0; j < batchIndices.length; j++) {
          const idx = batchIndices[j];
          const entry = data.results[j];
          if (entry && entry.translatedText) {
            const resolved: WordTranslationResult = {
              translatedText: entry.translatedText,
              partOfSpeech: entry.partOfSpeech || 'その他',
              example: entry.example || '',
              exampleTranslation: entry.exampleTranslation || '',
              engine: normalizeServerEngine(entry.engine),
            };
            setResultCache(items[idx].text, items[idx].direction, resolved);
            results[idx] = resolved;
          } else {
            browserFallbackNeeded.push(idx);
          }
        }
      }
    } catch (err) {
      if (options?.signal?.aborted) {
        cleanup();
        throw err instanceof DOMException ? err : new DOMException('Aborted', 'AbortError');
      }
      for (const idx of batchIndices) {
        browserFallbackNeeded.push(idx);
      }
    } finally {
      cleanup();
    }

    if (browserFallbackNeeded.length > 0) {
      let cursor = 0;
      const CONCURRENCY = Math.min(4, browserFallbackNeeded.length);
      const workers = Array.from({ length: CONCURRENCY }, async () => {
        while (cursor < browserFallbackNeeded.length) {
          throwIfAborted(options?.signal);
          const idx = browserFallbackNeeded[cursor++];
          const item = items[idx];
          try {
            const direct = await translateViaBrowserDictionaryFallback(
              item.text.trim(),
              item.direction,
              options?.signal
            );
            if (direct) {
              setResultCache(item.text, item.direction, direct);
              results[idx] = direct;
            } else {
              results[idx] = { error: '翻訳できませんでした。' };
            }
          } catch (err) {
            if (options?.signal?.aborted) throw err;
            results[idx] = { error: '翻訳できませんでした。' };
          }
        }
      });
      await Promise.all(workers);
    }

    completed += batchIndices.length;
    options?.onItemProgress?.(completed, items.length);
  }

  return results;
}
