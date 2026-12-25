/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { AppLanguage, QuizType, type LeaderboardEntry, type UserStats, type Word } from '../types';
import { sanitizeStatsWithAnomalyCleanup } from './anomalyDetector';

const PROFILE_ID_STORAGE_KEY = 'system_vocab_profile_id';
const PROFILE_SECRET_STORAGE_KEY = 'system_vocab_profile_secret';
const NICKNAME_STORAGE_KEY = 'system_vocab_nickname';
const LEADERBOARD_BANNED_KEY = 'system_vocab_leaderboard_banned';
const LEADERBOARD_BANNED_AT_KEY = 'system_vocab_leaderboard_banned_at';

const CLIENT_ID_REGEX = /^[a-zA-Z0-9_-]{8,80}$/;

function generateRandomToken(byteLength = 16): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(byteLength);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Fallback below
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`.slice(
    0,
    48
  );
}

export function getLocalProfileId(): string {
  try {
    const existing = localStorage.getItem(PROFILE_ID_STORAGE_KEY);
    if (existing && CLIENT_ID_REGEX.test(existing)) {
      return existing;
    }
    const created =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `guest_${generateRandomToken(12)}`;
    localStorage.setItem(PROFILE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return `guest_${generateRandomToken(12)}`;
  }
}

export function getLocalProfileSecret(): string {
  try {
    const existing = localStorage.getItem(PROFILE_SECRET_STORAGE_KEY);
    if (existing && existing.length >= 16 && existing.length <= 128) {
      return existing;
    }
    const created = generateRandomToken(24);
    localStorage.setItem(PROFILE_SECRET_STORAGE_KEY, created);
    return created;
  } catch {
    return generateRandomToken(24);
  }
}

export function getStoredNickname(): string {
  try {
    const raw = localStorage.getItem(NICKNAME_STORAGE_KEY);
    return raw ? raw.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 40) : '';
  } catch {
    return '';
  }
}

export function setStoredNickname(nickname: string): string {
  const cleaned = nickname.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 40);
  try {
    if (cleaned.trim()) {
      localStorage.setItem(NICKNAME_STORAGE_KEY, cleaned);
    } else {
      localStorage.removeItem(NICKNAME_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
  return cleaned;
}

export function setLocalProfileCredentials(profileId: string, profileSecret: string): boolean {
  const cleanId = profileId.trim();
  const cleanSecret = profileSecret.trim();
  if (!CLIENT_ID_REGEX.test(cleanId) || cleanSecret.length < 16 || cleanSecret.length > 128) {
    return false;
  }
  try {
    localStorage.setItem(PROFILE_ID_STORAGE_KEY, cleanId);
    localStorage.setItem(PROFILE_SECRET_STORAGE_KEY, cleanSecret);
    return true;
  } catch {
    return false;
  }
}

let authTokenGetter: (() => Promise<string | null>) | null = null;

export function setAuthTokenGetter(getter: (() => Promise<string | null>) | null): void {
  authTokenGetter = getter;
}

export async function getAuthTokenSafe(): Promise<string | null> {
  if (!authTokenGetter) return null;
  try {
    return await authTokenGetter();
  } catch {
    return null;
  }
}

export function getLocalClientHeaders(includeJson = false): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Client-Id': getLocalProfileId(),
    'X-Client-Secret': getLocalProfileSecret(),
  };
  if (includeJson) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

export async function getLocalClientHeadersAsync(
  includeJson = false
): Promise<Record<string, string>> {
  const headers = getLocalClientHeaders(includeJson);
  const idToken = await getAuthTokenSafe();
  if (idToken) {
    headers['X-Firebase-Id-Token'] = idToken;
  }
  return headers;
}

export function isLocallyLeaderboardBanned(): boolean {
  try {
    return localStorage.getItem(LEADERBOARD_BANNED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function getLocalLeaderboardBannedAt(): number {
  try {
    const raw = localStorage.getItem(LEADERBOARD_BANNED_AT_KEY);
    const parsed = raw ? Number(raw) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function markLocallyLeaderboardBanned(atMs?: number): void {
  try {
    localStorage.setItem(LEADERBOARD_BANNED_KEY, 'true');
    const prevAt = getLocalLeaderboardBannedAt();
    const nextAt =
      typeof atMs === 'number' && Number.isFinite(atMs) && atMs > 0
        ? Math.max(prevAt, Math.trunc(atMs))
        : prevAt || Date.now();
    localStorage.setItem(LEADERBOARD_BANNED_AT_KEY, String(nextAt));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearLocallyLeaderboardBanned(): void {
  try {
    localStorage.removeItem(LEADERBOARD_BANNED_KEY);
    localStorage.removeItem(LEADERBOARD_BANNED_AT_KEY);
  } catch {
    // Ignore storage errors
  }
}

export interface LocalBackupPayload {
  version: number;
  exportedAt: string;
  profileId: string;
  profileSecret: string;
  nickname: string;
  stats: UserStats;
  preferences?: {
    language?: AppLanguage;
    darkMode?: boolean;
    solidGlass?: boolean;
    brightness?: number;
    animationSpeed?: number;
    audioSpeed?: number;
    audioEnabled?: boolean;
    hideFromLeaderboard?: boolean;
  };
}

export function createLocalBackupPayload(
  stats: UserStats,
  nickname: string,
  preferences?: LocalBackupPayload['preferences']
): LocalBackupPayload {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    profileId: getLocalProfileId(),
    profileSecret: getLocalProfileSecret(),
    nickname: setStoredNickname(nickname),
    stats: sanitizeStats(stats),
    preferences,
  };
}

export function parseLocalBackupPayload(rawJson: string): LocalBackupPayload | null {
  try {
    const parsed = JSON.parse(rawJson) as Partial<LocalBackupPayload>;
    if (!parsed || typeof parsed !== 'object' || !parsed.stats || typeof parsed.stats !== 'object') {
      return null;
    }
    return {
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
      profileId: typeof parsed.profileId === 'string' ? parsed.profileId.trim() : '',
      profileSecret: typeof parsed.profileSecret === 'string' ? parsed.profileSecret.trim() : '',
      nickname:
        typeof parsed.nickname === 'string'
          ? parsed.nickname.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 40)
          : '',
      stats: sanitizeStats(parsed.stats as UserStats),
      preferences:
        parsed.preferences && typeof parsed.preferences === 'object' ? parsed.preferences : undefined,
    };
  } catch {
    return null;
  }
}

export function formatFriendlyErrorMessage(
  error: unknown,
  language: AppLanguage = AppLanguage.JA
): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();

  if (raw.includes('ADMIN_BLOCKED')) {
    return language === AppLanguage.JA
      ? '管理者により公開ランキングへの掲載が停止されています。'
      : 'Your account has been suspended from the public leaderboard by an administrator.';
  }
  if (raw.includes('INAPPROPRIATE_NAME')) {
    return language === AppLanguage.JA
      ? '不適切な表示名のためランキングに登録できません。別の表示名に変更してください。'
      : 'This display name cannot be used on the leaderboard. Please choose a different name.';
  }
  if (lower.includes('403') || lower.includes('forbidden')) {
    return language === AppLanguage.JA
      ? 'この操作を実行する権限がありませんでした。'
      : 'You do not have permission to perform this action.';
  }
  if (
    lower.includes('network') ||
    lower.includes('offline') ||
    lower.includes('unavailable') ||
    lower.includes('failed to fetch')
  ) {
    return language === AppLanguage.JA
      ? 'ネットワークに接続できません。通信環境をご確認のうえ再試行してください。'
      : 'Network error. Please check your internet connection and try again.';
  }
  return language === AppLanguage.JA
    ? '通信中にエラーが発生しました。時間をおいて再試行してください。'
    : 'A connection error occurred. Please try again later.';
}

const clampInt = (val: unknown, min: number, max: number, fallback: number): number => {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(val)));
};

export function sanitizeCustomWords(rawList: unknown): Word[] {
  if (!Array.isArray(rawList)) return [];
  const allowedPos = new Set(['動詞', '名詞', '形容詞', '副詞', 'その他']);
  const seenIds = new Set<number>();
  const result: Word[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const w = item as Record<string, unknown>;
    const rawWord =
      typeof w.word === 'string'
        ? w.word.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 120)
        : '';
    const rawMeaning =
      typeof w.meaning === 'string'
        ? w.meaning.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 200)
        : '';
    if (!rawWord || !rawMeaning) continue;

    let id =
      typeof w.id === 'number' && Number.isInteger(w.id) && w.id >= 10001 && w.id <= 10000000
        ? w.id
        : 0;
    if (!id || seenIds.has(id)) {
      id = 10001;
      while (seenIds.has(id)) id += 1;
    }
    seenIds.add(id);

    const rawPos = typeof w.partOfSpeech === 'string' ? w.partOfSpeech.trim().slice(0, 32) : 'その他';
    const partOfSpeech = allowedPos.has(rawPos) ? rawPos : rawPos || 'その他';
    const example =
      typeof w.example === 'string'
        ? w.example.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 300)
        : '';
    const exampleTranslation =
      typeof w.exampleTranslation === 'string'
        ? w.exampleTranslation.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 300)
        : '';

    result.push({
      id,
      word: rawWord,
      meaning: rawMeaning,
      partOfSpeech,
      example,
      exampleTranslation,
      chapter: 5,
    });
    if (result.length >= 1500) break;
  }
  return result;
}

export function sanitizeStats(raw: UserStats): UserStats {
  const wordProgress: UserStats['wordProgress'] = {};
  if (raw.wordProgress && typeof raw.wordProgress === 'object') {
    const entries = Object.entries(raw.wordProgress).slice(0, 3600);
    for (const [k, v] of entries) {
      const id = Number(k);
      if (!Number.isInteger(id) || id <= 0 || !v || typeof v !== 'object') continue;
      const entry: UserStats['wordProgress'][number] = {
        correctCount: clampInt(v.correctCount, 0, 1000000, 0),
        incorrectCount: clampInt(v.incorrectCount, 0, 1000000, 0),
      };
      if (typeof v.lastTested === 'string' && v.lastTested.length > 0) {
        entry.lastTested = v.lastTested.slice(0, 32);
      }
      wordProgress[id] = entry;
    }
  }

  const xpHistory: { [dateStr: string]: number } = {};
  if (raw.xpHistory && typeof raw.xpHistory === 'object') {
    const entries = Object.entries(raw.xpHistory).slice(0, 4000);
    for (const [dateKey, xpVal] of entries) {
      if (typeof dateKey !== 'string' || dateKey.length === 0 || dateKey.length > 32) continue;
      xpHistory[dateKey] = clampInt(xpVal, 0, 10000000, 0);
    }
  }

  const studyTimeHistory: { [dateStr: string]: number } = {};
  if (raw.studyTimeHistory && typeof raw.studyTimeHistory === 'object') {
    const entries = Object.entries(raw.studyTimeHistory).slice(0, 4000);
    for (const [dateKey, secVal] of entries) {
      if (typeof dateKey !== 'string' || dateKey.length === 0 || dateKey.length > 32) continue;
      studyTimeHistory[dateKey] = clampInt(secVal, 0, 86400, 0);
    }
  }

  const favoriteSet = new Set<number>();
  if (Array.isArray(raw.favoriteWordIds)) {
    for (const id of raw.favoriteWordIds) {
      if (typeof id === 'number' && Number.isInteger(id) && id > 0) {
        favoriteSet.add(id);
        if (favoriteSet.size >= 3600) break;
      }
    }
  }

  const badgedSet = new Set<string>();
  if (Array.isArray(raw.badgedIds)) {
    for (const id of raw.badgedIds) {
      if (typeof id === 'string' && id.length > 0) {
        badgedSet.add(id.slice(0, 64));
        if (badgedSet.size >= 100) break;
      }
    }
  }

  const customWords = sanitizeCustomWords(raw.customWords);

  return sanitizeStatsWithAnomalyCleanup({
    solvedQuizzesCount: clampInt(raw.solvedQuizzesCount, 0, 1000000, 0),
    correctAnswersCount: clampInt(raw.correctAnswersCount, 0, 10000000, 0),
    totalAnswersCount: clampInt(raw.totalAnswersCount, 0, 10000000, 0),
    streakDays: clampInt(raw.streakDays, 0, 100000, 1),
    lastStudyDate: typeof raw.lastStudyDate === 'string' ? raw.lastStudyDate.slice(0, 32) : '',
    pointsXP: clampInt(raw.pointsXP, 0, 100000000, 0),
    badgedIds: Array.from(badgedSet),
    lastBonusClaimedDate:
      typeof raw.lastBonusClaimedDate === 'string' ? raw.lastBonusClaimedDate.slice(0, 32) : '',
    viewedWordsCount: clampInt(raw.viewedWordsCount, 0, 10000000, 0),
    wordProgress,
    xpHistory,
    studyTimeHistory,
    favoriteWordIds: Array.from(favoriteSet).sort((a, b) => a - b),
    bestSprintScore: clampInt(raw.bestSprintScore, 0, 1000000, 0),
    sprintRunsCount: clampInt(raw.sprintRunsCount, 0, 1000000, 0),
    sprintCorrectTotal: clampInt(raw.sprintCorrectTotal, 0, 10000000, 0),
    sprintAnswersTotal: clampInt(raw.sprintAnswersTotal, 0, 10000000, 0),
    sprintLastScore: clampInt(raw.sprintLastScore, 0, 1000000, 0),
    jpToEnCorrect: clampInt(raw.jpToEnCorrect, 0, 10000000, 0),
    jpToEnTotal: clampInt(raw.jpToEnTotal, 0, 10000000, 0),
    enToJpCorrect: clampInt(raw.enToJpCorrect, 0, 10000000, 0),
    enToJpTotal: clampInt(raw.enToJpTotal, 0, 10000000, 0),
    customWords,
  }).stats;
}

function hasMeaningfulProgress(stats: UserStats): boolean {
  return (
    stats.totalAnswersCount > 0 ||
    stats.solvedQuizzesCount > 0 ||
    stats.viewedWordsCount > 0 ||
    stats.pointsXP > 100 ||
    (stats.bestSprintScore || 0) > 0 ||
    (stats.sprintRunsCount || 0) > 0 ||
    Object.keys(stats.wordProgress || {}).length > 0 ||
    (stats.favoriteWordIds?.length || 0) > 0 ||
    (stats.customWords?.length || 0) > 0
  );
}

export function mergeStatsForStorageSync(
  localRaw: UserStats,
  otherTabRaw: UserStats,
  options?: { deletedCustomWordIds?: Set<number> }
): UserStats {
  const local = sanitizeStats(localRaw);
  const remote = sanitizeStats(otherTabRaw);
  const deletedIds = options?.deletedCustomWordIds;

  if (!hasMeaningfulProgress(local) && (!deletedIds || deletedIds.size === 0)) {
    return remote;
  }

  const mergedWordProgress: UserStats['wordProgress'] = { ...remote.wordProgress };
  for (const [idStr, localProg] of Object.entries(local.wordProgress)) {
    const id = Number(idStr);
    const remoteProg = mergedWordProgress[id];
    if (!remoteProg) {
      mergedWordProgress[id] = localProg;
    } else {
      mergedWordProgress[id] = {
        correctCount: Math.max(remoteProg.correctCount, localProg.correctCount),
        incorrectCount: Math.max(remoteProg.incorrectCount, localProg.incorrectCount),
        lastTested:
          (localProg.lastTested || '') >= (remoteProg.lastTested || '')
            ? localProg.lastTested || remoteProg.lastTested
            : remoteProg.lastTested,
      };
    }
  }

  const mergedXpHistory: { [dateStr: string]: number } = { ...(remote.xpHistory || {}) };
  for (const [dateStr, xpVal] of Object.entries(local.xpHistory || {})) {
    mergedXpHistory[dateStr] = Math.max(mergedXpHistory[dateStr] || 0, xpVal);
  }

  const mergedStudyTimeHistory: { [dateStr: string]: number } = {
    ...(remote.studyTimeHistory || {}),
  };
  for (const [dateStr, secVal] of Object.entries(local.studyTimeHistory || {})) {
    mergedStudyTimeHistory[dateStr] = Math.max(mergedStudyTimeHistory[dateStr] || 0, secVal);
  }

  const mergedFavorites = Array.from(
    new Set([...(remote.favoriteWordIds || []), ...(local.favoriteWordIds || [])])
  )
    .filter((id) => !deletedIds || !deletedIds.has(id))
    .sort((a, b) => a - b);

  const mergedBadges = Array.from(
    new Set([...(remote.badgedIds || []), ...(local.badgedIds || [])])
  );

  const lastStudyDate =
    (local.lastStudyDate || '') >= (remote.lastStudyDate || '')
      ? local.lastStudyDate || ''
      : remote.lastStudyDate || '';

  const lastBonusClaimedDate =
    (local.lastBonusClaimedDate || '') >= (remote.lastBonusClaimedDate || '')
      ? local.lastBonusClaimedDate || ''
      : remote.lastBonusClaimedDate || '';

  const mergedCustomWords: Word[] = (remote.customWords || []).filter(
    (w) => !deletedIds || !deletedIds.has(w.id)
  );
  const usedCustomIds = new Set<number>(mergedCustomWords.map((w) => w.id));
  const seenPairs = new Map<string, number>();
  mergedCustomWords.forEach((w, idx) => {
    seenPairs.set(`${w.word.toLowerCase()}:::${w.meaning.toLowerCase()}`, idx);
  });
  let nextCustomId = Math.max(10000, ...mergedCustomWords.map((w) => w.id)) + 1;

  for (const sw of local.customWords || []) {
    if (deletedIds && deletedIds.has(sw.id)) continue;
    if (mergedCustomWords.length >= 1500) break;

    const pairKey = `${sw.word.toLowerCase()}:::${sw.meaning.toLowerCase()}`;
    const existingIdx = seenPairs.get(pairKey);
    if (existingIdx !== undefined) {
      const existing = mergedCustomWords[existingIdx];
      if ((!existing.example && sw.example) || (!existing.exampleTranslation && sw.exampleTranslation)) {
        mergedCustomWords[existingIdx] = {
          ...existing,
          example: existing.example || sw.example,
          exampleTranslation: existing.exampleTranslation || sw.exampleTranslation,
        };
      }
      continue;
    }

    let assignedId = sw.id;
    if (usedCustomIds.has(assignedId)) {
      while (usedCustomIds.has(nextCustomId)) nextCustomId += 1;
      assignedId = nextCustomId;
      nextCustomId += 1;
    }
    usedCustomIds.add(assignedId);
    seenPairs.set(pairKey, mergedCustomWords.length);
    mergedCustomWords.push({ ...sw, id: assignedId, chapter: 5 });
  }

  return sanitizeStats({
    solvedQuizzesCount: Math.max(remote.solvedQuizzesCount, local.solvedQuizzesCount),
    correctAnswersCount: Math.max(remote.correctAnswersCount, local.correctAnswersCount),
    totalAnswersCount: Math.max(remote.totalAnswersCount, local.totalAnswersCount),
    streakDays: Math.max(remote.streakDays, local.streakDays),
    lastStudyDate,
    pointsXP: Math.max(remote.pointsXP, local.pointsXP),
    badgedIds: mergedBadges,
    lastBonusClaimedDate,
    viewedWordsCount: Math.max(remote.viewedWordsCount, local.viewedWordsCount),
    wordProgress: mergedWordProgress,
    xpHistory: mergedXpHistory,
    studyTimeHistory: mergedStudyTimeHistory,
    favoriteWordIds: mergedFavorites,
    bestSprintScore: Math.max(remote.bestSprintScore || 0, local.bestSprintScore || 0),
    sprintRunsCount: Math.max(remote.sprintRunsCount || 0, local.sprintRunsCount || 0),
    sprintCorrectTotal: Math.max(remote.sprintCorrectTotal || 0, local.sprintCorrectTotal || 0),
    sprintAnswersTotal: Math.max(remote.sprintAnswersTotal || 0, local.sprintAnswersTotal || 0),
    sprintLastScore:
      (local.sprintRunsCount || 0) > (remote.sprintRunsCount || 0)
        ? local.sprintLastScore || 0
        : remote.sprintLastScore || 0,
    jpToEnCorrect: Math.max(remote.jpToEnCorrect || 0, local.jpToEnCorrect || 0),
    jpToEnTotal: Math.max(remote.jpToEnTotal || 0, local.jpToEnTotal || 0),
    enToJpCorrect: Math.max(remote.enToJpCorrect || 0, local.enToJpCorrect || 0),
    enToJpTotal: Math.max(remote.enToJpTotal || 0, local.enToJpTotal || 0),
    customWords: mergedCustomWords,
  });
}

export function countMasteredWords(stats: UserStats): number {
  let count = 0;
  for (const entry of Object.values(stats.wordProgress || {})) {
    if (entry && entry.correctCount > entry.incorrectCount) {
      count += 1;
    }
  }
  return count;
}

export function countWeakWords(stats: UserStats): number {
  let count = 0;
  for (const entry of Object.values(stats.wordProgress || {})) {
    if (entry && entry.incorrectCount > 0) {
      count += 1;
    }
  }
  return count;
}

export interface ClientQuizAttemptPayload {
  id: string;
  mode: 'standard' | 'sprint' | 'battle';
  quizType: QuizType;
  score: number;
  total: number;
  accuracy: number;
  durationSec: number;
  chapterLabel: string;
  attemptedAt: string;
}

export interface LeaderboardServerStatus {
  blocked?: boolean;
  blockedAtMs?: number;
  reason?: string;
  unblockedAtMs?: number;
}

export async function fetchLeaderboardWithStatus(): Promise<{
  entries: LeaderboardEntry[];
  banned: boolean;
  blockedReason: string;
  resolvedOwnerId?: string;
}> {
  const headers: Record<string, string> = {
    'X-Client-Id': getLocalProfileId(),
  };
  const idToken = await getAuthTokenSafe();
  if (idToken) {
    headers['X-Firebase-Id-Token'] = idToken;
  }
  const response = await fetch('/api/leaderboard', { headers });
  if (!response.ok) {
    throw new Error(`LEADERBOARD_FETCH_FAILED_${response.status}`);
  }
  const data = (await response.json()) as {
    entries?: LeaderboardEntry[];
    myStatus?: LeaderboardServerStatus;
    resolvedOwnerId?: string;
  };
  const myStatus = data.myStatus;
  if (myStatus?.blocked) {
    markLocallyLeaderboardBanned(myStatus.blockedAtMs);
  } else if (
    myStatus &&
    typeof myStatus.unblockedAtMs === 'number' &&
    myStatus.unblockedAtMs > 0 &&
    myStatus.unblockedAtMs >= getLocalLeaderboardBannedAt()
  ) {
    clearLocallyLeaderboardBanned();
  }
  return {
    entries: Array.isArray(data.entries) ? data.entries : [],
    banned: isLocallyLeaderboardBanned(),
    blockedReason: myStatus?.reason || '',
    resolvedOwnerId: typeof data.resolvedOwnerId === 'string' ? data.resolvedOwnerId : undefined,
  };
}

export async function fetchLeaderboard(): Promise<LeaderboardEntry[]> {
  const res = await fetchLeaderboardWithStatus();
  return res.entries;
}

export async function upsertLeaderboardEntry(
  rawStats: UserStats,
  displayName: string,
  runAccuracy?: number,
  quizType: QuizType = QuizType.JP_TO_EN
): Promise<LeaderboardEntry | null> {
  if (isLocallyLeaderboardBanned()) {
    throw new Error('ADMIN_BLOCKED');
  }
  const cleanStats = sanitizeStats(rawStats);
  const response = await fetch('/api/leaderboard', {
    method: 'POST',
    headers: await getLocalClientHeadersAsync(true),
    body: JSON.stringify({
      displayName: displayName.trim() || 'ゲスト',
      masteredCount: clampInt(countMasteredWords(cleanStats), 0, 3600, 0),
      runAccuracy,
      quizType: quizType === QuizType.EN_TO_JP ? QuizType.EN_TO_JP : QuizType.JP_TO_EN,
      stats: {
        correctAnswersCount: cleanStats.correctAnswersCount,
        totalAnswersCount: cleanStats.totalAnswersCount,
        bestSprintScore: cleanStats.bestSprintScore || 0,
        sprintLastScore: cleanStats.sprintLastScore || 0,
        sprintRunsCount: cleanStats.sprintRunsCount || 0,
        sprintCorrectTotal: cleanStats.sprintCorrectTotal || 0,
        sprintAnswersTotal: cleanStats.sprintAnswersTotal || 0,
        solvedQuizzesCount: cleanStats.solvedQuizzesCount,
        pointsXP: cleanStats.pointsXP,
        streakDays: cleanStats.streakDays,
      },
    }),
  });
  if (!response.ok) {
    const errPayload = (await response.json().catch(() => ({}))) as {
      error?: string;
      blockedAtMs?: number;
    };
    if (errPayload.error === 'ADMIN_BLOCKED') {
      markLocallyLeaderboardBanned(errPayload.blockedAtMs);
      throw new Error('ADMIN_BLOCKED');
    }
    if (errPayload.error === 'INAPPROPRIATE_NAME') {
      throw new Error('INAPPROPRIATE_NAME');
    }
    throw new Error(`LEADERBOARD_UPSERT_FAILED_${response.status}`);
  }
  const data = (await response.json()) as { entry?: LeaderboardEntry };
  return data.entry || null;
}

export async function deleteLeaderboardEntry(targetOwnerId?: string): Promise<void> {
  const ownerId = targetOwnerId || getLocalProfileId();
  const response = await fetch(`/api/leaderboard/${encodeURIComponent(ownerId)}`, {
    method: 'DELETE',
    headers: await getLocalClientHeadersAsync(false),
  });
  if (!response.ok) {
    throw new Error(`LEADERBOARD_DELETE_FAILED_${response.status}`);
  }
}

export async function syncAnalyticsToServer(
  rawStats: UserStats,
  displayName: string,
  sprintRun?: { score: number; answeredCount: number; quizType: QuizType },
  quizAttempt?: ClientQuizAttemptPayload
): Promise<void> {
  try {
    const cleanStats = sanitizeStats(rawStats);
    const response = await fetch('/api/analytics/sync', {
      method: 'POST',
      headers: await getLocalClientHeadersAsync(true),
      body: JSON.stringify({
        displayName: displayName.trim() || 'ゲスト',
        masteredCount: countMasteredWords(cleanStats),
        favoriteCount: cleanStats.favoriteWordIds?.length || 0,
        weakWordsCount: countWeakWords(cleanStats),
        stats: {
          correctAnswersCount: cleanStats.correctAnswersCount,
          totalAnswersCount: cleanStats.totalAnswersCount,
          jpToEnCorrect: cleanStats.jpToEnCorrect || 0,
          jpToEnTotal: cleanStats.jpToEnTotal || 0,
          enToJpCorrect: cleanStats.enToJpCorrect || 0,
          enToJpTotal: cleanStats.enToJpTotal || 0,
          bestSprintScore: cleanStats.bestSprintScore || 0,
          sprintLastScore: cleanStats.sprintLastScore || 0,
          sprintRunsCount: cleanStats.sprintRunsCount || 0,
          sprintCorrectTotal: cleanStats.sprintCorrectTotal || 0,
          sprintAnswersTotal: cleanStats.sprintAnswersTotal || 0,
          solvedQuizzesCount: cleanStats.solvedQuizzesCount,
          viewedWordsCount: cleanStats.viewedWordsCount,
          pointsXP: cleanStats.pointsXP,
          streakDays: cleanStats.streakDays,
          lastStudyDate: cleanStats.lastStudyDate || '',
        },
        sprintRun,
        quizAttempt,
      }),
    });
    if (!response.ok) {
      console.warn('Analytics sync failed with status:', response.status);
    }
  } catch (err) {
    console.warn('Analytics sync skipped:', err instanceof Error ? err.message : err);
  }
}
