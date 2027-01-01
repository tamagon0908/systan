/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Download,
  Smartphone,
  CheckCircle2,
  WifiOff,
  Wifi,
  Share,
  PlusSquare,
  X,
  MonitorSmartphone,
} from 'lucide-react';
import { AppLanguage } from '../types';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { GlassCard } from './liquid-glass/glass-card';
import { GlassButton } from './liquid-glass/glass-button';
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from './liquid-glass/glass-dialog';

interface PWAInstallCardProps {
  language: AppLanguage;
}

export const PWAInstallCard: React.FC<PWAInstallCardProps> = ({ language }) => {
  const isJa = language === AppLanguage.JA;
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [guideOpen, setGuideOpen] = useState(false);

  return (
    <>
      <GlassCard className="p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 sm:gap-3 pb-3 border-b border-slate-900/10 dark:border-white/10">
          <div className="min-w-0 flex-1">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <MonitorSmartphone className="w-5 h-5 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
              <span>{isJa ? 'アプリインストール・オフライン学習' : 'App Install & Offline Study'}</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
              {isJa
                ? 'ホーム画面やデスクトップに追加すると、ブラウザの枠なしでアプリのように起動でき、オフライン環境でも単語テストや単語帳が使えます。'
                : 'Install this app to your home screen or desktop to launch without browser chrome and study quizzes or flashcards even offline.'}
            </p>
          </div>
          {isInstalled && (
            <span className="self-start inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {isJa ? 'インストール済み' : 'Installed'}
            </span>
          )}
        </div>

        {isInstalled ? (
          <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              {isJa
                ? 'アプリモードで動作中です。オフライン時でも保存済みデータで学習できます。'
                : 'Running in standalone app mode. Cached data is ready for offline study.'}
            </span>
          </p>
        ) : (
          <div className="flex flex-col sm:flex-row flex-wrap gap-2">
            {isInstallable ? (
              <GlassButton
                id="pwa-install-btn"
                type="button"
                material="tinted"
                size="md"
                onClick={() => void install()}
                icon={<Download className="w-4 h-4" />}
                iconPosition="start"
                className="w-full sm:w-auto bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                {isJa ? 'アプリをインストール' : 'Install App'}
              </GlassButton>
            ) : (
              <GlassButton
                id="pwa-install-guide-btn"
                type="button"
                material="tinted"
                size="md"
                onClick={() => setGuideOpen(true)}
                icon={<Smartphone className="w-4 h-4" />}
                iconPosition="start"
                className="w-full sm:w-auto bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                {isIOS
                  ? isJa
                    ? 'ホーム画面に追加する方法'
                    : 'Add to Home Screen'
                  : isJa
                    ? 'インストール手順を見る'
                    : 'How to Install'}
              </GlassButton>
            )}
            {isInstallable && (
              <GlassButton
                type="button"
                material="clear"
                size="md"
                onClick={() => setGuideOpen(true)}
                className="w-full sm:w-auto"
              >
                {isJa ? '他の端末での手順' : 'Other Devices'}
              </GlassButton>
            )}
          </div>
        )}
      </GlassCard>

      <GlassDialog open={guideOpen} onOpenChange={setGuideOpen}>
        <GlassDialogContent>
          <GlassDialogIcon className="text-[#007AFF] dark:text-[#60A5FA]">
            <Smartphone />
          </GlassDialogIcon>
          <GlassDialogTitle>
            {isIOS
              ? isJa
                ? 'iPhone / iPad で追加する'
                : 'Install on iPhone / iPad'
              : isJa
                ? 'アプリをインストールする手順'
                : 'How to Install This App'}
          </GlassDialogTitle>
          <GlassDialogDescription>
            {isIOS
              ? isJa
                ? 'Safari の共有メニューからホーム画面に追加できます。'
                : 'Use Safari’s Share menu to add this app to your Home Screen.'
              : isJa
                ? 'お使いのブラウザから数秒でホーム画面やデスクトップに追加できます。'
                : 'Add this app to your home screen or desktop directly from your browser.'}
          </GlassDialogDescription>

          <div className="space-y-3 text-xs sm:text-sm text-slate-700 dark:text-slate-200 leading-relaxed">
            {isIOS ? (
              <ol className="space-y-2.5 list-decimal list-inside">
                <li>
                  {isJa ? 'Safari 下部（または上部）の ' : 'Tap the '}
                  <span className="inline-flex items-center gap-1 font-bold text-[#007AFF] dark:text-[#60A5FA]">
                    <Share className="w-3.5 h-3.5" />
                    {isJa ? '共有' : 'Share'}
                  </span>
                  {isJa ? ' ボタンをタップします。' : ' button in Safari.'}
                </li>
                <li>
                  {isJa ? '下にスクロールして ' : 'Scroll down and tap '}
                  <span className="inline-flex items-center gap-1 font-bold">
                    <PlusSquare className="w-3.5 h-3.5" />
                    {isJa ? 'ホーム画面に追加' : 'Add to Home Screen'}
                  </span>
                  {isJa ? ' を選びます。' : '.'}
                </li>
                <li>
                  {isJa
                    ? '右上の「追加」をタップするとアイコンが作成されます。'
                    : 'Tap Add in the top corner to finish.'}
                </li>
              </ol>
            ) : (
              <div className="space-y-2.5">
                <p>
                  <strong className="text-slate-900 dark:text-white">
                    {isJa ? 'PC (Chrome / Edge): ' : 'Desktop (Chrome / Edge): '}
                  </strong>
                  {isJa
                    ? 'アドレスバー右端のインストールアイコンをクリックし、「インストール」を選択します。'
                    : 'Click the install icon at the right side of the address bar and confirm.'}
                </p>
                <p>
                  <strong className="text-slate-900 dark:text-white">
                    {isJa ? 'Android (Chrome): ' : 'Android (Chrome): '}
                  </strong>
                  {isJa
                    ? '右上のメニュー「⋮」から「アプリをインストール」または「ホーム画面に追加」を選びます。'
                    : 'Open the browser menu (⋮) and choose “Install app” or “Add to Home screen”.'}
                </p>
                <p>
                  <strong className="text-slate-900 dark:text-white">
                    {isJa ? 'iPhone / iPad (Safari): ' : 'iPhone / iPad (Safari): '}
                  </strong>
                  {isJa
                    ? '共有ボタン →「ホーム画面に追加」をタップします。'
                    : 'Tap Share → “Add to Home Screen”.'}
                </p>
              </div>
            )}
          </div>

          <GlassDialogFooter>
            <GlassDialogClose type="button" className="px-4 text-sm">
              {isJa ? '閉じる' : 'Close'}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
};

