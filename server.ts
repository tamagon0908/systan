/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveListenPort(): number {
  const portFlagIdx = process.argv.indexOf('--port');
  if (portFlagIdx !== -1 && process.argv[portFlagIdx + 1]) {
    const cliPort = Number(process.argv[portFlagIdx + 1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  const eqArg = process.argv.find((a) => a.startsWith('--port='));
  if (eqArg) {
    const cliPort = Number(eqArg.slice('--port='.length));
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  return Number(process.env.PORT) || 3000;
}

const PORT = resolveListenPort();
const IS_PROD = process.env.NODE_ENV === 'production';
const MAX_ROOMS = 200;
const MAX_PLAYERS_PER_ROOM = 4;
const ROOM_IDLE_TTL_MS = 15 * 60 * 1000;
const ROUND_TIME_LIMIT_MS = 25_000;
const ROUND_RESULT_DELAY_MS = 2_600;
const TYPING_RETRY_COOLDOWN_MS = 900;

const DATA_DIR = path.resolve(__dirname, '.data');
const ANALYTICS_FILE = path.join(DATA_DIR, 'analytics.json');
const WORD_STATS_FILE = path.join(DATA_DIR, 'word-stats.json');
const FEEDBACK_FILE = path.join(DATA_DIR, 'wordbook-feedback.json');
const PUBLISHED_WORDBOOKS_FILE = path.join(DATA_DIR, 'published-wordbooks.json');
const BANNED_ACCOUNTS_FILE = path.join(DATA_DIR, 'banned-accounts.json');
const MAX_STORED_SPRINT_RUNS = 200;
const MAX_PUBLISHED_WORDBOOKS = 200;
const MAX_WORDS_PER_PUBLISHED_WORDBOOK = 500;
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const ADMIN_LOGIN_WINDOW_MS = 5 * 60 * 1000;
const ADMIN_LOGIN_MAX_ATTEMPTS = 10;

// Salted scrypt digest fallback when ADMIN_PASSWORD env var is not explicitly configured
const ADMIN_SALT = '9aac80bcdf6bb993da68ac8c40df921a';
const ADMIN_SCRYPT_HASH =
  '0a289ab0ab81de9106f095836a7bede8c711e87e6f8c07253faf84174bd4b46486e7ca41a142d58696ee8a98630747a6de2e4ebce24d2583e7d1bfb628c6e460';
const ADMIN_SESSION_SECRET =
  (process.env.ADMIN_SESSION_SECRET && process.env.ADMIN_SESSION_SECRET.trim()) ||
  crypto.randomBytes(32).toString('hex');

function getFirebaseProjectId(): string {
  try {
    const configPath = path.join(__dirname, 'firebase-applet-config.json');
    const raw = fs.readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw) as { projectId?: string };
    return parsed.projectId || '';
  } catch {
    return '';
  }
}

const FIREBASE_PROJECT_ID = getFirebaseProjectId();
let adminAuthPromise: Promise<import('firebase-admin/auth').Auth> | null = null;
function getLazyAdminAuth() {
  if (!adminAuthPromise) {
    adminAuthPromise = (async () => {
      const [{ initializeApp: initAdminApp, getApps: getAdminApps, getApp: getAdminApp }, { getAuth }] =
        await Promise.all([import('firebase-admin/app'), import('firebase-admin/auth')]);
      const app = getAdminApps().length
        ? getAdminApp()
        : initAdminApp(FIREBASE_PROJECT_ID ? { projectId: FIREBASE_PROJECT_ID } : undefined);
      return getAuth(app);
    })();
  }
  return adminAuthPromise;
}

const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim() || '';
type GeminiSdkContext = {
  client: import('@google/genai').GoogleGenAI;
  Type: typeof import('@google/genai').Type;
  ThinkingLevel: typeof import('@google/genai').ThinkingLevel;
};
let geminiSdkPromise: Promise<GeminiSdkContext | null> | null = null;
function getLazyGeminiSdk(): Promise<GeminiSdkContext | null> {
  if (!GEMINI_API_KEY) return Promise.resolve(null);
  if (!geminiSdkPromise) {
    geminiSdkPromise = import('@google/genai').then(({ GoogleGenAI, Type, ThinkingLevel }) => ({
      client: new GoogleGenAI({
        apiKey: GEMINI_API_KEY,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      }),
      Type,
      ThinkingLevel,
    }));
  }
  return geminiSdkPromise;
}

const ALLOWED_POS = new Set(['動詞', '名詞', '形容詞', '副詞', 'その他']);
const translateRateLimits = new Map<string, { count: number; resetAt: number }>();
const TRANSLATE_WINDOW_MS = 60 * 1000;
const TRANSLATE_MAX_PER_WINDOW = 60;

function mapExternalPos(raw: string | undefined): string {
  const lower = (raw || '').toLowerCase();
  if (lower.includes('verb')) return '動詞';
  if (lower.includes('noun')) return '名詞';
  if (lower.includes('adj')) return '形容詞';
  if (lower.includes('adv')) return '副詞';
  return 'その他';
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}_TIMEOUT`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

interface ServerWord {
  id: number;
  word: string;
  meaning: string;
  partOfSpeech: string;
  example: string;
  exampleTranslation: string;
  chapter: number;
}

type BattleStage = 1 | 2 | 3 | 4 | 'all' | 'custom';
type BattleQuizType = 'jp_to_en' | 'en_to_jp';
type RoomStatus = 'lobby' | 'playing' | 'round_result' | 'finished';

interface BattleSettings {
  stage: BattleStage;
  customStart: number;
  customEnd: number;
  questionCount: number;
  quizType: BattleQuizType;
}

interface BattleQuestion {
  word: ServerWord;
  options: string[];
  correctOptionIndex: number;
}

interface BattleRoundRecord {
  roundIndex: number;
  wordId: number;
  word: string;
  meaning: string;
  partOfSpeech: string;
  example: string;
  exampleTranslation: string;
  winnerId: string | null;
  winnerName: string | null;
  reactionMs: number | null;
}

interface BattlePlayer {
  id: string;
  name: string;
  score: number;
  totalReactionMs: number;
  lockedRound: number;
  cooldownUntil: number;
  socket: WebSocket;
}

interface BattleRoom {
  id: string;
  hostId: string;
  status: RoomStatus;
  settings: BattleSettings;
  players: BattlePlayer[];
  questions: BattleQuestion[];
  currentRoundIndex: number;
  roundStartedAt: number;
  roundWinnerId: string | null;
  history: BattleRoundRecord[];
  roundTimer: ReturnType<typeof setTimeout> | null;
  advanceTimer: ReturnType<typeof setTimeout> | null;
  lastActivityAt: number;
}

function getStageForWordId(id: number): number {
  if (id <= 600) return 1;
  if (id <= 1200) return 2;
  if (id <= 1700) return 3;
  return 4;
}

function loadWords(): ServerWord[] {
  const wordsFilePath = path.join(__dirname, 'src', 'data', 'wordsList.ts');
  const raw = fs.readFileSync(wordsFilePath, 'utf-8');
  const eqIdx = raw.indexOf('=');
  const startIdx = eqIdx !== -1 ? raw.indexOf('[', eqIdx) : -1;
  const endIdx = raw.lastIndexOf(']');
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error('Failed to parse wordsList.ts');
  }
  const parsed = JSON.parse(raw.slice(startIdx, endIdx + 1)) as ServerWord[];
  return parsed.map((w) => ({
    ...w,
    chapter: getStageForWordId(w.id),
  }));
}

const ALL_WORDS: ServerWord[] = loadWords();
const MAX_WORD_ID = ALL_WORDS.length > 0 ? ALL_WORDS[ALL_WORDS.length - 1].id : 2027;

const LOCAL_WORD_BY_EN = new Map<string, ServerWord>();
const LOCAL_WORD_BY_JA_MEANING = new Map<string, ServerWord>();

function indexWordListForLookup(words: ServerWord[]) {
  LOCAL_WORD_BY_EN.clear();
  LOCAL_WORD_BY_JA_MEANING.clear();
  for (const w of words) {
    const enKey = w.word.trim().toLowerCase();
    if (enKey && !LOCAL_WORD_BY_EN.has(enKey)) {
      LOCAL_WORD_BY_EN.set(enKey, w);
    }
    const fullJa = w.meaning.trim();
    if (fullJa && !LOCAL_WORD_BY_JA_MEANING.has(fullJa)) {
      LOCAL_WORD_BY_JA_MEANING.set(fullJa, w);
    }
    const segments = fullJa.split(/[、,・/／;；]+/);
    for (const seg of segments) {
      const cleanSeg = seg.replace(/^[〜～]\s*/, '').trim();
      if (cleanSeg && !LOCAL_WORD_BY_JA_MEANING.has(cleanSeg)) {
        LOCAL_WORD_BY_JA_MEANING.set(cleanSeg, w);
      }
    }
  }
}

indexWordListForLookup(ALL_WORDS);

interface ServerTranslationResult {
  translatedText: string;
  partOfSpeech: string;
  example: string;
  exampleTranslation: string;
  engine: 'local_vocab' | 'server_ai' | 'dictionary_ai';
}

const SERVER_DICT_CACHE = new Map<string, ServerTranslationResult>();

function findLocalVocabMatch(
  text: string,
  direction: 'en_to_ja' | 'ja_to_en'
): ServerTranslationResult | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (direction === 'en_to_ja') {
    const match = LOCAL_WORD_BY_EN.get(trimmed.toLowerCase());
    if (!match) return null;
    return {
      translatedText: match.meaning,
      partOfSpeech: ALLOWED_POS.has(match.partOfSpeech) ? match.partOfSpeech : 'その他',
      example: match.example || '',
      exampleTranslation: match.exampleTranslation || '',
      engine: 'local_vocab',
    };
  }

  const normalizedJa = trimmed.replace(/^[〜～]\s*/, '').trim();
  const match =
    LOCAL_WORD_BY_JA_MEANING.get(trimmed) ||
    LOCAL_WORD_BY_JA_MEANING.get(normalizedJa);
  if (!match) return null;

  return {
    translatedText: match.word,
    partOfSpeech: ALLOWED_POS.has(match.partOfSpeech) ? match.partOfSpeech : 'その他',
    example: match.example || '',
    exampleTranslation: match.exampleTranslation || '',
    engine: 'local_vocab',
  };
}

function isUsableMyMemoryText(raw: unknown, sourceText: string, direction: 'en_to_ja' | 'ja_to_en'): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  const upper = cleaned.toUpperCase();
  if (upper.includes('MYMEMORY WARNING') || upper.includes('QUERY LENGTH LIMIT') || upper.includes('INVALID LANGUAGE PAIR')) {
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

async function fetchFreeDictionaryEnInfo(englishWord: string): Promise<{ partOfSpeech: string; example: string } | null> {
  const cleaned = englishWord.trim().toLowerCase();
  if (!cleaned || /\s/.test(cleaned) || !/^[a-z-]+$/i.test(cleaned)) {
    return null;
  }
  try {
    const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(cleaned)}`, {
      signal: AbortSignal.timeout(3200),
      headers: { Accept: 'application/json' },
    });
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
  }
}

async function fetchJishoLookup(
  query: string,
  direction: 'en_to_ja' | 'ja_to_en'
): Promise<{ translatedText: string; partOfSpeech: string } | null> {
  try {
    const res = await fetch(`https://jisho.org/api/v1/search/words?keyword=${encodeURIComponent(query)}`, {
      signal: AbortSignal.timeout(3500),
      headers: {
        Accept: 'application/json',
        'User-Agent': 'SystemEnglishVocabApp/1.0',
      },
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as {
      data?: Array<{
        japanese?: Array<{ word?: string; reading?: string }>;
        senses?: Array<{
          english_definitions?: string[];
          parts_of_speech?: string[];
        }>;
      }>;
    };
    const entries = Array.isArray(payload.data) ? payload.data : [];
    if (entries.length === 0) return null;

    const trimmed = query.trim();
    if (direction === 'ja_to_en') {
      const exactEntry =
        entries.find((e) =>
          (e.japanese || []).some((jp) => jp.word === trimmed || jp.reading === trimmed)
        ) || entries[0];
      const sense = (exactEntry.senses || []).find(
        (s) => Array.isArray(s.english_definitions) && s.english_definitions.length > 0
      );
      if (!sense || !sense.english_definitions) return null;
      const candidate = sense.english_definitions
        .map((d) => d.replace(/\s*\([^)]*\)\s*/g, ' ').trim())
        .find((d) => d && /[a-zA-Z]/.test(d) && d.length <= 60);
      if (!candidate) return null;
      const posRaw = (sense.parts_of_speech || []).join(' ');
      return {
        translatedText: candidate.toLowerCase(),
        partOfSpeech: mapExternalPos(posRaw),
      };
    }

    const lower = trimmed.toLowerCase();
    const exactEnEntry =
      entries.find((e) =>
        (e.senses || []).some((s) =>
          (s.english_definitions || []).some((def) => def.toLowerCase() === lower)
        )
      ) || entries[0];
    const jpHead = exactEnEntry.japanese?.[0];
    const jpText = (jpHead?.word || jpHead?.reading || '').trim();
    if (!jpText) return null;
    const posRaw = (exactEnEntry.senses?.[0]?.parts_of_speech || []).join(' ');
    return {
      translatedText: jpText.slice(0, 200),
      partOfSpeech: mapExternalPos(posRaw),
    };
  } catch {
    return null;
  }
}

async function fetchMyMemoryTranslation(
  text: string,
  direction: 'en_to_ja' | 'ja_to_en'
): Promise<string> {
  const langpair = direction === 'en_to_ja' ? 'en|ja' : 'ja|en';
  try {
    const res = await fetch(
      `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(langpair)}`,
      {
        signal: AbortSignal.timeout(3500),
        headers: { Accept: 'application/json' },
      }
    );
    if (!res.ok) return '';
    const data = (await res.json()) as {
      responseData?: { translatedText?: string };
      matches?: Array<{ translation?: string; quality?: string | number }>;
    };
    const primary = isUsableMyMemoryText(data.responseData?.translatedText, text, direction);
    if (primary) return primary;
    if (Array.isArray(data.matches)) {
      for (const m of data.matches) {
        const candidate = isUsableMyMemoryText(m.translation, text, direction);
        if (candidate) return candidate;
      }
    }
    return '';
  } catch {
    return '';
  }
}

async function translateWithPublicDictionaryApis(
  text: string,
  direction: 'en_to_ja' | 'ja_to_en'
): Promise<ServerTranslationResult | null> {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const cacheKey = `${direction}:${trimmed.toLowerCase()}`;
  const cached = SERVER_DICT_CACHE.get(cacheKey);
  if (cached) return cached;

  let translatedText = '';
  let partOfSpeech = 'その他';
  let example = '';

  if (direction === 'en_to_ja') {
    const [myMemoryResult, dictInfo, jishoResult] = await Promise.all([
      fetchMyMemoryTranslation(trimmed, 'en_to_ja'),
      fetchFreeDictionaryEnInfo(trimmed),
      fetchJishoLookup(trimmed, 'en_to_ja'),
    ]);

    translatedText = myMemoryResult || jishoResult?.translatedText || '';
    partOfSpeech =
      (dictInfo?.partOfSpeech && dictInfo.partOfSpeech !== 'その他' ? dictInfo.partOfSpeech : '') ||
      jishoResult?.partOfSpeech ||
      'その他';
    example = dictInfo?.example || '';
  } else {
    const [jishoResult, myMemoryResult] = await Promise.all([
      fetchJishoLookup(trimmed, 'ja_to_en'),
      fetchMyMemoryTranslation(trimmed, 'ja_to_en'),
    ]);

    translatedText = jishoResult?.translatedText || myMemoryResult || '';
    partOfSpeech = jishoResult?.partOfSpeech || 'その他';

    if (translatedText) {
      const dictInfo = await fetchFreeDictionaryEnInfo(translatedText);
      if (dictInfo) {
        if (partOfSpeech === 'その他' && dictInfo.partOfSpeech !== 'その他') {
          partOfSpeech = dictInfo.partOfSpeech;
        }
        example = dictInfo.example || '';
      }
    }
  }

  if (!translatedText) return null;

  const result: ServerTranslationResult = {
    translatedText,
    partOfSpeech: ALLOWED_POS.has(partOfSpeech) ? partOfSpeech : 'その他',
    example,
    exampleTranslation: '',
    engine: 'dictionary_ai',
  };

  if (SERVER_DICT_CACHE.size >= 400) {
    const oldestKey = SERVER_DICT_CACHE.keys().next().value;
    if (oldestKey) SERVER_DICT_CACHE.delete(oldestKey);
  }
  SERVER_DICT_CACHE.set(cacheKey, result);
  return result;
}

const rooms = new Map<string, BattleRoom>();
const socketSession = new WeakMap<WebSocket, { roomId: string; playerId: string }>();

function sanitizeNickname(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 16);
  return cleaned.length > 0 ? cleaned : fallback;
}

