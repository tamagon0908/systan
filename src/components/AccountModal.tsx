/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Mail,
  Lock,
  UserCircle2,
  CheckCircle2,
  AlertCircle,
  Loader2,
  LogOut,
  RefreshCw,
  Send,
  KeyRound,
  Cloud,
  ShieldCheck,
} from 'lucide-react';
import { AppLanguage } from '../types';
import firebaseConfig from '../../firebase-applet-config.json';
import { GlassButton } from './liquid-glass/glass-button';
import { GlassTabs } from './liquid-glass/glass-tabs';
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from './liquid-glass/glass-dialog';
import {
  formatFirebaseAuthError,
  loginWithEmail,
  loginWithGoogle,
  logoutFirebaseAccount,
  registerWithEmail,
  reloadCurrentAccount,
  resendVerificationEmail,
  sendResetPasswordEmail,
} from '../lib/firebaseSync';

export type AccountModalInitialMode = 'login' | 'register' | 'account';

interface AccountModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialMode?: AccountModalInitialMode;
  language: AppLanguage;
  authUser: User | null;
  isAdmin?: boolean;
  currentNickname: string;
  cloudSyncStatus: 'idle' | 'syncing' | 'synced' | 'error';
  lastSyncedAt: string;
  cloudSyncError: string;
  onUserRefreshed: (user: User | null) => void;
  onSyncNow: () => Promise<void>;
  onNicknameFromRegister?: (nickname: string) => void;
}

const FIREBASE_CONSOLE_PROVIDERS_URL = firebaseConfig.projectId
  ? `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/providers`
  : 'https://console.firebase.google.com/';

