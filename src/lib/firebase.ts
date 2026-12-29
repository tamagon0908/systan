/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  getDocFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  limit,
  startAfter,
  documentId,
  serverTimestamp,
  Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  AppLanguage,
  QuizType,
  type AccountBanStatus,
  type CommunityWordbookPayload,
  type GlobalWordStatsMap,
  type LeaderboardEntry,
  type UserStats,
  type Word,
} from '../types';
import {
  buildCompactWordProgressMaps,
  globalWordStatsFromMaps,
  globalWordStatsToMaps,
  isVerifiedAdminUser,
  makeGlobalStatEntry,
  mergeCommunityWordbooks,
} from './communitySync';
import {
  isAbnormalLeaderboardEntry,
  MAX_VALID_SPRINT_SCORE,
  sanitizeStatsWithAnomalyCleanup,
} from './anomalyDetector';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

export function formatFriendlyErrorMessage(
  error: unknown,
  language: AppLanguage = AppLanguage.JA
): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();

  if (lower.includes('permission') || lower.includes('insufficient') || lower.includes('403')) {
    return language === AppLanguage.JA
      ? 'データのアクセス権限を確認できませんでした。少し待ってから再度お試しください。'
      : 'Unable to access data right now. Please try again shortly.';
  }
  if (lower.includes('network') || lower.includes('offline') || lower.includes('unavailable')) {
    return language === AppLanguage.JA
      ? 'ネットワークに接続できません。通信環境をご確認のうえ再試行してください。'
      : 'Network error. Please check your internet connection and try again.';
  }
  if (lower.includes('quota')) {
    return language === AppLanguage.JA
      ? 'アクセス上限に達しました。しばらく経ってから再度お試しください。'
      : 'Daily access quota reached. Please try again later.';
  }
  return language === AppLanguage.JA
    ? 'データの同期中にエラーが発生しました。時間をおいて再試行してください。'
    : 'An error occurred while syncing data. Please try again later.';
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: rawMessage,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(formatFriendlyErrorMessage(rawMessage, AppLanguage.JA));
}

// Verify connection on boot
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export interface UserPreferences {
  language: AppLanguage;
  darkMode: boolean;
  brightness: number;
  animationSpeed: number;
  audioSpeed: number;
  audioEnabled: boolean;
  hideFromLeaderboard?: boolean;
  solidGlass?: boolean;
  nickname?: string;
}

export interface CloudUserPayload {
  ownerId: string;
  stats: UserStats;
  preferences: UserPreferences;
}

const clampInt = (val: unknown, min: number, max: number, fallback: number): number => {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(val)));
};

const clampNum = (val: unknown, min: number, max: number, fallback: number): number => {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
};

export function sanitizeCustomWords(rawList: unknown): Word[] {
  if (!Array.isArray(rawList)) return [];
  const allowedPos = new Set(['動詞', '名詞', '形容詞', '副詞', 'その他']);
  const seenIds = new Set<number>();
  const result: Word[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const w = item as Record<string, unknown>;
    const rawWord = typeof w.word === 'string' ? w.word.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 120) : '';
    const rawMeaning = typeof w.meaning === 'string' ? w.meaning.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 200) : '';
    if (!rawWord || !rawMeaning) continue;

    let id = typeof w.id === 'number' && Number.isInteger(w.id) && w.id >= 10001 && w.id <= 10000000 ? w.id : 0;
    if (!id || seenIds.has(id)) {
      id = 10001;
      while (seenIds.has(id)) id += 1;
    }
    seenIds.add(id);

    const rawPos = typeof w.partOfSpeech === 'string' ? w.partOfSpeech.trim().slice(0, 32) : 'その他';
    const partOfSpeech = allowedPos.has(rawPos) ? rawPos : rawPos || 'その他';
    const example = typeof w.example === 'string' ? w.example.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 300) : '';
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

export function mergeCustomWordLists(primaryRaw: unknown, secondaryRaw: unknown): Word[] {
  const primary = sanitizeCustomWords(primaryRaw);
  const secondary = sanitizeCustomWords(secondaryRaw);
  if (secondary.length === 0) return primary;
  if (primary.length === 0) return secondary;

  const merged: Word[] = [...primary];
  const usedIds = new Set<number>(merged.map((w) => w.id));
  const seenPairs = new Map<string, number>();
  merged.forEach((w, idx) => {
    seenPairs.set(`${w.word.toLowerCase()}:::${w.meaning.toLowerCase()}`, idx);
  });
  let nextId = Math.max(10000, ...merged.map((w) => w.id)) + 1;

  for (const sw of secondary) {
    if (merged.length >= 1500) break;
    const pairKey = `${sw.word.toLowerCase()}:::${sw.meaning.toLowerCase()}`;
    const existingIdx = seenPairs.get(pairKey);
    if (existingIdx !== undefined) {
      const existing = merged[existingIdx];
      if ((!existing.example && sw.example) || (!existing.exampleTranslation && sw.exampleTranslation)) {
        merged[existingIdx] = {
          ...existing,
          example: existing.example || sw.example,
          exampleTranslation: existing.exampleTranslation || sw.exampleTranslation,
        };
      }
      continue;
    }

    let assignedId = sw.id;
    if (usedIds.has(assignedId)) {
      while (usedIds.has(nextId)) nextId += 1;
      assignedId = nextId;
      nextId += 1;
    }
    usedIds.add(assignedId);
    seenPairs.set(pairKey, merged.length);
    merged.push({ ...sw, id: assignedId, chapter: 5 });
  }
  return merged;
}

export function sanitizeStatsForCloud(raw: UserStats): UserStats {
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

export function sanitizePreferencesForCloud(raw: UserPreferences): UserPreferences {
  const cleanNickname =
    typeof raw.nickname === 'string'
      ? raw.nickname.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 40)
      : undefined;
  return {
    language: raw.language === AppLanguage.EN ? AppLanguage.EN : AppLanguage.JA,
    darkMode: Boolean(raw.darkMode),
    brightness: clampNum(raw.brightness, 50, 120, 100),
    animationSpeed: clampNum(raw.animationSpeed, 40, 200, 100),
    audioSpeed: clampNum(raw.audioSpeed, 0.25, 3, 1),
    audioEnabled: Boolean(raw.audioEnabled),
    hideFromLeaderboard: Boolean(raw.hideFromLeaderboard),
    solidGlass: Boolean(raw.solidGlass),
    ...(cleanNickname !== undefined ? { nickname: cleanNickname } : {}),
  };
}