function normalizeRoomId(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  return String(raw).replace(/\D/g, '').slice(0, 6);
}

function validateSettings(raw: unknown): BattleSettings {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  let stage: BattleStage = 1;
  if (obj.stage === 1 || obj.stage === 2 || obj.stage === 3 || obj.stage === 4 || obj.stage === 'all' || obj.stage === 'custom') {
    stage = obj.stage;
  }

  const rawStart = Number(obj.customStart);
  const rawEnd = Number(obj.customEnd);
  const clampedA = Number.isFinite(rawStart) ? Math.min(MAX_WORD_ID, Math.max(1, Math.floor(rawStart))) : 1;
  const clampedB = Number.isFinite(rawEnd) ? Math.min(MAX_WORD_ID, Math.max(1, Math.floor(rawEnd))) : Math.min(100, MAX_WORD_ID);
  const customStart = Math.min(clampedA, clampedB);
  const customEnd = Math.max(clampedA, clampedB);

  const allowedCounts = [1, 5, 10, 15, 20];
  const rawCount = Number(obj.questionCount);
  const questionCount = allowedCounts.includes(rawCount) ? rawCount : 5;

  const quizType: BattleQuizType = obj.quizType === 'en_to_jp' ? 'en_to_jp' : 'jp_to_en';

  return {
    stage,
    customStart,
    customEnd,
    questionCount,
    quizType,
  };
}

function generateUniqueRoomId(): string | null {
  for (let attempt = 0; attempt < 100; attempt++) {
    const code = String(crypto.randomInt(1000, 10000));
    if (!rooms.has(code)) return code;
  }
  return null;
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function buildQuestionsForSettings(settings: BattleSettings): BattleQuestion[] {
  const effectiveWords = getEffectiveAllWords();
  let pool: ServerWord[];
  if (settings.stage === 'all') {
    pool = effectiveWords;
  } else if (settings.stage === 'custom') {
    pool = effectiveWords.filter((w) => w.id >= settings.customStart && w.id <= settings.customEnd);
  } else {
    pool = effectiveWords.filter((w) => w.chapter === settings.stage);
  }

  if (pool.length === 0) {
    pool = effectiveWords.slice(0, Math.min(50, effectiveWords.length));
  }

  const chosen = shuffleArray(pool).slice(0, Math.min(settings.questionCount, pool.length));

  return chosen.map((word) => {
    if (settings.quizType === 'en_to_jp') {
      let distractorPool = effectiveWords.filter(
        (w) => w.id !== word.id && w.partOfSpeech === word.partOfSpeech && w.chapter === word.chapter
      );
      if (distractorPool.length < 3) {
        distractorPool = effectiveWords.filter((w) => w.id !== word.id && w.chapter === word.chapter);
      }
      if (distractorPool.length < 3) {
        distractorPool = effectiveWords.filter((w) => w.id !== word.id);
      }
      const distractors = shuffleArray(distractorPool).slice(0, 3).map((w) => w.meaning);
      const options = shuffleArray([...distractors, word.meaning]);
      const correctOptionIndex = options.indexOf(word.meaning);
      return { word, options, correctOptionIndex };
    }

    return {
      word,
      options: [],
      correctOptionIndex: -1,
    };
  });
}

function serializePlayers(room: BattleRoom) {
  return room.players.map((p) => ({
    id: p.id,
    name: p.name,
    score: p.score,
    totalReactionMs: p.totalReactionMs,
    isHost: p.id === room.hostId,
    lockedOut: room.status === 'playing' && p.lockedRound === room.currentRoundIndex,
  }));
}

function serializeRoomState(room: BattleRoom) {
  return {
    id: room.id,
    hostId: room.hostId,
    status: room.status,
    settings: room.settings,
    currentRoundIndex: room.currentRoundIndex,
    totalRounds: room.questions.length,
    players: serializePlayers(room),
  };
}

function sendJson(ws: WebSocket, payload: unknown) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastRoom(room: BattleRoom, payload: unknown) {
  const encoded = JSON.stringify(payload);
  for (const player of room.players) {
    if (player.socket.readyState === WebSocket.OPEN) {
      player.socket.send(encoded);
    }
  }
}

function clearRoomTimers(room: BattleRoom) {
  if (room.roundTimer) {
    clearTimeout(room.roundTimer);
    room.roundTimer = null;
  }
  if (room.advanceTimer) {
    clearTimeout(room.advanceTimer);
    room.advanceTimer = null;
  }
}

function finishMatch(room: BattleRoom, reason: 'completed' | 'opponent_left' = 'completed') {
  clearRoomTimers(room);
  room.status = 'finished';
  room.lastActivityAt = Date.now();

  const sorted = [...room.players].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.totalReactionMs !== b.totalReactionMs) return a.totalReactionMs - b.totalReactionMs;
    return 0;
  });

  let winnerIds: string[] = [];
  if (sorted.length > 0) {
    if (reason === 'opponent_left' && room.players.length === 1) {
      winnerIds = [sorted[0].id];
    } else {
      const topScore = sorted[0].score;
      if (topScore > 0) {
        const tiedTop = sorted.filter((p) => p.score === topScore);
        if (tiedTop.length === 1) {
          winnerIds = [tiedTop[0].id];
        } else {
          const fastestTime = Math.min(...tiedTop.map((p) => p.totalReactionMs));
          winnerIds = tiedTop.filter((p) => p.totalReactionMs === fastestTime).map((p) => p.id);
        }
      }
    }
  }

  broadcastRoom(room, {
    type: 'match:end',
    reason,
    room: serializeRoomState(room),
    winnerIds,
    history: room.history,
  });
}

function resolveCurrentRound(room: BattleRoom, winner: BattlePlayer | null, reactionMs: number | null) {
  if (room.status !== 'playing') return;
  clearRoomTimers(room);

  const q = room.questions[room.currentRoundIndex];
  if (!q) {
    finishMatch(room);
    return;
  }

  room.status = 'round_result';
  room.roundWinnerId = winner ? winner.id : null;
  room.lastActivityAt = Date.now();

  if (winner && reactionMs !== null) {
    winner.score += 1;
    winner.totalReactionMs += reactionMs;
  }

  const record: BattleRoundRecord = {
    roundIndex: room.currentRoundIndex,
    wordId: q.word.id,
    word: q.word.word,
    meaning: q.word.meaning,
    partOfSpeech: q.word.partOfSpeech,
    example: q.word.example,
    exampleTranslation: q.word.exampleTranslation,
    winnerId: winner ? winner.id : null,
    winnerName: winner ? winner.name : null,
    reactionMs,
  };
  room.history.push(record);

  const isLastRound = room.currentRoundIndex + 1 >= room.questions.length;

  broadcastRoom(room, {
    type: 'round:result',
    room: serializeRoomState(room),
    record,
    correctOptionIndex: q.correctOptionIndex,
    isLastRound,
    nextRoundDelayMs: ROUND_RESULT_DELAY_MS,
  });

  room.advanceTimer = setTimeout(() => {
    if (!rooms.has(room.id)) return;
    if (room.players.length < 2) {
      finishMatch(room, 'opponent_left');
      return;
    }
    if (isLastRound) {
      finishMatch(room, 'completed');
    } else {
      startRound(room, room.currentRoundIndex + 1);
    }
  }, ROUND_RESULT_DELAY_MS);
}

function startRound(room: BattleRoom, roundIndex: number) {
  clearRoomTimers(room);
  const q = room.questions[roundIndex];
  if (!q) {
    finishMatch(room);
    return;
  }

  room.status = 'playing';
  room.currentRoundIndex = roundIndex;
  room.roundStartedAt = Date.now();
  room.roundWinnerId = null;
  room.lastActivityAt = Date.now();

  for (const player of room.players) {
    player.lockedRound = -1;
    player.cooldownUntil = 0;
  }

  const prompt =
    room.settings.quizType === 'en_to_jp'
      ? {
          id: q.word.id,
          chapter: q.word.chapter,
          partOfSpeech: q.word.partOfSpeech,
          word: q.word.word,
          options: q.options,
        }
      : {
          id: q.word.id,
          chapter: q.word.chapter,
          partOfSpeech: q.word.partOfSpeech,
          meaning: q.word.meaning,
          letterCount: q.word.word.trim().length,
          firstLetter: q.word.word.trim().charAt(0),
        };

  broadcastRoom(room, {
    type: 'round:start',
    room: serializeRoomState(room),
    roundIndex,
    totalRounds: room.questions.length,
    timeLimitMs: ROUND_TIME_LIMIT_MS,
    prompt,
  });

  room.roundTimer = setTimeout(() => {
    if (!rooms.has(room.id)) return;
    resolveCurrentRound(room, null, null);
  }, ROUND_TIME_LIMIT_MS);
}

function startMatch(room: BattleRoom) {
  clearRoomTimers(room);
  room.questions = buildQuestionsForSettings(room.settings);
  room.history = [];
  room.currentRoundIndex = 0;
  room.roundWinnerId = null;
  for (const p of room.players) {
    p.score = 0;
    p.totalReactionMs = 0;
    p.lockedRound = -1;
    p.cooldownUntil = 0;
  }
  startRound(room, 0);
}

function removePlayerFromRoom(ws: WebSocket) {
  const session = socketSession.get(ws);
  if (!session) return;
  socketSession.delete(ws);

  const room = rooms.get(session.roomId);
  if (!room) return;

  room.players = room.players.filter((p) => p.id !== session.playerId);
  room.lastActivityAt = Date.now();

  if (room.players.length === 0) {
    clearRoomTimers(room);
    rooms.delete(room.id);
    return;
  }

  if (room.hostId === session.playerId) {
    room.hostId = room.players[0].id;
  }

  if ((room.status === 'playing' || room.status === 'round_result') && room.players.length < 2) {
    finishMatch(room, 'opponent_left');
    return;
  }

  broadcastRoom(room, {
    type: 'room:state',
    room: serializeRoomState(room),
  });
}

// Sweep stale idle rooms periodically
setInterval(() => {
  const now = Date.now();
  for (const [roomId, room] of rooms.entries()) {
    if (now - room.lastActivityAt > ROOM_IDLE_TTL_MS) {
      clearRoomTimers(room);
      for (const p of room.players) {
        sendJson(p.socket, { type: 'room:error', code: 'ROOM_EXPIRED' });
        socketSession.delete(p.socket);
      }
      rooms.delete(roomId);
    }
  }
}, 60_000);

interface StoredUserQuizLog {
  id: string;
  mode: 'standard' | 'sprint' | 'battle';
  quizType: BattleQuizType;
  score: number;
  total: number;
  accuracy: number;
  durationSec: number;
  chapterLabel: string;
  attemptedAt: string;
}

interface StoredUserAnalytics {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  correctAnswersCount: number;
  totalAnswersCount: number;
  jpToEnCorrect: number;
  jpToEnTotal: number;
  enToJpCorrect: number;
  enToJpTotal: number;
  bestSprintScore: number;
  sprintLastScore: number;
  sprintRunsCount: number;
  sprintCorrectTotal: number;
  sprintAnswersTotal: number;
  solvedQuizzesCount: number;
  viewedWordsCount: number;
  masteredCount: number;
  favoriteCount: number;
  weakWordsCount: number;
  pointsXP: number;
  streakDays: number;
  lastStudyDate: string;
  firstSeenAt?: string;
  lastQuizAt?: string;
  totalQuizSeconds?: number;
  quizLogs?: StoredUserQuizLog[];
  wordProgress?: Record<string, { c: number; i: number }>;
  updatedAt: string;
}

interface StoredSprintRun {
  id: string;
  uid: string;
  displayName: string;
  email: string;
  score: number;
  answeredCount: number;
  accuracy: number;
  quizType: BattleQuizType;
  durationSec: number;
  createdAt: string;
}

interface AnalyticsDatabase {
  users: Record<string, StoredUserAnalytics>;
  sprintRuns: StoredSprintRun[];
}

const MAX_VALID_SPRINT_SCORE = 40;
const MAX_VALID_SPRINT_ANSWERED = 45;
const MIN_STANDARD_QUIZ_SEC_PER_QUESTION = 0.35;

function isAbnormalSprintRunServer(score: number, answeredCount: number): boolean {
  if (!Number.isFinite(score) || !Number.isFinite(answeredCount)) return true;
  if (score < 0 || answeredCount < 0) return true;
  if (score > answeredCount) return true;
  if (score > MAX_VALID_SPRINT_SCORE || answeredCount > MAX_VALID_SPRINT_ANSWERED) return true;
  return false;
}

function isAbnormalStandardQuizServer(score: number, total: number, durationSec: number): boolean {
  if (!Number.isFinite(score) || !Number.isFinite(total) || !Number.isFinite(durationSec)) return true;
  if (score < 0 || total < 0 || durationSec < 0) return true;
  if (score > total || total > 5000) return true;
  if (total >= 10 && durationSec < Math.ceil(total * MIN_STANDARD_QUIZ_SEC_PER_QUESTION)) return true;
  return false;
}