export const AccountModal: React.FC<AccountModalProps> = ({
  open,
  onOpenChange,
  initialMode = 'register',
  language,
  authUser,
  isAdmin = false,
  currentNickname,
  cloudSyncStatus,
  lastSyncedAt,
  cloudSyncError,
  onUserRefreshed,
  onSyncNow,
  onNicknameFromRegister,
}) => {
  const isJa = language === AppLanguage.JA;
  const [authTab, setAuthTab] = useState<'register' | 'login'>(
    initialMode === 'login' ? 'login' : 'register'
  );
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [nicknameInput, setNicknameInput] = useState<string>(currentNickname);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [noticeMsg, setNoticeMsg] = useState<string>('');
  const [needsConsoleEnable, setNeedsConsoleEnable] = useState<boolean>(false);

  useEffect(() => {
    if (open) {
      setErrorMsg('');
      setNoticeMsg('');
      setNeedsConsoleEnable(false);
      if (initialMode === 'login' || initialMode === 'register') {
        setAuthTab(initialMode);
      }
      if (!nicknameInput && currentNickname) {
        setNicknameInput(currentNickname);
      }
    }
  }, [open, initialMode, currentNickname]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setErrorMsg(
        isJa
          ? 'メールアドレスとパスワードを入力してください。'
          : 'Please enter your email and password.'
      );
      return;
    }
    if (authTab === 'register' && password.length < 6) {
      setErrorMsg(
        isJa
          ? 'パスワードは6文字以上で入力してください。'
          : 'Password must be at least 6 characters long.'
      );
      return;
    }

    setLoading(true);
    setErrorMsg('');
    setNoticeMsg('');
    setNeedsConsoleEnable(false);

    try {
      if (authTab === 'register') {
        const cleanNick = nicknameInput.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 40);
        const createdUser = await registerWithEmail(cleanEmail, password, cleanNick);
        if (cleanNick) {
          onNicknameFromRegister?.(cleanNick);
        }
        onUserRefreshed(createdUser);
        setPassword('');
        setNoticeMsg(
          isJa
            ? `${cleanEmail} 宛に確認メールを送信しました。メール内のリンクを開いてから「認証完了を確認」を押してください。`
            : `Verification email sent to ${cleanEmail}. Please click the link in your inbox, then tap Verify Completion.`
        );
      } else {
        const signedIn = await loginWithEmail(cleanEmail, password);
        onUserRefreshed(signedIn);
        setPassword('');
        if (signedIn.emailVerified) {
          onOpenChange(false);
        } else {
          setNoticeMsg(
            isJa
              ? 'メールアドレスの確認がまだ完了していません。確認メールのリンクを開いたあと「認証完了を確認」を押してください。'
              : 'Your email is not verified yet. Open the link in your verification email, then check again.'
          );
        }
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err ?? '');
      if (raw.toLowerCase().includes('auth/operation-not-allowed')) {
        setNeedsConsoleEnable(true);
      }
      const friendly = formatFirebaseAuthError(err, language);
      if (friendly) setErrorMsg(friendly);
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (loading) return;
    setLoading(true);
    setErrorMsg('');
    setNoticeMsg('');
    setNeedsConsoleEnable(false);
    try {
      const user = await loginWithGoogle();
      onUserRefreshed(user);
      if (user.emailVerified) {
        onOpenChange(false);
      }
    } catch (err) {
      const friendly = formatFirebaseAuthError(err, language);
      if (friendly) setErrorMsg(friendly);
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordReset = async () => {
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setErrorMsg(
        isJa
          ? 'パスワード再設定メールを送るメールアドレスを入力してください。'
          : 'Enter your email address first to reset your password.'
      );
      return;
    }
    setLoading(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      await sendResetPasswordEmail(cleanEmail);
      setNoticeMsg(
        isJa
          ? `${cleanEmail} 宛にパスワード再設定メールを送信しました。`
          : `Password reset email sent to ${cleanEmail}.`
      );
    } catch (err) {
      const friendly = formatFirebaseAuthError(err, language);
      if (friendly) setErrorMsg(friendly);
    } finally {
      setLoading(false);
    }
  };

  const handleCheckVerified = async () => {
    if (loading) return;
    setLoading(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const refreshed = await reloadCurrentAccount();
      onUserRefreshed(refreshed);
      if (refreshed?.emailVerified) {
        setNoticeMsg(
          isJa
            ? 'メール確認が完了しました！別デバイスとの同期が有効になりました。'
            : 'Email verified! Cross-device sync is now active.'
        );
      } else {
        setErrorMsg(
          isJa
            ? 'まだメール確認が完了していません。受信トレイまたは迷惑メールフォルダ内のリンクを開いてからもう一度押してください。'
            : 'Email is not verified yet. Please open the link in your inbox (or spam folder) and try again.'
        );
      }
    } catch (err) {
      const friendly = formatFirebaseAuthError(err, language);
      if (friendly) setErrorMsg(friendly);
    } finally {
      setLoading(false);
    }
  };

  const handleResendVerification = async () => {
    if (loading) return;
    setLoading(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      await resendVerificationEmail();
      setNoticeMsg(
        isJa
          ? '確認メールを再送信しました。数分以内に届かない場合は迷惑メールフォルダをご確認ください。'
          : 'Verification email resent. Check your spam folder if it does not arrive shortly.'
      );
    } catch (err) {
      const friendly = formatFirebaseAuthError(err, language);
      if (friendly) setErrorMsg(friendly);
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    if (loading) return;
    setLoading(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      await logoutFirebaseAccount();
      onUserRefreshed(null);
      onOpenChange(false);
    } catch (err) {
      const friendly = formatFirebaseAuthError(err, language);
      if (friendly) setErrorMsg(friendly);
    } finally {
      setLoading(false);
    }
  };

  return (
    <GlassDialog open={open} onOpenChange={onOpenChange}>
      <GlassDialogContent className="max-w-md">
        <GlassDialogIcon className="text-[#007AFF] dark:text-[#60A5FA]">
          {authUser ? <Cloud /> : <Mail />}
        </GlassDialogIcon>

        <GlassDialogTitle>
          {!authUser
            ? isJa
              ? 'メールアカウント・端末同期'
              : 'Email Account & Cross-Device Sync'
            : authUser.emailVerified
              ? isJa
                ? '同期中のアカウント'
                : 'Synced Account'
              : isJa
                ? 'メールアドレスの確認'
                : 'Verify Your Email'}
        </GlassDialogTitle>

        <GlassDialogDescription>
          {!authUser
            ? isJa
              ? 'メールアドレスとパスワードでアカウントを作成すると、回答数・追加単語・お気に入り・ランキングを他の端末でもそのまま引き継いで同期できます。'
              : 'Create an account with your email to sync your progress, custom words, favorites, and leaderboard profile across devices.'
            : authUser.emailVerified
              ? isJa
                ? '別のスマートフォンやPCでも同じメールアドレスでログインすると、学習記録・追加単語・ランキング順位にそのままアクセスできます。'
                : 'Sign in with this same email on another phone or computer to access your stats, custom words, and ranking.'
              : isJa
                ? '他デバイスと安全にデータを同期するため、メールアドレスの確認が必要です。'
                : 'Please verify your email address before activating cross-device cloud sync.'}
        </GlassDialogDescription>

        {errorMsg && (
          <div className="p-3 rounded-xl bg-rose-500/12 border border-rose-500/25 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <p className="leading-relaxed">{errorMsg}</p>
              {needsConsoleEnable && (
                <a
                  href={FIREBASE_CONSOLE_PROVIDERS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-block underline text-[#007AFF] dark:text-[#60A5FA]"
                >
                  {isJa
                    ? 'Firebase Console の Authentication 設定を開く'
                    : 'Open Firebase Console Authentication Settings'}
                </a>
              )}
            </div>
          </div>
        )}

        {noticeMsg && (
          <div className="p-3 rounded-xl bg-emerald-500/12 border border-emerald-500/25 text-xs font-bold text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <p className="leading-relaxed">{noticeMsg}</p>
          </div>
        )}

        {/* Case 1: Signed in & Email Verified */}
        {authUser && authUser.emailVerified && (
          <div className="space-y-3">
            <div className="p-3.5 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.06] border border-slate-900/10 dark:border-white/10 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  {isJa ? 'メールアドレス' : 'Email'}
                </span>
                <span className="inline-flex items-center gap-2">
                  {isAdmin && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#007AFF] dark:text-[#60A5FA]">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      {isJa ? '管理者' : 'Admin'}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {isJa ? '認証済み' : 'Verified'}
                  </span>
                </span>
              </div>
              <p className="text-sm font-bold text-slate-900 dark:text-white break-all">
                {authUser.email || authUser.uid}
              </p>
              <div className="pt-1 border-t border-slate-900/8 dark:border-white/8 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>{isJa ? '同期状態' : 'Sync status'}</span>
                <span className="font-semibold text-slate-700 dark:text-slate-200 break-words">
                  {cloudSyncStatus === 'syncing'
                    ? isJa
                      ? '同期中...'
                      : 'Syncing...'
                    : cloudSyncStatus === 'error'
                      ? isJa
                        ? '再試行待ち'
                        : 'Retry needed'
                      : lastSyncedAt
                        ? isJa
                          ? `同期済み (${lastSyncedAt})`
                          : `Synced (${lastSyncedAt})`
                        : isJa
                          ? '同期有効'
                          : 'Active'}
                </span>
              </div>
              {cloudSyncError && (
                <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 break-words">
                  {cloudSyncError}
                </p>
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <GlassButton
                id="account-sync-now-btn"
                type="button"
                material="tinted"
                size="lg"
                disabled={loading || cloudSyncStatus === 'syncing'}
                onClick={async () => {
                  setLoading(true);
                  setErrorMsg('');
                  setNoticeMsg('');
                  try {
                    await onSyncNow();
                    setNoticeMsg(
                      isJa
                        ? 'クラウドと最新データを同期しました。'
                        : 'Cloud data synchronized.'
                    );
                  } catch {
                    setErrorMsg(
                      isJa
                        ? '同期に失敗しました。通信環境をご確認のうえ再試行してください。'
                        : 'Sync failed. Please check your connection and try again.'
                    );
                  } finally {
                    setLoading(false);
                  }
                }}
                icon={
                  loading || cloudSyncStatus === 'syncing' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <RefreshCw className="w-4 h-4" />
                  )
                }
                iconPosition="start"
                className="w-full sm:flex-1 bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                {isJa ? '今すぐ同期' : 'Sync Now'}
              </GlassButton>

              <GlassButton
                id="account-logout-btn"
                type="button"
                material="clear"
                size="lg"
                disabled={loading}
                onClick={handleLogout}
                icon={<LogOut className="w-4 h-4" />}
                iconPosition="start"
                className="w-full sm:w-auto"
              >
                {isJa ? 'ログアウト' : 'Sign Out'}
              </GlassButton>
            </div>
          </div>
        )}

        {/* Case 2: Signed in, waiting for email verification */}
        {authUser && !authUser.emailVerified && (
          <div className="space-y-3">
            <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 space-y-1.5">
              <p className="text-xs font-bold text-amber-800 dark:text-amber-300">
                {isJa ? '確認待ちメールアドレス' : 'Pending verification email'}
              </p>
              <p className="text-sm font-extrabold text-slate-900 dark:text-white break-all">
                {authUser.email}
              </p>
              <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                {isJa
                  ? '届いたメールのリンクをクリックしてから下の「認証完了を確認」を押してください。'
                  : 'Open the verification link sent to your inbox, then tap the button below.'}
              </p>
            </div>

            <div className="flex flex-col gap-2">
              <GlassButton
                id="account-check-verified-btn"
                type="button"
                material="tinted"
                disabled={loading}
                onClick={handleCheckVerified}
                icon={
                  loading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4" />
                  )
                }
                iconPosition="start"
                className="w-full whitespace-normal !h-auto min-h-10 py-2 text-center leading-snug bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                {isJa ? '認証完了を確認' : 'I Verified My Email'}
              </GlassButton>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <GlassButton
                  id="account-resend-verification-btn"
                  type="button"
                  material="clear"
                  size="lg"
                  disabled={loading}
                  onClick={handleResendVerification}
                  icon={<Send className="w-4 h-4" />}
                  iconPosition="start"
                  className="w-full sm:flex-1 whitespace-normal !h-auto min-h-12 py-2"
                >
                  {isJa ? '確認メールを再送' : 'Resend Email'}
                </GlassButton>

                <GlassButton
                  id="account-pending-logout-btn"
                  type="button"
                  material="clear"
                  size="lg"
                  disabled={loading}
                  onClick={handleLogout}
                  icon={<LogOut className="w-4 h-4" />}
                  iconPosition="start"
                  className="w-full sm:w-auto"
                >
                  {isJa ? 'ログアウト' : 'Sign Out'}
                </GlassButton>
              </div>
            </div>
          </div>
        )}

        {/* Case 3: Signed out -> Register or Login */}
        {!authUser && (
          <div className="space-y-3.5">
            <GlassTabs<'register' | 'login'>
              aria-label={isJa ? 'アカウント操作の切り替え' : 'Account mode'}
              value={authTab}
              onValueChange={(v) => {
                setAuthTab(v);
                setErrorMsg('');
                setNoticeMsg('');
              }}
              size="sm"
              className="w-full grid grid-cols-2"
              options={[
                { value: 'register', label: isJa ? '新規作成' : 'Create Account' },
                { value: 'login', label: isJa ? 'ログイン' : 'Sign In' },
              ]}
            />

            <form onSubmit={handleAuthSubmit} className="space-y-2.5">
              {authTab === 'register' && (
                <div className="space-y-1">
                  <label
                    htmlFor="account-nickname-input"
                    className="text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5 px-1"
                  >
                    <UserCircle2 className="w-3.5 h-3.5" />
                    {isJa ? 'ニックネーム (任意)' : 'Nickname (Optional)'}
                  </label>
                  <input
                    id="account-nickname-input"
                    type="text"
                    maxLength={40}
                    value={nicknameInput}
                    onChange={(e) => setNicknameInput(e.target.value)}
                    placeholder={isJa ? '例: 英語マスター' : 'Nickname'}
                    className="w-full px-4 py-2.5 rounded-full bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                  />
                </div>
              )}

              <div className="space-y-1">
                <label
                  htmlFor="account-email-input"
                  className="text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5 px-1"
                >
                  <Mail className="w-3.5 h-3.5" />
                  {isJa ? 'メールアドレス' : 'Email Address'}
                </label>
                <input
                  id="account-email-input"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full px-4 py-2.5 rounded-full bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="account-password-input"
                  className="text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5 px-1"
                >
                  <Lock className="w-3.5 h-3.5" />
                  {isJa ? 'パスワード (6文字以上)' : 'Password (6+ chars)'}
                </label>
                <input
                  id="account-password-input"
                  type="password"
                  required
                  minLength={6}
                  autoComplete={authTab === 'register' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-4 py-2.5 rounded-full bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                />
              </div>

              <GlassButton
                id="account-auth-submit-btn"
                type="submit"
                material="tinted"
                disabled={loading}
                icon={loading ? <Loader2 className="w-4 h-4 animate-spin" /> : undefined}
                iconPosition="start"
                className="w-full whitespace-normal !h-auto min-h-11 py-2 text-center leading-snug !px-4 bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                {loading
                  ? isJa
                    ? '処理中...'
                    : 'Please wait...'
                  : authTab === 'register'
                    ? isJa
                      ? 'メールアドレスで作成して同期'
                      : 'Create Account & Sync'
                    : isJa
                      ? 'メールアドレスでログイン'
                      : 'Sign In with Email'}
              </GlassButton>

              {authTab === 'login' && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={handlePasswordReset}
                  className="w-full text-center text-xs font-semibold text-[#007AFF] dark:text-[#60A5FA] hover:underline py-1 inline-flex items-center justify-center gap-1 cursor-pointer flex-wrap"
                >
                  <KeyRound className="w-3 h-3 shrink-0" />
                  <span>{isJa ? 'パスワードを忘れた場合（再設定メール）' : 'Forgot password? Send reset email'}</span>
                </button>
              )}
            </form>

            <div className="relative py-1 flex items-center gap-2">
              <div className="h-px flex-1 bg-slate-900/10 dark:bg-white/10" />
              <span className="text-[11px] font-semibold text-slate-400">
                {isJa ? 'または' : 'OR'}
              </span>
              <div className="h-px flex-1 bg-slate-900/10 dark:bg-white/10" />
            </div>

            <GlassButton
              id="account-google-signin-btn"
              type="button"
              material="clear"
              size="lg"
              disabled={loading}
              onClick={handleGoogleSignIn}
              className="w-full whitespace-normal !h-auto min-h-12 py-2 text-center leading-snug !px-4"
            >
              {isJa ? 'Googleアカウントでログイン' : 'Continue with Google'}
            </GlassButton>
          </div>
        )}

        <GlassDialogFooter>
          <GlassDialogClose type="button" variant="quiet">
            {isJa ? '閉じる' : 'Close'}
          </GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  );
};
