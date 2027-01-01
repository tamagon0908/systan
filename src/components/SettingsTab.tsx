/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Settings,
  Languages,
  Moon,
  Sun,
  RotateCcw,
  Volume2,
  AlertTriangle,
  Gauge,
  Check,
  UserCircle2,
  Layers,
  Download,
  Upload,
  History,
  Loader2,
  AlertCircle,
  Mail,
  Cloud,
  RefreshCw,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { AppLanguage, AppTranslation } from '../types';
import type { AccountModalInitialMode } from './AccountModal';
import { PWAInstallCard } from './PWAControls';
import { GlassCard } from './liquid-glass/glass-card';
import { GlassButton } from './liquid-glass/glass-button';
import { GlassTabs } from './liquid-glass/glass-tabs';
import { Switch } from './liquid-glass/controls/Switch';
import { RangeSlider } from './liquid-glass/controls/RangeSlider';
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
  GlassDialogTrigger,
} from './liquid-glass/glass-dialog';

interface LegacyImportSummary {
  displayName?: string;
  totalAnswers: number;
  correctAnswers: number;
  customWords: number;
  favoriteWords?: number;
  masteredWords?: number;
  pointsXP: number;
  bestSprintScore: number;
}

interface SettingsTabProps {
  language: AppLanguage;
  setLanguage: (lang: AppLanguage) => void;
  darkMode: boolean;
  setDarkMode: (val: boolean) => void;
  solidGlass: boolean;
  setSolidGlass: (val: boolean) => void;
  brightness: number;
  setBrightness: (val: number) => void;
  animationSpeed: number;
  setAnimationSpeed: (val: number) => void;
  audioSpeed: number;
  setAudioSpeed: (speed: number) => void;
  audioEnabled: boolean;
  setAudioEnabled: (enabled: boolean) => void;
  nickname: string;
  onUpdateNickname: (nextName: string) => void;
  authUser?: User | null;
  cloudSyncStatus?: 'idle' | 'syncing' | 'synced' | 'error';
  lastSyncedAt?: string;
  onOpenAccountModal?: (mode: AccountModalInitialMode) => void;
  onSyncNow?: () => Promise<void>;
  onImportLegacyGoogle?: () => Promise<LegacyImportSummary>;
  onImportLegacyEmail?: (email: string, password: string) => Promise<LegacyImportSummary>;
  onExportBackup?: () => void;
  onImportBackup?: (rawJson: string) => Promise<Omit<LegacyImportSummary, 'displayName'>>;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onResetProgress: () => void;
  t: AppTranslation;
}

