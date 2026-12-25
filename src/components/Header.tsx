/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useRef } from 'react';
import type { User } from 'firebase/auth';
import { Sun, Moon, Languages, UserCircle2, Cloud, AlertCircle } from 'lucide-react';
import { AppLanguage, AppTranslation } from '../types';
import { GlassCard } from './liquid-glass/glass-card';
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator } from './liquid-glass/glass-button-group';

interface HeaderProps {
  language: AppLanguage;
  setLanguage: (lang: AppLanguage) => void;
  darkMode: boolean;
  setDarkMode: (val: boolean) => void;
  authUser?: User | null;
  cloudSyncStatus?: 'idle' | 'syncing' | 'synced' | 'error';
  onOpenAccountModal?: () => void;
  onSecretAdminTrigger?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  language,
  setLanguage,
  darkMode,
  setDarkMode,
  authUser,
  cloudSyncStatus = 'idle',
  onOpenAccountModal,
  onSecretAdminTrigger,
}) => {
  const logoClickCountRef = useRef<number>(0);
  const logoResetTimerRef = useRef<number | null>(null);

  const handleLogoTap = () => {
    logoClickCountRef.current += 1;
    if (logoResetTimerRef.current) {
      window.clearTimeout(logoResetTimerRef.current);
    }
    if (logoClickCountRef.current >= 5) {
      logoClickCountRef.current = 0;
      logoResetTimerRef.current = null;
      onSecretAdminTrigger?.();
      return;
    }
    logoResetTimerRef.current = window.setTimeout(() => {
      logoClickCountRef.current = 0;
      logoResetTimerRef.current = null;
    }, 3000);
  };

  const isJa = language === AppLanguage.JA;

  return (
    <header className="sticky top-2 sm:top-3 z-40 w-full max-w-full px-2 sm:px-6 pointer-events-none flex justify-between items-center gap-1 sm:gap-2">
      <div className="pointer-events-auto flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1 sm:flex-initial">
        <GlassCard
          blur={6}
          tint={0.72}
          onClick={handleLogoTap}
          className="rounded-full px-2 sm:px-3.5 h-9 sm:h-10 inline-flex items-center gap-1.5 sm:gap-2 min-w-0 max-w-full sm:max-w-none shrink select-none cursor-pointer"
        >
          <span className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-[#007AFF] flex items-center justify-center font-extrabold text-white text-[11px] sm:text-xs shrink-0 select-none">
            S
          </span>
          <span
            id="app-title-header"
            className="text-[11px] sm:text-sm font-bold tracking-tight text-slate-900 dark:text-white truncate"
          >
            {isJa ? 'システム英単語' : 'System Vocab'}
          </span>
        </GlassCard>
      </div>

      <div className="pointer-events-auto shrink-0 max-w-full">
        <GlassButtonGroup size="md" material="clear" aria-label="Quick settings" className="shrink-0 max-w-full">
          {onOpenAccountModal && (
            <>
              <GlassButtonGroupItem
                id="header-account-btn"
                onClick={onOpenAccountModal}
                aria-label={isJa ? 'アカウントと端末同期' : 'Account & Cloud Sync'}
                title={
                  authUser?.email
                    ? `${authUser.email}`
                    : isJa
                      ? 'アカウント登録・ログイン'
                      : 'Sign Up / Sign In'
                }
                className="!h-7 sm:!h-8 !px-1.5 sm:!px-3 !gap-1 sm:!gap-1.5"
              >
                {authUser ? (
                  authUser.emailVerified ? (
                    <>
                      <Cloud
                        className={`w-3.5 h-3.5 ${
                          cloudSyncStatus === 'syncing'
                            ? 'text-[#007AFF] animate-pulse'
                            : 'text-emerald-500'
                        }`}
                      />
                      <span className="text-[10.5px] sm:text-xs font-bold text-emerald-700 dark:text-emerald-300">
                        {isJa ? '同期中' : 'Synced'}
                      </span>
                    </>
                  ) : (
                    <>
                      <AlertCircle className="w-3.5 h-3.5 text-amber-500" />
                      <span className="text-[10.5px] sm:text-xs font-bold text-amber-600 dark:text-amber-300">
                        {isJa ? '未認証' : 'Verify'}
                      </span>
                    </>
                  )
                ) : (
                  <>
                    <UserCircle2 className="w-3.5 h-3.5 text-[#007AFF] dark:text-[#60A5FA]" />
                    <span className="text-[10.5px] sm:text-xs font-bold">
                      {isJa ? 'ログイン' : 'Sign In'}
                    </span>
                  </>
                )}
              </GlassButtonGroupItem>

              <GlassButtonGroupSeparator />
            </>
          )}

          <GlassButtonGroupItem
            id="language-switch-btn"
            onClick={() => setLanguage(language === AppLanguage.JA ? AppLanguage.EN : AppLanguage.JA)}
            aria-label="Switch Language"
            title="Switch Language"
            className="!h-7 sm:!h-8 !px-1.5 sm:!px-3 !gap-1 sm:!gap-1.5"
          >
            <Languages className="w-3.5 h-3.5" />
            <span className="text-[10.5px] sm:text-xs font-bold">
              {language === AppLanguage.JA ? 'JA' : 'EN'}
            </span>
          </GlassButtonGroupItem>

          <GlassButtonGroupSeparator />

          <GlassButtonGroupItem
            id="dark-mode-switch-btn"
            onClick={() => setDarkMode(!darkMode)}
            aria-label="Toggle Visual Theme"
            title="Toggle Visual Theme"
            className="!h-7 sm:!h-8 !min-w-7 !px-1.5 sm:!px-3"
          >
            {darkMode ? (
              <Sun className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-400" />
            ) : (
              <Moon className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-slate-700" />
            )}
          </GlassButtonGroupItem>
        </GlassButtonGroup>
      </div>
    </header>
  );
};

// Keep AppTranslation referenced cleanly if callers pass t
export type { AppTranslation };
