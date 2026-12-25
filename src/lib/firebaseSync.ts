/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  sendEmailVerification,
  sendPasswordResetEmail,
  updateProfile,
  onAuthStateChanged,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  serverTimestamp,
  Timestamp,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { AppLanguage, type UserStats } from '../types';
import { sanitizeStats } from './localClient';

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
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      displayName?: string | null;
      email?: string | null;
      photoUrl?: string | null;
    }[];
  };
}

export interface CloudUserPreferences {
  language: AppLanguage;
  darkMode: boolean;
  solidGlass: boolean;
  brightness: number;
  animationSpeed: number;
  audioSpeed: number;
  audioEnabled: boolean;
  hideFromLeaderboard: boolean;
  nickname: string;
}

export interface CloudUserSyncDocument {
  stats: UserStats | null;
  preferences: Partial<CloudUserPreferences> | null;
  updatedAtMs: number;
}

let cachedServices: { app: FirebaseApp; auth: Auth; db: Firestore } | null = null;
let connectionTested = false;

export function getFirebaseServices(): { app: FirebaseApp; auth: Auth; db: Firestore } {
  if (cachedServices) {
    return cachedServices;
  }
  const app: FirebaseApp = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
  cachedServices = { app, auth, db };
  return cachedServices;
}

export async function testFirestoreConnection(): Promise<void> {
  if (connectionTested) return;
  connectionTested = true;
  const { db } = getFirebaseServices();
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const { auth } = getFirebaseServices();
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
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
  throw new Error(JSON.stringify(errInfo));
}

export function subscribeAuthState(callback: (user: User | null) => void): () => void {
  const { auth } = getFirebaseServices();
  void testFirestoreConnection();
  return onAuthStateChanged(auth, callback);
}

export async function registerWithEmail(
  email: string,
  password: string,
  nickname?: string
): Promise<User> {
  const { auth } = getFirebaseServices();
  const cleanEmail = email.trim();
  const credential = await createUserWithEmailAndPassword(auth, cleanEmail, password);
  const cleanNickname = (nickname || '').replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 40);
  if (cleanNickname) {
    await updateProfile(credential.user, { displayName: cleanNickname }).catch(() => undefined);
  }
  await sendEmailVerification(credential.user).catch(() => undefined);
  return credential.user;
}

export async function loginWithEmail(email: string, password: string): Promise<User> {
  const { auth } = getFirebaseServices();
  const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
  return credential.user;
}

export async function loginWithGoogle(): Promise<User> {
  const { auth } = getFirebaseServices();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const credential = await signInWithPopup(auth, provider);
  return credential.user;
}

export async function resendVerificationEmail(): Promise<void> {
  const { auth } = getFirebaseServices();
  if (!auth.currentUser) {
    throw new Error('AUTH_NOT_SIGNED_IN');
  }
  await sendEmailVerification(auth.currentUser);
}

export async function reloadCurrentAccount(): Promise<User | null> {
  const { auth } = getFirebaseServices();
  if (!auth.currentUser) return null;
  await auth.currentUser.reload();
  await auth.currentUser.getIdToken(true);
  return auth.currentUser;
}

export async function sendResetPasswordEmail(email: string): Promise<void> {
  const { auth } = getFirebaseServices();
  await sendPasswordResetEmail(auth, email.trim());
}

export async function logoutFirebaseAccount(): Promise<void> {
  const { auth } = getFirebaseServices();
  await signOut(auth);
}

export async function getVerifiedIdToken(forceRefresh = false): Promise<string | null> {
  const { auth } = getFirebaseServices();
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export function sanitizeCloudPreferences(raw: Partial<CloudUserPreferences>): CloudUserPreferences {
  const clampNum = (val: unknown, min: number, max: number, fallback: number): number => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.min(max, Math.max(min, val));
  };
  const cleanNickname =
    typeof raw.nickname === 'string'
      ? raw.nickname.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 40)
      : '';

  return {
    language: raw.language === AppLanguage.EN ? AppLanguage.EN : AppLanguage.JA,
    darkMode: typeof raw.darkMode === 'boolean' ? raw.darkMode : true,
    solidGlass: typeof raw.solidGlass === 'boolean' ? raw.solidGlass : false,
    brightness: Math.round(clampNum(raw.brightness, 50, 120, 100)),
    animationSpeed: Math.round(clampNum(raw.animationSpeed, 40, 200, 100)),
    audioSpeed: clampNum(raw.audioSpeed, 0.25, 3, 1.0),
    audioEnabled: typeof raw.audioEnabled === 'boolean' ? raw.audioEnabled : true,
    hideFromLeaderboard:
      typeof raw.hideFromLeaderboard === 'boolean' ? raw.hideFromLeaderboard : false,
    nickname: cleanNickname,
  };
}