function sanitizeStoredUserAnalytics(u: StoredUserAnalytics): { record: StoredUserAnalytics; changed: boolean } {
  let changed = false;
  const totalAnswersCount = Math.max(0, Math.trunc(u.totalAnswersCount || 0));
  let correctAnswersCount = Math.max(0, Math.trunc(u.correctAnswersCount || 0));
  if (correctAnswersCount > totalAnswersCount) {
    correctAnswersCount = totalAnswersCount;
    changed = true;
  }
  const jpToEnTotal = Math.max(0, Math.trunc(u.jpToEnTotal || 0));
  let jpToEnCorrect = Math.max(0, Math.trunc(u.jpToEnCorrect || 0));
  if (jpToEnCorrect > jpToEnTotal) {
    jpToEnCorrect = jpToEnTotal;
    changed = true;
  }
  const enToJpTotal = Math.max(0, Math.trunc(u.enToJpTotal || 0));
  let enToJpCorrect = Math.max(0, Math.trunc(u.enToJpCorrect || 0));
  if (enToJpCorrect > enToJpTotal) {
    enToJpCorrect = enToJpTotal;
    changed = true;
  }

  const sprintRunsCount = Math.max(0, Math.trunc(u.sprintRunsCount || 0));
  let bestSprintScore = Math.max(0, Math.trunc(u.bestSprintScore || 0));
  let sprintLastScore = Math.max(0, Math.trunc(u.sprintLastScore || 0));
  let sprintCorrectTotal = Math.max(0, Math.trunc(u.sprintCorrectTotal || 0));
  let sprintAnswersTotal = Math.max(0, Math.trunc(u.sprintAnswersTotal || 0));

  if (bestSprintScore > MAX_VALID_SPRINT_SCORE) {
    bestSprintScore = 0;
    changed = true;
  }
  if (sprintLastScore > MAX_VALID_SPRINT_SCORE) {
    sprintLastScore = 0;
    changed = true;
  }
  if (sprintRunsCount === 0 && (bestSprintScore > 0 || sprintLastScore > 0 || sprintCorrectTotal > 0)) {
    bestSprintScore = 0;
    sprintLastScore = 0;
    sprintCorrectTotal = 0;
    sprintAnswersTotal = 0;
    changed = true;
  }
  if (sprintCorrectTotal > sprintAnswersTotal) {
    sprintAnswersTotal = sprintCorrectTotal;
    changed = true;
  }
  if (sprintRunsCount > 0 && sprintAnswersTotal > sprintRunsCount * MAX_VALID_SPRINT_ANSWERED) {
    sprintAnswersTotal = sprintRunsCount * MAX_VALID_SPRINT_ANSWERED;
    sprintCorrectTotal = Math.min(sprintCorrectTotal, sprintAnswersTotal);
    changed = true;
  }
  if (sprintRunsCount > 0 && sprintCorrectTotal > sprintRunsCount * MAX_VALID_SPRINT_SCORE) {
    sprintCorrectTotal = sprintRunsCount * MAX_VALID_SPRINT_SCORE;
    changed = true;
  }
  if (sprintCorrectTotal > 0 && bestSprintScore > sprintCorrectTotal) {
    bestSprintScore = 0;
    changed = true;
  }

  const prevLogs = Array.isArray(u.quizLogs) ? u.quizLogs : [];
  const filteredLogs = prevLogs.filter((log) => {
    if (!log || typeof log !== 'object') return false;
    if (log.mode === 'sprint') {
      return !isAbnormalSprintRunServer(log.score, log.total);
    }
    if (log.mode === 'standard') {
      return !isAbnormalStandardQuizServer(log.score, log.total, log.durationSec);
    }
    return log.score >= 0 && log.total >= log.score;
  });
  if (filteredLogs.length !== prevLogs.length) {
    changed = true;
  }

  if (!changed) {
    return { record: u, changed: false };
  }

  return {
    changed: true,
    record: {
      ...u,
      correctAnswersCount,
      totalAnswersCount,
      jpToEnCorrect,
      jpToEnTotal,
      enToJpCorrect,
      enToJpTotal,
      bestSprintScore,
      sprintLastScore,
      sprintRunsCount,
      sprintCorrectTotal,
      sprintAnswersTotal,
      quizLogs: filteredLogs,
    },
  };
}

function loadAnalyticsDb(): AnalyticsDatabase {
  try {
    const resolvedPath = path.resolve(ANALYTICS_FILE);
    if (!resolvedPath.startsWith(DATA_DIR + path.sep)) {
      return { users: {}, sprintRuns: [] };
    }
    if (!fs.existsSync(resolvedPath)) {
      return { users: {}, sprintRuns: [] };
    }
    const raw = fs.readFileSync(resolvedPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<AnalyticsDatabase>;
    const rawUsers = parsed.users && typeof parsed.users === 'object' ? parsed.users : {};
    const cleanedUsers: Record<string, StoredUserAnalytics> = {};
    let hadAnomaly = false;
    for (const [uid, record] of Object.entries(rawUsers)) {
      if (!record || typeof record !== 'object') continue;
      const sanitized = sanitizeStoredUserAnalytics(record);
      if (sanitized.changed) hadAnomaly = true;
      cleanedUsers[uid] = sanitized.record;
    }

    const rawSprintRuns = Array.isArray(parsed.sprintRuns)
      ? parsed.sprintRuns.slice(0, MAX_STORED_SPRINT_RUNS)
      : [];
    const cleanedSprintRuns = rawSprintRuns.filter(
      (run) => run && typeof run === 'object' && !isAbnormalSprintRunServer(run.score, run.answeredCount)
    );
    if (cleanedSprintRuns.length !== rawSprintRuns.length) {
      hadAnomaly = true;
    }

    const dbObj: AnalyticsDatabase = {
      users: cleanedUsers,
      sprintRuns: cleanedSprintRuns,
    };

    if (hadAnomaly) {
      try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        const tmpPath = path.join(DATA_DIR, `analytics.${crypto.randomUUID()}.tmp`);
        fs.writeFileSync(tmpPath, JSON.stringify(dbObj), 'utf-8');
        fs.renameSync(tmpPath, ANALYTICS_FILE);
        console.log('Auto-purged abnormal sprint/quiz records from analytics.json on startup.');
      } catch {
        // Ignore startup write error
      }
    }

    return dbObj;
  } catch {
    return { users: {}, sprintRuns: [] };
  }
}

const analyticsDb: AnalyticsDatabase = loadAnalyticsDb();

function saveAnalyticsDb() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpPath = path.join(DATA_DIR, `analytics.${crypto.randomUUID()}.tmp`);
    fs.writeFileSync(tmpPath, JSON.stringify(analyticsDb), 'utf-8');
    fs.renameSync(tmpPath, ANALYTICS_FILE);
  } catch (err) {
    console.warn('Could not persist analytics file to disk:', err instanceof Error ? err.message : err);
  }
}

interface StoredWordStat {
  c: number;
  i: number;
}

interface WordStatsDatabase {
  stats: Record<string, StoredWordStat>;
  seededStats?: Record<string, StoredWordStat>;
  userCount?: number;
  updatedAt: string;
}

function sanitizeWordProgressServer(raw: unknown): Record<string, StoredWordStat> {
  const clean: Record<string, StoredWordStat> = {};
  if (!raw || typeof raw !== 'object') return clean;
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 3600) break;
    const idNum = Number(k);
    if (!Number.isInteger(idNum) || idNum < 1 || idNum >= 10000 || !v || typeof v !== 'object') {
      continue;
    }
    const entry = v as { c?: unknown; i?: unknown; correctCount?: unknown; incorrectCount?: unknown };
    const rawC = entry.c ?? entry.correctCount ?? 0;
    const rawI = entry.i ?? entry.incorrectCount ?? 0;
    const c =
      typeof rawC === 'number' && Number.isFinite(rawC)
        ? Math.min(1_000_000, Math.max(0, Math.trunc(rawC)))
        : 0;
    const i =
      typeof rawI === 'number' && Number.isFinite(rawI)
        ? Math.min(1_000_000, Math.max(0, Math.trunc(rawI)))
        : 0;
    if (c + i > 0) {
      clean[String(idNum)] = { c, i };
      count += 1;
    }
  }
  return clean;
}

function sanitizeWordStatMap(raw: unknown): Record<string, StoredWordStat> {
  const sanitized: Record<string, StoredWordStat> = {};
  if (!raw || typeof raw !== 'object') return sanitized;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const idNum = Number(k);
    if (!Number.isInteger(idNum) || idNum <= 0 || idNum >= 10000 || !v || typeof v !== 'object') {
      continue;
    }
    const entry = v as Partial<StoredWordStat & { correct?: number; incorrect?: number }>;
    const rawC = entry.c ?? entry.correct ?? 0;
    const rawI = entry.i ?? entry.incorrect ?? 0;
    const c =
      typeof rawC === 'number' && Number.isFinite(rawC)
        ? Math.min(100_000_000, Math.max(0, Math.trunc(rawC)))
        : 0;
    const i =
      typeof rawI === 'number' && Number.isFinite(rawI)
        ? Math.min(100_000_000, Math.max(0, Math.trunc(rawI)))
        : 0;
    if (c + i > 0) {
      sanitized[String(idNum)] = { c, i };
    }
  }
  return sanitized;
}

function loadWordStatsDb(): WordStatsDatabase {
  try {
    const resolvedPath = path.resolve(WORD_STATS_FILE);
    if (!resolvedPath.startsWith(DATA_DIR + path.sep)) {
      return { stats: {}, seededStats: {}, userCount: 0, updatedAt: '' };
    }
    if (!fs.existsSync(resolvedPath)) {
      return { stats: {}, seededStats: {}, userCount: 0, updatedAt: '' };
    }
    const raw = fs.readFileSync(resolvedPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<WordStatsDatabase>;
    return {
      stats: sanitizeWordStatMap(parsed.stats),
      seededStats: sanitizeWordStatMap(parsed.seededStats),
      userCount:
        typeof parsed.userCount === 'number' && Number.isFinite(parsed.userCount)
          ? Math.max(0, Math.trunc(parsed.userCount))
          : 0,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  } catch {
    return { stats: {}, seededStats: {}, userCount: 0, updatedAt: '' };
  }
}

const wordStatsDb: WordStatsDatabase = loadWordStatsDb();

function recomputeWordStatsFromUsers() {
  const fromUsers: Record<string, StoredWordStat> = {};
  let usersWithProgress = 0;

  for (const userRec of Object.values(analyticsDb.users)) {
    if (!userRec?.wordProgress || typeof userRec.wordProgress !== 'object') continue;
    const keys = Object.keys(userRec.wordProgress);
    if (keys.length === 0) continue;
    usersWithProgress += 1;
    for (const [wordId, entry] of Object.entries(userRec.wordProgress)) {
      const idNum = Number(wordId);
      if (!Number.isInteger(idNum) || idNum < 1 || idNum >= 10000) continue;
      const c = Math.max(0, Math.trunc(Number(entry?.c) || 0));
      const i = Math.max(0, Math.trunc(Number(entry?.i) || 0));
      if (c + i <= 0) continue;
      const strKey = String(idNum);
      const prev = fromUsers[strKey] || { c: 0, i: 0 };
      fromUsers[strKey] = {
        c: Math.min(100_000_000, prev.c + c),
        i: Math.min(100_000_000, prev.i + i),
      };
    }
  }

  const merged: Record<string, StoredWordStat> = { ...wordStatsDb.stats };
  const seeded = wordStatsDb.seededStats || {};
  const allIds = new Set<string>([...Object.keys(fromUsers), ...Object.keys(seeded)]);
  for (const idStr of allIds) {
    const u = fromUsers[idStr];
    const s = seeded[idStr];
    const c = Math.max(u?.c ?? 0, s?.c ?? 0, merged[idStr]?.c ?? 0);
    const i = Math.max(u?.i ?? 0, s?.i ?? 0, merged[idStr]?.i ?? 0);
    if (c + i > 0) {
      merged[idStr] = { c, i };
    }
  }
  if (allIds.size > 0) {
    wordStatsDb.stats = merged;
    wordStatsDb.userCount = Math.max(wordStatsDb.userCount || 0, usersWithProgress);
    wordStatsDb.updatedAt = new Date().toISOString();
  }
}

recomputeWordStatsFromUsers();

let wordStatsSaveTimer: NodeJS.Timeout | null = null;
function saveWordStatsDbSoon() {
  if (wordStatsSaveTimer) return;
  wordStatsSaveTimer = setTimeout(() => {
    wordStatsSaveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const resolvedPath = path.resolve(WORD_STATS_FILE);
      if (!resolvedPath.startsWith(DATA_DIR + path.sep)) return;
      const tmpPath = path.join(DATA_DIR, `word-stats.${crypto.randomUUID()}.tmp`);
      fs.writeFileSync(tmpPath, JSON.stringify(wordStatsDb), 'utf-8');
      fs.renameSync(tmpPath, WORD_STATS_FILE);
    } catch (err) {
      console.warn('Could not persist word-stats file to disk:', err instanceof Error ? err.message : err);
    }
  }, 400);
}

const wordStatsRateLimits = new Map<string, { count: number; resetAt: number }>();
const WORD_STATS_WINDOW_MS = 60 * 1000;
const WORD_STATS_MAX_PER_WINDOW = 60;

type FeedbackCategory = 'add_word' | 'pos_issue' | 'meaning_issue' | 'other_issue';
type FeedbackStatus = 'pending' | 'approved' | 'rejected';

interface StoredWordFeedbackReport {
  id: string;
  category: FeedbackCategory;
  status: FeedbackStatus;
  targetWordId: number | null;
  targetWord: string;
  targetMeaning: string;
  targetPartOfSpeech: string;
  targetChapter: number | null;
  proposedWord: string;
  proposedMeaning: string;
  proposedPartOfSpeech: string;
  proposedExample: string;
  proposedExampleTranslation: string;
  proposedChapter: number;
  comment: string;
  reporterUid: string;
  reporterName: string;
  reporterEmail: string;
  createdAt: string;
  reviewedAt?: string;
  adminNote?: string;
  appliedWordId?: number;
}

interface StoredWordOverride {
  wordId: number;
  word?: string;
  meaning?: string;
  partOfSpeech?: string;
  example?: string;
  exampleTranslation?: string;
  updatedAt: string;
}

interface FeedbackDatabase {
  reports: StoredWordFeedbackReport[];
  additions: ServerWord[];
  overrides: Record<string, StoredWordOverride>;
  updatedAt: string;
}

function loadFeedbackDb(): FeedbackDatabase {
  try {
    const resolvedPath = path.resolve(FEEDBACK_FILE);
    if (!resolvedPath.startsWith(DATA_DIR + path.sep)) {
      return { reports: [], additions: [], overrides: {}, updatedAt: '' };
    }
    if (!fs.existsSync(resolvedPath)) {
      return { reports: [], additions: [], overrides: {}, updatedAt: '' };
    }
    const raw = fs.readFileSync(resolvedPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<FeedbackDatabase>;
    return {
      reports: Array.isArray(parsed.reports) ? parsed.reports : [],
      additions: Array.isArray(parsed.additions) ? parsed.additions : [],
      overrides: parsed.overrides && typeof parsed.overrides === 'object' ? parsed.overrides : {},
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  } catch {
    return { reports: [], additions: [], overrides: {}, updatedAt: '' };
  }
}

const feedbackDb: FeedbackDatabase = loadFeedbackDb();

function getEffectiveAllWords(): ServerWord[] {
  const overrides = feedbackDb.overrides || {};
  const core = ALL_WORDS.map((w) => {
    const ov = overrides[String(w.id)];
    if (!ov) return w;
    return {
      ...w,
      word: ov.word || w.word,
      meaning: ov.meaning || w.meaning,
      partOfSpeech: ov.partOfSpeech || w.partOfSpeech,
      example: ov.example !== undefined ? ov.example : w.example,
      exampleTranslation: ov.exampleTranslation !== undefined ? ov.exampleTranslation : w.exampleTranslation,
    };
  });
  const additions = (feedbackDb.additions || []).map((w) => {
    const ov = overrides[String(w.id)];
    if (!ov) return w;
    return {
      ...w,
      word: ov.word || w.word,
      meaning: ov.meaning || w.meaning,
      partOfSpeech: ov.partOfSpeech || w.partOfSpeech,
      example: ov.example !== undefined ? ov.example : w.example,
      exampleTranslation: ov.exampleTranslation !== undefined ? ov.exampleTranslation : w.exampleTranslation,
    };
  });
  return [...core, ...additions];
}

function rebuildEffectiveWordIndexes() {
  indexWordListForLookup(getEffectiveAllWords());
}

rebuildEffectiveWordIndexes();

function saveFeedbackDb() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpPath = path.join(DATA_DIR, `wordbook-feedback.${crypto.randomUUID()}.tmp`);
    fs.writeFileSync(tmpPath, JSON.stringify(feedbackDb), 'utf-8');
    fs.renameSync(tmpPath, FEEDBACK_FILE);
  } catch (err) {
    console.warn('Could not persist feedback file to disk:', err instanceof Error ? err.message : err);
  }
}

interface PublishedWordEntry {
  word: string;
  meaning: string;
  partOfSpeech: string;
  example: string;
  exampleTranslation: string;
}

interface StoredPublishedWordbook {
  id: string;
  title: string;
  description: string;
  authorUid: string;
  authorName: string;
  authorPhotoURL: string;
  words: PublishedWordEntry[];
  importCount: number;
  createdAt: string;
  updatedAt: string;
}

interface PublishedWordbooksDatabase {
  books: StoredPublishedWordbook[];
}

function loadPublishedWordbooksDb(): PublishedWordbooksDatabase {
  try {
    const resolved = path.resolve(PUBLISHED_WORDBOOKS_FILE);
    if (!resolved.startsWith(DATA_DIR + path.sep)) {
      return { books: [] };
    }
    const raw = fs.readFileSync(resolved, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PublishedWordbooksDatabase>;
    const rawBooks = Array.isArray(parsed.books) ? parsed.books : [];
    const books: StoredPublishedWordbook[] = rawBooks
      .filter((b): b is StoredPublishedWordbook => Boolean(b && typeof b.id === 'string' && typeof b.title === 'string' && Array.isArray(b.words)))
      .slice(0, MAX_PUBLISHED_WORDBOOKS)
      .map((b) => ({
        id: safeString(b.id, 64, crypto.randomUUID()),
        title: safeString(b.title, 60, '無題の単語帳'),
        description: safeString(b.description, 240, ''),
        authorUid: safeString(b.authorUid, 128, ''),
        authorName: safeString(b.authorName, 40, 'ゲスト'),
        authorPhotoURL: safePhotoUrl(b.authorPhotoURL),
        words: b.words
          .filter((w): w is PublishedWordEntry => Boolean(w && typeof w.word === 'string' && typeof w.meaning === 'string'))
          .slice(0, MAX_WORDS_PER_PUBLISHED_WORDBOOK)
          .map((w) => ({
            word: safeString(w.word, 80, ''),
            meaning: safeString(w.meaning, 140, ''),
            partOfSpeech: ALLOWED_POS.has(w.partOfSpeech) ? w.partOfSpeech : 'その他',
            example: safeString(w.example, 240, ''),
            exampleTranslation: safeString(w.exampleTranslation, 240, ''),
          }))
          .filter((w) => w.word.length > 0 && w.meaning.length > 0),
        importCount: typeof b.importCount === 'number' && Number.isFinite(b.importCount) ? Math.max(0, Math.trunc(b.importCount)) : 0,
        createdAt: typeof b.createdAt === 'string' ? b.createdAt : new Date().toISOString(),
        updatedAt: typeof b.updatedAt === 'string' ? b.updatedAt : new Date().toISOString(),
      }))
      .filter((b) => b.words.length > 0);
    return { books };
  } catch {
    return { books: [] };
  }
}

const publishedWordbooksDb: PublishedWordbooksDatabase = loadPublishedWordbooksDb();

function savePublishedWordbooksDb() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const resolved = path.resolve(PUBLISHED_WORDBOOKS_FILE);
    if (!resolved.startsWith(DATA_DIR + path.sep)) return;
    const tmpPath = path.join(DATA_DIR, `published-wordbooks.${crypto.randomUUID()}.tmp`);
    fs.writeFileSync(tmpPath, JSON.stringify(publishedWordbooksDb), 'utf-8');
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    console.warn('Could not persist published wordbooks file to disk:', err instanceof Error ? err.message : err);
  }
}

