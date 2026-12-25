/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { User } from 'firebase/auth';
import type {
  CommunityWordbookPayload,
  GlobalWordStatEntry,
  GlobalWordStatsMap,
  UserStats,
  Word,
  WordbookOverrideEntry,
} from '../types';

export const ADMIN_OWNER_EMAIL = 'tamagon.takahashi@gmail.com';
const MAX_CORE_WORD_ID = 9999;

export function isVerifiedAdminUser(user: User | null | undefined): boolean {
  if (!user || !user.emailVerified || !user.email) return false;
  return user.email.trim().toLowerCase() === ADMIN_OWNER_EMAIL;
}

export function hasCommunityWordbookContent(
  wb: CommunityWordbookPayload | null | undefined
): boolean {
  if (!wb) return false;
  return (
    (Array.isArray(wb.additions) && wb.additions.length > 0) ||
    (wb.overrides && typeof wb.overrides === 'object' && Object.keys(wb.overrides).length > 0)
  );
}

function parseIsoMs(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function sanitizeOverrideEntry(
  rawKey: string,
  raw: unknown
): WordbookOverrideEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const idNum = Number(obj.wordId ?? rawKey);
  if (!Number.isInteger(idNum) || idNum < 1 || idNum >= 10_000_000) return null;

  const entry: WordbookOverrideEntry = {
    wordId: idNum,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : '',
  };
  if (typeof obj.word === 'string' && obj.word.trim()) {
    entry.word = obj.word.trim().slice(0, 120);
  }
  if (typeof obj.meaning === 'string' && obj.meaning.trim()) {
    entry.meaning = obj.meaning.trim().slice(0, 200);
  }
  if (typeof obj.partOfSpeech === 'string' && obj.partOfSpeech.trim()) {
    entry.partOfSpeech = obj.partOfSpeech.trim().slice(0, 32);
  }
  if (typeof obj.example === 'string') {
    entry.example = obj.example.slice(0, 300);
  }
  if (typeof obj.exampleTranslation === 'string') {
    entry.exampleTranslation = obj.exampleTranslation.slice(0, 300);
  }

  const hasAnyField =
    entry.word !== undefined ||
    entry.meaning !== undefined ||
    entry.partOfSpeech !== undefined ||
    entry.example !== undefined ||
    entry.exampleTranslation !== undefined;
  return hasAnyField ? entry : null;
}

function sanitizeSharedWord(raw: unknown): Word | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = Number(obj.id);
  if (!Number.isInteger(id) || id < 1 || id > 10_000_000) return null;
  const word = typeof obj.word === 'string' ? obj.word.trim().slice(0, 120) : '';
  const meaning = typeof obj.meaning === 'string' ? obj.meaning.trim().slice(0, 200) : '';
  const partOfSpeech =
    typeof obj.partOfSpeech === 'string' && obj.partOfSpeech.trim()
      ? obj.partOfSpeech.trim().slice(0, 32)
      : 'その他';
  if (!word || !meaning) return null;
  const chapterNum = Number(obj.chapter);
  const chapter =
    Number.isInteger(chapterNum) && chapterNum >= 1 && chapterNum <= 5 ? chapterNum : 5;
  return {
    id,
    word,
    meaning,
    partOfSpeech,
    example: typeof obj.example === 'string' ? obj.example.slice(0, 300) : '',
    exampleTranslation:
      typeof obj.exampleTranslation === 'string' ? obj.exampleTranslation.slice(0, 300) : '',
    chapter,
  };
}

function pickNewerOverride(
  a: WordbookOverrideEntry | undefined,
  b: WordbookOverrideEntry | undefined
): WordbookOverrideEntry | undefined {
  if (!a) return b;
  if (!b) return a;
  const aMs = parseIsoMs(a.updatedAt);
  const bMs = parseIsoMs(b.updatedAt);
  const older = aMs <= bMs ? a : b;
  const newer = aMs <= bMs ? b : a;
  return {
    wordId: newer.wordId,
    word: newer.word ?? older.word,
    meaning: newer.meaning ?? older.meaning,
    partOfSpeech: newer.partOfSpeech ?? older.partOfSpeech,
    example: newer.example !== undefined ? newer.example : older.example,
    exampleTranslation:
      newer.exampleTranslation !== undefined
        ? newer.exampleTranslation
        : older.exampleTranslation,
    updatedAt: newer.updatedAt || older.updatedAt,
  };
}

/**
 * Merges two community wordbook payloads without ever allowing an empty or
 * stale payload to wipe approved overrides or additions.
 */