export async function loadUserCloudSync(uid: string): Promise<CloudUserSyncDocument | null> {
  const { auth, db } = getFirebaseServices();
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.uid !== uid || !currentUser.emailVerified) {
    return null;
  }
  await testFirestoreConnection();
  const userDocPath = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) {
      return null;
    }
    const data = snap.data() as Record<string, unknown>;
    const rawStats =
      data.stats && typeof data.stats === 'object' ? (data.stats as UserStats) : null;
    const rawPrefs =
      data.preferences && typeof data.preferences === 'object'
        ? (data.preferences as Partial<CloudUserPreferences>)
        : null;
    const updatedAtMs =
      data.updatedAt instanceof Timestamp ? data.updatedAt.toMillis() : 0;

    return {
      stats: rawStats ? sanitizeStats(rawStats) : null,
      preferences: rawPrefs
        ? {
            language:
              rawPrefs.language === AppLanguage.EN || rawPrefs.language === AppLanguage.JA
                ? rawPrefs.language
                : undefined,
            darkMode: typeof rawPrefs.darkMode === 'boolean' ? rawPrefs.darkMode : undefined,
            solidGlass: typeof rawPrefs.solidGlass === 'boolean' ? rawPrefs.solidGlass : undefined,
            brightness:
              typeof rawPrefs.brightness === 'number' && Number.isFinite(rawPrefs.brightness)
                ? Math.min(120, Math.max(50, rawPrefs.brightness))
                : undefined,
            animationSpeed:
              typeof rawPrefs.animationSpeed === 'number' && Number.isFinite(rawPrefs.animationSpeed)
                ? Math.min(200, Math.max(40, rawPrefs.animationSpeed))
                : undefined,
            audioSpeed:
              typeof rawPrefs.audioSpeed === 'number' && Number.isFinite(rawPrefs.audioSpeed)
                ? Math.min(3, Math.max(0.25, rawPrefs.audioSpeed))
                : undefined,
            audioEnabled:
              typeof rawPrefs.audioEnabled === 'boolean' ? rawPrefs.audioEnabled : undefined,
            hideFromLeaderboard:
              typeof rawPrefs.hideFromLeaderboard === 'boolean'
                ? rawPrefs.hideFromLeaderboard
                : undefined,
            nickname:
              typeof rawPrefs.nickname === 'string'
                ? rawPrefs.nickname.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 40)
                : undefined,
          }
        : null,
      updatedAtMs,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userDocPath);
  }
}

export async function saveUserCloudSync(
  uid: string,
  rawStats: UserStats,
  rawPreferences: CloudUserPreferences
): Promise<void> {
  const { auth, db } = getFirebaseServices();
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.uid !== uid || !currentUser.emailVerified) {
    return;
  }
  await testFirestoreConnection();

  const userRef = doc(db, 'users', uid);
  const userDocPath = `users/${uid}`;
  const cleanStats = sanitizeStats(rawStats);
  const cleanPrefs = sanitizeCloudPreferences(rawPreferences);

  let existingSnap;
  try {
    existingSnap = await getDoc(userRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userDocPath);
  }

  if (!existingSnap.exists()) {
    try {
      await setDoc(userRef, {
        ownerId: uid,
        stats: cleanStats,
        preferences: cleanPrefs,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, userDocPath);
    }
  }

  const existingData = existingSnap.data() as Record<string, unknown>;
  const hasValidOwner = existingData.ownerId === uid;
  const hasValidCreatedAt = existingData.createdAt instanceof Timestamp;
  const allowedTopKeys = new Set(['ownerId', 'stats', 'preferences', 'createdAt', 'updatedAt']);
  const keys = Object.keys(existingData);
  const hasValidKeys = keys.length === 5 && keys.every((k) => allowedTopKeys.has(k));

  if (hasValidOwner && hasValidCreatedAt && hasValidKeys) {
    try {
      await updateDoc(userRef, {
        stats: cleanStats,
        preferences: cleanPrefs,
        updatedAt: serverTimestamp(),
      });
      return;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, userDocPath);
    }
  }

  // Repair legacy document without altering valid createdAt Timestamp
  try {
    await setDoc(userRef, {
      ownerId: uid,
      stats: cleanStats,
      preferences: cleanPrefs,
      createdAt: hasValidCreatedAt ? existingData.createdAt : serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, userDocPath);
  }
}

export function formatFirebaseAuthError(
  error: unknown,
  language: AppLanguage = AppLanguage.JA
): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const codeMatch = raw.match(/auth\/[a-z0-9-]+/i);
  const code = codeMatch ? codeMatch[0].toLowerCase() : '';

  if (code === 'auth/operation-not-allowed') {
    return language === AppLanguage.JA
      ? 'Firebase Console で「メール / パスワード」ログインがまだ有効化されていません。Firebase Console の Authentication → Sign-in method で「メール/パスワード」を有効にするか、Googleログインをご利用ください。'
      : 'Email/Password sign-in is not yet enabled in Firebase Console. Enable Email/Password in Authentication → Sign-in method, or use Google Sign-In.';
  }
  if (code === 'auth/email-already-in-use') {
    return language === AppLanguage.JA
      ? 'このメールアドレスはすでに登録されています。「ログイン」タブからサインインしてください。'
      : 'This email address is already registered. Please sign in from the Login tab.';
  }
  if (code === 'auth/invalid-email') {
    return language === AppLanguage.JA
      ? 'メールアドレスの形式が正しくありません。'
      : 'Please enter a valid email address.';
  }
  if (code === 'auth/weak-password') {
    return language === AppLanguage.JA
      ? 'パスワードは6文字以上で入力してください。'
      : 'Password must be at least 6 characters long.';
  }
  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found'
  ) {
    return language === AppLanguage.JA
      ? 'メールアドレスまたはパスワードが正しくありません。'
      : 'Incorrect email address or password.';
  }
  if (code === 'auth/too-many-requests') {
    return language === AppLanguage.JA
      ? '試行回数が多すぎます。しばらく時間をおいてから再試行してください。'
      : 'Too many attempts. Please wait a moment and try again.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return '';
  }
  if (code === 'auth/network-request-failed') {
    return language === AppLanguage.JA
      ? 'ネットワーク接続エラーです。通信環境をご確認ください。'
      : 'Network error. Please check your internet connection.';
  }
  if (code === 'auth/requires-recent-login') {
    return language === AppLanguage.JA
      ? 'セキュリティのため、もう一度ログインし直してください。'
      : 'Please sign in again to continue.';
  }
  return language === AppLanguage.JA
    ? '認証処理に失敗しました。入力内容をご確認のうえ再試行してください。'
    : 'Authentication failed. Please verify your details and try again.';
}