function serializeSharedWordbook(book: StoredPublishedWordbook, viewerUid: string | null) {
  return {
    id: book.id,
    title: book.title,
    description: book.description,
    authorName: book.authorName,
    authorPhotoURL: book.authorPhotoURL || undefined,
    isMine: Boolean(viewerUid && book.authorUid && book.authorUid === viewerUid),
    wordCount: book.words.length,
    words: book.words,
    importCount: book.importCount,
    createdAt: book.createdAt,
    updatedAt: book.updatedAt,
  };
}

async function verifyOptionalFirebaseViewer(authHeader: unknown): Promise<{
  uid: string;
  email: string;
  name: string;
  photoURL: string;
} | null> {
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken || idToken.length > 4096) return null;
  try {
    const auth = await getLazyAdminAuth();
    const decoded = await auth.verifyIdToken(idToken);
    if (!decoded?.uid) return null;
    return {
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email.trim().slice(0, 128) : '',
      name: safeString(decoded.name, 40, ''),
      photoURL: safePhotoUrl(decoded.picture),
    };
  } catch {
    return null;
  }
}

const publishWordbookRateLimits = new Map<string, { count: number; resetAt: number }>();
const PUBLISH_WORDBOOK_WINDOW_MS = 10 * 60 * 1000;
const PUBLISH_WORDBOOK_MAX_PER_WINDOW = 15;
const importCountDedupe = new Map<string, number>();
const IMPORT_DEDUPE_TTL_MS = 10 * 60 * 1000;

const clampServerInt = (val: unknown, min: number, max: number, fallback: number): number => {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(val)));
};

const safeString = (val: unknown, maxLen: number, fallback = ''): string => {
  if (typeof val !== 'string') return fallback;
  return val.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen);
};

const safePhotoUrl = (val: unknown): string => {
  const s = safeString(val, 512, '');
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'https:' ? s : '';
  } catch {
    return '';
  }
};

interface StoredBannedAccount {
  key: string;
  uid: string;
  email: string;
  displayName: string;
  reason: string;
  bannedAt: string;
}

interface BannedAccountsDatabase {
  accounts: Record<string, StoredBannedAccount>;
}

function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().toLowerCase().slice(0, 128);
}

function loadBannedAccountsDb(): BannedAccountsDatabase {
  try {
    const resolvedPath = path.resolve(BANNED_ACCOUNTS_FILE);
    if (!resolvedPath.startsWith(DATA_DIR + path.sep)) {
      return { accounts: {} };
    }
    if (!fs.existsSync(resolvedPath)) {
      return { accounts: {} };
    }
    const raw = fs.readFileSync(resolvedPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<BannedAccountsDatabase>;
    const sanitized: Record<string, StoredBannedAccount> = {};
    if (parsed.accounts && typeof parsed.accounts === 'object') {
      for (const [k, v] of Object.entries(parsed.accounts)) {
        if (!v || typeof v !== 'object') continue;
        const entry = v as Partial<StoredBannedAccount>;
        const uid = safeString(entry.uid, 128, '');
        const email = normalizeEmail(entry.email);
        const key = safeString(entry.key || k, 160, '');
        if (!key || (!uid && !email)) continue;
        sanitized[key] = {
          key,
          uid,
          email,
          displayName: safeString(entry.displayName, 64, ''),
          reason: safeString(entry.reason, 300, ''),
          bannedAt:
            typeof entry.bannedAt === 'string' && !Number.isNaN(Date.parse(entry.bannedAt))
              ? entry.bannedAt
              : new Date().toISOString(),
        };
      }
    }
    return { accounts: sanitized };
  } catch {
    return { accounts: {} };
  }
}

const bannedAccountsDb: BannedAccountsDatabase = loadBannedAccountsDb();

function saveBannedAccountsDb() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const resolvedPath = path.resolve(BANNED_ACCOUNTS_FILE);
    if (!resolvedPath.startsWith(DATA_DIR + path.sep)) return;
    const tmpPath = path.join(DATA_DIR, `banned-accounts.${crypto.randomUUID()}.tmp`);
    fs.writeFileSync(tmpPath, JSON.stringify(bannedAccountsDb), 'utf-8');
    fs.renameSync(tmpPath, resolvedPath);
  } catch (err) {
    console.warn('Could not persist banned accounts file to disk:', err instanceof Error ? err.message : err);
  }
}

function findBanRecord(uid?: string, email?: string): StoredBannedAccount | null {
  const cleanUid = safeString(uid, 128, '');
  const cleanEmail = normalizeEmail(email);
  if (!cleanUid && !cleanEmail) return null;
  if (cleanUid && bannedAccountsDb.accounts[cleanUid]) {
    return bannedAccountsDb.accounts[cleanUid];
  }
  for (const record of Object.values(bannedAccountsDb.accounts)) {
    if (cleanUid && record.uid && record.uid === cleanUid) {
      return record;
    }
    if (cleanEmail && record.email && record.email === cleanEmail) {
      return record;
    }
  }
  return null;
}

function getBannedUidList(): string[] {
  const uidSet = new Set<string>();
  const bannedEmails = new Set<string>();
  for (const record of Object.values(bannedAccountsDb.accounts)) {
    if (record.uid) uidSet.add(record.uid);
    if (record.email) bannedEmails.add(record.email);
  }
  if (bannedEmails.size > 0) {
    for (const user of Object.values(analyticsDb.users)) {
      const userEmail = normalizeEmail(user.email);
      if (user.uid && userEmail && bannedEmails.has(userEmail)) {
        uidSet.add(user.uid);
      }
    }
  }
  return Array.from(uidSet);
}

function listBannedAccounts(): StoredBannedAccount[] {
  return Object.values(bannedAccountsDb.accounts).sort((a, b) =>
    b.bannedAt.localeCompare(a.bannedAt)
  );
}

const computePct = (correct: number, total: number): number => {
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((correct / total) * 100)));
};

function verifyAdminPassword(candidate: string): boolean {
  if (!candidate || candidate.length > 256) return false;
  const envPass = process.env.ADMIN_PASSWORD;
  if (envPass && envPass.length > 0) {
    const a = crypto.createHash('sha256').update(candidate).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }
  const derived = crypto.scryptSync(candidate, ADMIN_SALT, 64);
  const expected = Buffer.from(ADMIN_SCRYPT_HASH, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

const adminLoginAttempts = new Map<string, { count: number; resetAt: number }>();
const revokedAdminJtis = new Map<string, number>();

function signAdminToken(): string {
  const jti = crypto.randomUUID();
  const exp = Date.now() + ADMIN_SESSION_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ role: 'admin', jti, exp }), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminBearerToken(authHeader: unknown): { ok: boolean; jti?: string; exp?: number } {
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return { ok: false };
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false };
  const [payload, sig] = parts;
  if (!payload || !sig) return { ok: false };
  const expectedSig = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf-8');
  const expectedBuf = Buffer.from(expectedSig, 'utf-8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { ok: false };
  }
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as {
      role?: string;
      jti?: string;
      exp?: number;
    };
    if (decoded.role !== 'admin' || !decoded.jti || typeof decoded.exp !== 'number') {
      return { ok: false };
    }
    if (Date.now() > decoded.exp) {
      return { ok: false };
    }
    if (revokedAdminJtis.has(decoded.jti)) {
      return { ok: false };
    }
    return { ok: true, jti: decoded.jti, exp: decoded.exp };
  } catch {
    return { ok: false };
  }
}

