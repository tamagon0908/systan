/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { getFirestore, doc, getDoc, getDocFromServer } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { UserStats } from '../types';
import {
  handleFirestoreError,
  mergeStatsForCloudSignIn,
  OperationType,
  sanitizeStatsForCloud,
} from './firebase';

const LEGACY_APP_NAME = 'legacy-import';

function getIsolatedLegacyServices() {
  const existing = getApps().find((a) => a.name === LEGACY_APP_NAME);
  const app: FirebaseApp = existing || initializeApp(firebaseConfig, LEGACY_APP_NAME);
  const auth = getAuth(app);
  const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
  return { auth, db };
}

export interface LegacyImportResult {
  legacyUid: string;
  resolvedNickname: string;
  mergedStats: UserStats;
  importedCounts: {
    totalAnswers: number;
    correctAnswers: number;
    customWords: number;
    favoriteWords: number;
    masteredWords: number;
    pointsXP: number;
    bestSprintScore: number;
  };
}

async function readAndMergeLegacyAccount(
  db: ReturnType<typeof getFirestore>,
  user: User,
  currentStats: UserStats,
  currentNickname: string
): Promise<LegacyImportResult> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch {
    // Ignore connection probe failures during import
  }

  const userDocPath = `users/${user.uid}`;
  const leaderboardDocPath = `sprintLeaderboard/${user.uid}`;

  let userSnapData: Record<string, unknown> | null = null;
  let leaderboardSnapData: Record<string, unknown> | null = null;

  try {
    const snap = await getDoc(doc(db, 'users', user.uid));
    if (snap.exists()) {
      userSnapData = snap.data() as Record<string, unknown>;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userDocPath);
  }

  try {
    const lbSnap = await getDoc(doc(db, 'sprintLeaderboard', user.uid));
    if (lbSnap.exists()) {
      leaderboardSnapData = lbSnap.data() as Record<string, unknown>;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, leaderboardDocPath);
  }

  const rawUserStats =
    userSnapData?.stats && typeof userSnapData.stats === 'object'
      ? (userSnapData.stats as Partial<UserStats>)
      : {};
  const rawUserPrefs =
    userSnapData?.preferences && typeof userSnapData.preferences === 'object'
      ? (userSnapData.preferences as Record<string, unknown>)
      : {};

  const lbBestScore =
    typeof leaderboardSnapData?.bestScore === 'number' ? leaderboardSnapData.bestScore : 0;
  const lbLastScore =
    typeof leaderboardSnapData?.lastScore === 'number' ? leaderboardSnapData.lastScore : 0;
  const lbTotalRuns =
    typeof leaderboardSnapData?.totalRuns === 'number' ? leaderboardSnapData.totalRuns : 0;
  const lbTotalCorrect =
    typeof leaderboardSnapData?.totalCorrect === 'number' ? leaderboardSnapData.totalCorrect : 0;
  const lbTotalAnswers =
    typeof leaderboardSnapData?.totalAnswers === 'number' ? leaderboardSnapData.totalAnswers : 0;
  const lbPointsXP =
    typeof leaderboardSnapData?.pointsXP === 'number' ? leaderboardSnapData.pointsXP : 0;
  const lbStreakDays =
    typeof leaderboardSnapData?.streakDays === 'number' ? leaderboardSnapData.streakDays : 1;
  const lbSolvedQuizzes =
    typeof leaderboardSnapData?.solvedQuizzesCount === 'number'
      ? leaderboardSnapData.solvedQuizzesCount
      : 0;

  const legacyStats = sanitizeStatsForCloud({
    solvedQuizzesCount: Math.max(rawUserStats.solvedQuizzesCount || 0, lbSolvedQuizzes),
    correctAnswersCount: Math.max(rawUserStats.correctAnswersCount || 0, lbTotalCorrect),
    totalAnswersCount: Math.max(rawUserStats.totalAnswersCount || 0, lbTotalAnswers),
    streakDays: Math.max(rawUserStats.streakDays || 1, lbStreakDays),
    lastStudyDate: typeof rawUserStats.lastStudyDate === 'string' ? rawUserStats.lastStudyDate : '',
    pointsXP: Math.max(rawUserStats.pointsXP || 0, lbPointsXP),
    badgedIds: Array.isArray(rawUserStats.badgedIds) ? rawUserStats.badgedIds : [],
    lastBonusClaimedDate:
      typeof rawUserStats.lastBonusClaimedDate === 'string'
        ? rawUserStats.lastBonusClaimedDate
        : '',
    viewedWordsCount: rawUserStats.viewedWordsCount || 0,
    wordProgress:
      rawUserStats.wordProgress && typeof rawUserStats.wordProgress === 'object'
        ? rawUserStats.wordProgress
        : {},
    xpHistory:
      rawUserStats.xpHistory && typeof rawUserStats.xpHistory === 'object'
        ? rawUserStats.xpHistory
        : {},
    favoriteWordIds: Array.isArray(rawUserStats.favoriteWordIds)
      ? rawUserStats.favoriteWordIds
      : [],
    bestSprintScore: Math.max(rawUserStats.bestSprintScore || 0, lbBestScore),
    sprintRunsCount: Math.max(rawUserStats.sprintRunsCount || 0, lbTotalRuns),
    sprintCorrectTotal: rawUserStats.sprintCorrectTotal || 0,
    sprintAnswersTotal: rawUserStats.sprintAnswersTotal || 0,
    sprintLastScore: Math.max(rawUserStats.sprintLastScore || 0, lbLastScore),
    jpToEnCorrect: rawUserStats.jpToEnCorrect || 0,
    jpToEnTotal: rawUserStats.jpToEnTotal || 0,
    enToJpCorrect: rawUserStats.enToJpCorrect || 0,
    enToJpTotal: rawUserStats.enToJpTotal || 0,
    customWords: Array.isArray(rawUserStats.customWords) ? rawUserStats.customWords : [],
  });

  const mergedStats = mergeStatsForCloudSignIn(currentStats, legacyStats, {
    preferLocalCustomEdits: false,
  });

  const prefNickname =
    typeof rawUserPrefs.nickname === 'string' ? rawUserPrefs.nickname.trim() : '';
  const lbDisplayName =
    typeof leaderboardSnapData?.displayName === 'string'
      ? leaderboardSnapData.displayName.trim()
      : '';
  const accountName = typeof user.displayName === 'string' ? user.displayName.trim() : '';
  const cleanCurrent = currentNickname.trim();
  const resolvedNickname =
    (cleanCurrent && cleanCurrent !== 'ゲスト' ? cleanCurrent : '') ||
    (prefNickname && prefNickname !== 'ゲスト' ? prefNickname : '') ||
    (lbDisplayName && lbDisplayName !== 'ゲスト' ? lbDisplayName : '') ||
    (accountName && accountName !== 'ゲスト' ? accountName : '');

  const masteredWords = Object.values(mergedStats.wordProgress || {}).filter(
    (entry) => entry && entry.correctCount > entry.incorrectCount
  ).length;

  return {
    legacyUid: user.uid,
    resolvedNickname,
    mergedStats,
    importedCounts: {
      totalAnswers: mergedStats.totalAnswersCount,
      correctAnswers: mergedStats.correctAnswersCount,
      customWords: mergedStats.customWords?.length || 0,
      favoriteWords: mergedStats.favoriteWordIds?.length || 0,
      masteredWords,
      pointsXP: mergedStats.pointsXP,
      bestSprintScore: mergedStats.bestSprintScore || 0,
    },
  };
}

export async function importFromLegacyGoogleAccount(
  currentStats: UserStats,
  currentNickname: string
): Promise<LegacyImportResult> {
  const { auth, db } = getIsolatedLegacyServices();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  const credential = await signInWithPopup(auth, provider);
  try {
    return await readAndMergeLegacyAccount(db, credential.user, currentStats, currentNickname);
  } finally {
    await signOut(auth).catch(() => undefined);
  }
}

export async function importFromLegacyEmailAccount(
  email: string,
  password: string,
  currentStats: UserStats,
  currentNickname: string
): Promise<LegacyImportResult> {
  const { auth, db } = getIsolatedLegacyServices();
  const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
  try {
    return await readAndMergeLegacyAccount(db, credential.user, currentStats, currentNickname);
  } finally {
    await signOut(auth).catch(() => undefined);
  }
}