export function mergeCommunityWordbooks(
  base: CommunityWordbookPayload | null | undefined,
  incoming: CommunityWordbookPayload | null | undefined
): CommunityWordbookPayload {
  const overrides: Record<string, WordbookOverrideEntry> = {};

  for (const source of [base, incoming]) {
    if (!source?.overrides || typeof source.overrides !== 'object') continue;
    for (const [k, raw] of Object.entries(source.overrides)) {
      const sanitized = sanitizeOverrideEntry(k, raw);
      if (!sanitized) continue;
      const key = String(sanitized.wordId);
      const merged = pickNewerOverride(overrides[key], sanitized);
      if (merged) {
        overrides[key] = merged;
      }
    }
  }

  const additionsMap = new Map<number, Word>();
  for (const source of [base, incoming]) {
    if (!source || !Array.isArray(source.additions)) continue;
    for (const raw of source.additions) {
      const w = sanitizeSharedWord(raw);
      if (!w) continue;
      const prev = additionsMap.get(w.id);
      if (!prev) {
        additionsMap.set(w.id, w);
      } else {
        const sourceMs = parseIsoMs(source.updatedAt);
        const otherMs =
          source === incoming ? parseIsoMs(base?.updatedAt) : parseIsoMs(incoming?.updatedAt);
        if (sourceMs >= otherMs) {
          additionsMap.set(w.id, w);
        }
      }
    }
  }

  const baseMs = parseIsoMs(base?.updatedAt);
  const incMs = parseIsoMs(incoming?.updatedAt);
  const updatedAt = incMs >= baseMs ? incoming?.updatedAt || base?.updatedAt || '' : base?.updatedAt || '';

  return {
    overrides,
    additions: Array.from(additionsMap.values()).sort((a, b) => a.id - b.id).slice(0, 1500),
    updatedAt,
  };
}

export function computeAccuracyPct(correct: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((correct / total) * 100)));
}

export function makeGlobalStatEntry(correct: number, incorrect: number): GlobalWordStatEntry {
  const c = Math.max(0, Math.trunc(correct));
  const i = Math.max(0, Math.trunc(incorrect));
  const total = c + i;
  return {
    correct: c,
    incorrect: i,
    total,
    accuracy: computeAccuracyPct(c, total),
  };
}

/**
 * Merges two global word accuracy maps by keeping the source with the higher
 * total sample count per word (tie-breaking on higher correct count).
 */
export function mergeGlobalWordStatsMaps(
  a: GlobalWordStatsMap | null | undefined,
  b: GlobalWordStatsMap | null | undefined
): GlobalWordStatsMap {
  const result: GlobalWordStatsMap = {};
  for (const source of [a, b]) {
    if (!source || typeof source !== 'object') continue;
    for (const [key, entry] of Object.entries(source)) {
      const idNum = Number(key);
      if (!Number.isInteger(idNum) || idNum < 1 || idNum > MAX_CORE_WORD_ID) continue;
      if (!entry || typeof entry !== 'object') continue;
      const c = Number(entry.correct);
      const i = Number(entry.incorrect);
      if (!Number.isFinite(c) || !Number.isFinite(i)) continue;
      const next = makeGlobalStatEntry(c, i);
      if (next.total <= 0) continue;
      const prev = result[String(idNum)];
      if (!prev || next.total > prev.total || (next.total === prev.total && next.correct > prev.correct)) {
        result[String(idNum)] = next;
      }
    }
  }
  return result;
}

/**
 * Ensures the active user's own cumulative word progress is always reflected
 * as a minimum floor in global stats (prevents showing "記録なし" or stale
 * numbers right after answering or before an admin rebuild runs).
 */
export function applyOwnProgressFloorToGlobalStats(
  globalStats: GlobalWordStatsMap,
  wordProgress: UserStats['wordProgress'] | undefined
): GlobalWordStatsMap {
  if (!wordProgress || typeof wordProgress !== 'object') return globalStats;
  let cloned: GlobalWordStatsMap | null = null;
  for (const [key, prog] of Object.entries(wordProgress)) {
    const idNum = Number(key);
    if (!Number.isInteger(idNum) || idNum < 1 || idNum > MAX_CORE_WORD_ID) continue;
    if (!prog || typeof prog !== 'object') continue;
    const ownC = Math.max(0, Math.trunc(Number(prog.correctCount) || 0));
    const ownI = Math.max(0, Math.trunc(Number(prog.incorrectCount) || 0));
    const ownTotal = ownC + ownI;
    if (ownTotal <= 0) continue;

    const strKey = String(idNum);
    const existing = globalStats[strKey];
    if (!existing || existing.total < ownTotal) {
      if (!cloned) cloned = { ...globalStats };
      cloned[strKey] = makeGlobalStatEntry(
        Math.max(existing?.correct ?? 0, ownC),
        Math.max(existing?.incorrect ?? 0, ownI)
      );
    }
  }
  return cloned || globalStats;
}