interface PWAInstallBannerProps {
  language: AppLanguage;
}

export const PWAInstallBanner: React.FC<PWAInstallBannerProps> = ({ language }) => {
  const isJa = language === AppLanguage.JA;
  const { isInstallable, isInstalled, isBannerDismissed, install, dismissBanner } = usePWAInstall();

  if (isInstalled || !isInstallable || isBannerDismissed) {
    return null;
  }

  return (
    <div
      role="region"
      aria-label={isJa ? 'アプリのインストール案内' : 'Install app prompt'}
      className="fixed left-3 right-3 sm:left-4 sm:right-auto bottom-[4.75rem] md:bottom-6 z-40 sm:max-w-sm"
    >
      <div className="rounded-2xl border border-slate-900/10 dark:border-white/20 bg-white/92 dark:bg-[#1e293b]/92 backdrop-blur-xl shadow-lg px-3.5 py-2.5 flex items-center gap-3">
        <img
          src="/pwa-192x192.png"
          alt=""
          width={36}
          height={36}
          className="w-9 h-9 rounded-xl shrink-0 shadow-xs"
        />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
            {isJa ? 'アプリとして追加' : 'Install App'}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
            {isJa ? 'オフラインでもすぐ学習できます' : 'Fast launch & offline study'}
          </p>
        </div>
        <GlassButton
          id="pwa-banner-install-btn"
          type="button"
          size="sm"
          material="tinted"
          onClick={() => void install()}
          className="shrink-0 bg-[#007AFF] dark:bg-[#0A84FF] text-white text-xs"
        >
          {isJa ? '追加' : 'Install'}
        </GlassButton>
        <button
          type="button"
          onClick={dismissBanner}
          aria-label={isJa ? '案内を閉じる' : 'Dismiss'}
          className="p-1 rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};

interface OfflineIndicatorProps {
  language: AppLanguage;
}

const ONLINE_TOAST_OPTICS = {
  borderColor: '#10b981',
  borderAlpha: 0.45,
  borderWidth: 1,
  dark: {
    tintColor: '#064e3b',
    tint: 0.68,
    borderColor: '#34d399',
    borderAlpha: 0.45,
  },
};

const OFFLINE_TOAST_OPTICS = {
  borderColor: '#f59e0b',
  borderAlpha: 0.48,
  borderWidth: 1,
  dark: {
    tintColor: '#451a03',
    tint: 0.72,
    borderColor: '#fbbf24',
    borderAlpha: 0.45,
  },
};

export const OfflineIndicator: React.FC<OfflineIndicatorProps> = ({ language }) => {
  const isJa = language === AppLanguage.JA;
  const { isOnline, justReconnected, showOfflineBanner } = useOnlineStatus();

  const isVisible = (!isOnline && showOfflineBanner) || (isOnline && justReconnected);
  const statusKey = isOnline ? 'online' : 'offline';

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed left-1/2 -translate-x-1/2 top-14 sm:top-16 z-50 pointer-events-none max-w-[min(92vw,26rem)]"
    >
      <AnimatePresence mode="wait">
        {isVisible && (
          <motion.div
            key={statusKey}
            initial={{ opacity: 0, y: -14, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.94 }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
          >
            <GlassCard
              material="clear"
              live
              blur={14}
              tint={0.78}
              optics={isOnline ? ONLINE_TOAST_OPTICS : OFFLINE_TOAST_OPTICS}
              className="rounded-full px-3.5 py-2 inline-flex items-center gap-2 text-xs font-bold whitespace-nowrap"
            >
              {isOnline ? (
                <>
                  <span className="w-5 h-5 rounded-full bg-emerald-500/18 dark:bg-emerald-400/20 inline-flex items-center justify-center shrink-0">
                    <Wifi className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-300" aria-hidden="true" />
                  </span>
                  <span className="text-emerald-800 dark:text-emerald-100">
                    {isJa ? 'オンラインに復帰しました' : 'Back online'}
                  </span>
                </>
              ) : (
                <>
                  <span className="w-5 h-5 rounded-full bg-amber-500/18 dark:bg-amber-400/20 inline-flex items-center justify-center shrink-0">
                    <WifiOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-300" aria-hidden="true" />
                  </span>
                  <span className="text-amber-900 dark:text-amber-100">
                    {isJa ? 'オフライン — 保存済みデータで学習中' : 'Offline — Using cached data'}
                  </span>
                </>
              )}
            </GlassCard>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