export const SettingsTab: React.FC<SettingsTabProps> = ({
  language,
  setLanguage,
  darkMode,
  setDarkMode,
  solidGlass,
  setSolidGlass,
  brightness,
  setBrightness,
  animationSpeed,
  setAnimationSpeed,
  audioSpeed,
  setAudioSpeed,
  audioEnabled,
  setAudioEnabled,
  nickname,
  onUpdateNickname,
  authUser,
  cloudSyncStatus = 'idle',
  lastSyncedAt = '',
  onOpenAccountModal,
  onSyncNow,
  onImportLegacyGoogle,
  onImportLegacyEmail,
  onExportBackup,
  onImportBackup,
  isFullscreen = false,
  onToggleFullscreen,
  onResetProgress,
  t,
}) => {
  const [showStatus, setShowStatus] = useState<string | null>(null);
  const [nicknameInput, setNicknameInput] = useState<string>(nickname);
  const [nicknameSaved, setNicknameSaved] = useState<boolean>(false);
  const [importingLegacy, setImportingLegacy] = useState<boolean>(false);
  const [showLegacyEmailForm, setShowLegacyEmailForm] = useState<boolean>(false);
  const [legacyEmail, setLegacyEmail] = useState<string>('');
  const [legacyPassword, setLegacyPassword] = useState<string>('');
  const [importingLegacyEmail, setImportingLegacyEmail] = useState<boolean>(false);
  const [importingFile, setImportingFile] = useState<boolean>(false);
  const [transferNotice, setTransferNotice] = useState<string>('');
  const [transferError, setTransferError] = useState<string>('');
  const backupInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setNicknameInput(nickname);
  }, [nickname]);

  const handleConfirmReset = () => {
    onResetProgress();
    setShowStatus(t.resetSuccess);
    setTimeout(() => setShowStatus(null), 3000);
  };

  const handleSaveNickname = (e: React.FormEvent) => {
    e.preventDefault();
    onUpdateNickname(nicknameInput);
    setNicknameSaved(true);
    window.setTimeout(() => setNicknameSaved(false), 2000);
  };

  const handleTestSpeech = () => {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(
        'Welcome back to System English Vocabulary trainer.'
      );
      utterance.lang = 'en-US';
      utterance.rate = audioSpeed;
      window.speechSynthesis.speak(utterance);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-3 sm:px-6 py-4 space-y-5">
      {/* Email Account & Cross-Device Cloud Sync */}
      {onOpenAccountModal && (
        <GlassCard className="p-4 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 sm:gap-3 pb-3 border-b border-slate-900/10 dark:border-white/10">
            <div className="min-w-0 flex-1">
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                <Mail className="w-5 h-5 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
                <span>
                  {language === AppLanguage.JA
                    ? 'メールアカウント・他デバイス同期'
                    : 'Email Account & Device Sync'}
                </span>
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed break-words">
                {authUser?.emailVerified
                  ? language === AppLanguage.JA
                    ? `${authUser.email || ''} でクラウド同期が有効です。別の端末でも同じメールアドレスでログインすると自分の記録・追加単語・ランキングにそのままアクセスできます。`
                    : `Cloud sync is active for ${authUser.email || ''}. Sign in with this email on any device to access your data.`
                  : authUser
                    ? language === AppLanguage.JA
                      ? `${authUser.email || ''} はまだメール確認が完了していません。確認リンクを開いたあとに同期が有効になります。`
                      : `${authUser.email || ''} is waiting for email verification.`
                    : language === AppLanguage.JA
                      ? 'メールアドレスで自分のアカウントを作成・ログインすると、別のスマートフォンやPCでも同じ学習記録・追加単語・ランキングを利用できます。'
                      : 'Create or sign in with your email account to sync your progress, custom words, and ranking across devices.'}
              </p>
            </div>
            {authUser?.emailVerified ? (
              <span className="self-start inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
                <Cloud className="w-3 h-3" />
                {language === AppLanguage.JA ? 'クラウド同期中' : 'Synced'}
              </span>
            ) : authUser ? (
              <span className="self-start inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0">
                <AlertCircle className="w-3 h-3" />
                {language === AppLanguage.JA ? 'メール未確認' : 'Unverified'}
              </span>
            ) : (
              <span className="self-start inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-full bg-slate-500/12 text-slate-600 dark:text-slate-300 shrink-0">
                {language === AppLanguage.JA ? '未ログイン' : 'Guest'}
              </span>
            )}
          </div>

          {authUser?.emailVerified ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="text-xs text-slate-600 dark:text-slate-300">
                {cloudSyncStatus === 'syncing'
                  ? language === AppLanguage.JA
                    ? 'クラウドと同期しています...'
                    : 'Syncing with cloud...'
                  : lastSyncedAt
                    ? language === AppLanguage.JA
                      ? `最終同期: ${lastSyncedAt}`
                      : `Last synced: ${lastSyncedAt}`
                    : language === AppLanguage.JA
                      ? 'クイズ終了後・画面を閉じる際にまとめて自動同期されます'
                      : 'Changes sync automatically after quizzes and on page close'}
              </div>
              <div className="flex flex-wrap gap-2">
                {onSyncNow && (
                  <GlassButton
                    id="settings-cloud-sync-now-btn"
                    type="button"
                    material="tinted"
                    size="sm"
                    disabled={cloudSyncStatus === 'syncing'}
                    onClick={() => void onSyncNow()}
                    icon={
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${cloudSyncStatus === 'syncing' ? 'animate-spin' : ''}`}
                      />
                    }
                    iconPosition="start"
                    className="bg-[#007AFF] dark:bg-[#0A84FF] text-white"
                  >
                    {language === AppLanguage.JA ? '今すぐ同期' : 'Sync Now'}
                  </GlassButton>
                )}
                <GlassButton
                  id="settings-manage-account-btn"
                  type="button"
                  material="clear"
                  size="sm"
                  onClick={() => onOpenAccountModal('account')}
                  className="max-w-full !whitespace-normal !h-auto min-h-8 py-1.5"
                >
                  {language === AppLanguage.JA ? 'アカウント管理・ログアウト' : 'Manage Account'}
                </GlassButton>
              </div>
            </div>
          ) : authUser ? (
            <div className="flex flex-wrap gap-2">
              <GlassButton
                id="settings-verify-account-btn"
                type="button"
                material="tinted"
                size="md"
                onClick={() => onOpenAccountModal('account')}
                className="w-full sm:w-auto max-w-full !whitespace-normal !h-auto min-h-10 py-2 bg-amber-500 text-white"
              >
                {language === AppLanguage.JA ? 'メール認証を確認・再送' : 'Verify Email'}
              </GlassButton>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row flex-wrap gap-2">
              <GlassButton
                id="settings-create-email-account-btn"
                type="button"
                material="tinted"
                size="md"
                onClick={() => onOpenAccountModal('register')}
                icon={<Mail className="w-4 h-4" />}
                iconPosition="start"
                className="w-full sm:w-auto max-w-full !whitespace-normal !h-auto min-h-10 py-2 bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                {language === AppLanguage.JA ? 'メールアドレスでアカウント作成' : 'Create Email Account'}
              </GlassButton>
              <GlassButton
                id="settings-login-email-account-btn"
                type="button"
                material="clear"
                size="md"
                onClick={() => onOpenAccountModal('login')}
                className="w-full sm:w-auto"
              >
                {language === AppLanguage.JA ? 'ログイン' : 'Sign In'}
              </GlassButton>
            </div>
          )}
        </GlassCard>
      )}

      {/* Local Profile & Nickname */}
      <GlassCard className="p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 sm:gap-3 pb-3 border-b border-slate-900/10 dark:border-white/10">
          <div className="min-w-0 flex-1">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <UserCircle2 className="w-5 h-5 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
              <span>{language === AppLanguage.JA ? 'プロフィール・データ保存' : 'Profile & Local Save'}</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
              {language === AppLanguage.JA
                ? 'ログイン不要で、学習記録・追加単語・お気に入り・設定はこの端末のブラウザ内に自動で保存されます。'
                : 'No login required. Your progress, custom words, favorites, and settings are automatically saved in this browser.'}
            </p>
          </div>
          <span className="self-start inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
            <Check className="w-3 h-3" />
            {language === AppLanguage.JA ? '端末に自動保存' : 'Saved locally'}
          </span>
        </div>

        <form onSubmit={handleSaveNickname} className="space-y-2">
          <label
            htmlFor="settings-nickname-input"
            className="text-xs font-bold text-slate-700 dark:text-slate-200 block"
          >
            {language === AppLanguage.JA
              ? 'ランキング・共有単語帳で使うニックネーム (任意)'
              : 'Display Nickname for Ranking & Shared Wordbooks (Optional)'}
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="settings-nickname-input"
              type="text"
              maxLength={40}
              value={nicknameInput}
              onChange={(e) => setNicknameInput(e.target.value)}
              placeholder={language === AppLanguage.JA ? '未入力の場合は「ゲスト」' : 'Guest'}
              className="flex-1 px-4 py-2.5 rounded-full bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
            />
            <GlassButton
              id="settings-nickname-save-btn"
              type="submit"
              material="tinted"
              size="md"
              className="bg-[#007AFF] dark:bg-[#0A84FF] text-white shrink-0"
            >
              {nicknameSaved
                ? language === AppLanguage.JA
                  ? '保存しました'
                  : 'Saved'
                : language === AppLanguage.JA
                  ? '名前を保存'
                  : 'Save Name'}
            </GlassButton>
          </div>
        </form>
      </GlassCard>

      {/* Legacy Account Import & Device Backup Transfer */}
      {(onImportLegacyGoogle || onImportLegacyEmail || onExportBackup || onImportBackup) && (
        <GlassCard className="p-4 sm:p-6 space-y-4">
          <div className="space-y-1 pb-3 border-b border-slate-900/10 dark:border-white/10">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <History className="w-5 h-5 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
              <span>{language === AppLanguage.JA ? 'データの引き継ぎ・バックアップ' : 'Data Migration & Backup'}</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              {language === AppLanguage.JA
                ? '以前のバージョンのGoogle・メールアカウントやバックアップファイルから、追加単語（Stage 5）・お気に入り・単語ごとの正答履歴・回答数・XP・ランキング順位をそのまま取り込めます。'
                : 'Import your custom words (Stage 5), favorites, word progress, answers, XP, and ranking from a previous account or backup file.'}
            </p>
          </div>

          {transferNotice && (
            <div className="p-3 rounded-xl bg-emerald-500/12 border border-emerald-500/25 text-xs font-bold text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
              <Check className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="break-words">{transferNotice}</span>
            </div>
          )}

          {transferError && (
            <div className="p-3 rounded-xl bg-rose-500/12 border border-rose-500/25 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="break-words">{transferError}</span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row flex-wrap gap-2.5">
            {onImportLegacyGoogle && (
              <GlassButton
                id="settings-import-legacy-google-btn"
                type="button"
                material="tinted"
                disabled={importingLegacy}
                onClick={async () => {
                  setImportingLegacy(true);
                  setTransferError('');
                  setTransferNotice('');
                  try {
                    const summary = await onImportLegacyGoogle();
                    setTransferNotice(
                      language === AppLanguage.JA
                        ? `引き継ぎが完了しました（追加単語 ${summary.customWords}語 / 総回答 ${summary.totalAnswers.toLocaleString()}問 / ★ ${summary.favoriteWords ?? 0}件 / ${summary.pointsXP.toLocaleString()} XP）`
                        : `Imported ${summary.customWords} custom words, ${summary.totalAnswers.toLocaleString()} answers, and ${summary.pointsXP.toLocaleString()} XP.`
                    );
                  } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err ?? '');
                    if (!msg.includes('popup-closed-by-user') && !msg.includes('cancelled-popup-request')) {
                      setTransferError(
                        language === AppLanguage.JA
                          ? '以前のGoogleアカウントからの読み込みに失敗しました。ポップアップを許可して再試行してください。'
                          : 'Failed to import from your previous Google account. Please allow popups and try again.'
                      );
                    }
                  } finally {
                    setImportingLegacy(false);
                  }
                }}
                icon={
                  importingLegacy ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <History className="w-4 h-4" />
                  )
                }
                iconPosition="start"
                className="w-full sm:w-auto max-w-full !whitespace-normal !h-auto min-h-10 py-2 text-center bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                {importingLegacy
                  ? language === AppLanguage.JA
                    ? '読み込み中...'
                    : 'Importing...'
                  : language === AppLanguage.JA
                    ? '以前のGoogleアカウントから引き継ぐ'
                    : 'Import from Previous Google Account'}
              </GlassButton>
            )}

            {onImportLegacyEmail && (
              <GlassButton
                id="settings-toggle-legacy-email-btn"
                type="button"
                material="clear"
                onClick={() => {
                  setShowLegacyEmailForm((prev) => !prev);
                  setTransferError('');
                }}
                icon={<Mail className="w-4 h-4" />}
                iconPosition="start"
                className="w-full sm:w-auto max-w-full !whitespace-normal !h-auto min-h-10 py-2 text-center"
              >
                {language === AppLanguage.JA ? '別メールアカウントから引き継ぐ' : 'Import from Email Account'}
              </GlassButton>
            )}

            {onExportBackup && (
              <GlassButton
                id="settings-export-backup-btn"
                type="button"
                material="clear"
                onClick={() => {
                  onExportBackup();
                  setTransferError('');
                  setTransferNotice(
                    language === AppLanguage.JA
                      ? 'バックアップファイルを保存しました。別端末で読み込むと追加単語・回答数・お気に入り・順位を引き継げます。'
                      : 'Backup file downloaded.'
                  );
                }}
                icon={<Download className="w-4 h-4" />}
                iconPosition="start"
                className="w-full sm:w-auto max-w-full !whitespace-normal !h-auto min-h-10 py-2"
              >
                {language === AppLanguage.JA ? 'バックアップを書き出す' : 'Export Backup'}
              </GlassButton>
            )}

            {onImportBackup && (
              <>
                <input
                  ref={backupInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    setImportingFile(true);
                    setTransferError('');
                    setTransferNotice('');
                    try {
                      const text = await file.text();
                      const summary = await onImportBackup(text);
                      setTransferNotice(
                        language === AppLanguage.JA
                          ? `バックアップを読み込みました（追加単語 ${summary.customWords}語 / 総回答 ${summary.totalAnswers.toLocaleString()}問 / ${summary.pointsXP.toLocaleString()} XP）`
                          : `Restored ${summary.customWords} custom words and ${summary.totalAnswers.toLocaleString()} answers.`
                      );
                    } catch {
                      setTransferError(
                        language === AppLanguage.JA
                          ? 'バックアップファイルの形式が正しくありません。'
                          : 'Invalid backup file format.'
                      );
                    } finally {
                      setImportingFile(false);
                    }
                  }}
                />
                <GlassButton
                  id="settings-import-backup-btn"
                  type="button"
                  material="clear"
                  disabled={importingFile}
                  onClick={() => backupInputRef.current?.click()}
                  icon={
                    importingFile ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Upload className="w-4 h-4" />
                    )
                  }
                  iconPosition="start"
                  className="w-full sm:w-auto max-w-full !whitespace-normal !h-auto min-h-10 py-2"
                >
                  {language === AppLanguage.JA ? 'バックアップから復元' : 'Restore Backup'}
                </GlassButton>
              </>
            )}
          </div>

          {onImportLegacyEmail && showLegacyEmailForm && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!legacyEmail.trim() || !legacyPassword || importingLegacyEmail) return;
                setImportingLegacyEmail(true);
                setTransferError('');
                setTransferNotice('');
                try {
                  const summary = await onImportLegacyEmail(legacyEmail.trim(), legacyPassword);
                  setLegacyPassword('');
                  setShowLegacyEmailForm(false);
                  setTransferNotice(
                    language === AppLanguage.JA
                      ? `メールアカウントから引き継ぎました（追加単語 ${summary.customWords}語 / 総回答 ${summary.totalAnswers.toLocaleString()}問 / ★ ${summary.favoriteWords ?? 0}件 / ${summary.pointsXP.toLocaleString()} XP）`
                      : `Imported ${summary.customWords} custom words and ${summary.totalAnswers.toLocaleString()} answers.`
                  );
                } catch {
                  setTransferError(
                    language === AppLanguage.JA
                      ? 'メールアドレスまたはパスワードが正しくないか、データを読み込めませんでした。'
                      : 'Failed to import from the specified email account. Check credentials and try again.'
                  );
                } finally {
                  setImportingLegacyEmail(false);
                }
              }}
              className="p-3.5 sm:p-4 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.06] border border-slate-900/10 dark:border-white/10 space-y-2.5"
            >
              <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                {language === AppLanguage.JA
                  ? '以前のメールアカウントの情報を入力（現在のログインは維持されたままデータのみ統合します）'
                  : 'Enter previous email account credentials to merge its data into your current session'}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  id="settings-legacy-email-input"
                  type="email"
                  required
                  value={legacyEmail}
                  onChange={(e) => setLegacyEmail(e.target.value)}
                  placeholder="previous@example.com"
                  className="w-full min-w-0 px-3.5 py-2 rounded-xl bg-white/70 dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                />
                <input
                  id="settings-legacy-password-input"
                  type="password"
                  required
                  value={legacyPassword}
                  onChange={(e) => setLegacyPassword(e.target.value)}
                  placeholder={language === AppLanguage.JA ? 'パスワード' : 'Password'}
                  className="w-full min-w-0 px-3.5 py-2 rounded-xl bg-white/70 dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                />
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <GlassButton
                  type="button"
                  size="sm"
                  material="clear"
                  onClick={() => setShowLegacyEmailForm(false)}
                >
                  {language === AppLanguage.JA ? '閉じる' : 'Cancel'}
                </GlassButton>
                <GlassButton
                  id="settings-legacy-email-submit-btn"
                  type="submit"
                  size="sm"
                  material="tinted"
                  disabled={importingLegacyEmail || !legacyEmail.trim() || !legacyPassword}
                  icon={importingLegacyEmail ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <History className="w-3.5 h-3.5" />}
                  iconPosition="start"
                  className="bg-[#007AFF] dark:bg-[#0A84FF] text-white"
                >
                  {importingLegacyEmail
                    ? language === AppLanguage.JA
                      ? '取り込み中...'
                      : 'Importing...'
                    : language === AppLanguage.JA
                      ? 'このアカウントから取り込む'
                      : 'Import Data'}
                </GlassButton>
              </div>
            </form>
          )}
        </GlassCard>
      )}

      {/* PWA Install & Offline Mode */}
      <PWAInstallCard language={language} />

      <GlassCard className="p-4 sm:p-6 space-y-6">
        <h2
          id="settings-heading"
          className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white flex items-center gap-2 pb-3 border-b border-slate-900/10 dark:border-white/10"
        >
          <Settings className="w-5 h-5 text-[#007AFF] dark:text-[#60A5FA]" />
          {t.settings}
        </h2>

        {/* Language Switch */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Languages className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
              {t.language}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              インターフェースの表示言語を切り替えます
            </p>
          </div>

          <GlassTabs<AppLanguage>
            aria-label={t.language}
            value={language}
            onValueChange={setLanguage}
            size="sm"
            className="w-full sm:w-auto grid grid-cols-2 sm:inline-flex"
            itemClassName="min-w-0 px-3"
            options={[
              { value: AppLanguage.JA, label: '日本語' },
              { value: AppLanguage.EN, label: 'English' },
            ]}
          />
        </div>

        {/* Dark Mode Liquid Glass Switch */}
        <div className="flex items-center justify-between gap-3 sm:gap-4 pt-5 border-t border-slate-900/10 dark:border-white/10">
          <div className="space-y-0.5 min-w-0 flex-1">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              {darkMode ? (
                <Sun className="w-4 h-4 text-amber-400 shrink-0" />
              ) : (
                <Moon className="w-4 h-4 text-[#007AFF] shrink-0" />
              )}
              {t.darkmode}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              ライト / ダーク外観を切り替えます
            </p>
          </div>

          <Switch
            checked={darkMode}
            onChange={setDarkMode}
            label=""
            color="#007AFF"
            size="md"
          />
        </div>

        {/* Browser Fullscreen Mode */}
        {onToggleFullscreen && (
          <div className="flex items-center justify-between gap-3 sm:gap-4 pt-5 border-t border-slate-900/10 dark:border-white/10">
            <div className="space-y-0.5 min-w-0 flex-1">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                {isFullscreen ? (
                  <Minimize2 className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
                ) : (
                  <Maximize2 className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
                )}
                {language === AppLanguage.JA ? '全画面表示' : 'Fullscreen Mode'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {language === AppLanguage.JA
                  ? 'ブラウザのツールバーを隠して広く表示します（Escキーで終了）'
                  : 'Hide browser toolbars for a larger play area (press Esc to exit)'}
              </p>
            </div>

            <GlassButton
              id="settings-fullscreen-toggle-btn"
              type="button"
              size="sm"
              material={isFullscreen ? 'tinted' : 'clear'}
              onClick={onToggleFullscreen}
              icon={isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              iconPosition="start"
              className={
                isFullscreen
                  ? 'shrink-0 bg-[#007AFF] dark:bg-[#0A84FF] text-white'
                  : 'shrink-0'
              }
            >
              {isFullscreen
                ? language === AppLanguage.JA
                  ? '終了'
                  : 'Exit'
                : language === AppLanguage.JA
                  ? '全画面にする'
                  : 'Enter'}
            </GlassButton>
          </div>
        )}

        {/* Solid Glass Performance Mode Switch */}
        <div className="flex items-center justify-between gap-3 sm:gap-4 pt-5 border-t border-slate-900/10 dark:border-white/10">
          <div className="space-y-0.5 min-w-0 flex-1">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
              {t.solidGlassMode}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t.solidGlassModeDesc}
            </p>
          </div>

          <Switch
            checked={solidGlass}
            onChange={setSolidGlass}
            label=""
            color="#007AFF"
            size="md"
          />
        </div>

        {/* Liquid Glass Brightness RangeSlider */}
        <div className="space-y-3 pt-5 border-t border-slate-900/10 dark:border-white/10">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Sun className="w-4 h-4 text-amber-500" />
                {t.brightness}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {t.brightnessDesc}
              </p>
            </div>
            {brightness !== 100 && (
              <GlassButton size="sm" onClick={() => setBrightness(100)}>
                100%
              </GlassButton>
            )}
          </div>

          <RangeSlider
            value={brightness}
            onChange={setBrightness}
            min={50}
            max={120}
            step={1}
            label=""
            startIcon="moon"
            endIcon="sun"
            color="#007AFF"
            size="md"
            showValue={false}
          />
          <div className="flex justify-between text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums px-1">
            <span>50%</span>
            <span className="text-[#007AFF] dark:text-[#60A5FA] font-bold">{brightness}%</span>
            <span>120%</span>
          </div>
        </div>

        {/* Liquid Glass Animation Speed RangeSlider */}
        <div className="space-y-3 pt-5 border-t border-slate-900/10 dark:border-white/10">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Gauge className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA]" />
                {t.animationSpeed}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {t.animationSpeedDesc}
              </p>
            </div>
            {animationSpeed !== 100 && (
              <GlassButton size="sm" onClick={() => setAnimationSpeed(100)}>
                1.0x
              </GlassButton>
            )}
          </div>

          <RangeSlider
            value={animationSpeed}
            onChange={setAnimationSpeed}
            min={40}
            max={200}
            step={5}
            label=""
            startIcon="minus"
            endIcon="plus"
            color="#007AFF"
            size="md"
            showValue={false}
          />
          <div className="flex justify-between text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums px-1">
            <span>0.4x</span>
            <span className="text-[#007AFF] dark:text-[#60A5FA] font-bold">
              {(animationSpeed / 100).toFixed(2).replace(/\.?0+$/, '')}x ({animationSpeed}%)
            </span>
            <span>2.0x</span>
          </div>
        </div>

        {/* Quiz Auto Audio Switch */}
        <div className="flex items-center justify-between gap-3 sm:gap-4 pt-5 border-t border-slate-900/10 dark:border-white/10">
          <div className="space-y-0.5 min-w-0 flex-1">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Volume2 className="w-4 h-4 text-emerald-500 shrink-0" />
              {t.quizAudio}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t.autoAudioDesc}
            </p>
          </div>

          <Switch
            checked={audioEnabled}
            onChange={setAudioEnabled}
            label=""
            color="#10B981"
            size="md"
          />
        </div>

        {/* Audio Playback Speed */}
        <div className="space-y-3 pt-5 border-t border-slate-900/10 dark:border-white/10">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Volume2 className="w-4 h-4 text-emerald-500 shrink-0" />
                {t.audioSpeed}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                発音読み上げの再生速度を設定します
              </p>
            </div>
            <GlassButton id="speech-test-trigger-btn" size="sm" onClick={handleTestSpeech} className="shrink-0">
              音声テスト
            </GlassButton>
          </div>

          <GlassTabs
            aria-label={t.audioSpeed}
            value={String(audioSpeed)}
            onValueChange={(v) => setAudioSpeed(parseFloat(v))}
            size="sm"
            className="w-full grid grid-cols-5"
            itemClassName="min-w-0 !px-1 sm:!px-3 text-[11px] sm:text-xs tabular-nums"
            options={[
              { value: '0.5', label: '0.5x' },
              { value: '0.75', label: '0.75x' },
              { value: '1', label: '1.0x' },
              { value: '1.25', label: '1.25x' },
              { value: '1.5', label: '1.5x' },
            ]}
          />
        </div>
      </GlassCard>

      {/* Danger Zone with Liquid Glass AlertDialog */}
      <GlassCard className="p-4 sm:p-6 space-y-4">
        <div className="space-y-1">
          <h3 className="text-sm font-extrabold text-rose-600 dark:text-rose-400 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" />
            学習データの初期化
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            この操作は取り消せません。学習ポイント、継続日数、単語ごとの正答率を含む記録が初期化されます（自分で追加したStage 5の単語は保持されます）。
          </p>
        </div>

        {showStatus && (
          <p className="text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/12 p-3 rounded-xl border border-emerald-500/25">
            {showStatus}
          </p>
        )}

        <GlassDialog alert>
          <GlassDialogTrigger asChild>
            <GlassButton
              id="danger-zone-reset-btn"
              material="tinted"
              icon={<RotateCcw className="w-3.5 h-3.5" />}
              iconPosition="start"
              className="w-full bg-rose-600 dark:bg-rose-500 text-white"
            >
              {t.resetProgress}
            </GlassButton>
          </GlassDialogTrigger>

          <GlassDialogContent>
            <GlassDialogIcon className="text-rose-500">
              <AlertTriangle className="w-6 h-6" />
            </GlassDialogIcon>
            <GlassDialogTitle>学習進捗をリセットしますか？</GlassDialogTitle>
            <GlassDialogDescription>
              これまでのXP、連続日数、単語ごとの正答履歴が消去されます（自分で追加した単語は残ります）。この操作は元に戻せません。
            </GlassDialogDescription>
            <GlassDialogFooter>
              <GlassDialogClose variant="quiet">キャンセル</GlassDialogClose>
              <GlassDialogClose variant="destructive" onClick={handleConfirmReset}>
                初期化する
              </GlassDialogClose>
            </GlassDialogFooter>
          </GlassDialogContent>
        </GlassDialog>
      </GlassCard>
    </div>
  );
};