function getClientIp(req: express.Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, activeRooms: rooms.size });
  });

  app.get('/api/banned-uids', (_req, res) => {
    res.json({ uids: getBannedUidList() });
  });

  app.get('/api/account/ban-status', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    const idToken = authHeader.slice('Bearer '.length).trim();
    if (!idToken || idToken.length > 4096) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    try {
      const adminAuth = await getLazyAdminAuth();
      const decoded = await adminAuth.verifyIdToken(idToken);
      if (!decoded?.uid) {
        res.status(401).json({ error: 'INVALID_TOKEN' });
        return;
      }
      const ban = findBanRecord(decoded.uid, typeof decoded.email === 'string' ? decoded.email : '');
      if (ban) {
        res.json({
          banned: true,
          reason: ban.reason,
          bannedAt: ban.bannedAt,
        });
        return;
      }
      res.json({ banned: false });
    } catch {
      res.status(401).json({ error: 'INVALID_TOKEN' });
    }
  });

  app.post('/api/translate-word', async (req, res) => {
    const ip = getClientIp(req);
    const now = Date.now();
    const rateEntry = translateRateLimits.get(ip);
    if (rateEntry && now < rateEntry.resetAt) {
      if (rateEntry.count >= TRANSLATE_MAX_PER_WINDOW) {
        const retryAfterSec = Math.max(1, Math.ceil((rateEntry.resetAt - now) / 1000));
        res.status(429).json({
          error: 'RATE_LIMITED',
          retryAfterSec,
          message: '翻訳リクエストが多すぎます。少し待ってから再度お試しください。',
        });
        return;
      }
      rateEntry.count += 1;
    } else {
      translateRateLimits.set(ip, { count: 1, resetAt: now + TRANSLATE_WINDOW_MS });
      if (translateRateLimits.size > 500) {
        for (const [key, entry] of translateRateLimits.entries()) {
          if (now >= entry.resetAt) translateRateLimits.delete(key);
        }
      }
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawText = safeString(body.text, 120, '');
    const direction = body.direction === 'ja_to_en' ? 'ja_to_en' : body.direction === 'en_to_ja' ? 'en_to_ja' : null;

    if (!rawText || !direction) {
      res.status(400).json({
        error: 'INVALID_REQUEST',
        message: '翻訳するテキストと方向を指定してください。',
      });
      return;
    }

    const localMatch = findLocalVocabMatch(rawText, direction);
    if (localMatch) {
      res.json(localMatch);
      return;
    }

    const geminiSdk = await getLazyGeminiSdk();
    if (geminiSdk) {
      const { client: geminiClient, Type, ThinkingLevel } = geminiSdk;

      const prompt =
        direction === 'en_to_ja'
          ? [
              `Translate the English vocabulary word or phrase "${rawText}" for a Japanese university-entrance English wordbook.`,
              'Provide:',
              '- translatedText: concise, natural Japanese meaning(s) separated by "、", e.g. "〜を放棄する、〜を断念する".',
              '- partOfSpeech: one of "動詞", "名詞", "形容詞", "副詞", "その他".',
              '- example: one natural, concise English example sentence (6-14 words) using the target expression.',
              '- exampleTranslation: natural Japanese translation of that example sentence.',
            ].join('\n')
          : [
              `Translate the Japanese word or meaning "${rawText}" into the single most standard English vocabulary word or short phrase for a Japanese university-entrance English wordbook.`,
              'Provide:',
              '- translatedText: the standard lowercase English word or short phrase (no Japanese characters or trailing punctuation).',
              '- partOfSpeech: one of "動詞", "名詞", "形容詞", "副詞", "その他".',
              '- example: one natural, concise English example sentence (6-14 words) using that English word or phrase.',
              '- exampleTranslation: natural Japanese translation of that example sentence.',
            ].join('\n');

      try {
        const response = await withTimeout(
          geminiClient.models.generateContent({
            model: 'gemini-3.5-flash-lite',
            contents: prompt,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  translatedText: { type: Type.STRING },
                  partOfSpeech: {
                    type: Type.STRING,
                    enum: ['動詞', '名詞', '形容詞', '副詞', 'その他'],
                  },
                  example: { type: Type.STRING },
                  exampleTranslation: { type: Type.STRING },
                },
                required: ['translatedText', 'partOfSpeech', 'example', 'exampleTranslation'],
              },
            },
          }),
          5500,
          'GEMINI'
        );

        const rawJson = (response.text || '')
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const parsed = JSON.parse(rawJson) as {
          translatedText?: unknown;
          partOfSpeech?: unknown;
          example?: unknown;
          exampleTranslation?: unknown;
        };

        const translatedText = safeString(parsed.translatedText, direction === 'ja_to_en' ? 120 : 200, '');
        if (translatedText) {
          const rawPos = safeString(parsed.partOfSpeech, 32, 'その他');
          res.json({
            translatedText,
            partOfSpeech: ALLOWED_POS.has(rawPos) ? rawPos : 'その他',
            example: safeString(parsed.example, 300, ''),
            exampleTranslation: safeString(parsed.exampleTranslation, 300, ''),
            engine: 'server_ai',
          });
          return;
        }
      } catch (err) {
        console.warn('Gemini single translation fallback triggered:', err instanceof Error ? err.message : err);
      }
    }

    const fallback = await translateWithPublicDictionaryApis(rawText, direction);
    if (fallback) {
      res.json(fallback);
      return;
    }

    res.status(502).json({
      error: 'TRANSLATION_FAILED',
      message: '自動翻訳に失敗しました。手動で入力するか再度お試しください。',
    });
  });

  app.post('/api/translate-words-batch', async (req, res) => {
    const ip = getClientIp(req);
    const now = Date.now();
    const rateEntry = translateRateLimits.get(ip);
    if (rateEntry && now < rateEntry.resetAt) {
      if (rateEntry.count >= TRANSLATE_MAX_PER_WINDOW) {
        const retryAfterSec = Math.max(1, Math.ceil((rateEntry.resetAt - now) / 1000));
        res.status(429).json({
          error: 'RATE_LIMITED',
          retryAfterSec,
          message: '翻訳リクエストが多すぎます。少し待ってから再度お試しください。',
        });
        return;
      }
      rateEntry.count += 1;
    } else {
      translateRateLimits.set(ip, { count: 1, resetAt: now + TRANSLATE_WINDOW_MS });
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawItems = Array.isArray(body.items) ? body.items : null;
    if (!rawItems || rawItems.length === 0 || rawItems.length > 25) {
      res.status(400).json({
        error: 'INVALID_REQUEST',
        message: '1〜25件の翻訳対象を指定してください。',
      });
      return;
    }

    const normalizedItems = rawItems.map((entry) => {
      const obj = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
      const text = safeString(obj.text, 120, '');
      const direction =
        obj.direction === 'ja_to_en'
          ? ('ja_to_en' as const)
          : obj.direction === 'en_to_ja'
            ? ('en_to_ja' as const)
            : null;
      return { text, direction };
    });

    if (normalizedItems.some((item) => !item.text || !item.direction)) {
      res.status(400).json({
        error: 'INVALID_REQUEST',
        message: '各行のテキストと翻訳方向を正しく指定してください。',
      });
      return;
    }

    type BatchResultEntry =
      | {
          translatedText: string;
          partOfSpeech: string;
          example: string;
          exampleTranslation: string;
          engine: 'local_vocab' | 'server_ai' | 'dictionary_ai';
        }
      | { error: string };

    const results: (BatchResultEntry | null)[] = normalizedItems.map((item) =>
      findLocalVocabMatch(item.text, item.direction!)
    );

    const pendingIndices: number[] = [];
    results.forEach((entry, idx) => {
      if (!entry) pendingIndices.push(idx);
    });

    const geminiSdk = pendingIndices.length > 0 ? await getLazyGeminiSdk() : null;
    if (geminiSdk && pendingIndices.length > 0) {
      const { client: geminiClient, Type, ThinkingLevel } = geminiSdk;
      const listText = pendingIndices
        .map((origIdx, pos) => {
          const item = normalizedItems[origIdx];
          return `${pos}. [${item.direction === 'en_to_ja' ? 'EN->JA' : 'JA->EN'}] "${item.text}"`;
        })
        .join('\n');

      const prompt = [
        'Translate every numbered vocabulary item below for a Japanese university-entrance English wordbook.',
        'Return a JSON array with exact length matching the input count, in the exact same order (index 0..N-1).',
        'Rules:',
        '- For EN->JA: translatedText is concise natural Japanese meaning(s) separated by "、".',
        '- For JA->EN: translatedText is the most standard lowercase English word or short phrase (no Japanese chars or trailing punctuation).',
        '- partOfSpeech: one of "動詞", "名詞", "形容詞", "副詞", "その他".',
        '- example: one concise natural English example sentence (6-14 words) using the target expression.',
        '- exampleTranslation: natural Japanese translation of that example sentence.',
        '',
        listText,
      ].join('\n');

      try {
        const response = await withTimeout(
          geminiClient.models.generateContent({
            model: 'gemini-3.5-flash-lite',
            contents: prompt,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    translatedText: { type: Type.STRING },
                    partOfSpeech: {
                      type: Type.STRING,
                      enum: ['動詞', '名詞', '形容詞', '副詞', 'その他'],
                    },
                    example: { type: Type.STRING },
                    exampleTranslation: { type: Type.STRING },
                  },
                  required: ['translatedText', 'partOfSpeech', 'example', 'exampleTranslation'],
                },
              },
            },
          }),
          9000,
          'GEMINI_BATCH'
        );

        const rawJson = (response.text || '')
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const parsedList = JSON.parse(rawJson) as Array<{
          translatedText?: unknown;
          partOfSpeech?: unknown;
          example?: unknown;
          exampleTranslation?: unknown;
        }>;

        if (Array.isArray(parsedList)) {
          pendingIndices.forEach((origIdx, pos) => {
            const item = normalizedItems[origIdx];
            const parsed = parsedList[pos];
            const translatedText = parsed
              ? safeString(parsed.translatedText, item.direction === 'ja_to_en' ? 120 : 200, '')
              : '';
            if (translatedText) {
              const rawPos = safeString(parsed?.partOfSpeech, 32, 'その他');
              results[origIdx] = {
                translatedText,
                partOfSpeech: ALLOWED_POS.has(rawPos) ? rawPos : 'その他',
                example: safeString(parsed?.example, 300, ''),
                exampleTranslation: safeString(parsed?.exampleTranslation, 300, ''),
                engine: 'server_ai',
              };
            }
          });
        }
      } catch (err) {
        console.warn('Gemini batch translation fallback triggered:', err instanceof Error ? err.message : err);
      }
    }

    const remainingIndices: number[] = [];
    results.forEach((entry, idx) => {
      if (!entry) remainingIndices.push(idx);
    });

    if (remainingIndices.length > 0) {
      const CONCURRENCY = 4;
      let cursor = 0;
      const workers = Array.from({ length: Math.min(CONCURRENCY, remainingIndices.length) }, async () => {
        while (cursor < remainingIndices.length) {
          const origIdx = remainingIndices[cursor++];
          const item = normalizedItems[origIdx];
          const fallback = await translateWithPublicDictionaryApis(item.text, item.direction!);
          results[origIdx] = fallback || { error: '翻訳できませんでした。' };
        }
      });
      await Promise.all(workers);
    }

    res.json({
      results: results.map((entry) => entry || { error: '翻訳できませんでした。' }),
    });
  });

  app.post('/api/analytics/sync', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    const idToken = authHeader.slice('Bearer '.length).trim();
    if (!idToken) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }

    let decoded;
    try {
      const adminAuth = await getLazyAdminAuth();
      decoded = await adminAuth.verifyIdToken(idToken);
    } catch {
      res.status(401).json({ error: 'INVALID_TOKEN' });
      return;
    }

    if (!decoded.uid || decoded.email_verified !== true) {
      res.status(403).json({ error: 'EMAIL_NOT_VERIFIED' });
      return;
    }

    const syncBan = findBanRecord(decoded.uid, typeof decoded.email === 'string' ? decoded.email : '');
    if (syncBan) {
      res.status(403).json({
        error: 'ACCOUNT_BANNED',
        message: 'このアカウントは利用停止（BAN）されています。',
        reason: syncBan.reason,
        bannedAt: syncBan.bannedAt,
      });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawStats = (body.stats && typeof body.stats === 'object' ? body.stats : {}) as Record<string, unknown>;
    const rawSprintRun =
      body.sprintRun && typeof body.sprintRun === 'object'
        ? (body.sprintRun as Record<string, unknown>)
        : null;

    const rawQuizAttempt =
      body.quizAttempt && typeof body.quizAttempt === 'object'
        ? (body.quizAttempt as Record<string, unknown>)
        : null;

    const uid = decoded.uid;
    const email = safeString(decoded.email || '', 128);
    const fallbackName = email ? email.split('@')[0] : 'Learner';
    const displayName =
      safeString(decoded.name || body.displayName || fallbackName, 64, fallbackName) || fallbackName;
    const photoURL = safePhotoUrl(decoded.picture || body.photoURL);
    const nowIso = new Date().toISOString();

    const prevUser = analyticsDb.users[uid];
    const existingLogs = Array.isArray(prevUser?.quizLogs) ? [...prevUser.quizLogs] : [];
    let totalQuizSeconds = clampServerInt(prevUser?.totalQuizSeconds, 0, 100_000_000, 0);
    let lastQuizAt = prevUser?.lastQuizAt || '';

    const newTotalAnswers = clampServerInt(rawStats.totalAnswersCount, 0, 10_000_000, 0);
    if (prevUser && newTotalAnswers > prevUser.totalAnswersCount && !rawQuizAttempt) {
      lastQuizAt = nowIso;
    }

    let anomalyRemoved = false;

    if (rawQuizAttempt) {
      const attemptId = safeString(rawQuizAttempt.id, 64) || crypto.randomUUID();
      if (!existingLogs.some((item) => item.id === attemptId)) {
        const rawMode = rawQuizAttempt.mode;
        const mode: StoredUserQuizLog['mode'] =
          rawMode === 'sprint' || rawMode === 'battle' ? rawMode : 'standard';
        const quizType: BattleQuizType =
          rawQuizAttempt.quizType === 'en_to_jp' ? 'en_to_jp' : 'jp_to_en';
        const score = clampServerInt(rawQuizAttempt.score, 0, 100_000, 0);
        const total = clampServerInt(rawQuizAttempt.total, 0, 100_000, score);
        const durationSec = clampServerInt(rawQuizAttempt.durationSec, 0, 7200, mode === 'sprint' ? 30 : 1);
        const isAttemptAbnormal =
          mode === 'sprint'
            ? isAbnormalSprintRunServer(score, total)
            : mode === 'standard'
              ? isAbnormalStandardQuizServer(score, total, durationSec)
              : score < 0 || total < score;

        if (isAttemptAbnormal) {
          anomalyRemoved = true;
        } else {
          const chapterLabel = safeString(rawQuizAttempt.chapterLabel, 64, '');
          const rawTime = safeString(rawQuizAttempt.attemptedAt, 40, '');
          const attemptedAt =
            rawTime && !Number.isNaN(Date.parse(rawTime)) ? new Date(rawTime).toISOString() : nowIso;

          existingLogs.unshift({
            id: attemptId,
            mode,
            quizType,
            score,
            total,
            accuracy: computePct(score, total),
            durationSec: Math.max(1, durationSec),
            chapterLabel,
            attemptedAt,
          });
          if (existingLogs.length > 40) {
            existingLogs.length = 40;
          }
          totalQuizSeconds += Math.max(1, durationSec);
          lastQuizAt = attemptedAt;
        }
      }
    }

    const incomingWp = sanitizeWordProgressServer(body.wordProgress);
    const hasIncomingWp = Object.keys(incomingWp).length > 0;
    const mergedWordProgress: Record<string, StoredWordStat> | undefined =
      hasIncomingWp || prevUser?.wordProgress
        ? { ...(prevUser?.wordProgress || {}) }
        : undefined;
    if (mergedWordProgress && hasIncomingWp) {
      for (const [wordId, entry] of Object.entries(incomingWp)) {
        const prev = mergedWordProgress[wordId];
        mergedWordProgress[wordId] = prev
          ? { c: Math.max(prev.c, entry.c), i: Math.max(prev.i, entry.i) }
          : entry;
      }
    }

    const rawRecord: StoredUserAnalytics = {
      uid,
      displayName,
      email,
      photoURL,
      correctAnswersCount: clampServerInt(rawStats.correctAnswersCount, 0, 10_000_000, 0),
      totalAnswersCount: newTotalAnswers,
      jpToEnCorrect: clampServerInt(rawStats.jpToEnCorrect, 0, 10_000_000, 0),
      jpToEnTotal: clampServerInt(rawStats.jpToEnTotal, 0, 10_000_000, 0),
      enToJpCorrect: clampServerInt(rawStats.enToJpCorrect, 0, 10_000_000, 0),
      enToJpTotal: clampServerInt(rawStats.enToJpTotal, 0, 10_000_000, 0),
      bestSprintScore: clampServerInt(rawStats.bestSprintScore, 0, 1_000_000, 0),
      sprintLastScore: clampServerInt(rawStats.sprintLastScore, 0, 1_000_000, 0),
      sprintRunsCount: clampServerInt(rawStats.sprintRunsCount, 0, 1_000_000, 0),
      sprintCorrectTotal: clampServerInt(rawStats.sprintCorrectTotal, 0, 10_000_000, 0),
      sprintAnswersTotal: clampServerInt(rawStats.sprintAnswersTotal, 0, 10_000_000, 0),
      solvedQuizzesCount: clampServerInt(rawStats.solvedQuizzesCount, 0, 1_000_000, 0),
      viewedWordsCount: clampServerInt(rawStats.viewedWordsCount, 0, 10_000_000, 0),
      masteredCount: clampServerInt(body.masteredCount, 0, 3_600, 0),
      favoriteCount: clampServerInt(body.favoriteCount, 0, 3_600, 0),
      weakWordsCount: clampServerInt(body.weakWordsCount, 0, 3_600, 0),
      pointsXP: clampServerInt(rawStats.pointsXP, 0, 100_000_000, 0),
      streakDays: clampServerInt(rawStats.streakDays, 0, 100_000, 1),
      lastStudyDate: safeString(rawStats.lastStudyDate, 32, ''),
      firstSeenAt: prevUser?.firstSeenAt || nowIso,
      lastQuizAt,
      totalQuizSeconds,
      quizLogs: existingLogs,
      wordProgress: mergedWordProgress,
      updatedAt: nowIso,
    };

    const sanitizedUser = sanitizeStoredUserAnalytics(rawRecord);
    if (sanitizedUser.changed) {
      anomalyRemoved = true;
    }
    analyticsDb.users[uid] = sanitizedUser.record;
    if (hasIncomingWp) {
      recomputeWordStatsFromUsers();
      saveWordStatsDbSoon();
    }

    if (rawSprintRun) {
      const score = clampServerInt(rawSprintRun.score, 0, 1_000_000, 0);
      const answeredCount = clampServerInt(rawSprintRun.answeredCount, 0, 1_000_000, score);
      if (isAbnormalSprintRunServer(score, answeredCount)) {
        anomalyRemoved = true;
      } else {
        const quizType: BattleQuizType = rawSprintRun.quizType === 'en_to_jp' ? 'en_to_jp' : 'jp_to_en';
        const runEntry: StoredSprintRun = {
          id: crypto.randomUUID(),
          uid,
          displayName,
          email,
          score,
          answeredCount,
          accuracy: computePct(score, answeredCount),
          quizType,
          durationSec: 30,
          createdAt: nowIso,
        };
        analyticsDb.sprintRuns.unshift(runEntry);
        if (analyticsDb.sprintRuns.length > MAX_STORED_SPRINT_RUNS) {
          analyticsDb.sprintRuns.length = MAX_STORED_SPRINT_RUNS;
        }
      }
    }

    saveAnalyticsDb();
    res.json({ ok: true, anomalyRemoved });
  });

  app.post('/api/admin/login', (req, res) => {
    const ip = getClientIp(req);
    const now = Date.now();
    const attemptEntry = adminLoginAttempts.get(ip);
    if (attemptEntry && now < attemptEntry.resetAt && attemptEntry.count >= ADMIN_LOGIN_MAX_ATTEMPTS) {
      const retryAfterSec = Math.max(1, Math.ceil((attemptEntry.resetAt - now) / 1000));
      res.status(429).json({ error: 'TOO_MANY_ATTEMPTS', retryAfterSec });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const password = typeof body.password === 'string' ? body.password : '';

    if (!verifyAdminPassword(password)) {
      if (!attemptEntry || now >= attemptEntry.resetAt) {
        adminLoginAttempts.set(ip, { count: 1, resetAt: now + ADMIN_LOGIN_WINDOW_MS });
      } else {
        attemptEntry.count += 1;
      }
      res.status(401).json({ error: 'INVALID_PASSWORD' });
      return;
    }

    adminLoginAttempts.delete(ip);
    const token = signAdminToken();
    res.json({ token, expiresInMs: ADMIN_SESSION_TTL_MS });
  });

  app.post('/api/admin/logout', (req, res) => {
    const verified = verifyAdminBearerToken(req.headers.authorization);
    if (verified.ok && verified.jti && verified.exp) {
      revokedAdminJtis.set(verified.jti, verified.exp);
      const now = Date.now();
      for (const [jti, exp] of revokedAdminJtis.entries()) {
        if (now > exp) revokedAdminJtis.delete(jti);
      }
    }
    res.json({ ok: true });
  });

  app.get('/api/admin/overview', (req, res) => {
    const verified = verifyAdminBearerToken(req.headers.authorization);
    if (!verified.ok) {
      res.status(401).json({ error: 'ADMIN_UNAUTHORIZED' });
      return;
    }

    const usersList = Object.values(analyticsDb.users)
      .map((u) => {
        const ban = findBanRecord(u.uid, u.email);
        const { wordProgress: _omitWp, ...publicUser } = u;
        void _omitWp;
        return {
          ...publicUser,
          incorrectAnswersCount: Math.max(0, u.totalAnswersCount - u.correctAnswersCount),
          cumulativeAccuracy: computePct(u.correctAnswersCount, u.totalAnswersCount),
          jpToEnAccuracy: computePct(u.jpToEnCorrect, u.jpToEnTotal),
          enToJpAccuracy: computePct(u.enToJpCorrect, u.enToJpTotal),
          sprintAccuracy: computePct(u.sprintCorrectTotal, u.sprintAnswersTotal),
          firstSeenAt: u.firstSeenAt || u.updatedAt,
          lastQuizAt: u.lastQuizAt || '',
          totalQuizSeconds: u.totalQuizSeconds || 0,
          quizLogs: Array.isArray(u.quizLogs) ? u.quizLogs : [],
          banned: Boolean(ban),
          banReason: ban?.reason || '',
          bannedAt: ban?.bannedAt || '',
        };
      })
      .sort((a, b) => {
        if (b.cumulativeAccuracy !== a.cumulativeAccuracy) {
          return b.cumulativeAccuracy - a.cumulativeAccuracy;
        }
        if (b.bestSprintScore !== a.bestSprintScore) return b.bestSprintScore - a.bestSprintScore;
        return b.updatedAt.localeCompare(a.updatedAt);
      });

    let totalAnswers = 0;
    let totalCorrect = 0;
    let topSprintScore = 0;
    let totalSprintRuns = 0;
    let totalXP = 0;
    let totalMasteredWords = 0;
    let totalQuizSeconds = 0;

    for (const u of usersList) {
      totalAnswers += u.totalAnswersCount;
      totalCorrect += u.correctAnswersCount;
      if (u.bestSprintScore > topSprintScore) topSprintScore = u.bestSprintScore;
      totalSprintRuns += u.sprintRunsCount;
      totalXP += u.pointsXP;
      totalMasteredWords += u.masteredCount;
      totalQuizSeconds += u.totalQuizSeconds;
    }

    const bannedAccountsList = listBannedAccounts();

    res.json({
      summary: {
        totalUsers: usersList.length,
        totalAnswers,
        totalCorrect,
        globalAccuracy: computePct(totalCorrect, totalAnswers),
        topSprintScore,
        totalSprintRuns,
        totalXP,
        totalMasteredWords,
        totalQuizSeconds,
        pendingFeedbackCount: feedbackDb.reports.filter((r) => r.status === 'pending').length,
        bannedUsersCount: bannedAccountsList.length,
      },
      users: usersList,
      recentSprintRuns: analyticsDb.sprintRuns,
      bannedAccounts: bannedAccountsList,
    });
  });

  const handleAdminBanRequest = (req: express.Request, res: express.Response, paramUid = '') => {
    const verified = verifyAdminBearerToken(req.headers.authorization);
    if (!verified.ok) {
      res.status(401).json({ error: 'ADMIN_UNAUTHORIZED' });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawIdentifier = safeString(body.identifier, 128, '');
    let targetUid = safeString(paramUid || body.uid, 128, '');
    let targetEmail = normalizeEmail(body.email);

    if (rawIdentifier) {
      if (rawIdentifier.includes('@')) {
        targetEmail = normalizeEmail(rawIdentifier);
      } else {
        targetUid = rawIdentifier;
      }
    }

    if (!targetUid && !targetEmail) {
      res.status(400).json({
        error: 'MISSING_TARGET',
        message: 'BANするユーザーのUIDまたはメールアドレスを指定してください。',
      });
      return;
    }

    const matchedUser =
      (targetUid && analyticsDb.users[targetUid]) ||
      (targetEmail
        ? Object.values(analyticsDb.users).find((u) => normalizeEmail(u.email) === targetEmail)
        : undefined);

    if (matchedUser) {
      targetUid = targetUid || matchedUser.uid;
      targetEmail = targetEmail || normalizeEmail(matchedUser.email);
    }

    const key = targetUid || `email:${targetEmail}`;
    const existing = findBanRecord(targetUid, targetEmail);
    if (existing && existing.key !== key) {
      delete bannedAccountsDb.accounts[existing.key];
    }

    const displayName =
      safeString(body.displayName, 64, '') ||
      matchedUser?.displayName ||
      existing?.displayName ||
      (targetEmail ? targetEmail.split('@')[0] : targetUid);
    const reason = safeString(body.reason, 300, '');
    const bannedAt = new Date().toISOString();

    const record: StoredBannedAccount = {
      key,
      uid: targetUid,
      email: targetEmail,
      displayName,
      reason,
      bannedAt,
    };

    bannedAccountsDb.accounts[key] = record;
    saveBannedAccountsDb();

    res.json({
      ok: true,
      record,
      bannedUids: getBannedUidList(),
    });
  };

  const handleAdminUnbanRequest = (req: express.Request, res: express.Response, paramUid = '') => {
    const verified = verifyAdminBearerToken(req.headers.authorization);
    if (!verified.ok) {
      res.status(401).json({ error: 'ADMIN_UNAUTHORIZED' });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const targetKey = safeString(body.key, 160, '');
    const targetUid = safeString(paramUid || body.uid, 128, '');
    const targetEmail = normalizeEmail(body.email);

    if (!targetKey && !targetUid && !targetEmail) {
      res.status(400).json({ error: 'MISSING_TARGET' });
      return;
    }

    let removedCount = 0;
    for (const [key, entry] of Object.entries(bannedAccountsDb.accounts)) {
      const matchesKey = Boolean(targetKey && key === targetKey);
      const matchesUid = Boolean(targetUid && (key === targetUid || entry.uid === targetUid));
      const matchesEmail = Boolean(targetEmail && entry.email === targetEmail);
      if (matchesKey || matchesUid || matchesEmail) {
        delete bannedAccountsDb.accounts[key];
        removedCount += 1;
      }
    }

    if (removedCount === 0) {
      res.status(404).json({ error: 'BAN_RECORD_NOT_FOUND' });
      return;
    }

    saveBannedAccountsDb();
    res.json({
      ok: true,
      removedCount,
      bannedUids: getBannedUidList(),
    });
  };

  app.post('/api/admin/users/ban', (req, res) => handleAdminBanRequest(req, res));
  app.post('/api/admin/users/:uid/ban', (req, res) => handleAdminBanRequest(req, res, req.params.uid));
  app.post('/api/admin/users/unban', (req, res) => handleAdminUnbanRequest(req, res));
  app.post('/api/admin/users/:uid/unban', (req, res) => handleAdminUnbanRequest(req, res, req.params.uid));

  app.get('/api/wordbook/community', (_req, res) => {
    res.json({
      additions: feedbackDb.additions,
      overrides: feedbackDb.overrides,
      updatedAt: feedbackDb.updatedAt,
    });
  });

  app.post('/api/feedback', async (req, res) => {
    let reporterUid = '';
    let reporterEmail = '';
    let verifiedDisplayName = '';
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const idToken = authHeader.slice('Bearer '.length).trim();
      if (idToken) {
        try {
          const adminAuth = await getLazyAdminAuth();
          const decoded = await adminAuth.verifyIdToken(idToken);
          if (decoded.uid && decoded.email_verified === true) {
            reporterUid = decoded.uid;
            reporterEmail = safeString(decoded.email || '', 128, '');
            const ban = findBanRecord(reporterUid, reporterEmail);
            if (ban) {
              res.status(403).json({
                error: 'ACCOUNT_BANNED',
                message: 'このアカウントは利用停止（BAN）されているため報告を送信できません。',
                reason: ban.reason,
                bannedAt: ban.bannedAt,
              });
              return;
            }
            const fallbackName = reporterEmail ? reporterEmail.split('@')[0] : 'ユーザー';
            verifiedDisplayName =
              safeString(decoded.name || fallbackName, 40, fallbackName) || fallbackName;
          }
        } catch {
          // Allow fallback to anonymous reporter if token expired/invalid
        }
      }
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawCat = body.category;
    const category: FeedbackCategory | null =
      rawCat === 'add_word' ||
      rawCat === 'pos_issue' ||
      rawCat === 'meaning_issue' ||
      rawCat === 'other_issue'
        ? rawCat
        : null;

    if (!category) {
      res.status(400).json({
        error: 'INVALID_CATEGORY',
        message: '指摘・提案の種別を選択してください。',
      });
      return;
    }

    const proposedWord = safeString(body.proposedWord, 120, '');
    const proposedMeaning = safeString(body.proposedMeaning, 200, '');
    const rawPos = safeString(body.proposedPartOfSpeech, 32, '');
    const proposedPartOfSpeech = rawPos && ALLOWED_POS.has(rawPos) ? rawPos : '';
    const proposedExample = safeString(body.proposedExample, 300, '');
    const proposedExampleTranslation = safeString(body.proposedExampleTranslation, 300, '');
    const rawChapter = Number(body.proposedChapter);
    const proposedChapter =
      Number.isInteger(rawChapter) && rawChapter >= 1 && rawChapter <= 5 ? rawChapter : 5;
    const comment = safeString(body.comment, 600, '');
    const reporterName = verifiedDisplayName || safeString(body.reporterName, 40, 'ゲスト') || 'ゲスト';

    let targetWordId: number | null = null;
    let targetWord = '';
    let targetMeaning = '';
    let targetPartOfSpeech = '';
    let targetChapter: number | null = null;

    if (category === 'add_word') {
      if (!proposedWord || !proposedMeaning) {
        res.status(400).json({
          error: 'MISSING_FIELDS',
          message: '追加提案する英単語と日本語の意味を入力してください。',
        });
        return;
      }
    } else {
      const rawTargetId = Number(body.targetWordId);
      if (!Number.isInteger(rawTargetId) || rawTargetId <= 0) {
        res.status(400).json({
          error: 'MISSING_TARGET_WORD',
          message: '対象の単語を選択してください。',
        });
        return;
      }
      targetWordId = rawTargetId;
      const officialWord = getEffectiveAllWords().find((w) => w.id === rawTargetId);
      if (officialWord) {
        targetWord = officialWord.word;
        targetMeaning = officialWord.meaning;
        targetPartOfSpeech = officialWord.partOfSpeech;
        targetChapter = officialWord.chapter;
      } else {
        targetWord = safeString(body.targetWord, 120, '');
        targetMeaning = safeString(body.targetMeaning, 200, '');
        const fallbackTargetPos = safeString(body.targetPartOfSpeech, 32, 'その他');
        targetPartOfSpeech = ALLOWED_POS.has(fallbackTargetPos) ? fallbackTargetPos : 'その他';
        targetChapter = 5;
        if (!targetWord) {
          res.status(400).json({
            error: 'INVALID_TARGET_WORD',
            message: '対象の単語情報が見つかりませんでした。',
          });
          return;
        }
      }

      const hasChange =
        Boolean(proposedWord && proposedWord !== targetWord) ||
        Boolean(proposedMeaning && proposedMeaning !== targetMeaning) ||
        Boolean(proposedPartOfSpeech && proposedPartOfSpeech !== targetPartOfSpeech) ||
        Boolean(proposedExample) ||
        Boolean(proposedExampleTranslation);

      if (!comment && !hasChange) {
        res.status(400).json({
          error: 'EMPTY_REPORT',
          message: '修正案または指摘内容を入力してください。',
        });
        return;
      }
    }

    const report: StoredWordFeedbackReport = {
      id: crypto.randomUUID(),
      category,
      status: 'pending',
      targetWordId,
      targetWord,
      targetMeaning,
      targetPartOfSpeech,
      targetChapter,
      proposedWord,
      proposedMeaning,
      proposedPartOfSpeech: proposedPartOfSpeech || (category === 'add_word' ? '名詞' : ''),
      proposedExample,
      proposedExampleTranslation,
      proposedChapter,
      comment,
      reporterUid,
      reporterName,
      reporterEmail,
      createdAt: new Date().toISOString(),
    };

    feedbackDb.reports.unshift(report);
    saveFeedbackDb();

    res.status(201).json({
      ok: true,
      id: report.id,
      createdAt: report.createdAt,
    });
  });

  app.get('/api/admin/feedback', (req, res) => {
    const verified = verifyAdminBearerToken(req.headers.authorization);
    if (!verified.ok) {
      res.status(401).json({ error: 'ADMIN_UNAUTHORIZED' });
      return;
    }

    res.json({
      reports: feedbackDb.reports,
      additions: feedbackDb.additions,
      overrides: feedbackDb.overrides,
    });
  });

  app.post('/api/admin/feedback/:id/resolve', (req, res) => {
    const verified = verifyAdminBearerToken(req.headers.authorization);
    if (!verified.ok) {
      res.status(401).json({ error: 'ADMIN_UNAUTHORIZED' });
      return;
    }

    const reportId = safeString(req.params.id, 64, '');
    const report = feedbackDb.reports.find((r) => r.id === reportId);
    if (!report) {
      res.status(404).json({ error: 'REPORT_NOT_FOUND' });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const action = body.action === 'approve' || body.action === 'reject' || body.action === 'reopen'
      ? body.action
      : null;

    if (!action) {
      res.status(400).json({ error: 'INVALID_ACTION' });
      return;
    }

    const nowIso = new Date().toISOString();
    const adminNote = safeString(body.adminNote, 300, '');

    if (action === 'reopen') {
      report.status = 'pending';
      report.adminNote = adminNote || undefined;
      delete report.reviewedAt;
      saveFeedbackDb();
      res.json({
        ok: true,
        report,
        community: {
          additions: feedbackDb.additions,
          overrides: feedbackDb.overrides,
          updatedAt: feedbackDb.updatedAt,
        },
      });
      return;
    }

    if (action === 'reject') {
      report.status = 'rejected';
      report.reviewedAt = nowIso;
      report.adminNote = adminNote || undefined;
      saveFeedbackDb();
      res.json({
        ok: true,
        report,
        community: {
          additions: feedbackDb.additions,
          overrides: feedbackDb.overrides,
          updatedAt: feedbackDb.updatedAt,
        },
      });
      return;
    }

    // action === 'approve'
    const applyToWordbook = body.applyToWordbook !== false;
    const editedWord = safeString(body.word, 120, report.proposedWord || report.targetWord);
    const editedMeaning = safeString(body.meaning, 200, report.proposedMeaning || report.targetMeaning);
    const rawEditedPos = safeString(body.partOfSpeech, 32, report.proposedPartOfSpeech || report.targetPartOfSpeech);
    const editedPos = ALLOWED_POS.has(rawEditedPos) ? rawEditedPos : '';
    const hasEditedExample = typeof body.example === 'string';
    const editedExample = hasEditedExample ? safeString(body.example, 300, '') : report.proposedExample;
    const hasEditedExampleJa = typeof body.exampleTranslation === 'string';
    const editedExampleJa = hasEditedExampleJa
      ? safeString(body.exampleTranslation, 300, '')
      : report.proposedExampleTranslation;
    const rawChapter = Number(body.chapter);
    const editedChapter =
      Number.isInteger(rawChapter) && rawChapter >= 1 && rawChapter <= 5
        ? rawChapter
        : report.proposedChapter || 5;

    if (applyToWordbook) {
      if (report.category === 'add_word') {
        if (!editedWord || !editedMeaning) {
          res.status(400).json({
            error: 'MISSING_WORD_DATA',
            message: '単語帳へ追加するには英単語と日本語の意味が必要です。',
          });
          return;
        }
        const existingAddition = report.appliedWordId
          ? feedbackDb.additions.find((w) => w.id === report.appliedWordId)
          : undefined;
        if (existingAddition) {
          existingAddition.word = editedWord;
          existingAddition.meaning = editedMeaning;
          existingAddition.partOfSpeech = editedPos || '名詞';
          existingAddition.example = editedExample;
          existingAddition.exampleTranslation = editedExampleJa;
          existingAddition.chapter = editedChapter;
        } else {
          const nextId =
            feedbackDb.additions.reduce((max, item) => Math.max(max, item.id), 5000) + 1;
          feedbackDb.additions.push({
            id: nextId,
            word: editedWord,
            meaning: editedMeaning,
            partOfSpeech: editedPos || '名詞',
            example: editedExample,
            exampleTranslation: editedExampleJa,
            chapter: editedChapter,
          });
          report.appliedWordId = nextId;
        }
        feedbackDb.updatedAt = nowIso;
      } else if (report.targetWordId && report.targetWordId > 0 && report.targetWordId < 10000) {
        const key = String(report.targetWordId);
        const existingOv = feedbackDb.overrides[key];
        const nextOv: StoredWordOverride = {
          wordId: report.targetWordId,
          updatedAt: nowIso,
          ...(existingOv || {}),
        };
        if (editedWord && editedWord !== report.targetWord) nextOv.word = editedWord;
        if (editedMeaning && editedMeaning !== report.targetMeaning) nextOv.meaning = editedMeaning;
        if (editedPos && editedPos !== report.targetPartOfSpeech) nextOv.partOfSpeech = editedPos;
        if (editedExample) nextOv.example = editedExample;
        if (editedExampleJa) nextOv.exampleTranslation = editedExampleJa;
        nextOv.updatedAt = nowIso;

        feedbackDb.overrides[key] = nextOv;
        const sharedAddition = feedbackDb.additions.find((w) => w.id === report.targetWordId);
        if (sharedAddition) {
          if (nextOv.word) sharedAddition.word = nextOv.word;
          if (nextOv.meaning) sharedAddition.meaning = nextOv.meaning;
          if (nextOv.partOfSpeech) sharedAddition.partOfSpeech = nextOv.partOfSpeech;
          if (nextOv.example !== undefined) sharedAddition.example = nextOv.example;
          if (nextOv.exampleTranslation !== undefined) {
            sharedAddition.exampleTranslation = nextOv.exampleTranslation;
          }
        }
        report.appliedWordId = report.targetWordId;
        feedbackDb.updatedAt = nowIso;
      }
      rebuildEffectiveWordIndexes();
    }

    report.proposedWord = editedWord;
    report.proposedMeaning = editedMeaning;
    report.proposedPartOfSpeech = editedPos || report.proposedPartOfSpeech;
    report.proposedExample = editedExample;
    report.proposedExampleTranslation = editedExampleJa;
    report.proposedChapter = editedChapter;
    report.status = 'approved';
    report.reviewedAt = nowIso;
    report.adminNote = adminNote || undefined;

    saveFeedbackDb();

    res.json({
      ok: true,
      report,
      community: {
        additions: feedbackDb.additions,
        overrides: feedbackDb.overrides,
        updatedAt: feedbackDb.updatedAt,
      },
    });
  });

  app.delete('/api/admin/feedback/:id', (req, res) => {
    const verified = verifyAdminBearerToken(req.headers.authorization);
    if (!verified.ok) {
      res.status(401).json({ error: 'ADMIN_UNAUTHORIZED' });
      return;
    }

    const reportId = safeString(req.params.id, 64, '');
    const prevLen = feedbackDb.reports.length;
    feedbackDb.reports = feedbackDb.reports.filter((r) => r.id !== reportId);
    if (feedbackDb.reports.length === prevLen) {
      res.status(404).json({ error: 'REPORT_NOT_FOUND' });
      return;
    }
    saveFeedbackDb();
    res.json({ ok: true });
  });

  app.post('/api/admin/wordbook/sync', (req, res) => {
    const verified = verifyAdminBearerToken(req.headers.authorization);
    if (!verified.ok) {
      res.status(401).json({ error: 'ADMIN_UNAUTHORIZED' });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const incomingOverrides =
      body.overrides && typeof body.overrides === 'object'
        ? (body.overrides as Record<string, Partial<StoredWordOverride>>)
        : {};
    const incomingAdditions = Array.isArray(body.additions) ? body.additions : [];
    const nowIso = new Date().toISOString();

    for (const [key, rawOv] of Object.entries(incomingOverrides)) {
      if (!rawOv || typeof rawOv !== 'object') continue;
      const wordId = Number(rawOv.wordId ?? key);
      if (!Number.isInteger(wordId) || wordId < 1 || wordId >= 10_000_000) continue;
      const strKey = String(wordId);
      const prev = feedbackDb.overrides[strKey];
      const prevMs = prev?.updatedAt ? Date.parse(prev.updatedAt) : 0;
      const nextMs = rawOv.updatedAt ? Date.parse(rawOv.updatedAt) : 0;
      if (prev && prevMs > nextMs) continue;

      const mergedOv: StoredWordOverride = {
        wordId,
        updatedAt: typeof rawOv.updatedAt === 'string' && rawOv.updatedAt ? rawOv.updatedAt : nowIso,
        ...(prev || {}),
      };
      if (typeof rawOv.word === 'string' && rawOv.word.trim()) mergedOv.word = safeString(rawOv.word, 120, '');
      if (typeof rawOv.meaning === 'string' && rawOv.meaning.trim()) mergedOv.meaning = safeString(rawOv.meaning, 200, '');
      if (typeof rawOv.partOfSpeech === 'string' && ALLOWED_POS.has(rawOv.partOfSpeech.trim())) {
        mergedOv.partOfSpeech = rawOv.partOfSpeech.trim();
      }
      if (typeof rawOv.example === 'string') mergedOv.example = safeString(rawOv.example, 300, '');
      if (typeof rawOv.exampleTranslation === 'string') {
        mergedOv.exampleTranslation = safeString(rawOv.exampleTranslation, 300, '');
      }
      mergedOv.updatedAt =
        typeof rawOv.updatedAt === 'string' && rawOv.updatedAt ? rawOv.updatedAt : prev?.updatedAt || nowIso;
      feedbackDb.overrides[strKey] = mergedOv;
    }

    const addMap = new Map<number, ServerWord>();
    for (const w of feedbackDb.additions) {
      addMap.set(w.id, w);
    }
    for (const rawWord of incomingAdditions) {
      if (!rawWord || typeof rawWord !== 'object') continue;
      const obj = rawWord as Record<string, unknown>;
      const id = Number(obj.id);
      if (!Number.isInteger(id) || id < 1 || id > 10_000_000) continue;
      const word = safeString(obj.word, 120, '');
      const meaning = safeString(obj.meaning, 200, '');
      const rawPos = safeString(obj.partOfSpeech, 32, 'その他');
      const partOfSpeech = ALLOWED_POS.has(rawPos) ? rawPos : 'その他';
      const chapterNum = Number(obj.chapter);
      const chapter = Number.isInteger(chapterNum) && chapterNum >= 1 && chapterNum <= 5 ? chapterNum : 5;
      if (!word || !meaning) continue;
      if (!addMap.has(id)) {
        addMap.set(id, {
          id,
          word,
          meaning,
          partOfSpeech,
          example: safeString(obj.example, 300, ''),
          exampleTranslation: safeString(obj.exampleTranslation, 300, ''),
          chapter,
        });
      }
    }
    feedbackDb.additions = Array.from(addMap.values()).sort((a, b) => a.id - b.id).slice(0, 1500);
    if (typeof body.updatedAt === 'string' && body.updatedAt) {
      const prevMs = feedbackDb.updatedAt ? Date.parse(feedbackDb.updatedAt) : 0;
      const nextMs = Date.parse(body.updatedAt);
      if (Number.isFinite(nextMs) && nextMs >= prevMs) {
        feedbackDb.updatedAt = body.updatedAt;
      }
    } else if (!feedbackDb.updatedAt) {
      feedbackDb.updatedAt = nowIso;
    }

    rebuildEffectiveWordIndexes();
    saveFeedbackDb();

    res.json({
      ok: true,
      community: {
        additions: feedbackDb.additions,
        overrides: feedbackDb.overrides,
        updatedAt: feedbackDb.updatedAt,
      },
    });
  });

  app.get('/api/admin/word-progress-backups', (req, res) => {
    const verified = verifyAdminBearerToken(req.headers.authorization);
    if (!verified.ok) {
      res.status(401).json({ error: 'ADMIN_UNAUTHORIZED' });
      return;
    }

    const backups: Record<string, Record<string, StoredWordStat>> = {};
    for (const [uid, rec] of Object.entries(analyticsDb.users)) {
      if (rec?.wordProgress && typeof rec.wordProgress === 'object' && Object.keys(rec.wordProgress).length > 0) {
        backups[uid] = rec.wordProgress;
      }
    }
    res.json({ backups });
  });

  app.post('/api/admin/word-stats/rebuild', (req, res) => {
    const verified = verifyAdminBearerToken(req.headers.authorization);
    if (!verified.ok) {
      res.status(401).json({ error: 'ADMIN_UNAUTHORIZED' });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const sanitized = sanitizeWordStatMap(body.stats);
    const userCount =
      typeof body.userCount === 'number' && Number.isFinite(body.userCount)
        ? Math.max(0, Math.trunc(body.userCount))
        : wordStatsDb.userCount || 0;

    wordStatsDb.seededStats = sanitized;
    wordStatsDb.stats = { ...sanitized };
    wordStatsDb.userCount = userCount;
    wordStatsDb.updatedAt = new Date().toISOString();
    saveWordStatsDbSoon();

    res.json({
      ok: true,
      wordCount: Object.keys(wordStatsDb.stats).length,
      userCount: wordStatsDb.userCount,
      updatedAt: wordStatsDb.updatedAt,
    });
  });

  app.get('/api/word-stats', (_req, res) => {
    const out: Record<string, { correct: number; incorrect: number; total: number; accuracy: number }> = {};
    for (const [idStr, entry] of Object.entries(wordStatsDb.stats)) {
      const total = entry.c + entry.i;
      if (total <= 0) continue;
      out[idStr] = {
        correct: entry.c,
        incorrect: entry.i,
        total,
        accuracy: computePct(entry.c, total),
      };
    }
    res.json({
      stats: out,
      userCount: wordStatsDb.userCount || 0,
      updatedAt: wordStatsDb.updatedAt,
    });
  });

  app.post('/api/word-stats/record', (req, res) => {
    const ip = getClientIp(req);
    const now = Date.now();
    const rateEntry = wordStatsRateLimits.get(ip);
    if (rateEntry && now < rateEntry.resetAt) {
      if (rateEntry.count >= WORD_STATS_MAX_PER_WINDOW) {
        res.status(429).json({ error: 'RATE_LIMITED' });
        return;
      }
      rateEntry.count += 1;
    } else {
      wordStatsRateLimits.set(ip, { count: 1, resetAt: now + WORD_STATS_WINDOW_MS });
      if (wordStatsRateLimits.size > 500) {
        for (const [key, entry] of wordStatsRateLimits.entries()) {
          if (now >= entry.resetAt) wordStatsRateLimits.delete(key);
        }
      }
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawAnswers = Array.isArray(body.answers) ? body.answers : Array.isArray(body.items) ? body.items : null;
    if (!rawAnswers || rawAnswers.length === 0 || rawAnswers.length > 100) {
      res.status(400).json({ error: 'INVALID_ANSWERS_PAYLOAD' });
      return;
    }

    let recorded = 0;
    const touchedIds = new Set<string>();
    for (const item of rawAnswers) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const wordId = Number(rec.wordId);
      if (!Number.isInteger(wordId) || wordId < 1 || wordId >= 10000) continue;
      if (typeof rec.isCorrect !== 'boolean') continue;

      const key = String(wordId);
      const existing = wordStatsDb.stats[key] || { c: 0, i: 0 };
      if (rec.isCorrect) {
        existing.c = Math.min(100_000_000, existing.c + 1);
      } else {
        existing.i = Math.min(100_000_000, existing.i + 1);
      }
      wordStatsDb.stats[key] = existing;
      touchedIds.add(key);
      recorded += 1;
    }

    if (recorded === 0) {
      res.status(400).json({ error: 'NO_VALID_ANSWERS' });
      return;
    }

    const updated: Record<string, { correct: number; incorrect: number; total: number; accuracy: number }> = {};
    for (const key of touchedIds) {
      const entry = wordStatsDb.stats[key];
      if (!entry) continue;
      const total = entry.c + entry.i;
      if (total <= 0) continue;
      updated[key] = {
        correct: entry.c,
        incorrect: entry.i,
        total,
        accuracy: computePct(entry.c, total),
      };
    }

    wordStatsDb.updatedAt = new Date().toISOString();
    saveWordStatsDbSoon();
    res.json({ ok: true, recorded, updated, updatedAt: wordStatsDb.updatedAt });
  });

  app.get('/api/shared-wordbooks', async (req, res) => {
    const viewer = await verifyOptionalFirebaseViewer(req.headers.authorization);
    const viewerUid = viewer?.uid ?? null;
    const isAdmin = verifyAdminBearerToken(req.headers.authorization).ok;
    const books = [...publishedWordbooksDb.books]
      .filter((b) => isAdmin || !b.authorUid || !findBanRecord(b.authorUid))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .map((b) => serializeSharedWordbook(b, viewerUid));
    res.json({ books });
  });

  app.post('/api/shared-wordbooks', async (req, res) => {
    const ip = getClientIp(req);
    const now = Date.now();
    const limitEntry = publishWordbookRateLimits.get(ip);
    if (limitEntry && now < limitEntry.resetAt) {
      if (limitEntry.count >= PUBLISH_WORDBOOK_MAX_PER_WINDOW) {
        res.status(429).json({ error: 'PUBLISH_RATE_LIMITED' });
        return;
      }
      limitEntry.count += 1;
    } else {
      publishWordbookRateLimits.set(ip, { count: 1, resetAt: now + PUBLISH_WORDBOOK_WINDOW_MS });
      if (publishWordbookRateLimits.size > 500) {
        for (const [k, v] of publishWordbookRateLimits) {
          if (now >= v.resetAt) publishWordbookRateLimits.delete(k);
        }
      }
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const title = safeString(body.title, 60, '');
    const description = safeString(body.description, 240, '');
    const requestedAuthorName = safeString(body.authorName, 40, '');
    const replaceBookId = safeString(body.replaceBookId, 64, '');
    const rawWords = Array.isArray(body.words) ? body.words : [];

    if (!title) {
      res.status(400).json({ error: 'INVALID_WORDBOOK_TITLE' });
      return;
    }
    if (rawWords.length === 0) {
      res.status(400).json({ error: 'EMPTY_WORDBOOK' });
      return;
    }

    const dedupeSeen = new Set<string>();
    const sanitizedWords: PublishedWordEntry[] = [];
    for (const item of rawWords) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const word = safeString(obj.word, 80, '');
      const meaning = safeString(obj.meaning, 140, '');
      if (!word || !meaning) continue;
      const dedupeKey = `${word.toLowerCase()}:::${meaning.toLowerCase()}`;
      if (dedupeSeen.has(dedupeKey)) continue;
      dedupeSeen.add(dedupeKey);

      const posRaw = safeString(obj.partOfSpeech, 20, 'その他');
      sanitizedWords.push({
        word,
        meaning,
        partOfSpeech: ALLOWED_POS.has(posRaw) ? posRaw : 'その他',
        example: safeString(obj.example, 240, ''),
        exampleTranslation: safeString(obj.exampleTranslation, 240, ''),
      });
      if (sanitizedWords.length >= MAX_WORDS_PER_PUBLISHED_WORDBOOK) break;
    }

    if (sanitizedWords.length === 0) {
      res.status(400).json({ error: 'NO_VALID_WORDS' });
      return;
    }

    const viewer = await verifyOptionalFirebaseViewer(req.headers.authorization);
    if (viewer) {
      const ban = findBanRecord(viewer.uid, viewer.email);
      if (ban) {
        res.status(403).json({
          error: 'ACCOUNT_BANNED',
          message: 'このアカウントは利用停止（BAN）されているため公開できません。',
          reason: ban.reason,
          bannedAt: ban.bannedAt,
        });
        return;
      }
    }
    const authorUid = viewer?.uid ?? '';
    const authorName = viewer?.name || requestedAuthorName || 'ゲスト';
    const authorPhotoURL = viewer?.photoURL || '';
    const nowIso = new Date().toISOString();

    if (replaceBookId) {
      if (!authorUid) {
        res.status(401).json({ error: 'AUTH_REQUIRED_FOR_UPDATE' });
        return;
      }
      const existing = publishedWordbooksDb.books.find((b) => b.id === replaceBookId);
      if (!existing) {
        res.status(404).json({ error: 'WORDBOOK_NOT_FOUND' });
        return;
      }
      if (existing.authorUid !== authorUid) {
        res.status(403).json({ error: 'FORBIDDEN' });
        return;
      }
      existing.title = title;
      existing.description = description;
      existing.authorName = authorName;
      if (authorPhotoURL) existing.authorPhotoURL = authorPhotoURL;
      existing.words = sanitizedWords;
      existing.updatedAt = nowIso;
      savePublishedWordbooksDb();
      res.json({ ok: true, updated: true, book: serializeSharedWordbook(existing, authorUid) });
      return;
    }

    const newBook: StoredPublishedWordbook = {
      id: crypto.randomUUID(),
      title,
      description,
      authorUid,
      authorName,
      authorPhotoURL,
      words: sanitizedWords,
      importCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    publishedWordbooksDb.books.unshift(newBook);
    if (publishedWordbooksDb.books.length > MAX_PUBLISHED_WORDBOOKS) {
      publishedWordbooksDb.books = publishedWordbooksDb.books.slice(0, MAX_PUBLISHED_WORDBOOKS);
    }
    savePublishedWordbooksDb();
    res.status(201).json({ ok: true, updated: false, book: serializeSharedWordbook(newBook, authorUid || null) });
  });

  app.post('/api/shared-wordbooks/:id/import', (req, res) => {
    const bookId = safeString(req.params.id, 64, '');
    const book = publishedWordbooksDb.books.find((b) => b.id === bookId);
    if (!book) {
      res.status(404).json({ error: 'WORDBOOK_NOT_FOUND' });
      return;
    }

    const ip = getClientIp(req);
    const dedupeKey = `${ip}:${book.id}`;
    const now = Date.now();
    const expiresAt = importCountDedupe.get(dedupeKey);
    if (!expiresAt || now >= expiresAt) {
      book.importCount += 1;
      importCountDedupe.set(dedupeKey, now + IMPORT_DEDUPE_TTL_MS);
      if (importCountDedupe.size > 1000) {
        for (const [k, exp] of importCountDedupe) {
          if (now >= exp) importCountDedupe.delete(k);
        }
      }
      savePublishedWordbooksDb();
    }

    res.json({ ok: true, importCount: book.importCount });
  });

  app.delete('/api/shared-wordbooks/:id', async (req, res) => {
    const bookId = safeString(req.params.id, 64, '');
    const target = publishedWordbooksDb.books.find((b) => b.id === bookId);
    if (!target) {
      res.status(404).json({ error: 'WORDBOOK_NOT_FOUND' });
      return;
    }

    const adminVerified = verifyAdminBearerToken(req.headers.authorization);
    if (!adminVerified.ok) {
      const viewer = await verifyOptionalFirebaseViewer(req.headers.authorization);
      if (!viewer) {
        res.status(401).json({ error: 'UNAUTHORIZED' });
        return;
      }
      const ban = findBanRecord(viewer.uid, viewer.email);
      if (ban) {
        res.status(403).json({
          error: 'ACCOUNT_BANNED',
          message: 'このアカウントは利用停止（BAN）されています。',
        });
        return;
      }
      if (!target.authorUid || target.authorUid !== viewer.uid) {
        res.status(403).json({ error: 'FORBIDDEN' });
        return;
      }
    }

    publishedWordbooksDb.books = publishedWordbooksDb.books.filter((b) => b.id !== bookId);
    savePublishedWordbooksDb();
    res.json({ ok: true });
  });

  if (!IS_PROD) {
    let viteMiddleware: express.RequestHandler | null = null;
    const viteReady = (async () => {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false, ws: false, watch: null },
        appType: 'spa',
      });
      viteMiddleware = vite.middlewares;
      return vite;
    })();
    viteReady.catch((err) => {
      console.error('Failed to initialize Vite middleware:', err);
    });
    app.use(async (req, res, next) => {
      try {
        if (!viteMiddleware) {
          await viteReady;
        }
        if (viteMiddleware) {
          viteMiddleware(req, res, next);
          return;
        }
        next();
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        return next();
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws/battle',
    maxPayload: 4096,
  });

  const aliveMap = new WeakMap<WebSocket, boolean>();

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (aliveMap.get(client) === false) {
        client.terminate();
        continue;
      }
      aliveMap.set(client, false);
      client.ping();
    }
  }, 25_000);

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  wss.on('connection', (ws) => {
    aliveMap.set(ws, true);
    ws.on('pong', () => {
      aliveMap.set(ws, true);
    });

    ws.on('message', (rawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawData.toString()) as Record<string, unknown>;
      } catch {
        sendJson(ws, { type: 'room:error', code: 'INVALID_MESSAGE' });
        return;
      }

      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
        sendJson(ws, { type: 'room:error', code: 'INVALID_MESSAGE' });
        return;
      }

      switch (msg.type) {
        case 'room:create': {
          removePlayerFromRoom(ws);
          if (rooms.size >= MAX_ROOMS) {
            sendJson(ws, { type: 'room:error', code: 'SERVER_FULL' });
            return;
          }
          const roomId = generateUniqueRoomId();
          if (!roomId) {
            sendJson(ws, { type: 'room:error', code: 'SERVER_FULL' });
            return;
          }
          const settings = validateSettings(msg.settings);
          const playerId = crypto.randomUUID();
          const player: BattlePlayer = {
            id: playerId,
            name: sanitizeNickname(msg.nickname, 'Player 1'),
            score: 0,
            totalReactionMs: 0,
            lockedRound: -1,
            cooldownUntil: 0,
            socket: ws,
          };
          const room: BattleRoom = {
            id: roomId,
            hostId: playerId,
            status: 'lobby',
            settings,
            players: [player],
            questions: [],
            currentRoundIndex: 0,
            roundStartedAt: 0,
            roundWinnerId: null,
            history: [],
            roundTimer: null,
            advanceTimer: null,
            lastActivityAt: Date.now(),
          };
          rooms.set(roomId, room);
          socketSession.set(ws, { roomId, playerId });
          sendJson(ws, {
            type: 'room:joined',
            playerId,
            room: serializeRoomState(room),
          });
          break;
        }

        case 'room:join': {
          const targetId = normalizeRoomId(msg.roomId);
          if (!targetId) {
            sendJson(ws, { type: 'room:error', code: 'INVALID_ROOM_ID' });
            return;
          }
          const room = rooms.get(targetId);
          if (!room) {
            sendJson(ws, { type: 'room:error', code: 'ROOM_NOT_FOUND' });
            return;
          }
          if (room.status !== 'lobby') {
            sendJson(ws, { type: 'room:error', code: 'MATCH_IN_PROGRESS' });
            return;
          }
          if (room.players.length >= MAX_PLAYERS_PER_ROOM) {
            sendJson(ws, { type: 'room:error', code: 'ROOM_FULL' });
            return;
          }

          removePlayerFromRoom(ws);

          const playerId = crypto.randomUUID();
          const fallbackName = `Player ${room.players.length + 1}`;
          const player: BattlePlayer = {
            id: playerId,
            name: sanitizeNickname(msg.nickname, fallbackName),
            score: 0,
            totalReactionMs: 0,
            lockedRound: -1,
            cooldownUntil: 0,
            socket: ws,
          };
          room.players.push(player);
          room.lastActivityAt = Date.now();
          socketSession.set(ws, { roomId: room.id, playerId });

          sendJson(ws, {
            type: 'room:joined',
            playerId,
            room: serializeRoomState(room),
          });
          broadcastRoom(room, {
            type: 'room:state',
            room: serializeRoomState(room),
          });
          break;
        }

        case 'room:start': {
          const session = socketSession.get(ws);
          if (!session) return;
          const room = rooms.get(session.roomId);
          if (!room) return;
          if (room.hostId !== session.playerId) {
            sendJson(ws, { type: 'room:error', code: 'HOST_ONLY' });
            return;
          }
          if (room.status !== 'lobby') return;
          if (room.players.length < 2) {
            sendJson(ws, { type: 'room:error', code: 'NEED_MORE_PLAYERS' });
            return;
          }
          startMatch(room);
          break;
        }

        case 'room:rematch': {
          const session = socketSession.get(ws);
          if (!session) return;
          const room = rooms.get(session.roomId);
          if (!room) return;
          if (room.hostId !== session.playerId) {
            sendJson(ws, { type: 'room:error', code: 'HOST_ONLY' });
            return;
          }
          if (room.status !== 'finished') return;
          if (room.players.length < 2) {
            room.status = 'lobby';
            for (const p of room.players) {
              p.score = 0;
              p.totalReactionMs = 0;
            }
            broadcastRoom(room, { type: 'room:state', room: serializeRoomState(room) });
            return;
          }
          startMatch(room);
          break;
        }

        case 'room:back_to_lobby': {
          const session = socketSession.get(ws);
          if (!session) return;
          const room = rooms.get(session.roomId);
          if (!room) return;
          if (room.hostId !== session.playerId) return;
          clearRoomTimers(room);
          room.status = 'lobby';
          room.history = [];
          for (const p of room.players) {
            p.score = 0;
            p.totalReactionMs = 0;
          }
          broadcastRoom(room, { type: 'room:state', room: serializeRoomState(room) });
          break;
        }

        case 'room:leave': {
          removePlayerFromRoom(ws);
          sendJson(ws, { type: 'room:left' });
          break;
        }

        case 'answer:submit': {
          const session = socketSession.get(ws);
          if (!session) return;
          const room = rooms.get(session.roomId);
          if (!room || room.status !== 'playing') return;

          const roundIndex = Number(msg.roundIndex);
          if (roundIndex !== room.currentRoundIndex || room.roundWinnerId !== null) return;

          const player = room.players.find((p) => p.id === session.playerId);
          if (!player) return;

          const q = room.questions[room.currentRoundIndex];
          if (!q) return;

          room.lastActivityAt = Date.now();
          const now = Date.now();

          if (room.settings.quizType === 'en_to_jp') {
            if (player.lockedRound === room.currentRoundIndex) return;
            const choiceIdx = Number(msg.answer);
            if (!Number.isInteger(choiceIdx) || choiceIdx < 0 || choiceIdx >= q.options.length) return;

            if (choiceIdx === q.correctOptionIndex) {
              const reactionMs = Math.max(1, now - room.roundStartedAt);
              resolveCurrentRound(room, player, reactionMs);
            } else {
              player.lockedRound = room.currentRoundIndex;
              sendJson(ws, {
                type: 'answer:wrong',
                roundIndex,
                lockedOut: true,
                selectedOptionIndex: choiceIdx,
              });
              broadcastRoom(room, {
                type: 'room:state',
                room: serializeRoomState(room),
              });
              const allLocked = room.players.every((p) => p.lockedRound === room.currentRoundIndex);
              if (allLocked) {
                resolveCurrentRound(room, null, null);
              }
            }
          } else {
            if (now < player.cooldownUntil) {
              sendJson(ws, {
                type: 'answer:wrong',
                roundIndex,
                lockedOut: false,
                retryInMs: player.cooldownUntil - now,
              });
              return;
            }
            if (typeof msg.answer !== 'string') return;
            const guess = msg.answer.toLowerCase().trim();
            if (!guess) return;
            const target = q.word.word.toLowerCase().trim();

            if (guess === target) {
              const reactionMs = Math.max(1, now - room.roundStartedAt);
              resolveCurrentRound(room, player, reactionMs);
            } else {
              player.cooldownUntil = now + TYPING_RETRY_COOLDOWN_MS;
              sendJson(ws, {
                type: 'answer:wrong',
                roundIndex,
                lockedOut: false,
                retryInMs: TYPING_RETRY_COOLDOWN_MS,
              });
            }
          }
          break;
        }

        default:
          break;
      }
    });

    ws.on('close', () => {
      removePlayerFromRoom(ws);
    });

    ws.on('error', () => {
      removePlayerFromRoom(ws);
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