export function buildCompactWordProgressMaps(
  wordProgress: UserStats['wordProgress'] | undefined
): {
  correct: Record<string, number>;
  incorrect: Record<string, number>;
  pairMap: Record<string, { c: number; i: number }>;
} {
  const correct: Record<string, number> = {};
  const incorrect: Record<string, number> = {};
  const pairMap: Record<string, { c: number; i: number }> = {};

  if (!wordProgress || typeof wordProgress !== 'object') {
    return { correct, incorrect, pairMap };
  }

  let count = 0;
  for (const [key, prog] of Object.entries(wordProgress)) {
    if (count >= 3600) break;
    const idNum = Number(key);
    if (!Number.isInteger(idNum) || idNum < 1 || idNum > MAX_CORE_WORD_ID) continue;
    if (!prog || typeof prog !== 'object') continue;
    const c = Math.min(1_000_000, Math.max(0, Math.trunc(Number(prog.correctCount) || 0)));
    const i = Math.min(1_000_000, Math.max(0, Math.trunc(Number(prog.incorrectCount) || 0)));
    if (c + i <= 0) continue;
    const strKey = String(idNum);
    if (c > 0) correct[strKey] = c;
    if (i > 0) incorrect[strKey] = i;
    pairMap[strKey] = { c, i };
    count += 1;
  }

  return { correct, incorrect, pairMap };
}

export function globalWordStatsFromMaps(
  correctMap: Record<string, unknown> | undefined,
  incorrectMap: Record<string, unknown> | undefined
): GlobalWordStatsMap {
  const ids = new Set<string>();
  if (correctMap && typeof correctMap === 'object') {
    for (const k of Object.keys(correctMap)) ids.add(k);
  }
  if (incorrectMap && typeof incorrectMap === 'object') {
    for (const k of Object.keys(incorrectMap)) ids.add(k);
  }

  const out: GlobalWordStatsMap = {};
  for (const key of ids) {
    const idNum = Number(key);
    if (!Number.isInteger(idNum) || idNum < 1 || idNum > MAX_CORE_WORD_ID) continue;
    const c = Number(correctMap?.[key] ?? 0);
    const i = Number(incorrectMap?.[key] ?? 0);
    if (!Number.isFinite(c) || !Number.isFinite(i)) continue;
    const entry = makeGlobalStatEntry(c, i);
    if (entry.total > 0) {
      out[String(idNum)] = entry;
    }
  }
  return out;
}

export function globalWordStatsToMaps(stats: GlobalWordStatsMap): {
  correct: Record<string, number>;
  incorrect: Record<string, number>;
} {
  const correct: Record<string, number> = {};
  const incorrect: Record<string, number> = {};
  for (const [key, entry] of Object.entries(stats)) {
    const idNum = Number(key);
    if (!Number.isInteger(idNum) || idNum < 1 || idNum > MAX_CORE_WORD_ID) continue;
    const c = Math.min(100_000_000, Math.max(0, Math.trunc(Number(entry.correct) || 0)));
    const i = Math.min(100_000_000, Math.max(0, Math.trunc(Number(entry.incorrect) || 0)));
    if (c > 0) correct[String(idNum)] = c;
    if (i > 0) incorrect[String(idNum)] = i;
  }
  return { correct, incorrect };
}

export function serializeWordProgressFingerprint(
  wordProgress: UserStats['wordProgress'] | undefined
): string {
  if (!wordProgress || typeof wordProgress !== 'object') return '';
  const keys = Object.keys(wordProgress).sort();
  let sumC = 0;
  let sumI = 0;
  let active = 0;
  for (const k of keys) {
    const p = wordProgress[Number(k)];
    if (!p) continue;
    const c = Math.max(0, Math.trunc(Number(p.correctCount) || 0));
    const i = Math.max(0, Math.trunc(Number(p.incorrectCount) || 0));
    if (c + i > 0) {
      sumC += c;
      sumI += i;
      active += 1;
    }
  }
  return `${active}:${sumC}:${sumI}`;
}
