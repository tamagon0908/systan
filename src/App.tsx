/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, startTransition } from 'react';
import type { User } from 'firebase/auth';
import { Lock, AlertCircle, Loader2, Ban, RefreshCw, LogOut } from 'lucide-react';
import { Word, UserStats, AppTab, AppLanguage, SyncStatus, QuizType, CommunityWordbookPayload, GlobalWordStatsMap, AccountBanStatus } from './types';
import { Header } from './components/Header';
import { BottomNav } from './components/BottomNav';
import { useFullscreen } from './hooks/useFullscreen';
import { WordListTab } from './components/WordListTab';
import { QuizTab } from './components/QuizTab';
import { BattleTab } from './components/BattleTab';
import { StatsTab, type StatsSubTab } from './components/StatsTab';
import { SettingsTab } from './components/SettingsTab';
import { AdminDashboard } from './components/AdminDashboard';
import { AccountModal, type AccountModalInitialMode } from './components/AccountModal';
import { OfflineIndicator, PWAInstallBanner } from './components/PWAControls';
import { SYSTEM_WORDS } from './data/wordsList';
import { TRANSLATIONS } from './data/translations';
import {
  computeNextSM2,
  getTodayDateStr,
  incrementTodayReviewCount,
} from './lib/spacedRepetition';
import { GlassStyles } from './components/liquid-glass/glass-layer';
import { GlassCard } from './components/liquid-glass/glass-card';
import { setGlassAnimationSpeed, setGlassSolidMode } from './components/liquid-glass/engine';
import { GlassButton } from './components/liquid-glass/glass-button';
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from './components/liquid-glass/glass-dialog';
import {
  subscribeToAuth,
  signOutAccount,
  initializeUserCloudDoc,
  saveUserCloudDoc,
  subscribeUserCloudDoc,
  serializeCloudFingerprint,
  sanitizeCustomWords,
  mergeCustomWordLists,
  sanitizeStatsForCloud,
  mergeStatsForCloudSignIn,
  upsertLeaderboardEntry,
  deleteLeaderboardEntry,
  fetchAccountBanStatus,
  syncAnalyticsToServer,
  fetchCommunityWordbookFromCloud,
  saveCommunityWordbookToCloud,
  saveWordProgressBackupToCloud,
  fetchGlobalWordStatsFromCloud,
  rebuildGlobalWordStatsFromAllBackups,
  formatFriendlyErrorMessage,
  type ClientQuizAttemptPayload,
  type UserPreferences,
} from './lib/firebase';
import {
  applyOwnProgressFloorToGlobalStats,
  hasCommunityWordbookContent,
  isVerifiedAdminUser,
  mergeCommunityWordbooks,
  mergeGlobalWordStatsMaps,
  serializeWordProgressFingerprint,
} from './lib/communitySync';
import { importFromLegacyEmailAccount, importFromLegacyGoogleAccount } from './lib/legacyImport';
import {
  countMasteredWords,
  createLocalBackupPayload,
  getStoredNickname,
  parseLocalBackupPayload,
  setStoredNickname,
} from './lib/localClient';
import {
  detectAbnormalSprintRun,
  isAbnormalStandardQuizRun,
  sanitizeStatsWithAnomalyCleanup,
} from './lib/anomalyDetector';

// Dynamic helper converting baseline sequential IDs to the custom Stages
// 1 ~ 600 : stage 1
// 601 ~ 1200 : stage 2
// 1201 ~ 1700 : stage 3
// 1701 ~ 2027 : stage 4
const getStageForWordId = (id: number): number => {
  if (id <= 600) return 1;
  if (id <= 1200) return 2;
  if (id <= 1700) return 3;
  return 4;
};

const MAPPED_STAGE_WORDS: Word[] = SYSTEM_WORDS.map((w) => ({
  ...w,
  chapter: getStageForWordId(w.id),
}));

const createFreshStats = (): UserStats => ({
  solvedQuizzesCount: 0,
  correctAnswersCount: 0,
  totalAnswersCount: 0,
  streakDays: 1,
  lastStudyDate: '',
  pointsXP: 100,
  badgedIds: [],
  lastBonusClaimedDate: '',
  viewedWordsCount: 0,
  wordProgress: {},
  xpHistory: {},
  studyTimeHistory: {},
  favoriteWordIds: [],
  bestSprintScore: 0,
  sprintRunsCount: 0,
  sprintCorrectTotal: 0,
  sprintAnswersTotal: 0,
  sprintLastScore: 0,
  jpToEnCorrect: 0,
  jpToEnTotal: 0,
  enToJpCorrect: 0,
  enToJpTotal: 0,
  customWords: [],
});

const USER_STATS_STORAGE_KEY = 'system_vocab_user_stats';
const CUSTOM_WORDS_BACKUP_KEY = 'system_vocab_custom_words_backup';

const stripControlChars = (val: string): string =>
  val.replace(/[\u0000-\u001F\u007F]/g, '').trim();