export function serializeCloudFingerprint(stats: UserStats, prefs: UserPreferences): string {
  return JSON.stringify({
    stats: sanitizeStatsForCloud(stats),
    preferences: sanitizePreferencesForCloud(prefs),
  });
}

function hasMeaningfulLocalProgress(stats: UserStats): boolean {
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

export function mergeStatsForCloudSignIn(
  localRaw: UserStats,
  remoteRaw: UserStats,
  options?: { deletedCustomWordIds?: Set<number>; preferLocalCustomEdits?: boolean }
): UserStats {
  const local = sanitizeStatsForCloud(localRaw);
  const remote = sanitizeStatsForCloud(remoteRaw);
  const deletedIds = options?.deletedCustomWordIds;
  const preferLocalCustomEdits = Boolean(options?.preferLocalCustomEdits);

  if (!hasMeaningfulLocalProgress(local) && !preferLocalCustomEdits && (!deletedIds || deletedIds.size === 0)) {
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

  const primaryCustomList = preferLocalCustomEdits
    ? local.customWords || []
    : remote.customWords || [];
  const secondaryCustomList = preferLocalCustomEdits
    ? remote.customWords || []
    : local.customWords || [];

  const mergedCustomWords: Word[] = primaryCustomList.filter(
    (w) => !deletedIds || !deletedIds.has(w.id)
  );
  const usedCustomIds = new Set<number>(mergedCustomWords.map((w) => w.id));
  const seenPairs = new Map<string, number>();
  mergedCustomWords.forEach((w, idx) => {
    seenPairs.set(`${w.word.toLowerCase()}:::${w.meaning.toLowerCase()}`, idx);
  });
  let nextCustomId = Math.max(10000, ...mergedCustomWords.map((w) => w.id)) + 1;
  const secondaryIdRemap = new Map<number, number>();

  for (const sw of secondaryCustomList) {
    if (deletedIds && deletedIds.has(sw.id)) continue;
    if (preferLocalCustomEdits && usedCustomIds.has(sw.id)) continue;
    if (mergedCustomWords.length >= 1500) break;

    const pairKey = `${sw.word.toLowerCase()}:::${sw.meaning.toLowerCase()}`;
    const existingIdx = seenPairs.get(pairKey);
    if (existingIdx !== undefined) {
      const existing = mergedCustomWords[existingIdx];
      if (existing.id !== sw.id) {
        secondaryIdRemap.set(sw.id, existing.id);
      }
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
      secondaryIdRemap.set(sw.id, assignedId);
    }
    usedCustomIds.add(assignedId);
    seenPairs.set(pairKey, mergedCustomWords.length);
    mergedCustomWords.push({ ...sw, id: assignedId, chapter: 5 });
  }

  // Apply custom word ID remapping cleanly to favorites & wordProgress if any secondary word moved IDs
  const remapTargetIsLocal = !preferLocalCustomEdits;
  const finalWordProgress: UserStats['wordProgress'] = preferLocalCustomEdits
    ? { ...mergedWordProgress }
    : { ...remote.wordProgress };
  if (remapTargetIsLocal) {
    for (const [idStr, localProg] of Object.entries(local.wordProgress)) {
      const origId = Number(idStr);
      const targetId = secondaryIdRemap.get(origId) ?? origId;
      const existingProg = finalWordProgress[targetId];
      if (!existingProg) {
        finalWordProgress[targetId] = localProg;
      } else {
        finalWordProgress[targetId] = {
          correctCount: Math.max(existingProg.correctCount, localProg.correctCount),
          incorrectCount: Math.max(existingProg.incorrectCount, localProg.incorrectCount),
          lastTested:
            (localProg.lastTested || '') >= (existingProg.lastTested || '')
              ? localProg.lastTested || existingProg.lastTested
              : existingProg.lastTested,
        };
      }
    }
  } else if (secondaryIdRemap.size > 0) {
    for (const [origId, targetId] of secondaryIdRemap.entries()) {
      const remProg = remote.wordProgress[origId];
      if (!remProg) continue;
      const existingProg = finalWordProgress[targetId];
      finalWordProgress[targetId] = existingProg
        ? {
            correctCount: Math.max(existingProg.correctCount, remProg.correctCount),
            incorrectCount: Math.max(existingProg.incorrectCount, remProg.incorrectCount),
            lastTested:
              (remProg.lastTested || '') >= (existingProg.lastTested || '')
                ? remProg.lastTested || existingProg.lastTested
                : existingProg.lastTested,
          }
        : remProg;
    }
  }

  const finalFavorites = Array.from(
    new Set([
      ...(remote.favoriteWordIds || []).map((id) => (!remapTargetIsLocal ? secondaryIdRemap.get(id) ?? id : id)),
      ...(local.favoriteWordIds || []).map((id) => (remapTargetIsLocal ? secondaryIdRemap.get(id) ?? id : id)),
    ])
  )
    .filter((id) => !deletedIds || !deletedIds.has(id))
    .sort((a, b) => a - b);

  return sanitizeStatsForCloud({
    solvedQuizzesCount: Math.max(remote.solvedQuizzesCount, local.solvedQuizzesCount),
    correctAnswersCount: Math.max(remote.correctAnswersCount, local.correctAnswersCount),
    totalAnswersCount: Math.max(remote.totalAnswersCount, local.totalAnswersCount),
    streakDays: Math.max(remote.streakDays, local.streakDays),
    lastStudyDate,
    pointsXP: Math.max(remote.pointsXP, local.pointsXP),
    badgedIds: mergedBadges,
    lastBonusClaimedDate,
    viewedWordsCount: Math.max(remote.viewedWordsCount, local.viewedWordsCount),
    wordProgress: finalWordProgress,
    xpHistory: mergedXpHistory,
    studyTimeHistory: mergedStudyTimeHistory,
    favoriteWordIds: finalFavorites,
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

export async function signInWithGoogleAccount(): Promise<User | null> {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    return result.user;
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request'
    ) {
      return null;
    }
    throw err;
  }
}

export async function signOutAccount(): Promise<void> {
  await signOut(auth);
}

export function subscribeToAuth(callback: (user: User | null) => void): Unsubscribe {
  return onAuthStateChanged(auth, callback);
}

const CANONICAL_USER_SYNC_KEYS = new Set([
  'ownerId',
  'stats',
  'preferences',
  'createdAt',
  'updatedAt',
]);

function isCanonicalUserSyncDoc(
  data: Record<string, unknown> | undefined,
  userId: string
): boolean {
  if (!data) return false;
  const keys = Object.keys(data);
  if (keys.length !== CANONICAL_USER_SYNC_KEYS.size) return false;
  if (!keys.every((k) => CANONICAL_USER_SYNC_KEYS.has(k))) return false;
  return data.ownerId === userId && data.createdAt instanceof Timestamp;
}

function getFirestoreErrorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : '';
}

async function refreshCurrentUserTokenIfNeeded(userId: string): Promise<void> {
  if (auth.currentUser?.uid === userId) {
    try {
      await auth.currentUser.getIdToken(true);
    } catch {
      // Ignore refresh failure; caller will surface the Firestore error if write still fails.
    }
  }
}

async function writeCanonicalUserDoc(
  ref: ReturnType<typeof doc>,
  userId: string,
  cleanStats: UserStats,
  cleanPrefs: UserPreferences,
  existingData?: Record<string, unknown>
): Promise<void> {
  const existingCreatedAt =
    existingData?.createdAt instanceof Timestamp ? existingData.createdAt : serverTimestamp();
  await setDoc(ref, {
    ownerId: userId,
    stats: cleanStats,
    preferences: cleanPrefs,
    createdAt: existingCreatedAt,
    updatedAt: serverTimestamp(),
  });
}

export async function initializeUserCloudDoc(
  userId: string,
  localStats: UserStats,
  localPreferences: UserPreferences
): Promise<{ stats: UserStats; preferences: UserPreferences }> {
  const path = `users/${userId}`;
  const ref = doc(db, 'users', userId);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const cleanStats = sanitizeStatsForCloud(localStats);
      const cleanPrefs = sanitizePreferencesForCloud(localPreferences);
      await writeCanonicalUserDoc(ref, userId, cleanStats, cleanPrefs);
      return { stats: cleanStats, preferences: cleanPrefs };
    }

    const rawData = snap.data() as Record<string, unknown> | undefined;
    const data = rawData as Partial<CloudUserPayload> | undefined;
    const rawRemoteStats = (data?.stats || localStats) as UserStats;
    const rawRemoteAnomalyCheck = sanitizeStatsWithAnomalyCleanup(rawRemoteStats);
    const rawRemotePrefs = data?.preferences as Partial<UserPreferences> | undefined;
    const remoteStats = sanitizeStatsForCloud(rawRemoteStats);
    const baselineRemotePrefs = sanitizePreferencesForCloud(
      (rawRemotePrefs || localPreferences) as UserPreferences
    );
    const resolvedPrefs = sanitizePreferencesForCloud({
      ...(rawRemotePrefs || localPreferences),
      solidGlass:
        rawRemotePrefs && typeof rawRemotePrefs.solidGlass === 'boolean'
          ? rawRemotePrefs.solidGlass
          : localPreferences.solidGlass,
      nickname:
        rawRemotePrefs && typeof rawRemotePrefs.nickname === 'string' && rawRemotePrefs.nickname.trim()
          ? rawRemotePrefs.nickname
          : localPreferences.nickname || '',
    } as UserPreferences);
    const mergedStats = mergeStatsForCloudSignIn(localStats, remoteStats);
    const isLegacyDoc = !isCanonicalUserSyncDoc(rawData, userId);

    const needsWrite =
      isLegacyDoc ||
      rawRemoteAnomalyCheck.changed ||
      serializeCloudFingerprint(mergedStats, resolvedPrefs) !==
        serializeCloudFingerprint(remoteStats, baselineRemotePrefs) ||
      !rawRemotePrefs ||
      typeof rawRemotePrefs.solidGlass !== 'boolean';

    if (needsWrite) {
      if (isLegacyDoc) {
        await writeCanonicalUserDoc(ref, userId, mergedStats, resolvedPrefs, rawData);
      } else {
        try {
          await updateDoc(ref, {
            stats: mergedStats,
            preferences: resolvedPrefs,
            updatedAt: serverTimestamp(),
          });
        } catch (updateErr) {
          if (getFirestoreErrorCode(updateErr) === 'permission-denied') {
            await refreshCurrentUserTokenIfNeeded(userId);
            await writeCanonicalUserDoc(ref, userId, mergedStats, resolvedPrefs, rawData);
          } else {
            throw updateErr;
          }
        }
      }
    }

    return { stats: mergedStats, preferences: resolvedPrefs };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveUserCloudDoc(
  userId: string,
  stats: UserStats,
  preferences: UserPreferences
): Promise<void> {
  const path = `users/${userId}`;
  const ref = doc(db, 'users', userId);
  const cleanStats = sanitizeStatsForCloud(stats);
  const cleanPrefs = sanitizePreferencesForCloud(preferences);
  try {
    await updateDoc(ref, {
      stats: cleanStats,
      preferences: cleanPrefs,
      updatedAt: serverTimestamp(),
    });
  } catch (error: unknown) {
    const code = getFirestoreErrorCode(error);
    if (code === 'not-found') {
      try {
        await writeCanonicalUserDoc(ref, userId, cleanStats, cleanPrefs);
        return;
      } catch (createError) {
        handleFirestoreError(createError, OperationType.CREATE, path);
      }
    }
    if (code === 'permission-denied') {
      try {
        await refreshCurrentUserTokenIfNeeded(userId);
        const snap = await getDoc(ref);
        if (!snap.exists()) {
          await writeCanonicalUserDoc(ref, userId, cleanStats, cleanPrefs);
          return;
        }
        const existingData = snap.data() as Record<string, unknown> | undefined;
        if (!isCanonicalUserSyncDoc(existingData, userId)) {
          await writeCanonicalUserDoc(ref, userId, cleanStats, cleanPrefs, existingData);
          return;
        }
        await updateDoc(ref, {
          stats: cleanStats,
          preferences: cleanPrefs,
          updatedAt: serverTimestamp(),
        });
        return;
      } catch (retryError) {
        handleFirestoreError(retryError, OperationType.UPDATE, path);
      }
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function subscribeUserCloudDoc(
  userId: string,
  onData: (payload: { stats: UserStats; preferences: UserPreferences }) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const path = `users/${userId}`;
  const ref = doc(db, 'users', userId);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) return;
      const data = snap.data() as Partial<CloudUserPayload> | undefined;
      if (!data?.stats || !data?.preferences) return;
      onData({
        stats: sanitizeStatsForCloud(data.stats),
        preferences: sanitizePreferencesForCloud(data.preferences),
      });
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

const getSafePublicPhotoUrl = (photoURL: string | null | undefined): string => {
  if (!photoURL) return '';
  try {
    const u = new URL(photoURL);
    return u.protocol === 'https:' ? photoURL.slice(0, 512) : '';
  } catch {
    return '';
  }
};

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

export async function upsertLeaderboardEntry(
  user: User,
  rawStats: UserStats,
  runAccuracy?: number,
  quizType: QuizType = QuizType.JP_TO_EN,
  preferredNickname?: string
): Promise<void> {
  if (!user.emailVerified) return;
  const cleanStats = sanitizeStatsForCloud(rawStats);
  const path = `sprintLeaderboard/${user.uid}`;
  const ref = doc(db, 'sprintLeaderboard', user.uid);
  const masteredCount = clampInt(countMasteredWords(cleanStats), 0, 3600, 0);
  const bestScore = clampInt(cleanStats.bestSprintScore, 0, MAX_VALID_SPRINT_SCORE, 0);
  const lastScore = clampInt(cleanStats.sprintLastScore, 0, MAX_VALID_SPRINT_SCORE, 0);
  const totalRuns = clampInt(cleanStats.sprintRunsCount, 0, 1000000, 0);
  const totalCorrect = clampInt(cleanStats.correctAnswersCount, 0, 10000000, 0);
  const totalAnswers = clampInt(cleanStats.totalAnswersCount, 0, 10000000, 0);
  const cumulativeAccuracy =
    totalAnswers > 0 ? clampInt(Math.round((totalCorrect / totalAnswers) * 100), 0, 100, 0) : 0;
  const fallbackName = user.email ? user.email.split('@')[0] : 'Learner';
  const cleanPreferred = (preferredNickname || '').replace(/[\u0000-\u001F\u007F]/g, '').trim();
  const displayName = (cleanPreferred || user.displayName || fallbackName).trim().slice(0, 64) || 'Learner';
  const photoURL = getSafePublicPhotoUrl(user.photoURL);
  const safeQuizType: QuizType = quizType === QuizType.EN_TO_JP ? QuizType.EN_TO_JP : QuizType.JP_TO_EN;

  try {
    const existingSnap = await getDoc(ref);
    if (!existingSnap.exists()) {
      const bestAcc =
        typeof runAccuracy === 'number'
          ? clampInt(runAccuracy, 0, 100, 0)
          : cleanStats.sprintAnswersTotal && cleanStats.sprintAnswersTotal > 0
            ? clampInt(
                Math.round(((cleanStats.sprintCorrectTotal || 0) / cleanStats.sprintAnswersTotal) * 100),
                0,
                100,
                0
              )
            : 0;
      await setDoc(ref, {
        ownerId: user.uid,
        displayName,
        photoURL,
        bestScore,
        bestAccuracy: bestAcc,
        lastScore,
        totalRuns,
        totalCorrect,
        totalAnswers,
        cumulativeAccuracy,
        pointsXP: clampInt(cleanStats.pointsXP, 0, 100000000, 0),
        streakDays: clampInt(cleanStats.streakDays, 0, 100000, 1),
        masteredCount,
        solvedQuizzesCount: clampInt(cleanStats.solvedQuizzesCount, 0, 1000000, 0),
        quizType: safeQuizType,
        achievedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return;
    }

    const prev = existingSnap.data() as Record<string, unknown>;
    const rawPrevBestScore = clampInt(prev.bestScore, 0, 1000000, 0);
    const prevWasAbnormal = rawPrevBestScore > MAX_VALID_SPRINT_SCORE;
    const prevBestScore = prevWasAbnormal ? 0 : rawPrevBestScore;
    const prevBestAcc = prevWasAbnormal ? 0 : clampInt(prev.bestAccuracy, 0, 100, 0);
    const improvedBest = prevWasAbnormal || bestScore > prevBestScore || bestScore === 0;
    const computedBestAcc = improvedBest
      ? typeof runAccuracy === 'number'
        ? clampInt(runAccuracy, 0, 100, prevBestAcc)
        : prevBestAcc
      : bestScore === prevBestScore && typeof runAccuracy === 'number'
        ? Math.max(prevBestAcc, clampInt(runAccuracy, 0, 100, 0))
        : prevBestAcc;

    await updateDoc(ref, {
      displayName,
      photoURL,
      bestScore,
      bestAccuracy: computedBestAcc,
      lastScore,
      totalRuns,
      totalCorrect,
      totalAnswers,
      cumulativeAccuracy,
      pointsXP: clampInt(cleanStats.pointsXP, 0, 100000000, 0),
      streakDays: clampInt(cleanStats.streakDays, 0, 100000, 1),
      masteredCount,
      solvedQuizzesCount: clampInt(cleanStats.solvedQuizzesCount, 0, 1000000, 0),
      quizType: safeQuizType,
      achievedAt: improvedBest ? serverTimestamp() : prev.achievedAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteLeaderboardEntry(user: User): Promise<void> {
  if (!user.emailVerified) return;
  const path = `sprintLeaderboard/${user.uid}`;
  const ref = doc(db, 'sprintLeaderboard', user.uid);
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

const purgedAbnormalLeaderboardIds = new Set<string>();

export function subscribeSprintLeaderboard(
  onData: (entries: LeaderboardEntry[]) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const path = 'sprintLeaderboard';
  const q = query(collection(db, 'sprintLeaderboard'), orderBy('bestScore', 'desc'), limit(100));
  return onSnapshot(
    q,
    (snapshot) => {
      const validList: LeaderboardEntry[] = [];
      for (const docSnap of snapshot.docs) {
        const d = docSnap.data() as Record<string, unknown>;
        const achievedTs = d.achievedAt as { toMillis?: () => number } | undefined;
        const updatedTs = d.updatedAt as { toMillis?: () => number } | undefined;
        const entry: LeaderboardEntry = {
          ownerId: typeof d.ownerId === 'string' ? d.ownerId : docSnap.id,
          displayName: typeof d.displayName === 'string' ? d.displayName : 'Learner',
          photoURL: typeof d.photoURL === 'string' ? d.photoURL : '',
          bestScore: clampInt(d.bestScore, 0, 1000000, 0),
          bestAccuracy: clampInt(d.bestAccuracy, 0, 1000, 0),
          lastScore: clampInt(d.lastScore, 0, 1000000, 0),
          totalRuns: clampInt(d.totalRuns, 0, 1000000, 0),
          totalCorrect: clampInt(d.totalCorrect, 0, 10000000, 0),
          totalAnswers: clampInt(d.totalAnswers, 0, 10000000, 0),
          cumulativeAccuracy: clampInt(d.cumulativeAccuracy, 0, 1000, 0),
          pointsXP: clampInt(d.pointsXP, 0, 100000000, 0),
          streakDays: clampInt(d.streakDays, 0, 100000, 1),
          masteredCount: clampInt(d.masteredCount, 0, 3600, 0),
          solvedQuizzesCount: clampInt(d.solvedQuizzesCount, 0, 1000000, 0),
          quizType: d.quizType === QuizType.EN_TO_JP ? QuizType.EN_TO_JP : QuizType.JP_TO_EN,
          achievedAtMs: achievedTs?.toMillis ? achievedTs.toMillis() : 0,
          updatedAtMs: updatedTs?.toMillis ? updatedTs.toMillis() : 0,
        };

        if (isAbnormalLeaderboardEntry(entry)) {
          if (
            auth.currentUser &&
            auth.currentUser.emailVerified &&
            entry.ownerId === auth.currentUser.uid &&
            !purgedAbnormalLeaderboardIds.has(entry.ownerId)
          ) {
            purgedAbnormalLeaderboardIds.add(entry.ownerId);
            void deleteDoc(doc(db, 'sprintLeaderboard', entry.ownerId)).catch(() => undefined);
          }
          continue;
        }
        validList.push(entry);
      }

      validList.sort((a, b) => {
        if (b.bestScore !== a.bestScore) return b.bestScore - a.bestScore;
        if (b.bestAccuracy !== a.bestAccuracy) return b.bestAccuracy - a.bestAccuracy;
        if (b.pointsXP !== a.pointsXP) return b.pointsXP - a.pointsXP;
        return a.achievedAtMs - b.achievedAtMs;
      });
      onData(validList);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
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

export async function fetchAccountBanStatus(user: User): Promise<AccountBanStatus> {
  try {
    const idToken = await user.getIdToken();
    const res = await fetch('/api/account/ban-status', {
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });
    if (!res.ok) {
      return { banned: false };
    }
    const data = (await res.json()) as Partial<AccountBanStatus>;
    return {
      banned: Boolean(data.banned),
      reason: typeof data.reason === 'string' ? data.reason : '',
      bannedAt: typeof data.bannedAt === 'string' ? data.bannedAt : '',
    };
  } catch {
    return { banned: false };
  }
}

export async function fetchBannedUids(): Promise<string[]> {
  try {
    const res = await fetch('/api/banned-uids');
    if (!res.ok) return [];
    const data = (await res.json()) as { uids?: unknown };
    return Array.isArray(data.uids)
      ? data.uids.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
  } catch {
    return [];
  }
}

export async function syncAnalyticsToServer(
  user: User,
  rawStats: UserStats,
  sprintRun?: { score: number; answeredCount: number; quizType: QuizType },
  quizAttempt?: ClientQuizAttemptPayload
): Promise<AccountBanStatus | null> {
  if (!user.emailVerified) return null;
  try {
    const idToken = await user.getIdToken();
    const cleanStats = sanitizeStatsForCloud(rawStats);
    const { pairMap } = buildCompactWordProgressMaps(cleanStats.wordProgress);
    const response = await fetch('/api/analytics/sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        displayName: user.displayName || '',
        photoURL: getSafePublicPhotoUrl(user.photoURL),
        masteredCount: countMasteredWords(cleanStats),
        favoriteCount: cleanStats.favoriteWordIds?.length || 0,
        weakWordsCount: countWeakWords(cleanStats),
        wordProgress: pairMap,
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
    if (response.status === 403) {
      const errData = (await response.json().catch(() => ({}))) as {
        error?: string;
        reason?: string;
        bannedAt?: string;
      };
      if (errData.error === 'ACCOUNT_BANNED') {
        return {
          banned: true,
          reason: typeof errData.reason === 'string' ? errData.reason : '',
          bannedAt: typeof errData.bannedAt === 'string' ? errData.bannedAt : '',
        };
      }
    }
    if (!response.ok) {
      console.warn('Analytics sync failed with status:', response.status);
    }
  } catch (err) {
    console.warn('Analytics sync skipped:', err instanceof Error ? err.message : err);
  }
  return null;
}

const COMMUNITY_WORDBOOK_PATH = 'communityWordbook/current';
const GLOBAL_WORD_STATS_PATH = 'globalWordStats/current';

function timestampToIso(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'object' && val !== null && 'toDate' in val) {
    const fn = (val as { toDate?: () => Date }).toDate;
    if (typeof fn === 'function') {
      try {
        return fn.call(val).toISOString();
      } catch {
        return '';
      }
    }
  }
  return '';
}

export async function fetchCommunityWordbookFromCloud(): Promise<CommunityWordbookPayload | null> {
  try {
    const ref = doc(db, 'communityWordbook', 'current');
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    return mergeCommunityWordbooks(null, {
      overrides:
        data.overrides && typeof data.overrides === 'object'
          ? (data.overrides as CommunityWordbookPayload['overrides'])
          : {},
      additions: Array.isArray(data.additions) ? (data.additions as Word[]) : [],
      updatedAt: timestampToIso(data.updatedAt),
    });
  } catch (err) {
    console.warn('Community wordbook cloud read skipped:', err instanceof Error ? err.message : err);
    return null;
  }
}

export async function saveCommunityWordbookToCloud(
  user: User,
  payload: CommunityWordbookPayload
): Promise<boolean> {
  if (!isVerifiedAdminUser(user)) return false;
  const ref = doc(db, 'communityWordbook', 'current');
  const existing = await fetchCommunityWordbookFromCloud();
  const merged = mergeCommunityWordbooks(existing, payload);
  const cleanAdditions = merged.additions.slice(0, 1500).map((w) => ({
    id: Math.trunc(w.id),
    word: String(w.word).trim().slice(0, 120),
    meaning: String(w.meaning).trim().slice(0, 200),
    partOfSpeech: String(w.partOfSpeech || 'その他').trim().slice(0, 32),
    example: String(w.example || '').slice(0, 300),
    exampleTranslation: String(w.exampleTranslation || '').slice(0, 300),
    chapter:
      Number.isInteger(w.chapter) && w.chapter >= 1 && w.chapter <= 5 ? w.chapter : 5,
  }));
  const cleanOverrides: Record<string, Record<string, string | number>> = {};
  for (const [k, ov] of Object.entries(merged.overrides)) {
    if (!ov || typeof ov !== 'object') continue;
    const out: Record<string, string | number> = {
      wordId: Math.trunc(ov.wordId),
      updatedAt: ov.updatedAt || new Date().toISOString(),
    };
    if (ov.word) out.word = String(ov.word).slice(0, 120);
    if (ov.meaning) out.meaning = String(ov.meaning).slice(0, 200);
    if (ov.partOfSpeech) out.partOfSpeech = String(ov.partOfSpeech).slice(0, 32);
    if (ov.example !== undefined) out.example = String(ov.example).slice(0, 300);
    if (ov.exampleTranslation !== undefined) {
      out.exampleTranslation = String(ov.exampleTranslation).slice(0, 300);
    }
    cleanOverrides[k] = out;
  }

  try {
    await setDoc(ref, {
      overrides: cleanOverrides,
      additions: cleanAdditions,
      updatedAt: serverTimestamp(),
      updatedBy: user.uid,
    });
    return true;
  } catch (err) {
    console.warn('Community wordbook cloud write failed:', err instanceof Error ? err.message : err);
    try {
      handleFirestoreError(err, OperationType.WRITE, COMMUNITY_WORDBOOK_PATH);
    } catch {
      return false;
    }
  }
}

export async function saveWordProgressBackupToCloud(
  user: User,
  wordProgress: UserStats['wordProgress'] | undefined
): Promise<boolean> {
  if (!user.emailVerified || !wordProgress) return false;
  const { correct, incorrect } = buildCompactWordProgressMaps(wordProgress);
  if (Object.keys(correct).length === 0 && Object.keys(incorrect).length === 0) {
    return false;
  }
  const ref = doc(db, 'wordProgressBackups', user.uid);
  try {
    await setDoc(ref, {
      ownerId: user.uid,
      correct,
      incorrect,
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (err) {
    console.warn('Word progress backup write skipped:', err instanceof Error ? err.message : err);
    return false;
  }
}

export interface GlobalWordStatsSnapshot {
  stats: GlobalWordStatsMap;
  userCount: number;
  updatedAt: string;
}

export async function fetchGlobalWordStatsFromCloud(): Promise<GlobalWordStatsSnapshot | null> {
  try {
    const ref = doc(db, 'globalWordStats', 'current');
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    const stats = globalWordStatsFromMaps(
      data.correct as Record<string, unknown> | undefined,
      data.incorrect as Record<string, unknown> | undefined
    );
    return {
      stats,
      userCount: Math.max(0, Math.trunc(Number(data.userCount) || 0)),
      updatedAt: timestampToIso(data.updatedAt),
    };
  } catch (err) {
    console.warn('Global word stats cloud read skipped:', err instanceof Error ? err.message : err);
    return null;
  }
}

export interface RebuildWordStatsResult {
  stats: GlobalWordStatsMap;
  userCount: number;
  wordCount: number;
  totalAnswers: number;
  updatedAt: string;
}

export async function rebuildGlobalWordStatsFromAllBackups(
  user: User,
  serverUserProgressMap?: Record<string, Record<string, { c: number; i: number }>>
): Promise<RebuildWordStatsResult> {
  if (!isVerifiedAdminUser(user)) {
    throw new Error('ADMIN_REQUIRED');
  }

  // Deduplicate per UID so the same user in /users, /wordProgressBackups,
  // and server analytics.json is NEVER double-counted.
  const perUser = new Map<string, Map<string, { c: number; i: number }>>();

  const mergeUserWord = (uid: string, rawKey: string, cVal: number, iVal: number) => {
    const idNum = Number(rawKey);
    if (!Number.isInteger(idNum) || idNum < 1 || idNum >= 10000) return;
    const c = Math.min(1_000_000, Math.max(0, Math.trunc(Number(cVal) || 0)));
    const i = Math.min(1_000_000, Math.max(0, Math.trunc(Number(iVal) || 0)));
    if (c + i <= 0) return;
    let map = perUser.get(uid);
    if (!map) {
      map = new Map();
      perUser.set(uid, map);
    }
    const strKey = String(idNum);
    const prev = map.get(strKey);
    if (!prev) {
      map.set(strKey, { c, i });
    } else {
      map.set(strKey, {
        c: Math.max(prev.c, c),
        i: Math.max(prev.i, i),
      });
    }
  };

  // 1. Scan all /users/* backups (bounded cursor pagination)
  let lastUserDocId: string | null = null;
  for (let page = 0; page < 10; page += 1) {
    const q = lastUserDocId
      ? query(
          collection(db, 'users'),
          orderBy(documentId()),
          startAfter(lastUserDocId),
          limit(200)
        )
      : query(collection(db, 'users'), orderBy(documentId()), limit(200));
    const snap = await getDocs(q);
    if (snap.empty) break;
    for (const d of snap.docs) {
      const data = d.data() as {
        stats?: { wordProgress?: Record<string, { correctCount?: number; incorrectCount?: number }> };
      };
      const wp = data?.stats?.wordProgress;
      if (wp && typeof wp === 'object') {
        for (const [wordId, prog] of Object.entries(wp)) {
          if (!prog || typeof prog !== 'object') continue;
          mergeUserWord(d.id, wordId, prog.correctCount || 0, prog.incorrectCount || 0);
        }
      }
    }
    if (snap.docs.length < 200) break;
    lastUserDocId = snap.docs[snap.docs.length - 1].id;
  }

  // 2. Scan all /wordProgressBackups/* snapshots (bounded cursor pagination)
  let lastBackupDocId: string | null = null;
  for (let page = 0; page < 10; page += 1) {
    const q = lastBackupDocId
      ? query(
          collection(db, 'wordProgressBackups'),
          orderBy(documentId()),
          startAfter(lastBackupDocId),
          limit(200)
        )
      : query(collection(db, 'wordProgressBackups'), orderBy(documentId()), limit(200));
    const snap = await getDocs(q);
    if (snap.empty) break;
    for (const d of snap.docs) {
      const data = d.data() as {
        correct?: Record<string, number>;
        incorrect?: Record<string, number>;
      };
      if (data.correct && typeof data.correct === 'object') {
        for (const [wordId, cVal] of Object.entries(data.correct)) {
          mergeUserWord(d.id, wordId, Number(cVal) || 0, 0);
        }
      }
      if (data.incorrect && typeof data.incorrect === 'object') {
        for (const [wordId, iVal] of Object.entries(data.incorrect)) {
          mergeUserWord(d.id, wordId, 0, Number(iVal) || 0);
        }
      }
    }
    if (snap.docs.length < 200) break;
    lastBackupDocId = snap.docs[snap.docs.length - 1].id;
  }

  // 3. Merge any server-only backups
  if (serverUserProgressMap && typeof serverUserProgressMap === 'object') {
    for (const [uid, wp] of Object.entries(serverUserProgressMap)) {
      if (!wp || typeof wp !== 'object') continue;
      for (const [wordId, entry] of Object.entries(wp)) {
        if (!entry || typeof entry !== 'object') continue;
        mergeUserWord(uid, wordId, entry.c || 0, entry.i || 0);
      }
    }
  }

  // 4. Sum across all distinct users
  const totals = new Map<string, { c: number; i: number }>();
  let totalAnswers = 0;
  for (const userWords of perUser.values()) {
    for (const [wordId, entry] of userWords.entries()) {
      const prev = totals.get(wordId) || { c: 0, i: 0 };
      const nextC = Math.min(100_000_000, prev.c + entry.c);
      const nextI = Math.min(100_000_000, prev.i + entry.i);
      totals.set(wordId, { c: nextC, i: nextI });
    }
  }

  const stats: GlobalWordStatsMap = {};
  for (const [wordId, entry] of totals.entries()) {
    const made = makeGlobalStatEntry(entry.c, entry.i);
    if (made.total > 0) {
      stats[wordId] = made;
      totalAnswers += made.total;
    }
  }

  const userCount = perUser.size;
  const { correct, incorrect } = globalWordStatsToMaps(stats);
  const nowIso = new Date().toISOString();

  try {
    await setDoc(doc(db, 'globalWordStats', 'current'), {
      correct,
      incorrect,
      userCount,
      updatedAt: serverTimestamp(),
      updatedBy: user.uid,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, GLOBAL_WORD_STATS_PATH);
  }

  return {
    stats,
    userCount,
    wordCount: Object.keys(stats).length,
    totalAnswers,
    updatedAt: nowIso,
  };
}

export interface AdminCloudUserSnapshot {
  uid: string;
  displayName: string;
  photoURL: string;
  createdAt: string;
  updatedAt: string;
  totalAnswersCount: number;
  correctAnswersCount: number;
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
  source: 'users' | 'leaderboard' | 'both';
}

function firestoreValueToIso(val: unknown): string {
  if (!val) return '';
  if (val instanceof Timestamp) {
    try {
      return val.toDate().toISOString();
    } catch {
      return '';
    }
  }
  if (typeof val === 'string') {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }
  if (typeof val === 'object' && val !== null && 'seconds' in val) {
    const secs = Number((val as { seconds?: unknown }).seconds);
    if (Number.isFinite(secs) && secs > 0) {
      return new Date(secs * 1000).toISOString();
    }
  }
  return '';
}

function pickLatestIso(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return b.localeCompare(a) > 0 ? b : a;
}

function pickEarliestIso(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return b.localeCompare(a) < 0 ? b : a;
}

/**
 * Fetches all registered users across all time from Firestore `/users` (admin-only list rule)
 * and enriches display names / avatars / sprint stats from `/sprintLeaderboard`.
 */
export async function fetchAllRegisteredUsersForAdmin(
  user: User
): Promise<AdminCloudUserSnapshot[]> {
  if (!isVerifiedAdminUser(user)) {
    throw new Error('ADMIN_REQUIRED');
  }

  const byUid = new Map<string, AdminCloudUserSnapshot>();

  // 1. Paginate all permanent /users/* records (bounded cursor pagination)
  try {
    let lastUserDocId: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const q = lastUserDocId
        ? query(
            collection(db, 'users'),
            orderBy(documentId()),
            startAfter(lastUserDocId),
            limit(200)
          )
        : query(collection(db, 'users'), orderBy(documentId()), limit(200));
      const snap = await getDocs(q);
      if (snap.empty) break;

      for (const d of snap.docs) {
        const raw = d.data() as Record<string, unknown>;
        const rawStats = (raw.stats && typeof raw.stats === 'object'
          ? raw.stats
          : {}) as Partial<UserStats>;
        const rawPrefs = (raw.preferences && typeof raw.preferences === 'object'
          ? raw.preferences
          : {}) as Partial<UserPreferences>;

        const nickname =
          typeof rawPrefs.nickname === 'string'
            ? rawPrefs.nickname.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 64)
            : '';

        const wpObj = rawStats.wordProgress && typeof rawStats.wordProgress === 'object'
          ? rawStats.wordProgress
          : {};
        let wpCorrect = 0;
        let wpIncorrect = 0;
        for (const prog of Object.values(wpObj)) {
          if (!prog || typeof prog !== 'object') continue;
          const p = prog as { correctCount?: unknown; incorrectCount?: unknown };
          wpCorrect += clampInt(p.correctCount, 0, 1_000_000, 0);
          wpIncorrect += clampInt(p.incorrectCount, 0, 1_000_000, 0);
        }

        const storedCorrect = clampInt(rawStats.correctAnswersCount, 0, 10_000_000, 0);
        const storedTotal = clampInt(rawStats.totalAnswersCount, 0, 10_000_000, 0);
        const wpTotal = wpCorrect + wpIncorrect;
        const useWpTotals = wpTotal > storedTotal;

        const cleanStatsForCount = sanitizeStatsForCloud(rawStats as UserStats);
        const masteredCount = clampInt(countMasteredWords(cleanStatsForCount), 0, 10_000, 0);

        byUid.set(d.id, {
          uid: d.id,
          displayName: nickname,
          photoURL: '',
          createdAt: firestoreValueToIso(raw.createdAt),
          updatedAt: firestoreValueToIso(raw.updatedAt),
          totalAnswersCount: useWpTotals ? wpTotal : storedTotal,
          correctAnswersCount: useWpTotals ? wpCorrect : Math.min(storedCorrect, storedTotal),
          jpToEnCorrect: clampInt(rawStats.jpToEnCorrect, 0, 10_000_000, 0),
          jpToEnTotal: clampInt(rawStats.jpToEnTotal, 0, 10_000_000, 0),
          enToJpCorrect: clampInt(rawStats.enToJpCorrect, 0, 10_000_000, 0),
          enToJpTotal: clampInt(rawStats.enToJpTotal, 0, 10_000_000, 0),
          bestSprintScore: clampInt(rawStats.bestSprintScore, 0, MAX_VALID_SPRINT_SCORE, 0),
          sprintLastScore: clampInt(rawStats.sprintLastScore, 0, MAX_VALID_SPRINT_SCORE, 0),
          sprintRunsCount: clampInt(rawStats.sprintRunsCount, 0, 1_000_000, 0),
          sprintCorrectTotal: clampInt(rawStats.sprintCorrectTotal, 0, 10_000_000, 0),
          sprintAnswersTotal: clampInt(rawStats.sprintAnswersTotal, 0, 10_000_000, 0),
          solvedQuizzesCount: clampInt(rawStats.solvedQuizzesCount, 0, 1_000_000, 0),
          viewedWordsCount: clampInt(cleanStatsForCount.viewedWordsCount, 0, 10_000_000, 0),
          masteredCount,
          favoriteCount: Array.isArray(cleanStatsForCount.favoriteWordIds)
            ? cleanStatsForCount.favoriteWordIds.length
            : 0,
          weakWordsCount: clampInt(countWeakWords(cleanStatsForCount), 0, 10_000, 0),
          pointsXP: clampInt(rawStats.pointsXP, 0, 100_000_000, 0),
          streakDays: clampInt(rawStats.streakDays, 0, 100_000, 0),
          lastStudyDate: typeof rawStats.lastStudyDate === 'string' ? rawStats.lastStudyDate : '',
          source: 'users',
        });
      }

      if (snap.docs.length < 200) break;
      lastUserDocId = snap.docs[snap.docs.length - 1].id;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'users');
  }

  // 2. Enrich with displayName, photoURL, and sprint stats from /sprintLeaderboard (rule limit <= 100)
  try {
    const lbSnap = await getDocs(query(collection(db, 'sprintLeaderboard'), limit(100)));
    for (const d of lbSnap.docs) {
      const raw = d.data() as Record<string, unknown>;
      const lbName =
        typeof raw.displayName === 'string'
          ? raw.displayName.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 64)
          : '';
      const lbPhoto = typeof raw.photoURL === 'string' ? getSafePublicPhotoUrl(raw.photoURL) : '';
      const lbUpdated = firestoreValueToIso(raw.updatedAt);
      const lbAchieved = firestoreValueToIso(raw.achievedAt);
      const lbCorrect = clampInt(raw.totalCorrect, 0, 10_000_000, 0);
      const lbTotal = clampInt(raw.totalAnswers, 0, 10_000_000, 0);
      const lbBest = clampInt(raw.bestScore, 0, MAX_VALID_SPRINT_SCORE, 0);
      const lbLast = clampInt(raw.lastScore, 0, MAX_VALID_SPRINT_SCORE, 0);
      const lbRuns = clampInt(raw.totalRuns, 0, 1_000_000, 0);
      const lbXp = clampInt(raw.pointsXP, 0, 100_000_000, 0);
      const lbStreak = clampInt(raw.streakDays, 0, 100_000, 0);
      const lbMastered = clampInt(raw.masteredCount, 0, 10_000, 0);
      const lbSolved = clampInt(raw.solvedQuizzesCount, 0, 1_000_000, 0);

      const existing = byUid.get(d.id);
      if (!existing) {
        byUid.set(d.id, {
          uid: d.id,
          displayName: lbName,
          photoURL: lbPhoto,
          createdAt: lbAchieved || lbUpdated,
          updatedAt: lbUpdated || lbAchieved,
          totalAnswersCount: lbTotal,
          correctAnswersCount: Math.min(lbCorrect, lbTotal),
          jpToEnCorrect: 0,
          jpToEnTotal: 0,
          enToJpCorrect: 0,
          enToJpTotal: 0,
          bestSprintScore: lbBest,
          sprintLastScore: lbLast,
          sprintRunsCount: lbRuns,
          sprintCorrectTotal: 0,
          sprintAnswersTotal: 0,
          solvedQuizzesCount: lbSolved,
          viewedWordsCount: 0,
          masteredCount: lbMastered,
          favoriteCount: 0,
          weakWordsCount: 0,
          pointsXP: lbXp,
          streakDays: lbStreak,
          lastStudyDate: '',
          source: 'leaderboard',
        });
      } else {
        const useLbTotals = lbTotal > existing.totalAnswersCount;
        byUid.set(d.id, {
          ...existing,
          displayName: existing.displayName || lbName,
          photoURL: existing.photoURL || lbPhoto,
          createdAt: pickEarliestIso(existing.createdAt, lbAchieved),
          updatedAt: pickLatestIso(existing.updatedAt, lbUpdated),
          totalAnswersCount: useLbTotals ? lbTotal : existing.totalAnswersCount,
          correctAnswersCount: useLbTotals
            ? Math.min(lbCorrect, lbTotal)
            : existing.correctAnswersCount,
          bestSprintScore: Math.max(existing.bestSprintScore, lbBest),
          sprintLastScore: existing.sprintLastScore || lbLast,
          sprintRunsCount: Math.max(existing.sprintRunsCount, lbRuns),
          solvedQuizzesCount: Math.max(existing.solvedQuizzesCount, lbSolved),
          masteredCount: Math.max(existing.masteredCount, lbMastered),
          pointsXP: Math.max(existing.pointsXP, lbXp),
          streakDays: Math.max(existing.streakDays, lbStreak),
          source: 'both',
        });
      }
    }
  } catch (err) {
    // Non-fatal fallback: /users list already succeeded
    console.warn('Could not load sprintLeaderboard for admin enrichment:', err);
  }

  return Array.from(byUid.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