const readCustomWordsBackup = (): Word[] => {
  try {
    const raw = localStorage.getItem(CUSTOM_WORDS_BACKUP_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return sanitizeCustomWords(parsed);
  } catch {
    return [];
  }
};

const persistStatsLocally = (nextStats: UserStats, syncBackup = false): void => {
  try {
    localStorage.setItem(USER_STATS_STORAGE_KEY, JSON.stringify(nextStats));
  } catch {
    // Ignore storage quota errors
  }
  const customList = Array.isArray(nextStats.customWords) ? nextStats.customWords : [];
  if (syncBackup || customList.length > 0) {
    try {
      localStorage.setItem(CUSTOM_WORDS_BACKUP_KEY, JSON.stringify(customList));
    } catch {
      // Ignore storage quota errors
    }
  }
};

export default function App() {
  const [anomalyCleanedNotice, setAnomalyCleanedNotice] = useState<string>('');
  const [stats, setStats] = useState<UserStats>(() => {
    const backupCustomWords = readCustomWordsBackup();
    const saved = localStorage.getItem(USER_STATS_STORAGE_KEY);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        const parsedCustomWords = Array.isArray(parsed.customWords)
          ? sanitizeCustomWords(parsed.customWords)
          : [];
        const rawRestored: UserStats = {
          ...createFreshStats(),
          ...parsed,
          wordProgress: parsed.wordProgress || {},
          xpHistory: parsed.xpHistory || {},
          studyTimeHistory: parsed.studyTimeHistory || {},
          favoriteWordIds: parsed.favoriteWordIds || [],
          customWords: mergeCustomWordLists(parsedCustomWords, backupCustomWords),
        };
        const cleaned = sanitizeStatsWithAnomalyCleanup(rawRestored);
        if (cleaned.changed) {
          persistStatsLocally(cleaned.stats, true);
        }
        return cleaned.stats;
      } catch {
        // Fallback
      }
    }
    return {
      ...createFreshStats(),
      customWords: backupCustomWords,
    };
  });

  const [nickname, setNickname] = useState<string>(() => {
    const stored = getStoredNickname();
    if (stored) return stored;
    try {
      const legacyBattleName = localStorage.getItem('system_vocab_battle_name');
      if (legacyBattleName && legacyBattleName.trim() && legacyBattleName.trim() !== 'プレイヤー' && legacyBattleName.trim() !== 'Player') {
        return setStoredNickname(legacyBattleName);
      }
    } catch {
      // Ignore storage errors
    }
    return '';
  });

  const [language, setLanguage] = useState<AppLanguage>(() => {
    const saved = localStorage.getItem('system_vocab_language');
    return (saved as AppLanguage) || AppLanguage.JA;
  });

  const {
    isFullscreen,
    notice: fullscreenNotice,
    clearNotice: clearFullscreenNotice,
    toggleFullscreen,
  } = useFullscreen(language === AppLanguage.JA);

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    const saved = localStorage.getItem('system_vocab_dark_mode');
    return saved ? saved === 'true' : true;
  });

  const [brightness, setBrightness] = useState<number>(() => {
    const saved = localStorage.getItem('system_vocab_brightness');
    const parsed = saved ? parseFloat(saved) : 100;
    return Number.isFinite(parsed) ? Math.min(120, Math.max(50, parsed)) : 100;
  });

  const [animationSpeed, setAnimationSpeed] = useState<number>(() => {
    const saved = localStorage.getItem('system_vocab_animation_speed');
    const parsed = saved ? parseFloat(saved) : 100;
    return Number.isFinite(parsed) ? Math.min(200, Math.max(40, parsed)) : 100;
  });

  const [audioSpeed, setAudioSpeed] = useState<number>(() => {
    const saved = localStorage.getItem('system_vocab_audio_speed');
    return saved ? parseFloat(saved) : 1.0;
  });

  const [audioEnabled, setAudioEnabled] = useState<boolean>(() => {
    const saved = localStorage.getItem('system_vocab_audio_enabled');
    return saved ? saved === 'true' : true;
  });

  const [hideFromLeaderboard, setHideFromLeaderboard] = useState<boolean>(() => {
    return localStorage.getItem('system_vocab_hide_from_leaderboard') === 'true';
  });

  const [solidGlass, setSolidGlass] = useState<boolean>(() => {
    return localStorage.getItem('system_vocab_solid_glass') === 'true';
  });

  const [globalWordStats, setGlobalWordStats] = useState<GlobalWordStatsMap>({});
  const pendingWordStatsRef = useRef<Array<{ wordId: number; isCorrect: boolean }>>([]);
  const wordStatsFlushTimerRef = useRef<number | null>(null);

  // Firebase Auth & Sync state
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [authLoading, setAuthLoading] = useState<boolean>(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('idle');
  const [lastSyncedAt, setLastSyncedAt] = useState<string>('');
  const [syncErrorMessage, setSyncErrorMessage] = useState<string>('');
  const [cloudReady, setCloudReady] = useState<boolean>(false);
  const [banStatus, setBanStatus] = useState<AccountBanStatus | null>(null);
  const [checkingBanStatus, setCheckingBanStatus] = useState<boolean>(false);
  const [syncRetryNonce, setSyncRetryNonce] = useState<number>(0);
  const [accountModalOpen, setAccountModalOpen] = useState<boolean>(false);
  const [accountModalMode, setAccountModalMode] = useState<AccountModalInitialMode>('register');

  const latestDataRef = useRef<{ stats: UserStats; preferences: UserPreferences }>({
    stats,
    preferences: {
      language,
      darkMode,
      brightness,
      animationSpeed,
      audioSpeed,
      audioEnabled,
      hideFromLeaderboard,
      solidGlass,
      nickname,
    },
  });
  latestDataRef.current = {
    stats,
    preferences: {
      language,
      darkMode,
      brightness,
      animationSpeed,
      audioSpeed,
      audioEnabled,
      hideFromLeaderboard,
      solidGlass,
      nickname,
    },
  };

  const lastSyncedFingerprintRef = useRef<string>('');
  const applyingRemoteRef = useRef<boolean>(false);
  const syncTimerRef = useRef<number | null>(null);
  const cloudRetryTimerRef = useRef<number | null>(null);
  const isCloudSavingRef = useRef<boolean>(false);
  const pendingDeletedCustomIdsRef = useRef<Set<number>>(new Set());
  const lastWordProgressFpRef = useRef<string>('');
  const adminAutoRebuildUidRef = useRef<string>('');
  const communityWordbookRef = useRef<CommunityWordbookPayload>({
    additions: [],
    overrides: {},
    updatedAt: '',
  });

  const [currentTab, setCurrentTab] = useState<AppTab>(AppTab.QUIZ);
  const [renderedTab, setRenderedTab] = useState<AppTab>(AppTab.QUIZ);
  const [statsSubTab, setStatsSubTab] = useState<StatsSubTab>('overview');

  // Secret Admin Console state (memory-only, activated via 5 clicks on top-left logo)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [showAdminScreen, setShowAdminScreen] = useState<boolean>(false);
  const [showAdminPrompt, setShowAdminPrompt] = useState<boolean>(false);
  const [adminPasswordInput, setAdminPasswordInput] = useState<string>('');
  const [adminLoginError, setAdminLoginError] = useState<string>('');
  const [adminLoginLoading, setAdminLoginLoading] = useState<boolean>(false);
  const adminPasswordRef = useRef<HTMLInputElement>(null);

  const [communityWordbook, setCommunityWordbook] = useState<CommunityWordbookPayload>(() => {
    const saved = localStorage.getItem('system_vocab_community_wordbook');
    if (saved) {
      try {
        const parsed = JSON.parse(saved) as Partial<CommunityWordbookPayload>;
        return {
          additions: Array.isArray(parsed.additions) ? parsed.additions : [],
          overrides: parsed.overrides && typeof parsed.overrides === 'object' ? parsed.overrides : {},
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
        };
      } catch {
        // Fallback
      }
    }
    return { additions: [], overrides: {}, updatedAt: '' };
  });

  useEffect(() => {
    communityWordbookRef.current = communityWordbook;
  }, [communityWordbook]);

  const persistCommunityWordbookState = useCallback((next: CommunityWordbookPayload) => {
    communityWordbookRef.current = next;
    setCommunityWordbook(next);
    try {
      localStorage.setItem('system_vocab_community_wordbook', JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  // Load & merge community wordbook from BOTH durable Firestore AND server cache.
  // Never lets an empty/reset server payload overwrite approved overrides/additions.
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      fetch('/api/wordbook/community')
        .then((res) => (res.ok ? (res.json() as Promise<CommunityWordbookPayload>) : null))
        .catch(() => null),
      fetchCommunityWordbookFromCloud().catch(() => null),
    ]).then(([serverData, cloudData]) => {
      if (cancelled) return;
      if (!serverData && !cloudData) return;
      const mergedWithLocal = mergeCommunityWordbooks(communityWordbookRef.current, serverData);
      const mergedAll = mergeCommunityWordbooks(mergedWithLocal, cloudData);
      if (
        hasCommunityWordbookContent(mergedAll) ||
        !hasCommunityWordbookContent(communityWordbookRef.current)
      ) {
        persistCommunityWordbookState(mergedAll);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [persistCommunityWordbookState]);

  const handleCommunityWordbookUpdated = useCallback(
    (next: CommunityWordbookPayload) => {
      const merged = mergeCommunityWordbooks(communityWordbookRef.current, next);
      persistCommunityWordbookState(merged);
      if (isVerifiedAdminUser(user) && user) {
        void saveCommunityWordbookToCloud(user, merged);
      }
    },
    [persistCommunityWordbookState, user]
  );

  const [visitedTabs, setVisitedTabs] = useState<{
    [AppTab.QUIZ]: boolean;
    [AppTab.BATTLE]: boolean;
    [AppTab.WORDBOOK]: boolean;
  }>({
    [AppTab.QUIZ]: true,
    [AppTab.BATTLE]: false,
    [AppTab.WORDBOOK]: false,
  });

  useEffect(() => {
    if (showAdminPrompt) {
      const id = window.setTimeout(() => adminPasswordRef.current?.focus(), 80);
      return () => window.clearTimeout(id);
    }
  }, [showAdminPrompt]);

  const refreshGlobalWordStats = useCallback(async () => {
    try {
      const [serverRes, cloudSnap] = await Promise.all([
        fetch('/api/word-stats')
          .then((res) => (res.ok ? (res.json() as Promise<{ stats?: GlobalWordStatsMap }>) : null))
          .catch(() => null),
        fetchGlobalWordStatsFromCloud().catch(() => null),
      ]);
      const serverStats = serverRes?.stats && typeof serverRes.stats === 'object' ? serverRes.stats : null;
      const cloudStats = cloudSnap?.stats && typeof cloudSnap.stats === 'object' ? cloudSnap.stats : null;
      if (!serverStats && !cloudStats) return;
      setGlobalWordStats((prev) => {
        const mergedRemote = mergeGlobalWordStatsMaps(serverStats, cloudStats);
        return mergeGlobalWordStatsMaps(prev, mergedRemote);
      });
    } catch {
      // Ignore transient network failures
    }
  }, []);

  const flushWordStatsBatch = useCallback((useKeepalive = false) => {
    if (wordStatsFlushTimerRef.current !== null) {
      window.clearTimeout(wordStatsFlushTimerRef.current);
      wordStatsFlushTimerRef.current = null;
    }
    const queue = pendingWordStatsRef.current;
    if (queue.length === 0) return;

    const batch = queue.splice(0, 100);
    void fetch('/api/word-stats/record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: batch }),
      keepalive: useKeepalive,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { updated?: GlobalWordStatsMap } | null) => {
        if (data && data.updated && typeof data.updated === 'object') {
          setGlobalWordStats((prev) => ({ ...prev, ...data.updated }));
        }
        if (pendingWordStatsRef.current.length > 0 && !useKeepalive) {
          flushWordStatsBatch(false);
        }
      })
      .catch(() => {
        // Re-queue failed batch up to limit
        if (pendingWordStatsRef.current.length < 200) {
          pendingWordStatsRef.current.unshift(...batch);
        }
      });
  }, []);

  useEffect(() => {
    void refreshGlobalWordStats();
  }, [refreshGlobalWordStats]);

  // Verified admin auto-hydration: keep durable Firestore communityWordbook & globalWordStats
  // in sync across container rebuilds and all user backups (runs once per session).
  useEffect(() => {
    if (!authReady || !user || !isVerifiedAdminUser(user)) return;
    if (adminAutoRebuildUidRef.current === user.uid) return;
    adminAutoRebuildUidRef.current = user.uid;

    let cancelled = false;
    void (async () => {
      try {
        // 1. Reconcile communityWordbook between local/server/Firestore
        const [serverWb, cloudWb] = await Promise.all([
          fetch('/api/wordbook/community')
            .then((r) => (r.ok ? (r.json() as Promise<CommunityWordbookPayload>) : null))
            .catch(() => null),
          fetchCommunityWordbookFromCloud().catch(() => null),
        ]);
        if (cancelled) return;
        const mergedWb = mergeCommunityWordbooks(
          mergeCommunityWordbooks(communityWordbookRef.current, serverWb),
          cloudWb
        );
        if (hasCommunityWordbookContent(mergedWb)) {
          persistCommunityWordbookState(mergedWb);
          const cloudCount =
            Object.keys(cloudWb?.overrides || {}).length + (cloudWb?.additions?.length || 0);
          const mergedCount =
            Object.keys(mergedWb.overrides).length + mergedWb.additions.length;
          if (!cloudWb || mergedCount > cloudCount || mergedWb.updatedAt > (cloudWb.updatedAt || '')) {
            await saveCommunityWordbookToCloud(user, mergedWb);
          }
          if (adminToken) {
            await fetch('/api/admin/wordbook/sync', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${adminToken}`,
              },
              body: JSON.stringify(mergedWb),
            }).catch(() => undefined);
          }
        }

        // 2. Rebuild accurate global word stats from ALL users' Firestore backups
        const rebuilt = await rebuildGlobalWordStatsFromAllBackups(user);
        if (cancelled) return;
        setGlobalWordStats((prev) => mergeGlobalWordStatsMaps(prev, rebuilt.stats));
        if (adminToken) {
          await fetch('/api/admin/word-stats/rebuild', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({
              stats: rebuilt.stats,
              userCount: rebuilt.userCount,
            }),
          }).catch(() => undefined);
        }
      } catch {
        // Silent background sync; admin can trigger manually in AdminDashboard
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, user, adminToken, persistCommunityWordbookState]);

  // Whenever admin unlocks AdminDashboard, immediately hydrate server.ts from durable Firestore
  useEffect(() => {
    if (!adminToken || !hasCommunityWordbookContent(communityWordbookRef.current)) return;
    void fetch('/api/admin/wordbook/sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify(communityWordbookRef.current),
    })
      .then((res) => (res.ok ? (res.json() as Promise<{ community?: CommunityWordbookPayload }>) : null))
      .then((data) => {
        if (data?.community) {
          const merged = mergeCommunityWordbooks(communityWordbookRef.current, data.community);
          persistCommunityWordbookState(merged);
        }
      })
      .catch(() => undefined);
  }, [adminToken, persistCommunityWordbookState]);

  useEffect(() => {
    const handleVisibilityOrExit = () => {
      if (document.visibilityState === 'hidden') {
        flushWordStatsBatch(true);
      }
    };
    const handlePageHide = () => {
      flushWordStatsBatch(true);
    };
    document.addEventListener('visibilitychange', handleVisibilityOrExit);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityOrExit);
      window.removeEventListener('pagehide', handlePageHide);
      flushWordStatsBatch(true);
    };
  }, [flushWordStatsBatch]);

  const handleTabChange = (nextTab: AppTab) => {
    setShowAdminScreen(false);
    setCurrentTab(nextTab);
    if (nextTab === AppTab.QUIZ || nextTab === AppTab.WORDBOOK || nextTab === AppTab.STATS) {
      void refreshGlobalWordStats();
    }
    startTransition(() => {
      setRenderedTab(nextTab);
      if (nextTab === AppTab.QUIZ || nextTab === AppTab.BATTLE || nextTab === AppTab.WORDBOOK) {
        setVisitedTabs((prev) => (prev[nextTab] ? prev : { ...prev, [nextTab]: true }));
      }
    });
  };

  const handleOpenLeaderboard = () => {
    setStatsSubTab('ranking');
    handleTabChange(AppTab.STATS);
  };

  const handleSecretAdminTrigger = () => {
    if (adminToken) {
      setShowAdminScreen(true);
      return;
    }
    setAdminPasswordInput('');
    setAdminLoginError('');
    setShowAdminPrompt(true);
  };

  const handleAdminPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminPasswordInput.trim() || adminLoginLoading) return;
    setAdminLoginLoading(true);
    setAdminLoginError('');
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: adminPasswordInput }),
      });
      if (res.status === 429) {
        setAdminLoginError('試行回数が上限に達しました。数分後にもう一度お試しください。');
        return;
      }
      if (!res.ok) {
        setAdminLoginError('パスワードが正しくありません。');
        return;
      }
      const data = (await res.json()) as { token?: string };
      if (!data.token) {
        setAdminLoginError('認証に失敗しました。');
        return;
      }
      setAdminToken(data.token);
      setAdminPasswordInput('');
      setAdminLoginError('');
      setShowAdminPrompt(false);
      setShowAdminScreen(true);
    } catch {
      setAdminLoginError('通信エラーが発生しました。');
    } finally {
      setAdminLoginLoading(false);
    }
  };

  const handleAdminLogout = () => {
    if (adminToken) {
      void fetch('/api/admin/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      }).catch(() => undefined);
    }
    setAdminToken(null);
    setShowAdminScreen(false);
  };

  useEffect(() => {
    persistStatsLocally(stats, false);
  }, [stats]);

  useEffect(() => {
    localStorage.setItem('system_vocab_language', language);
  }, [language]);

  useEffect(() => {
    localStorage.setItem('system_vocab_dark_mode', String(darkMode));
    if (darkMode) {
      document.documentElement.classList.add('dark');
      document.documentElement.dataset.theme = 'dark';
    } else {
      document.documentElement.classList.remove('dark');
      document.documentElement.dataset.theme = 'light';
    }
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', darkMode ? '#0f172a' : '#f2f5fa');
    }
  }, [darkMode]);

  useEffect(() => {
    localStorage.setItem('system_vocab_brightness', String(brightness));
  }, [brightness]);

  useEffect(() => {
    localStorage.setItem('system_vocab_animation_speed', String(animationSpeed));
    setGlassAnimationSpeed(animationSpeed / 100);
  }, [animationSpeed]);

  useEffect(() => {
    localStorage.setItem('system_vocab_audio_speed', String(audioSpeed));
  }, [audioSpeed]);

  useEffect(() => {
    localStorage.setItem('system_vocab_audio_enabled', String(audioEnabled));
    if (!audioEnabled && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, [audioEnabled]);

  useEffect(() => {
    localStorage.setItem('system_vocab_hide_from_leaderboard', String(hideFromLeaderboard));
  }, [hideFromLeaderboard]);

  useLayoutEffect(() => {
    localStorage.setItem('system_vocab_solid_glass', String(solidGlass));
    setGlassSolidMode(solidGlass);
  }, [solidGlass]);

  const applyRemotePayload = useCallback(
    (remote: { stats: UserStats; preferences: UserPreferences }, allowOverwrite = false) => {
      const remoteFp = serializeCloudFingerprint(remote.stats, remote.preferences);
      const currentSnapshot = latestDataRef.current;
      const localFp = serializeCloudFingerprint(currentSnapshot.stats, currentSnapshot.preferences);

      if (remoteFp === localFp) {
        lastSyncedFingerprintRef.current = remoteFp;
        pendingDeletedCustomIdsRef.current.clear();
        return;
      }

      const hasPendingLocalChanges =
        !allowOverwrite &&
        (syncTimerRef.current !== null ||
          isCloudSavingRef.current ||
          pendingDeletedCustomIdsRef.current.size > 0 ||
          (lastSyncedFingerprintRef.current !== '' && localFp !== lastSyncedFingerprintRef.current));

      if (hasPendingLocalChanges) {
        const mergedStats = mergeStatsForCloudSignIn(currentSnapshot.stats, remote.stats, {
          deletedCustomWordIds: pendingDeletedCustomIdsRef.current,
          preferLocalCustomEdits: true,
        });
        const currentCleanFp = JSON.stringify(sanitizeStatsForCloud(currentSnapshot.stats));
        const mergedCleanFp = JSON.stringify(sanitizeStatsForCloud(mergedStats));
        if (mergedCleanFp !== currentCleanFp) {
          latestDataRef.current.stats = mergedStats;
          persistStatsLocally(mergedStats, true);
          setStats(mergedStats);
        }
        return;
      }

      if (remoteFp === lastSyncedFingerprintRef.current) return;

      applyingRemoteRef.current = true;
      lastSyncedFingerprintRef.current = remoteFp;
      pendingDeletedCustomIdsRef.current.clear();
      latestDataRef.current = {
        stats: remote.stats,
        preferences: remote.preferences,
      };
      persistStatsLocally(remote.stats, true);
      setStats(remote.stats);
      setLanguage(remote.preferences.language);
      setDarkMode(remote.preferences.darkMode);
      setBrightness(remote.preferences.brightness);
      setAnimationSpeed(remote.preferences.animationSpeed);
      setAudioSpeed(remote.preferences.audioSpeed);
      setAudioEnabled(remote.preferences.audioEnabled);
      setHideFromLeaderboard(Boolean(remote.preferences.hideFromLeaderboard));
      if (typeof remote.preferences.solidGlass === 'boolean') {
        setSolidGlass(remote.preferences.solidGlass);
      }
      if (typeof remote.preferences.nickname === 'string' && remote.preferences.nickname.trim()) {
        const syncedNick = setStoredNickname(remote.preferences.nickname);
        setNickname(syncedNick);
      }
      window.setTimeout(() => {
        applyingRemoteRef.current = false;
      }, 0);
    },
    []
  );

  // Sync changes made in other open tabs without overwriting local custom words
  useEffect(() => {
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key !== USER_STATS_STORAGE_KEY || !e.newValue) return;
      try {
        const parsedNew = JSON.parse(e.newValue) as UserStats;
        let deletedInOtherTab = new Set<number>(pendingDeletedCustomIdsRef.current);
        if (e.oldValue) {
          try {
            const parsedOld = JSON.parse(e.oldValue) as UserStats;
            const newIds = new Set((parsedNew.customWords || []).map((w) => w.id));
            for (const oldWord of parsedOld.customWords || []) {
              if (!newIds.has(oldWord.id)) {
                deletedInOtherTab.add(oldWord.id);
              }
            }
          } catch {
            // Ignore malformed oldValue
          }
        }
        const merged = mergeStatsForCloudSignIn(latestDataRef.current.stats, parsedNew, {
          deletedCustomWordIds: deletedInOtherTab,
          preferLocalCustomEdits: false,
        });
        const currentFp = JSON.stringify(sanitizeStatsForCloud(latestDataRef.current.stats));
        const mergedFp = JSON.stringify(sanitizeStatsForCloud(merged));
        if (mergedFp !== currentFp) {
          latestDataRef.current.stats = merged;
          setStats(merged);
        }
      } catch {
        // Ignore malformed storage payload
      }
    };
    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, []);

  const handleBannedDetection = useCallback(
    (status: AccountBanStatus | null, targetUser: User | null) => {
      if (!status?.banned) return false;
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      if (cloudRetryTimerRef.current !== null) {
        window.clearTimeout(cloudRetryTimerRef.current);
        cloudRetryTimerRef.current = null;
      }
      setBanStatus(status);
      setCloudReady(false);
      setSyncStatus('error');
      setSyncErrorMessage(
        latestDataRef.current.preferences.language === AppLanguage.JA
          ? 'このアカウントは現在停止されています。'
          : 'This account has been suspended.'
      );
      if (targetUser && targetUser.emailVerified) {
        void deleteLeaderboardEntry(targetUser).catch(() => undefined);
      }
      return true;
    },
    []
  );

  const flushCloudSaveNow = useCallback(
    async (extra?: {
      sprintRun?: { score: number; answeredCount: number; quizType: QuizType };
      quizAttempt?: ClientQuizAttemptPayload;
      runAccuracy?: number;
      quizType?: QuizType;
      skipLeaderboard?: boolean;
      forceStatsWrite?: boolean;
      useKeepalive?: boolean;
    }) => {
      flushWordStatsBatch(Boolean(extra?.useKeepalive));

      if (
        !authReady ||
        !user ||
        !user.emailVerified ||
        !cloudReady ||
        applyingRemoteRef.current ||
        banStatus?.banned
      ) {
        return;
      }
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      if (cloudRetryTimerRef.current !== null) {
        window.clearTimeout(cloudRetryTimerRef.current);
        cloudRetryTimerRef.current = null;
      }

      const snapshot = latestDataRef.current;
      const fp = serializeCloudFingerprint(snapshot.stats, snapshot.preferences);
      const hasDocChanges = Boolean(extra?.forceStatsWrite) || fp !== lastSyncedFingerprintRef.current;
      const hasExtraAnalytics = Boolean(extra?.quizAttempt || extra?.sprintRun);

      if (!hasDocChanges && !hasExtraAnalytics) return;

      isCloudSavingRef.current = true;
      setSyncStatus('syncing');
      try {
        if (hasDocChanges) {
          await saveUserCloudDoc(user.uid, snapshot.stats, snapshot.preferences);
          lastSyncedFingerprintRef.current = fp;
          pendingDeletedCustomIdsRef.current.clear();
          const wpFp = serializeWordProgressFingerprint(snapshot.stats.wordProgress);
          if (wpFp && wpFp !== lastWordProgressFpRef.current) {
            lastWordProgressFpRef.current = wpFp;
            void saveWordProgressBackupToCloud(user, snapshot.stats.wordProgress);
          }
        }
        setSyncStatus('synced');
        setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
        setSyncErrorMessage('');
        void syncAnalyticsToServer(
          user,
          snapshot.stats,
          extra?.sprintRun,
          extra?.quizAttempt
        ).then((res) => {
          if (res?.banned) handleBannedDetection(res, user);
        });
        if (
          !extra?.skipLeaderboard &&
          !snapshot.preferences.hideFromLeaderboard &&
          (snapshot.stats.totalAnswersCount > 0 || (snapshot.stats.bestSprintScore || 0) > 0)
        ) {
          void upsertLeaderboardEntry(
            user,
            snapshot.stats,
            extra?.runAccuracy,
            extra?.quizType,
            snapshot.preferences.nickname
          ).catch(() => undefined);
        }
      } catch (err) {
        setSyncStatus('error');
        setSyncErrorMessage(formatFriendlyErrorMessage(err, snapshot.preferences.language));
      } finally {
        isCloudSavingRef.current = false;
      }
    },
    [authReady, user, cloudReady, banStatus?.banned, handleBannedDetection, flushWordStatsBatch]
  );

  // Auth listener
  useEffect(() => {
    const unsub = subscribeToAuth((nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setCloudReady(false);
        setBanStatus(null);
        setSyncStatus('idle');
        setLastSyncedAt('');
        setSyncErrorMessage('');
        lastSyncedFingerprintRef.current = '';
        pendingDeletedCustomIdsRef.current.clear();
      }
    });
    return () => unsub();
  }, []);

  // Firestore real-time cloud sync when signed in & verified
  useEffect(() => {
    if (!authReady || !user) return;
    let cancelled = false;
    let unsubDoc: (() => void) | null = null;

    setCloudReady(false);
    setSyncStatus(user.emailVerified ? 'syncing' : 'idle');
    setSyncErrorMessage('');

    const startSync = async () => {
      try {
        const accountBan = await fetchAccountBanStatus(user);
        if (cancelled) return;
        if (handleBannedDetection(accountBan, user)) {
          return;
        }
        setBanStatus(null);

        // Firestore rules require email_verified == true; wait until verified before touching Firestore
        if (!user.emailVerified) {
          setSyncStatus('idle');
          return;
        }

        const snapshot = latestDataRef.current;
        const bootstrapLocalFp = serializeCloudFingerprint(snapshot.stats, snapshot.preferences);
        const resolved = await initializeUserCloudDoc(
          user.uid,
          snapshot.stats,
          snapshot.preferences
        );
        if (cancelled) return;
        const currentLocalFp = serializeCloudFingerprint(
          latestDataRef.current.stats,
          latestDataRef.current.preferences
        );
        const changedDuringBootstrap = currentLocalFp !== bootstrapLocalFp;
        applyRemotePayload(resolved, !changedDuringBootstrap);
        setCloudReady(true);
        if (!changedDuringBootstrap) {
          setSyncStatus('synced');
          setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
        }
        void syncAnalyticsToServer(user, resolved.stats).then((res) => {
          if (!cancelled && res?.banned) handleBannedDetection(res, user);
        });
        if (
          !resolved.preferences.hideFromLeaderboard &&
          (resolved.stats.totalAnswersCount > 0 ||
            (resolved.stats.sprintRunsCount || 0) > 0 ||
            (resolved.stats.bestSprintScore || 0) > 0)
        ) {
          void upsertLeaderboardEntry(
            user,
            resolved.stats,
            undefined,
            undefined,
            resolved.preferences.nickname
          ).catch(() => undefined);
        }

        unsubDoc = subscribeUserCloudDoc(
          user.uid,
          (remote) => {
            if (cancelled) return;
            applyRemotePayload(remote, false);
            const curr = latestDataRef.current;
            const currFp = serializeCloudFingerprint(curr.stats, curr.preferences);
            if (currFp === lastSyncedFingerprintRef.current) {
              setSyncStatus('synced');
              setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
            }
          },
          (err) => {
            if (cancelled) return;
            setSyncStatus('error');
            setSyncErrorMessage(formatFriendlyErrorMessage(err, latestDataRef.current.preferences.language));
          }
        );
      } catch (err) {
        if (cancelled) return;
        setSyncStatus('error');
        setSyncErrorMessage(formatFriendlyErrorMessage(err, latestDataRef.current.preferences.language));
      }
    };

    void startSync();

    return () => {
      cancelled = true;
      if (unsubDoc) unsubDoc();
    };
  }, [authReady, user, syncRetryNonce, applyRemotePayload, handleBannedDetection]);

  // Batch cloud sync mode: localStorage saves immediately on every change,
  // while Firestore/server sync runs once after quizzes/sprints/battles/flashcard
  // sessions complete, on manual sync, or when leaving/hiding the page.
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        void flushCloudSaveNow({ useKeepalive: true });
      }
    };
    const handlePageHide = () => {
      void flushCloudSaveNow({ useKeepalive: true });
    };
    const handleOnline = () => {
      void flushCloudSaveNow();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('online', handleOnline);
    };
  }, [flushCloudSaveNow]);

  const handleOpenAccountModal = (mode?: AccountModalInitialMode) => {
    setAccountModalMode(mode || (user ? 'account' : 'register'));
    setAccountModalOpen(true);
  };

  const handleUpdateNickname = (nextName: string) => {
    const cleaned = setStoredNickname(nextName);
    setNickname(cleaned);
    latestDataRef.current.preferences.nickname = cleaned;
  };

  const handleSyncNow = async () => {
    if (!user || !user.emailVerified || banStatus?.banned) return;
    if (!cloudReady) {
      setSyncRetryNonce((n) => n + 1);
      return;
    }
    await flushCloudSaveNow();
    if (
      !latestDataRef.current.preferences.hideFromLeaderboard &&
      (latestDataRef.current.stats.totalAnswersCount > 0 ||
        (latestDataRef.current.stats.bestSprintScore || 0) > 0)
    ) {
      await upsertLeaderboardEntry(
        user,
        latestDataRef.current.stats,
        undefined,
        undefined,
        latestDataRef.current.preferences.nickname
      ).catch(() => undefined);
    }
  };

  const applyInheritedStats = async (
    nextStats: UserStats,
    resolvedNickname?: string
  ): Promise<void> => {
    const cleanStats = sanitizeStatsForCloud(nextStats);
    latestDataRef.current.stats = cleanStats;
    setStats(cleanStats);
    persistStatsLocally(cleanStats, true);

    let activeNickname = latestDataRef.current.preferences.nickname || '';
    const candidateNick = typeof resolvedNickname === 'string' ? resolvedNickname.trim() : '';
    if (candidateNick && candidateNick !== 'ゲスト' && !activeNickname.trim()) {
      activeNickname = setStoredNickname(candidateNick);
      setNickname(activeNickname);
      latestDataRef.current.preferences.nickname = activeNickname;
    }

    if (user && user.emailVerified && !banStatus?.banned) {
      pendingDeletedCustomIdsRef.current.clear();
      const nextPrefs: UserPreferences = {
        ...latestDataRef.current.preferences,
        nickname: activeNickname,
      };
      setSyncStatus('syncing');
      try {
        await saveUserCloudDoc(user.uid, cleanStats, nextPrefs);
        lastSyncedFingerprintRef.current = serializeCloudFingerprint(cleanStats, nextPrefs);
        setSyncStatus('synced');
        setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
        setSyncErrorMessage('');
        void syncAnalyticsToServer(user, cleanStats).then((res) => {
          if (res?.banned) handleBannedDetection(res, user);
        });
        if (
          !nextPrefs.hideFromLeaderboard &&
          (cleanStats.totalAnswersCount > 0 || (cleanStats.bestSprintScore || 0) > 0)
        ) {
          await upsertLeaderboardEntry(
            user,
            cleanStats,
            undefined,
            undefined,
            activeNickname
          ).catch(() => undefined);
        }
      } catch (err) {
        setSyncStatus('error');
        setSyncErrorMessage(formatFriendlyErrorMessage(err, language));
      }
    }
  };

  const handleImportLegacyGoogle = async () => {
    const result = await importFromLegacyGoogleAccount(latestDataRef.current.stats, nickname);
    await applyInheritedStats(result.mergedStats, result.resolvedNickname);
    return {
      displayName: result.resolvedNickname || undefined,
      ...result.importedCounts,
    };
  };

  const handleImportLegacyEmail = async (email: string, password: string) => {
    const result = await importFromLegacyEmailAccount(
      email,
      password,
      latestDataRef.current.stats,
      nickname
    );
    await applyInheritedStats(result.mergedStats, result.resolvedNickname);
    return {
      displayName: result.resolvedNickname || undefined,
      ...result.importedCounts,
    };
  };

  const handleExportBackup = () => {
    const payload = createLocalBackupPayload(latestDataRef.current.stats, nickname, {
      language,
      darkMode,
      solidGlass,
      brightness,
      animationSpeed,
      audioSpeed,
      audioEnabled,
      hideFromLeaderboard,
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `system-vocab-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportBackup = async (rawJson: string) => {
    const parsedBackup = parseLocalBackupPayload(rawJson);
    let importedStats: UserStats | null = parsedBackup?.stats || null;
    const importedNickname = parsedBackup?.nickname || '';

    if (!importedStats) {
      let rawParsed: unknown;
      try {
        rawParsed = JSON.parse(rawJson);
      } catch {
        throw new Error('INVALID_BACKUP_FORMAT');
      }
      if (Array.isArray(rawParsed)) {
        const words = sanitizeCustomWords(rawParsed);
        if (words.length === 0) throw new Error('INVALID_BACKUP_FORMAT');
        importedStats = sanitizeStatsForCloud({
          ...createFreshStats(),
          customWords: words,
        });
      } else if (rawParsed && typeof rawParsed === 'object') {
        const obj = rawParsed as Record<string, unknown>;
        const hasVocabFields =
          Array.isArray(obj.customWords) ||
          (obj.wordProgress !== undefined && typeof obj.wordProgress === 'object') ||
          typeof obj.totalAnswersCount === 'number' ||
          typeof obj.pointsXP === 'number';
        if (!hasVocabFields) throw new Error('INVALID_BACKUP_FORMAT');
        importedStats = sanitizeStatsForCloud({
          ...createFreshStats(),
          ...(obj as Partial<UserStats>),
        });
      } else {
        throw new Error('INVALID_BACKUP_FORMAT');
      }
    }

    const mergedStats = mergeStatsForCloudSignIn(latestDataRef.current.stats, importedStats, {
      preferLocalCustomEdits: false,
    });
    await applyInheritedStats(mergedStats, importedNickname);
    return {
      totalAnswers: mergedStats.totalAnswersCount,
      correctAnswers: mergedStats.correctAnswersCount,
      customWords: mergedStats.customWords?.length || 0,
      favoriteWords: mergedStats.favoriteWordIds?.length || 0,
      masteredWords: countMasteredWords(mergedStats),
      pointsXP: mergedStats.pointsXP,
      bestSprintScore: mergedStats.bestSprintScore || 0,
    };
  };

  const handleSignOut = async () => {
    setAuthLoading(true);
    try {
      await flushCloudSaveNow();
      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      if (cloudRetryTimerRef.current) {
        window.clearTimeout(cloudRetryTimerRef.current);
        cloudRetryTimerRef.current = null;
      }
      setBanStatus(null);
      await signOutAccount();
    } catch (err) {
      setSyncErrorMessage(formatFriendlyErrorMessage(err, language));
    } finally {
      setAuthLoading(false);
    }
  };

  const handleRecheckBanStatus = async () => {
    if (!user || checkingBanStatus) return;
    setCheckingBanStatus(true);
    try {
      const nextStatus = await fetchAccountBanStatus(user);
      if (nextStatus.banned) {
        handleBannedDetection(nextStatus, user);
      } else {
        setBanStatus(null);
        setSyncErrorMessage('');
        setSyncRetryNonce((n) => n + 1);
      }
    } finally {
      setCheckingBanStatus(false);
    }
  };

  // Streak analyzer on boot
  useEffect(() => {
    const todayStr = new Date().toISOString().split('T')[0];
    const lastDay = stats.lastStudyDate;

    if (lastDay && lastDay !== todayStr) {
      const todayDate = new Date(todayStr);
      const lastStudyDate = new Date(lastDay);
      const diffTime = Math.abs(todayDate.getTime() - lastStudyDate.getTime());
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

      if (diffDays > 1) {
        setStats((prev) => ({
          ...prev,
          streakDays: 1,
        }));
      }
    }
  }, []);

  const t = TRANSLATIONS[language];

  const handleTrackWordView = (wordId: number) => {
    setStats((prev) => {
      const wordRecord = prev.wordProgress[wordId] || { correctCount: 0, incorrectCount: 0 };
      const currentViewsCount = prev.viewedWordsCount + 1;

      return {
        ...prev,
        viewedWordsCount: currentViewsCount,
        wordProgress: {
          ...prev.wordProgress,
          [wordId]: {
            ...wordRecord,
            lastTested: wordRecord.lastTested,
          },
        },
      };
    });
  };

  const handleFlashcardReview = (wordId: number, isKnown: boolean) => {
    const todayStr = getTodayDateStr();
    setStats((prev) => {
      const currentWordProg = prev.wordProgress[wordId] || { correctCount: 0, incorrectCount: 0 };
      const sm2 = computeNextSM2(currentWordProg, isKnown, todayStr);
      const nextStats: UserStats = {
        ...prev,
        viewedWordsCount: prev.viewedWordsCount + 1,
        lastStudyDate: todayStr,
        wordProgress: {
          ...prev.wordProgress,
          [wordId]: {
            ...currentWordProg,
            lastTested: todayStr,
            ...sm2,
          },
        },
      };
      latestDataRef.current.stats = nextStats;
      return nextStats;
    });
    incrementTodayReviewCount(1);
  };

  const handleUpdateStats = (
    isCorrect: boolean,
    wordId: number,
    xpEarned: number,
    quizType?: QuizType,
    isSprint = false
  ) => {
    const todayStr = new Date().toISOString().split('T')[0];

    let resolvedStreak = latestDataRef.current.stats.streakDays;
    if (latestDataRef.current.stats.lastStudyDate && latestDataRef.current.stats.lastStudyDate !== todayStr) {
      const lastStudy = new Date(latestDataRef.current.stats.lastStudyDate);
      const todayDate = new Date(todayStr);
      const diffTime = Math.abs(todayDate.getTime() - lastStudy.getTime());
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

      if (diffDays === 1) {
        resolvedStreak += 1;
      } else if (diffDays > 1) {
        resolvedStreak = 1;
      }
    }

    setStats((prev) => {
      const prevXpHistory = prev.xpHistory || {};
      const currentDayXp = prevXpHistory[todayStr] || 0;
      const updatedXpHistory = {
        ...prevXpHistory,
        [todayStr]: currentDayXp + xpEarned,
      };

      const currentWordProg = prev.wordProgress[wordId] || { correctCount: 0, incorrectCount: 0 };
      const sm2 = computeNextSM2(currentWordProg, isCorrect, todayStr);

      const updatedWordRecord = {
        correctCount: currentWordProg.correctCount + (isCorrect ? 1 : 0),
        incorrectCount: currentWordProg.incorrectCount + (!isCorrect ? 1 : 0),
        lastTested: todayStr,
        ...sm2,
      };

      const isFinishingThisQuiz = !isSprint && (prev.totalAnswersCount + 1) % 10 === 0 && prev.totalAnswersCount > 0;

      const nextStats: UserStats = {
        ...prev,
        totalAnswersCount: prev.totalAnswersCount + 1,
        correctAnswersCount: prev.correctAnswersCount + (isCorrect ? 1 : 0),
        jpToEnTotal: (prev.jpToEnTotal || 0) + (quizType === QuizType.JP_TO_EN ? 1 : 0),
        jpToEnCorrect: (prev.jpToEnCorrect || 0) + (quizType === QuizType.JP_TO_EN && isCorrect ? 1 : 0),
        enToJpTotal: (prev.enToJpTotal || 0) + (quizType === QuizType.EN_TO_JP ? 1 : 0),
        enToJpCorrect: (prev.enToJpCorrect || 0) + (quizType === QuizType.EN_TO_JP && isCorrect ? 1 : 0),
        solvedQuizzesCount: prev.solvedQuizzesCount + (isFinishingThisQuiz ? 1 : 0),
        pointsXP: prev.pointsXP + xpEarned,
        lastStudyDate: todayStr,
        streakDays: resolvedStreak,
        wordProgress: {
          ...prev.wordProgress,
          [wordId]: updatedWordRecord,
        },
        xpHistory: updatedXpHistory,
      };
      latestDataRef.current.stats = nextStats;
      return nextStats;
    });
    incrementTodayReviewCount(1);

    // Queue aggregate accuracy for core + community words (IDs 1..9999);
    // flushed in a single batch once the quiz/sprint/battle finishes or page hides.
    if (Number.isInteger(wordId) && wordId >= 1 && wordId < 10000) {
      pendingWordStatsRef.current.push({ wordId, isCorrect });
      setGlobalWordStats((prev) => {
        const key = String(wordId);
        const curr = prev[key] || { correct: 0, incorrect: 0, total: 0, accuracy: 0 };
        const nextCorrect = curr.correct + (isCorrect ? 1 : 0);
        const nextIncorrect = curr.incorrect + (!isCorrect ? 1 : 0);
        const nextTotal = nextCorrect + nextIncorrect;
        return {
          ...prev,
          [key]: {
            correct: nextCorrect,
            incorrect: nextIncorrect,
            total: nextTotal,
            accuracy: nextTotal > 0 ? Math.round((nextCorrect / nextTotal) * 100) : 0,
          },
        };
      });
    }
  };

  const handleRejectAbnormalSprint = (baselineStats: UserStats | null) => {
    const base = baselineStats || latestDataRef.current.stats;
    const cleaned = sanitizeStatsWithAnomalyCleanup(base).stats;
    latestDataRef.current.stats = cleaned;
    setStats(cleaned);
    persistStatsLocally(cleaned, true);
    setAnomalyCleanedNotice(
      language === AppLanguage.JA
        ? '異常なスコア・回答速度が検出されたため、記録を自動削除しました。'
        : 'An abnormal score or impossible answer speed was detected and automatically deleted.'
    );
    if (user && user.emailVerified && !banStatus?.banned) {
      void saveUserCloudDoc(user.uid, cleaned, latestDataRef.current.preferences).catch(() => undefined);
      void syncAnalyticsToServer(user, cleaned).then((res) => {
        if (res?.banned) handleBannedDetection(res, user);
      });
    }
  };

  const handleCompleteSprint = (
    score: number,
    answeredCount: number,
    quizType: QuizType,
    answerTimestampsMs?: number[]
  ) => {
    const anomalyCheck = detectAbnormalSprintRun(score, answeredCount, answerTimestampsMs);
    if (anomalyCheck.abnormal) {
      handleRejectAbnormalSprint(null);
      return;
    }

    flushWordStatsBatch(false);
    const todayStr = new Date().toISOString().split('T')[0];
    const bonusXP = score * 10;
    const prev = latestDataRef.current.stats;
    const prevBest = prev.bestSprintScore || 0;
    const nextStats = sanitizeStatsWithAnomalyCleanup({
      ...prev,
      bestSprintScore: Math.max(prevBest, score),
      sprintRunsCount: (prev.sprintRunsCount || 0) + 1,
      sprintCorrectTotal: (prev.sprintCorrectTotal || 0) + score,
      sprintAnswersTotal: (prev.sprintAnswersTotal || 0) + Math.max(score, answeredCount),
      sprintLastScore: score,
      solvedQuizzesCount: prev.solvedQuizzesCount + 1,
      pointsXP: prev.pointsXP + bonusXP,
      lastStudyDate: todayStr,
      xpHistory: {
        ...(prev.xpHistory || {}),
        [todayStr]: ((prev.xpHistory && prev.xpHistory[todayStr]) || 0) + bonusXP,
      },
      studyTimeHistory: {
        ...(prev.studyTimeHistory || {}),
        [todayStr]: Math.min(86400, ((prev.studyTimeHistory && prev.studyTimeHistory[todayStr]) || 0) + 30),
      },
    }).stats;
    latestDataRef.current.stats = nextStats;
    setStats(nextStats);

    if (user && user.emailVerified && !banStatus?.banned) {
      const safeTotal = Math.max(score, answeredCount);
      const runAccuracy =
        safeTotal > 0 ? Math.min(100, Math.round((score / safeTotal) * 100)) : 0;
      const quizAttempt: ClientQuizAttemptPayload = {
        id: crypto.randomUUID(),
        mode: 'sprint',
        quizType,
        score,
        total: safeTotal,
        accuracy: runAccuracy,
        durationSec: 30,
        chapterLabel: '30秒チャレンジ',
        attemptedAt: new Date().toISOString(),
      };
      void flushCloudSaveNow({
        sprintRun: {
          score,
          answeredCount: safeTotal,
          quizType,
        },
        quizAttempt,
        runAccuracy,
        quizType,
      });
    }
  };

  const handleCompleteStandardQuiz = (payload: {
    score: number;
    total: number;
    quizType: QuizType;
    durationSec: number;
    chapterLabel: string;
  }) => {
    if (isAbnormalStandardQuizRun(payload.score, payload.total, payload.durationSec)) {
      setAnomalyCleanedNotice(
        language === AppLanguage.JA
          ? '異常な解答速度が検出されたため、このテスト記録は自動削除されました。'
          : 'An abnormal completion speed was detected and this quiz result was automatically deleted.'
      );
      return;
    }

    const todayStr = new Date().toISOString().split('T')[0];
    const safeDurationSec = Math.max(1, Math.min(7200, Math.round(payload.durationSec)));
    const prev = latestDataRef.current.stats;
    const prevStudyTime = prev.studyTimeHistory || {};
    const nextStats: UserStats = {
      ...prev,
      lastStudyDate: todayStr,
      studyTimeHistory: {
        ...prevStudyTime,
        [todayStr]: Math.min(86400, (prevStudyTime[todayStr] || 0) + safeDurationSec),
      },
    };
    latestDataRef.current.stats = nextStats;
    setStats(nextStats);

    if (user && user.emailVerified && !banStatus?.banned) {
      const accuracy =
        payload.total > 0 ? Math.min(100, Math.round((payload.score / payload.total) * 100)) : 0;
      const quizAttempt: ClientQuizAttemptPayload = {
        id: crypto.randomUUID(),
        mode: 'standard',
        quizType: payload.quizType,
        score: payload.score,
        total: payload.total,
        accuracy,
        durationSec: payload.durationSec,
        chapterLabel: payload.chapterLabel,
        attemptedAt: new Date().toISOString(),
      };
      void flushCloudSaveNow({
        quizAttempt,
        quizType: payload.quizType,
      });
    } else {
      flushWordStatsBatch(false);
    }
  };

  const handleDeleteLeaderboardEntry = async () => {
    setHideFromLeaderboard(true);
    latestDataRef.current.preferences.hideFromLeaderboard = true;
    if (user && user.emailVerified) {
      await deleteLeaderboardEntry(user);
    }
  };

  const handleJoinLeaderboard = async () => {
    if (banStatus?.banned) return;
    setHideFromLeaderboard(false);
    latestDataRef.current.preferences.hideFromLeaderboard = false;
    if (user && user.emailVerified) {
      await upsertLeaderboardEntry(
        user,
        latestDataRef.current.stats,
        undefined,
        undefined,
        latestDataRef.current.preferences.nickname
      );
    }
  };

  const handleResetProgress = () => {
    const preservedCustomWords = latestDataRef.current.stats.customWords || [];
    const freshStats: UserStats = {
      ...createFreshStats(),
      customWords: preservedCustomWords,
    };
    latestDataRef.current.stats = freshStats;
    setStats(freshStats);
    persistStatsLocally(freshStats, true);
    if (user && user.emailVerified && cloudReady && !banStatus?.banned) {
      const currentPrefs = latestDataRef.current.preferences;
      const fp = serializeCloudFingerprint(freshStats, currentPrefs);
      lastSyncedFingerprintRef.current = '';
      setSyncStatus('syncing');
      void saveUserCloudDoc(user.uid, freshStats, currentPrefs)
        .then(() => {
          lastSyncedFingerprintRef.current = fp;
          setSyncStatus('synced');
          setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
          setSyncErrorMessage('');
          if (!currentPrefs.hideFromLeaderboard) {
            void upsertLeaderboardEntry(
              user,
              freshStats,
              0,
              QuizType.JP_TO_EN,
              currentPrefs.nickname
            ).catch(() => undefined);
          }
          void syncAnalyticsToServer(user, freshStats).then((res) => {
            if (res?.banned) handleBannedDetection(res, user);
          });
        })
        .catch((err) => {
          setSyncStatus('error');
          setSyncErrorMessage(formatFriendlyErrorMessage(err, language));
        });
    }
  };

  const handleToggleFavorite = (wordId: number) => {
    setStats((prev) => {
      const currentFavs = prev.favoriteWordIds || [];
      const updatedFavs = currentFavs.includes(wordId)
        ? currentFavs.filter((id) => id !== wordId)
        : [...currentFavs, wordId];
      const nextStats: UserStats = {
        ...prev,
        favoriteWordIds: updatedFavs,
      };
      latestDataRef.current.stats = nextStats;
      return nextStats;
    });
  };

  const handleSetFavorite = (wordId: number, isFavorite: boolean) => {
    setStats((prev) => {
      const currentFavs = prev.favoriteWordIds || [];
      const already = currentFavs.includes(wordId);
      if (already === isFavorite) return prev;
      const updatedFavs = isFavorite
        ? [...currentFavs, wordId]
        : currentFavs.filter((id) => id !== wordId);
      const nextStats: UserStats = {
        ...prev,
        favoriteWordIds: updatedFavs,
      };
      latestDataRef.current.stats = nextStats;
      return nextStats;
    });
  };

  const handleAddCustomWord = (newWord: Omit<Word, 'id' | 'chapter'>): Word => {
    const prevList = latestDataRef.current.stats.customWords || [];
    const nextId = prevList.reduce((max, item) => Math.max(max, item.id), 10000) + 1;
    const created: Word = {
      id: nextId,
      word: stripControlChars(newWord.word).slice(0, 120),
      meaning: stripControlChars(newWord.meaning).slice(0, 200),
      partOfSpeech: stripControlChars(newWord.partOfSpeech).slice(0, 32) || 'その他',
      example: stripControlChars(newWord.example).slice(0, 300),
      exampleTranslation: stripControlChars(newWord.exampleTranslation).slice(0, 300),
      chapter: 5,
    };

    setStats((prev) => {
      const existing = prev.customWords || [];
      const safeId = existing.reduce((max, item) => Math.max(max, item.id), 10000) + 1;
      const itemToSave = safeId === created.id ? created : { ...created, id: safeId };
      pendingDeletedCustomIdsRef.current.delete(itemToSave.id);
      const nextStats: UserStats = {
        ...prev,
        customWords: [itemToSave, ...existing].slice(0, 1500),
      };
      latestDataRef.current.stats = nextStats;
      persistStatsLocally(nextStats, true);
      return nextStats;
    });

    return created;
  };

  const handleAddCustomWordsBatch = (
    newWords: Array<Omit<Word, 'id' | 'chapter'>>
  ): { added: Word[]; skippedDuplicates: number } => {
    const existing = latestDataRef.current.stats.customWords || [];
    const seenPairs = new Set<string>(
      existing.map((w) => `${w.word.toLowerCase()}:::${w.meaning.toLowerCase()}`)
    );
    let nextId = existing.reduce((max, item) => Math.max(max, item.id), 10000) + 1;
    const toAdd: Word[] = [];
    let skippedDuplicates = 0;

    for (const raw of newWords) {
      const cleanWord = stripControlChars(raw.word).slice(0, 120);
      const cleanMeaning = stripControlChars(raw.meaning).slice(0, 200);
      if (!cleanWord || !cleanMeaning) continue;
      const pairKey = `${cleanWord.toLowerCase()}:::${cleanMeaning.toLowerCase()}`;
      if (seenPairs.has(pairKey)) {
        skippedDuplicates += 1;
        continue;
      }
      if (existing.length + toAdd.length >= 1500) break;
      seenPairs.add(pairKey);
      toAdd.push({
        id: nextId,
        word: cleanWord,
        meaning: cleanMeaning,
        partOfSpeech: stripControlChars(raw.partOfSpeech).slice(0, 32) || 'その他',
        example: stripControlChars(raw.example).slice(0, 300),
        exampleTranslation: stripControlChars(raw.exampleTranslation).slice(0, 300),
        chapter: 5,
      });
      nextId += 1;
    }

    if (toAdd.length > 0) {
      setStats((prev) => {
        const prevCustom = prev.customWords || [];
        const prevPairs = new Set<string>(
          prevCustom.map((w) => `${w.word.toLowerCase()}:::${w.meaning.toLowerCase()}`)
        );
        let idCursor = prevCustom.reduce((max, item) => Math.max(max, item.id), 10000) + 1;
        const freshItems: Word[] = [];
        for (const item of toAdd) {
          const key = `${item.word.toLowerCase()}:::${item.meaning.toLowerCase()}`;
          if (prevPairs.has(key)) continue;
          prevPairs.add(key);
          pendingDeletedCustomIdsRef.current.delete(idCursor);
          freshItems.push({ ...item, id: idCursor });
          idCursor += 1;
        }
        if (freshItems.length === 0) return prev;
        const nextStats: UserStats = {
          ...prev,
          customWords: [...freshItems.reverse(), ...prevCustom].slice(0, 1500),
        };
        latestDataRef.current.stats = nextStats;
        persistStatsLocally(nextStats, true);
        return nextStats;
      });
    }

    return { added: toAdd, skippedDuplicates };
  };

  const handleDeleteCustomWord = (wordId: number) => {
    pendingDeletedCustomIdsRef.current.add(wordId);
    setStats((prev) => {
      const nextStats: UserStats = {
        ...prev,
        customWords: (prev.customWords || []).filter((w) => w.id !== wordId),
        favoriteWordIds: (prev.favoriteWordIds || []).filter((id) => id !== wordId),
      };
      latestDataRef.current.stats = nextStats;
      persistStatsLocally(nextStats, true);
      return nextStats;
    });
  };

  const handleUpdateCustomWord = (
    wordId: number,
    updates: Omit<Word, 'id' | 'chapter'>
  ): Word | null => {
    const cleanWord = stripControlChars(updates.word).slice(0, 120);
    const cleanMeaning = stripControlChars(updates.meaning).slice(0, 200);
    if (!cleanWord || !cleanMeaning) return null;

    const cleanPos = stripControlChars(updates.partOfSpeech).slice(0, 32) || 'その他';
    const cleanExample = stripControlChars(updates.example).slice(0, 300);
    const cleanExampleTranslation = stripControlChars(updates.exampleTranslation).slice(0, 300);

    let updatedWord: Word | null = null;
    const prevList = latestDataRef.current.stats.customWords || [];
    const existingItem = prevList.find((w) => w.id === wordId);
    if (!existingItem) return null;

    updatedWord = {
      ...existingItem,
      word: cleanWord,
      meaning: cleanMeaning,
      partOfSpeech: cleanPos,
      example: cleanExample,
      exampleTranslation: cleanExampleTranslation,
      chapter: 5,
    };

    setStats((prev) => {
      const list = prev.customWords || [];
      let found = false;
      const nextCustom = list.map((w) => {
        if (w.id !== wordId) return w;
        found = true;
        return {
          ...w,
          word: cleanWord,
          meaning: cleanMeaning,
          partOfSpeech: cleanPos,
          example: cleanExample,
          exampleTranslation: cleanExampleTranslation,
          chapter: 5,
        };
      });
      if (!found) return prev;
      const nextStats: UserStats = {
        ...prev,
        customWords: nextCustom,
      };
      latestDataRef.current.stats = nextStats;
      persistStatsLocally(nextStats, true);
      return nextStats;
    });

    return updatedWord;
  };

  const effectiveBaseWords = useMemo(() => {
    const overrides = communityWordbook.overrides || {};
    const overriddenCore = MAPPED_STAGE_WORDS.map((w) => {
      const ov = overrides[String(w.id)];
      if (!ov) return w;
      return {
        ...w,
        word: ov.word || w.word,
        meaning: ov.meaning || w.meaning,
        partOfSpeech: ov.partOfSpeech || w.partOfSpeech,
        example: ov.example !== undefined ? ov.example : w.example,
        exampleTranslation:
          ov.exampleTranslation !== undefined ? ov.exampleTranslation : w.exampleTranslation,
      };
    });
    const sharedAdditions = (communityWordbook.additions || []).map((w) => {
      const ov = overrides[String(w.id)];
      if (!ov) return w;
      return {
        ...w,
        word: ov.word || w.word,
        meaning: ov.meaning || w.meaning,
        partOfSpeech: ov.partOfSpeech || w.partOfSpeech,
        example: ov.example !== undefined ? ov.example : w.example,
        exampleTranslation:
          ov.exampleTranslation !== undefined ? ov.exampleTranslation : w.exampleTranslation,
      };
    });
    return [...overriddenCore, ...sharedAdditions];
  }, [communityWordbook]);

  const combinedWords = useMemo(
    () => [...effectiveBaseWords, ...(stats.customWords || [])],
    [effectiveBaseWords, stats.customWords]
  );

  const displayGlobalWordStats = useMemo(
    () => applyOwnProgressFloorToGlobalStats(globalWordStats, stats.wordProgress),
    [globalWordStats, stats.wordProgress]
  );

  const handleBattleComplete = (correctRounds: number, wonMatch: boolean, durationSec = 30) => {
    const xpEarned = correctRounds * 25 + (wonMatch ? 50 : 0);
    const todayStr = new Date().toISOString().split('T')[0];
    const safeDurationSec = Math.max(10, Math.min(3600, Math.round(durationSec)));
    const prev = latestDataRef.current.stats;
    const prevXpHistory = prev.xpHistory || {};
    const prevStudyTime = prev.studyTimeHistory || {};
    const nextStats: UserStats = {
      ...prev,
      pointsXP: prev.pointsXP + xpEarned,
      lastStudyDate: todayStr,
      xpHistory:
        xpEarned > 0
          ? {
              ...prevXpHistory,
              [todayStr]: (prevXpHistory[todayStr] || 0) + xpEarned,
            }
          : prevXpHistory,
      studyTimeHistory: {
        ...prevStudyTime,
        [todayStr]: Math.min(86400, (prevStudyTime[todayStr] || 0) + safeDurationSec),
      },
    };
    latestDataRef.current.stats = nextStats;
    setStats(nextStats);
    if (user && user.emailVerified && !banStatus?.banned && (correctRounds > 0 || wonMatch)) {
      const quizAttempt: ClientQuizAttemptPayload = {
        id: crypto.randomUUID(),
        mode: 'battle',
        quizType: QuizType.JP_TO_EN,
        score: correctRounds,
        total: Math.max(1, correctRounds),
        accuracy: correctRounds > 0 ? 100 : 0,
        durationSec: safeDurationSec,
        chapterLabel: wonMatch ? '対戦勝利' : '対戦完了',
        attemptedAt: new Date().toISOString(),
      };
      void flushCloudSaveNow({
        quizAttempt,
        quizType: QuizType.JP_TO_EN,
        skipLeaderboard: true,
      });
    } else {
      flushWordStatsBatch(false);
    }
  };

  const isAccountBanned = Boolean(!(showAdminScreen && adminToken) && user && banStatus?.banned);

  return (
    <div className="relative min-h-screen bg-[#EEF3F9] dark:bg-[#070B14] text-slate-900 dark:text-slate-100 flex flex-col font-sans overflow-x-clip">
      <GlassStyles />

      {/* Screen Brightness Adjustment Overlay */}
      {brightness !== 100 && (
        <div
          aria-hidden="true"
          data-glass-skip=""
          className="pointer-events-none fixed inset-0 z-[100]"
          style={
            solidGlass
              ? {
                  backgroundColor:
                    brightness < 100
                      ? `rgba(0, 0, 0, ${Math.min(0.65, ((100 - brightness) / 50) * 0.55).toFixed(3)})`
                      : `rgba(255, 255, 255, ${Math.min(0.28, ((brightness - 100) / 20) * 0.22).toFixed(3)})`,
                }
              : {
                  backdropFilter: `brightness(${brightness / 100})`,
                  WebkitBackdropFilter: `brightness(${brightness / 100})`,
                }
          }
        />
      )}

      {/* Atmospheric ambient studio backdrop for Liquid Glass optical refraction (skipped in Solid Glass mode) */}
      {!solidGlass && (
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
          <div
            className="absolute -top-40 -left-32 w-[36rem] h-[36rem] rounded-full opacity-65 dark:opacity-35"
            style={{
              background: 'radial-gradient(circle, rgba(56,189,248,0.28) 0%, rgba(56,189,248,0) 70%)',
            }}
          />
          <div
            className="absolute top-1/3 -right-32 w-[38rem] h-[38rem] rounded-full opacity-60 dark:opacity-35"
            style={{
              background: 'radial-gradient(circle, rgba(59,130,246,0.24) 0%, rgba(59,130,246,0) 70%)',
            }}
          />
          <div
            className="absolute -bottom-40 left-1/4 w-[34rem] h-[34rem] rounded-full opacity-55 dark:opacity-30"
            style={{
              background: 'radial-gradient(circle, rgba(16,185,129,0.22) 0%, rgba(16,185,129,0) 70%)',
            }}
          />
        </div>
      )}

      {/* Compact Top Floating Controls (Title, Language, Light/Dark, Fullscreen, Account Sync) */}
      <Header
        language={language}
        setLanguage={setLanguage}
        darkMode={darkMode}
        setDarkMode={setDarkMode}
        authUser={user}
        isAdmin={isVerifiedAdminUser(user)}
        cloudSyncStatus={syncStatus}
        onOpenAccountModal={() => handleOpenAccountModal()}
        isFullscreen={isFullscreen}
        onToggleFullscreen={toggleFullscreen}
        onSecretAdminTrigger={handleSecretAdminTrigger}
      />

      {fullscreenNotice && (
        <div
          role="status"
          className="fixed top-14 sm:top-16 left-1/2 -translate-x-1/2 z-50 w-[min(92vw,30rem)] px-4 py-2.5 rounded-2xl border border-amber-500/35 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl shadow-lg flex items-center justify-between gap-3 text-xs font-semibold text-slate-800 dark:text-slate-100"
        >
          <span className="leading-snug">{fullscreenNotice}</span>
          <button
            type="button"
            onClick={clearFullscreenNotice}
            className="shrink-0 text-[11px] font-bold text-[#007AFF] dark:text-[#60A5FA] cursor-pointer"
          >
            {language === AppLanguage.JA ? '閉じる' : 'Close'}
          </button>
        </div>
      )}

      {/* Primary content area (visited tabs stay mounted & hidden to keep tab switches instant) */}
      <main id="app-main-content" className="flex-1 pt-2 pb-20 sm:pb-28">
        {showAdminScreen && adminToken ? (
          <AdminDashboard
            token={adminToken}
            authUser={user}
            onExit={() => setShowAdminScreen(false)}
            onLogout={handleAdminLogout}
            onCommunityWordbookUpdated={handleCommunityWordbookUpdated}
            onGlobalWordStatsRebuilt={(rebuiltStats) => {
              setGlobalWordStats((prev) => mergeGlobalWordStatsMaps(prev, rebuiltStats));
            }}
            onSessionExpired={() => {
              setAdminToken(null);
              setShowAdminScreen(false);
              setShowAdminPrompt(true);
            }}
          />
        ) : isAccountBanned ? (
          <div className="max-w-lg mx-auto px-4 py-12">
            <GlassCard id="account-banned-card" className="p-6 sm:p-8 text-center space-y-5">
              <div className="w-14 h-14 mx-auto rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center">
                <Ban className="w-7 h-7" />
              </div>
              <div className="space-y-2">
                <h2 className="text-xl font-black text-slate-900 dark:text-white">
                  {language === AppLanguage.JA ? 'アカウントが停止されています' : 'Account Suspended'}
                </h2>
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {language === AppLanguage.JA
                    ? `アカウント（${user?.email || user?.displayName || '現在のアカウント'}）は管理者により停止されています。この状態では学習・ランキング・単語帳共有・クラウド同期を利用できません。`
                    : `Your account (${user?.email || user?.displayName || 'current account'}) has been suspended by an administrator. Learning, leaderboard, wordbook sharing, and cloud sync are disabled.`}
                </p>
              </div>

              {(banStatus?.reason || banStatus?.bannedAt) && (
                <div className="p-4 rounded-2xl bg-rose-500/[0.08] border border-rose-500/20 text-left space-y-1.5 text-xs">
                  {banStatus.reason && (
                    <p className="font-bold text-rose-700 dark:text-rose-300">
                      {language === AppLanguage.JA ? '停止理由: ' : 'Reason: '}
                      <span className="font-semibold text-slate-800 dark:text-slate-100">{banStatus.reason}</span>
                    </p>
                  )}
                  {banStatus.bannedAt && (
                    <p className="text-slate-500 dark:text-slate-400 tabular-nums">
                      {language === AppLanguage.JA ? '停止日時: ' : 'Suspended at: '}
                      {new Date(banStatus.bannedAt).toLocaleString(language === AppLanguage.JA ? 'ja-JP' : 'en-US')}
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 pt-2">
                <GlassButton
                  id="banned-recheck-btn"
                  size="md"
                  material="clear"
                  disabled={checkingBanStatus}
                  onClick={handleRecheckBanStatus}
                  icon={checkingBanStatus ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                  iconPosition="start"
                  className="w-full sm:w-auto"
                >
                  {language === AppLanguage.JA ? 'ステータスを再確認' : 'Recheck Status'}
                </GlassButton>
                <GlassButton
                  id="banned-signout-btn"
                  size="md"
                  material="tinted"
                  disabled={authLoading}
                  onClick={handleSignOut}
                  icon={authLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogOut className="w-4 h-4" />}
                  iconPosition="start"
                  className="w-full sm:w-auto bg-rose-600 dark:bg-rose-500 text-white"
                >
                  {language === AppLanguage.JA ? 'ログアウト' : 'Sign Out'}
                </GlassButton>
              </div>
            </GlassCard>
          </div>
        ) : (
          <>
            {anomalyCleanedNotice && (
              <div className="max-w-3xl mx-auto px-3 sm:px-4 mb-3">
                <div className="flex items-start justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs sm:text-sm font-medium text-amber-800 dark:text-amber-200">
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                    <span className="break-words">{anomalyCleanedNotice}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAnomalyCleanedNotice('')}
                    className="shrink-0 text-xs font-bold underline cursor-pointer"
                  >
                    {language === AppLanguage.JA ? '閉じる' : 'Dismiss'}
                  </button>
                </div>
              </div>
            )}
            {visitedTabs[AppTab.QUIZ] && (
              <div className={renderedTab === AppTab.QUIZ ? '' : 'hidden'}>
                <QuizTab
                  words={combinedWords}
                  stats={stats}
                  globalWordStats={displayGlobalWordStats}
                  onUpdateStats={handleUpdateStats}
                  onCompleteSprint={handleCompleteSprint}
                  onRejectAbnormalSprint={handleRejectAbnormalSprint}
                  onCompleteStandardQuiz={handleCompleteStandardQuiz}
                  onOpenLeaderboard={handleOpenLeaderboard}
                  user={user}
                  nickname={nickname}
                  hideFromLeaderboard={hideFromLeaderboard}
                  audioSpeed={audioSpeed}
                  audioEnabled={audioEnabled}
                  setAudioEnabled={setAudioEnabled}
                  onToggleFavorite={handleToggleFavorite}
                  onUpdateCustomWord={handleUpdateCustomWord}
                  onDeleteCustomWord={handleDeleteCustomWord}
                  isActive={renderedTab === AppTab.QUIZ}
                  t={t}
                />
              </div>
            )}

            {visitedTabs[AppTab.BATTLE] && (
              <div className={renderedTab === AppTab.BATTLE ? '' : 'hidden'}>
                <BattleTab
                  stats={stats}
                  audioSpeed={audioSpeed}
                  audioEnabled={audioEnabled}
                  setAudioEnabled={setAudioEnabled}
                  onToggleFavorite={handleToggleFavorite}
                  onBattleComplete={handleBattleComplete}
                  isActive={renderedTab === AppTab.BATTLE}
                  t={t}
                />
              </div>
            )}

            {visitedTabs[AppTab.WORDBOOK] && (
              <div className={renderedTab === AppTab.WORDBOOK ? '' : 'hidden'}>
                <WordListTab
                  words={combinedWords}
                  stats={stats}
                  globalWordStats={displayGlobalWordStats}
                  user={user}
                  customWordsCount={stats.customWords?.length || 0}
                  onAddWord={handleAddCustomWord}
                  onAddWordsBatch={handleAddCustomWordsBatch}
                  onUpdateCustomWord={handleUpdateCustomWord}
                  onDeleteCustomWord={handleDeleteCustomWord}
                  onTrackWordView={handleTrackWordView}
                  onFlashcardReview={handleFlashcardReview}
                  audioSpeed={audioSpeed}
                  onToggleFavorite={handleToggleFavorite}
                  onSetFavorite={handleSetFavorite}
                  onFlushSync={() => void flushCloudSaveNow()}
                  isActive={renderedTab === AppTab.WORDBOOK}
                  t={t}
                />
              </div>
            )}

            {renderedTab === AppTab.STATS && (
              <StatsTab
                stats={stats}
                globalWordStats={displayGlobalWordStats}
                words={combinedWords}
                language={language}
                user={user}
                onSignIn={() => handleOpenAccountModal('login')}
                authLoading={authLoading}
                activeSubTab={statsSubTab}
                onSubTabChange={setStatsSubTab}
                hideFromLeaderboard={hideFromLeaderboard}
                onDeleteLeaderboardEntry={handleDeleteLeaderboardEntry}
                onJoinLeaderboard={handleJoinLeaderboard}
                t={t}
              />
            )}

            {renderedTab === AppTab.SETTINGS && (
              <SettingsTab
                language={language}
                setLanguage={setLanguage}
                darkMode={darkMode}
                setDarkMode={setDarkMode}
                solidGlass={solidGlass}
                setSolidGlass={setSolidGlass}
                brightness={brightness}
                setBrightness={setBrightness}
                animationSpeed={animationSpeed}
                setAnimationSpeed={setAnimationSpeed}
                audioSpeed={audioSpeed}
                setAudioSpeed={setAudioSpeed}
                audioEnabled={audioEnabled}
                setAudioEnabled={setAudioEnabled}
                nickname={nickname}
                onUpdateNickname={handleUpdateNickname}
                authUser={user}
                cloudSyncStatus={syncStatus}
                lastSyncedAt={lastSyncedAt}
                onOpenAccountModal={handleOpenAccountModal}
                onSyncNow={handleSyncNow}
                onImportLegacyGoogle={handleImportLegacyGoogle}
                onImportLegacyEmail={handleImportLegacyEmail}
                onExportBackup={handleExportBackup}
                onImportBackup={handleImportBackup}
                isFullscreen={isFullscreen}
                onToggleFullscreen={toggleFullscreen}
                onResetProgress={handleResetProgress}
                t={t}
              />
            )}
          </>
        )}
      </main>

      {/* Email / Google Account Modal for cross-device sync */}
      <AccountModal
        open={accountModalOpen}
        onOpenChange={setAccountModalOpen}
        initialMode={accountModalMode}
        language={language}
        authUser={user}
        isAdmin={isVerifiedAdminUser(user)}
        currentNickname={nickname}
        cloudSyncStatus={syncStatus}
        lastSyncedAt={lastSyncedAt}
        cloudSyncError={syncErrorMessage}
        onUserRefreshed={(refreshedUser) => {
          setUser(refreshedUser);
          if (refreshedUser?.emailVerified) {
            setSyncRetryNonce((n) => n + 1);
          }
        }}
        onSyncNow={handleSyncNow}
        onNicknameFromRegister={handleUpdateNickname}
      />

      {/* Hidden Admin Authentication Dialog triggered by 5 clicks on the top-left logo */}
      <GlassDialog open={showAdminPrompt} onOpenChange={setShowAdminPrompt}>
        <GlassDialogContent>
          <GlassDialogIcon className="text-[#007AFF] dark:text-[#60A5FA]">
            <Lock />
          </GlassDialogIcon>
          <GlassDialogTitle>パスワード入力</GlassDialogTitle>
          <GlassDialogDescription>
            管理画面を表示するにはパスワードを入力してください。
          </GlassDialogDescription>
          <form onSubmit={handleAdminPasswordSubmit} className="space-y-3">
            <input
              id="secret-admin-password-input"
              ref={adminPasswordRef}
              type="password"
              value={adminPasswordInput}
              onChange={(e) => setAdminPasswordInput(e.target.value)}
              placeholder="パスワード"
              autoComplete="current-password"
              className="w-full px-4 py-2.5 rounded-full bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
            />
            {adminLoginError && (
              <p className="text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1.5 px-1">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{adminLoginError}</span>
              </p>
            )}
            <GlassDialogFooter>
              <GlassDialogClose type="button">キャンセル</GlassDialogClose>
              <GlassButton
                id="secret-admin-submit-btn"
                type="submit"
                material="tinted"
                disabled={adminLoginLoading || adminPasswordInput.trim().length === 0}
                icon={adminLoginLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : undefined}
                className="bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                {adminLoginLoading ? '確認中...' : '開く'}
              </GlassButton>
            </GlassDialogFooter>
          </form>
        </GlassDialogContent>
      </GlassDialog>

      {/* Offline / Reconnect Status Pill & Dismissible PWA Install Banner */}
      <OfflineIndicator language={language} />
      {!isAccountBanned && <PWAInstallBanner language={language} />}

      {/* Floating Liquid Glass bottom dock with GlassTabs lens animation */}
      {!isAccountBanned && (
        <BottomNav currentTab={currentTab} setCurrentTab={handleTabChange} t={t} />
      )}
    </div>
  );
}
