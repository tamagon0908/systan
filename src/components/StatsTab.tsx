/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useEffect } from 'react';
import type { User } from 'firebase/auth';
import {
  BarChart3,
  Share2,
  Flame,
  ClipboardCheck,
  Trophy,
  Zap,
  Target,
  LogIn,
  Loader2,
  AlertCircle,
  Medal,
  BookOpen,
  Star,
  Trash2,
  UserPlus,
  CheckCircle2,
  TrendingUp,
  TrendingDown,
} from 'lucide-react';
import {
  UserStats,
  Word,
  AppLanguage,
  AppTranslation,
  LeaderboardEntry,
  GlobalWordStatsMap,
} from '../types';
import { GlassCard } from './liquid-glass/glass-card';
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
import { fetchBannedUids, formatFriendlyErrorMessage, subscribeSprintLeaderboard } from '../lib/firebase';
import { DailyActivityChart } from './DailyActivityChart';

export type StatsSubTab = 'overview' | 'ranking';
type RankingSortKey = 'accuracy' | 'totalCorrect' | 'bestScore' | 'xp';

interface StatsTabProps {
  stats: UserStats;
  globalWordStats?: GlobalWordStatsMap;
  words: Word[];
  language: AppLanguage;
  user: User | null;
  onSignIn: () => void;
  authLoading?: boolean;
  activeSubTab?: StatsSubTab;
  onSubTabChange?: (tab: StatsSubTab) => void;
  hideFromLeaderboard?: boolean;
  onDeleteLeaderboardEntry?: () => Promise<void> | void;
  onJoinLeaderboard?: () => Promise<void> | void;
  t: AppTranslation;
}

const getSafePhotoUrl = (photoURL: string | null | undefined): string | null => {
  if (!photoURL) return null;
  try {
    const url = new URL(photoURL);
    return url.protocol === 'https:' ? photoURL : null;
  } catch {
    return null;
  }
};

export const StatsTab: React.FC<StatsTabProps> = ({
  stats,
  globalWordStats,
  words,
  language,
  user,
  onSignIn,
  authLoading = false,
  activeSubTab,
  onSubTabChange,
  hideFromLeaderboard = false,
  onDeleteLeaderboardEntry,
  onJoinLeaderboard,
  t,
}) => {
  const [internalSubTab, setInternalSubTab] = useState<StatsSubTab>('overview');
  const subTab = activeSubTab ?? internalSubTab;
  const setSubTab = (next: StatsSubTab) => {
    setInternalSubTab(next);
    onSubTabChange?.(next);
  };

  const [copied, setCopied] = useState<boolean>(false);

  // Public Leaderboard state (accessible to anyone, signed in or guest)
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [bannedUidSet, setBannedUidSet] = useState<Set<string>>(() => new Set());
  const [leaderboardLoading, setLeaderboardLoading] = useState<boolean>(false);
  const [leaderboardError, setLeaderboardError] = useState<string>('');
  const [rankingSort, setRankingSort] = useState<RankingSortKey>('accuracy');
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState<boolean>(false);
  const [deletingEntry, setDeletingEntry] = useState<boolean>(false);
  const [joiningRanking, setJoiningRanking] = useState<boolean>(false);
  const [rankingNotice, setRankingNotice] = useState<string>('');

  useEffect(() => {
    if (subTab !== 'ranking') {
      return;
    }
    let cancelled = false;
    setLeaderboardLoading(true);
    setLeaderboardError('');
    void fetchBannedUids().then((uids) => {
      if (!cancelled) {
        setBannedUidSet(new Set(uids));
      }
    });
    const unsub = subscribeSprintLeaderboard(
      (entries) => {
        setLeaderboard(entries);
        setLeaderboardLoading(false);
      },
      (err) => {
        setLeaderboardError(formatFriendlyErrorMessage(err, language));
        setLeaderboardLoading(false);
      }
    );
    return () => {
      cancelled = true;
      unsub();
    };
  }, [subTab, language]);

  const totalWordsCount = words.length;
  const wordById = useMemo(() => {
    const map = new Map<number, Word>();
    for (const w of words) map.set(w.id, w);
    return map;
  }, [words]);

  const {
    masteredCount,
    perfectMasteredCount,
    weakWordsCount,
    generalProgressRatio,
    ch1,
    ch2,
    ch3,
    ch4,
    posStats,
    topWeakWords,
  } = useMemo(() => {
    const masteredSet = new Set<number>();
    const perfectSet = new Set<number>();
    const weakEntries: { word: Word; correct: number; incorrect: number; accuracy: number }[] = [];

    for (const key of Object.keys(stats.wordProgress)) {
      const id = Number(key);
      const entry = stats.wordProgress[id];
      if (!entry) continue;
      if (entry.correctCount > entry.incorrectCount) {
        masteredSet.add(id);
      }
      if (entry.correctCount >= 3 && entry.incorrectCount === 0) {
        perfectSet.add(id);
      }
      if (entry.incorrectCount > 0) {
        const w = wordById.get(id);
        if (w) {
          const total = entry.correctCount + entry.incorrectCount;
          weakEntries.push({
            word: w,
            correct: entry.correctCount,
            incorrect: entry.incorrectCount,
            accuracy: total > 0 ? Math.round((entry.correctCount / total) * 100) : 0,
          });
        }
      }
    }

    weakEntries.sort((a, b) => {
      if (b.incorrect !== a.incorrect) return b.incorrect - a.incorrect;
      return a.accuracy - b.accuracy;
    });

    const totals = [0, 0, 0, 0];
    const mastered = [0, 0, 0, 0];

    const posBuckets: Record<string, { label: string; total: number; mastered: number }> = {
      動詞: { label: '動詞', total: 0, mastered: 0 },
      名詞: { label: '名詞', total: 0, mastered: 0 },
      形容詞: { label: '形容詞', total: 0, mastered: 0 },
      副詞: { label: '副詞', total: 0, mastered: 0 },
      その他: { label: 'その他', total: 0, mastered: 0 },
    };

    for (const w of words) {
      const idx = w.chapter - 1;
      const isMastered = masteredSet.has(w.id);
      if (idx >= 0 && idx < 4) {
        totals[idx]++;
        if (isMastered) mastered[idx]++;
      }
      const posKey =
        w.partOfSpeech.includes('動詞')
          ? '動詞'
          : w.partOfSpeech.includes('名詞')
            ? '名詞'
            : w.partOfSpeech.includes('形容詞')
              ? '形容詞'
              : w.partOfSpeech.includes('副詞')
                ? '副詞'
                : 'その他';
      posBuckets[posKey].total += 1;
      if (isMastered) posBuckets[posKey].mastered += 1;
    }

    const buildStage = (idx: number) => ({
      mastered: mastered[idx],
      total: totals[idx],
      ratio: totals[idx] > 0 ? Math.round((mastered[idx] / totals[idx]) * 100) || 0 : 0,
    });

    return {
      masteredCount: masteredSet.size,
      perfectMasteredCount: perfectSet.size,
      weakWordsCount: weakEntries.length,
      generalProgressRatio:
        totalWordsCount > 0 ? Math.round((masteredSet.size / totalWordsCount) * 100) || 0 : 0,
      ch1: buildStage(0),
      ch2: buildStage(1),
      ch3: buildStage(2),
      ch4: buildStage(3),
      posStats: Object.values(posBuckets).map((b) => ({
        ...b,
        ratio: b.total > 0 ? Math.round((b.mastered / b.total) * 100) : 0,
      })),
      topWeakWords: weakEntries.slice(0, 5),
    };
  }, [stats.wordProgress, words, totalWordsCount, wordById]);

  const { topGlobalBestWords, topGlobalWorstWords } = useMemo(() => {
    const entries: Array<{
      word: Word;
      correct: number;
      incorrect: number;
      total: number;
      accuracy: number;
    }> = [];

    for (const [idStr, item] of Object.entries(globalWordStats || {})) {
      const id = Number(idStr);
      if (!Number.isInteger(id) || id < 1 || id >= 10000) continue;
      if (!item || item.total <= 0) continue;
      const w = wordById.get(id);
      if (!w) continue;
      entries.push({
        word: w,
        correct: item.correct,
        incorrect: item.incorrect,
        total: item.total,
        accuracy: item.accuracy,
      });
    }

    const highSample = entries.filter((e) => e.total >= 3);
    const pool = highSample.length >= 5 ? highSample : entries;

    const best = [...pool]
      .sort((a, b) => b.accuracy - a.accuracy || b.total - a.total || a.word.id - b.word.id)
      .slice(0, 10);

    const worst = [...pool]
      .sort((a, b) => a.accuracy - b.accuracy || b.total - a.total || a.word.id - b.word.id)
      .slice(0, 10);

    return {
      topGlobalBestWords: best,
      topGlobalWorstWords: worst,
    };
  }, [globalWordStats, wordById]);

  const overallAccuracy =
    stats.totalAnswersCount > 0
      ? Math.round((stats.correctAnswersCount / stats.totalAnswersCount) * 100)
      : 0;
  const incorrectTotalCount = Math.max(0, stats.totalAnswersCount - stats.correctAnswersCount);
  const jpToEnTotal = stats.jpToEnTotal || 0;
  const jpToEnCorrect = stats.jpToEnCorrect || 0;
  const jpToEnAccuracy = jpToEnTotal > 0 ? Math.round((jpToEnCorrect / jpToEnTotal) * 100) : 0;
  const enToJpTotal = stats.enToJpTotal || 0;
  const enToJpCorrect = stats.enToJpCorrect || 0;
  const enToJpAccuracy = enToJpTotal > 0 ? Math.round((enToJpCorrect / enToJpTotal) * 100) : 0;

  const bestSprintScore = stats.bestSprintScore || 0;
  const sprintRunsCount = stats.sprintRunsCount || 0;
  const sprintCorrectTotal = stats.sprintCorrectTotal || 0;
  const sprintAnswersTotal = stats.sprintAnswersTotal || 0;
  const avgSprintScore =
    sprintRunsCount > 0 ? (sprintCorrectTotal / sprintRunsCount).toFixed(1) : '0.0';
  const sprintAccuracy =
    sprintAnswersTotal > 0 ? Math.round((sprintCorrectTotal / sprintAnswersTotal) * 100) : 0;

  const sortedLeaderboard = useMemo(() => {
    const copy = leaderboard.filter((entry) => !bannedUidSet.has(entry.ownerId));
    copy.sort((a, b) => {
      if (rankingSort === 'totalCorrect') {
        if (b.totalCorrect !== a.totalCorrect) return b.totalCorrect - a.totalCorrect;
        if (b.cumulativeAccuracy !== a.cumulativeAccuracy) {
          return b.cumulativeAccuracy - a.cumulativeAccuracy;
        }
        return b.bestScore - a.bestScore;
      }
      if (rankingSort === 'accuracy') {
        if (b.cumulativeAccuracy !== a.cumulativeAccuracy) {
          return b.cumulativeAccuracy - a.cumulativeAccuracy;
        }
        if (b.totalCorrect !== a.totalCorrect) {
          return b.totalCorrect - a.totalCorrect;
        }
        return b.bestScore - a.bestScore;
      }
      if (rankingSort === 'xp') {
        if (b.pointsXP !== a.pointsXP) return b.pointsXP - a.pointsXP;
        if (b.totalCorrect !== a.totalCorrect) return b.totalCorrect - a.totalCorrect;
        return b.bestScore - a.bestScore;
      }
      if (b.bestScore !== a.bestScore) return b.bestScore - a.bestScore;
      if (b.bestAccuracy !== a.bestAccuracy) return b.bestAccuracy - a.bestAccuracy;
      return a.achievedAtMs - b.achievedAtMs;
    });
    return copy;
  }, [leaderboard, bannedUidSet, rankingSort]);

  const myRankIndex = useMemo(() => {
    if (!user) return -1;
    return sortedLeaderboard.findIndex((e) => e.ownerId === user.uid);
  }, [sortedLeaderboard, user]);

  const myEntry = myRankIndex >= 0 ? sortedLeaderboard[myRankIndex] : undefined;

  const handleConfirmDeleteSelf = async () => {
    if (!onDeleteLeaderboardEntry || deletingEntry) return;
    setDeletingEntry(true);
    setLeaderboardError('');
    setRankingNotice('');
    try {
      await onDeleteLeaderboardEntry();
      setConfirmDeleteOpen(false);
      setRankingNotice(
        language === AppLanguage.JA
          ? 'ランキングからあなたの記録を削除しました。いつでも再登録できます。'
          : 'Your ranking entry has been deleted. You can rejoin anytime.'
      );
    } catch (err) {
      setLeaderboardError(formatFriendlyErrorMessage(err, language));
      setConfirmDeleteOpen(false);
    } finally {
      setDeletingEntry(false);
    }
  };

  const handleRejoinLeaderboard = async () => {
    if (!onJoinLeaderboard || joiningRanking) return;
    setJoiningRanking(true);
    setLeaderboardError('');
    setRankingNotice('');
    try {
      await onJoinLeaderboard();
      setRankingNotice(
        language === AppLanguage.JA
          ? 'ランキングにあなたの記録を再登録しました。'
          : 'Your ranking entry has been restored.'
      );
    } catch (err) {
      setLeaderboardError(formatFriendlyErrorMessage(err, language));
    } finally {
      setJoiningRanking(false);
    }
  };

  const getShareText = () => {
    const appName = language === AppLanguage.JA ? 'システム英単語 トレーナー' : 'System Vocab Trainer';
    const dayPrompt = language === AppLanguage.JA ? '連続学習日数' : 'Study Streak';
    const xpPrompt = language === AppLanguage.JA ? '総獲得ポイント' : 'Total Points';
    const masteryPrompt = language === AppLanguage.JA ? '総語彙マスター数' : 'Vocab Mastered';
    const accuracyPrompt = language === AppLanguage.JA ? '累計正答率' : 'Cumulative Accuracy';
    const sprintLine =
      bestSprintScore > 0 ? `\n30秒スピードクイズ自己ベスト: ${bestSprintScore}問` : '';

    return (
      `【${appName}】学習記録\n` +
      `${dayPrompt}: ${stats.streakDays} 日間\n` +
      `${xpPrompt}: ${stats.pointsXP} XP\n` +
      `${masteryPrompt}: ${masteredCount} / ${totalWordsCount} 単語 (${generalProgressRatio}%)\n` +
      `${accuracyPrompt}: ${overallAccuracy}% (${stats.correctAnswersCount}/${stats.totalAnswersCount})${sprintLine}\n` +
      `#シスタン #大学受験 #英語学習`
    );
  };

  const handleCopyShare = () => {
    navigator.clipboard.writeText(getShareText());
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  return (
    <div className="max-w-5xl mx-auto px-3 sm:px-4 py-4 space-y-5">
      {/* Sub-navigation between Overview & Public Ranking */}
      <div className="flex justify-center">
        <GlassTabs<StatsSubTab>
          aria-label={t.stats}
          value={subTab}
          onValueChange={setSubTab}
          size="md"
          className="w-full max-w-xs grid grid-cols-2"
          itemClassName="min-w-0 px-3"
          options={[
            {
              value: 'overview',
              icon: <BarChart3 className="w-3.5 h-3.5" />,
              label: t.statsTabOverview,
            },
            {
              value: 'ranking',
              icon: <Trophy className="w-3.5 h-3.5 text-amber-500" />,
              label: t.statsTabRanking,
            },
          ]}
        />
      </div>

      {/* ================= 1. OVERVIEW STATS ================= */}
      {subTab === 'overview' && (
        <div className="space-y-5">
          {/* Expanded KPI Summary GlassCards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
            <GlassCard className="p-3.5 sm:p-5 rounded-[24px] min-w-0">
              <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400">
                {t.cumulativeAccuracy}
              </p>
              <p className="text-xl sm:text-2xl font-black text-[#007AFF] dark:text-[#60A5FA] mt-1 tabular-nums">
                {overallAccuracy}%
              </p>
              <p className="text-[10.5px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-1.5 tabular-nums break-words">
                正解 {stats.correctAnswersCount} / {stats.totalAnswersCount}問 (誤答 {incorrectTotalCount})
              </p>
              <div className="w-full bg-slate-900/10 dark:bg-white/10 h-1.5 rounded-full mt-2.5 overflow-hidden">
                <div style={{ width: `${overallAccuracy}%` }} className="bg-[#007AFF] h-full rounded-full" />
              </div>
            </GlassCard>

            <GlassCard className="p-3.5 sm:p-5 rounded-[24px] min-w-0">
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                単語マスター数 (総合)
              </p>
              <p className="text-2xl font-black text-slate-900 dark:text-white mt-1 tabular-nums">
                {masteredCount}{' '}
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  / {totalWordsCount}
                </span>
              </p>
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-1.5 tabular-nums">
                進捗 {generalProgressRatio}% · 完全習得 {perfectMasteredCount}語
              </p>
              <div className="w-full bg-slate-900/10 dark:bg-white/10 h-1.5 rounded-full mt-2.5 overflow-hidden">
                <div style={{ width: `${generalProgressRatio}%` }} className="bg-emerald-500 h-full rounded-full" />
              </div>
            </GlassCard>

            <GlassCard className="p-3.5 sm:p-5 rounded-[24px] min-w-0">
              <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <Zap className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                {t.sprintBestScore}
              </p>
              <p className="text-xl sm:text-2xl font-black text-amber-600 dark:text-amber-400 mt-1 tabular-nums">
                {bestSprintScore}{' '}
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">問</span>
              </p>
              <p className="text-[10.5px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-1.5 tabular-nums break-words">
                平均 {avgSprintScore}問 · {sprintRunsCount}回 · 正答率 {sprintAccuracy}%
              </p>
            </GlassCard>

            <GlassCard className="p-3.5 sm:p-5 rounded-[24px] min-w-0">
              <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400">
                {t.streak} / XP
              </p>
              <p className="text-xl sm:text-2xl font-black text-orange-600 dark:text-orange-400 mt-1 flex items-baseline gap-1 tabular-nums">
                {stats.streakDays} <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">日連続</span>
              </p>
              <p className="text-[10.5px] sm:text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-1.5 tabular-nums break-words">
                {stats.pointsXP.toLocaleString()} XP · {stats.solvedQuizzesCount}回テスト完了
              </p>
            </GlassCard>
          </div>

          {/* Mode Accuracy & Detailed Counters */}
          <GlassCard className="p-4 sm:p-6 space-y-5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2 pb-3 border-b border-slate-900/10 dark:border-white/10">
              <Target className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA]" />
              {t.modeAccuracy}
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 tabular-nums">
              <div className="min-w-0">
                <div className="flex items-center justify-between gap-2 flex-wrap text-xs font-bold mb-1.5">
                  <span className="text-slate-800 dark:text-slate-200">日 → 英（スペル入力）正答率</span>
                  <span className="text-slate-600 dark:text-slate-300 shrink-0">
                    {jpToEnAccuracy}% ({jpToEnCorrect} / {jpToEnTotal})
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-900/10 dark:bg-white/10 rounded-full overflow-hidden">
                  <div
                    style={{ width: `${jpToEnAccuracy}%` }}
                    className="bg-gradient-to-r from-[#007AFF] to-indigo-500 h-full rounded-full transition-all"
                  />
                </div>
              </div>

              <div className="min-w-0">
                <div className="flex items-center justify-between gap-2 flex-wrap text-xs font-bold mb-1.5">
                  <span className="text-slate-800 dark:text-slate-200">英 → 日（4択）正答率</span>
                  <span className="text-slate-600 dark:text-slate-300 shrink-0">
                    {enToJpAccuracy}% ({enToJpCorrect} / {enToJpTotal})
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-900/10 dark:bg-white/10 rounded-full overflow-hidden">
                  <div
                    style={{ width: `${enToJpAccuracy}%` }}
                    className="bg-gradient-to-r from-emerald-400 to-teal-500 h-full rounded-full transition-all"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3 pt-2 tabular-nums text-xs">
              <div className="p-3 rounded-2xl bg-slate-900/[0.035] dark:bg-white/[0.05] border border-slate-900/8 dark:border-white/10 min-w-0">
                <p className="text-slate-500 dark:text-slate-400 font-semibold">要復習単語</p>
                <p className="text-lg font-black text-rose-600 dark:text-rose-400 mt-0.5">{weakWordsCount}語</p>
              </div>
              <div className="p-3 rounded-2xl bg-slate-900/[0.035] dark:bg-white/[0.05] border border-slate-900/8 dark:border-white/10 min-w-0">
                <p className="text-slate-500 dark:text-slate-400 font-semibold">お気に入り</p>
                <p className="text-lg font-black text-amber-500 mt-0.5 flex items-center gap-1">
                  <Star className="w-4 h-4 fill-amber-500 shrink-0" />
                  {stats.favoriteWordIds?.length || 0}語
                </p>
              </div>
              <div className="p-3 rounded-2xl bg-slate-900/[0.035] dark:bg-white/[0.05] border border-slate-900/8 dark:border-white/10 min-w-0">
                <p className="text-slate-500 dark:text-slate-400 font-semibold">単語帳閲覧</p>
                <p className="text-lg font-black text-slate-900 dark:text-white mt-0.5 flex items-center gap-1">
                  <BookOpen className="w-4 h-4 text-[#007AFF] shrink-0" />
                  {stats.viewedWordsCount}回
                </p>
              </div>
              <div className="p-3 rounded-2xl bg-slate-900/[0.035] dark:bg-white/[0.05] border border-slate-900/8 dark:border-white/10 min-w-0">
                <p className="text-slate-500 dark:text-slate-400 font-semibold">テスト完了回数</p>
                <p className="text-lg font-black text-slate-900 dark:text-white mt-0.5">
                  {stats.solvedQuizzesCount}回
                </p>
              </div>
            </div>
          </GlassCard>

          {/* POS Breakdown & Top Weak Words */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <GlassCard className="p-4 sm:p-6 space-y-4">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2 pb-3 border-b border-slate-900/10 dark:border-white/10">
                <BookOpen className="w-4 h-4 text-emerald-500" />
                {t.posBreakdown}
              </h3>
              <div className="space-y-3 tabular-nums">
                {posStats.map((pos) => (
                  <div key={pos.label}>
                    <div className="flex items-center justify-between gap-2 text-xs font-bold mb-1">
                      <span className="text-slate-800 dark:text-slate-200">{pos.label}</span>
                      <span className="text-slate-500 dark:text-slate-400 shrink-0">
                        {pos.mastered} / {pos.total} ({pos.ratio}%)
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-900/10 dark:bg-white/10 rounded-full overflow-hidden">
                      <div
                        style={{ width: `${pos.ratio}%` }}
                        className="bg-emerald-500 h-full rounded-full transition-all"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </GlassCard>

            <GlassCard className="p-4 sm:p-6 space-y-4">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2 pb-3 border-b border-slate-900/10 dark:border-white/10">
                <AlertCircle className="w-4 h-4 text-rose-500" />
                {t.weakWordsTop}
              </h3>
              {topWeakWords.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-8 text-center">
                  誤答した単語はまだありません。テストに挑戦すると苦手単語が分析されます。
                </p>
              ) : (
                <div className="divide-y divide-slate-900/10 dark:divide-white/10 text-xs tabular-nums">
                  {topWeakWords.map((item) => (
                    <div key={item.word.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline gap-2 flex-wrap">
                          <span className="font-mono text-[10px] text-slate-400">No.{item.word.id}</span>
                          <span className="font-extrabold text-slate-900 dark:text-white break-words">{item.word.word}</span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-300 truncate">{item.word.meaning}</p>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="block font-extrabold text-rose-600 dark:text-rose-400">
                          誤答 {item.incorrect}回
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">
                          正答率 {item.accuracy}%
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </GlassCard>
          </div>

          {/* Global Best & Worst Accuracy Words */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <GlassCard className="p-4 sm:p-6 space-y-4">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-900/10 dark:border-white/10">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2 min-w-0">
                  <TrendingUp className="w-4 h-4 text-emerald-500 shrink-0" />
                  <span className="truncate">全体正答率が高いワード</span>
                </h3>
                <span className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 shrink-0">
                  上位10語
                </span>
              </div>
              {topGlobalBestWords.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-8 text-center">
                  全体の解答データがまだありません。クイズを解くとみんなの正答率が集計されます。
                </p>
              ) : (
                <div className="max-h-72 overflow-y-auto pr-1 divide-y divide-slate-900/10 dark:divide-white/10 text-xs tabular-nums">
                  {topGlobalBestWords.map((item, idx) => (
                    <div key={item.word.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1 flex items-start gap-2">
                        <span className="w-5 h-5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-black text-[10px] flex items-center justify-center shrink-0 mt-0.5">
                          {idx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline gap-1.5 flex-wrap">
                            <span className="font-mono text-[10px] text-slate-400">No.{item.word.id}</span>
                            <span className="font-extrabold text-slate-900 dark:text-white break-words">{item.word.word}</span>
                          </div>
                          <p className="text-slate-600 dark:text-slate-300 truncate">{item.word.meaning}</p>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="block font-extrabold text-emerald-600 dark:text-emerald-400">
                          {item.accuracy}%
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">
                          {item.correct}/{item.total}回
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </GlassCard>

            <GlassCard className="p-4 sm:p-6 space-y-4">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-900/10 dark:border-white/10">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2 min-w-0">
                  <TrendingDown className="w-4 h-4 text-rose-500 shrink-0" />
                  <span className="truncate">全体正答率ワーストワード</span>
                </h3>
                <span className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 shrink-0">
                  下位10語
                </span>
              </div>
              {topGlobalWorstWords.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-8 text-center">
                  全体の解答データがまだありません。クイズを解くとみんなの正答率が集計されます。
                </p>
              ) : (
                <div className="max-h-72 overflow-y-auto pr-1 divide-y divide-slate-900/10 dark:divide-white/10 text-xs tabular-nums">
                  {topGlobalWorstWords.map((item, idx) => (
                    <div key={item.word.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1 flex items-start gap-2">
                        <span className="w-5 h-5 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 font-black text-[10px] flex items-center justify-center shrink-0 mt-0.5">
                          {idx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline gap-1.5 flex-wrap">
                            <span className="font-mono text-[10px] text-slate-400">No.{item.word.id}</span>
                            <span className="font-extrabold text-slate-900 dark:text-white break-words">{item.word.word}</span>
                          </div>
                          <p className="text-slate-600 dark:text-slate-300 truncate">{item.word.meaning}</p>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="block font-extrabold text-rose-600 dark:text-rose-400">
                          {item.accuracy}%
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400">
                          {item.correct}/{item.total}回
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </GlassCard>
          </div>

          {/* Stage Breakdown Progress */}
          <GlassCard className="p-4 sm:p-6 space-y-5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2 pb-3 border-b border-slate-900/10 dark:border-white/10">
              <BarChart3 className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA]" />
              ステージごとのマスター進捗
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 tabular-nums">
              <div className="space-y-4 min-w-0">
                <div>
                  <div className="flex items-center justify-between gap-2 flex-wrap text-xs font-bold mb-1.5">
                    <span className="text-slate-800 dark:text-slate-200">Stage 1 : 1～600番（基本英単語）</span>
                    <span className="text-slate-500 dark:text-slate-400 shrink-0">
                      {ch1.mastered} / {ch1.total} ({ch1.ratio}%)
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-slate-900/10 dark:bg-white/10 rounded-full overflow-hidden">
                    <div
                      style={{ width: `${ch1.ratio}%` }}
                      className="bg-gradient-to-r from-teal-400 to-emerald-500 h-full rounded-full transition-all"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 flex-wrap text-xs font-bold mb-1.5">
                    <span className="text-slate-800 dark:text-slate-200">Stage 2 : 601～1200番（必須英単語）</span>
                    <span className="text-slate-500 dark:text-slate-400 shrink-0">
                      {ch2.mastered} / {ch2.total} ({ch2.ratio}%)
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-slate-900/10 dark:bg-white/10 rounded-full overflow-hidden">
                    <div
                      style={{ width: `${ch2.ratio}%` }}
                      className="bg-gradient-to-r from-sky-400 to-[#007AFF] h-full rounded-full transition-all"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-4 min-w-0">
                <div>
                  <div className="flex items-center justify-between gap-2 flex-wrap text-xs font-bold mb-1.5">
                    <span className="text-slate-800 dark:text-slate-200">Stage 3 : 1201～1700番（実力英単語）</span>
                    <span className="text-slate-500 dark:text-slate-400 shrink-0">
                      {ch3.mastered} / {ch3.total} ({ch3.ratio}%)
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-slate-900/10 dark:bg-white/10 rounded-full overflow-hidden">
                    <div
                      style={{ width: `${ch3.ratio}%` }}
                      className="bg-gradient-to-r from-indigo-500 to-violet-500 h-full rounded-full transition-all"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 flex-wrap text-xs font-bold mb-1.5">
                    <span className="text-slate-800 dark:text-slate-200">Stage 4 : 1701～2027番（最難関＆多義語）</span>
                    <span className="text-slate-500 dark:text-slate-400 shrink-0">
                      {ch4.mastered} / {ch4.total} ({ch4.ratio}%)
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-slate-900/10 dark:bg-white/10 rounded-full overflow-hidden">
                    <div
                      style={{ width: `${ch4.ratio}%` }}
                      className="bg-gradient-to-r from-violet-500 to-rose-500 h-full rounded-full transition-all"
                    />
                  </div>
                </div>
              </div>
            </div>
          </GlassCard>

          {/* Daily Study Time & XP Progression (Recharts) */}
          <DailyActivityChart
            xpHistory={stats.xpHistory}
            studyTimeHistory={stats.studyTimeHistory}
            language={language}
          />

          {/* Social Media Sharing */}
          <GlassCard className="p-4 sm:p-6 space-y-4">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2 pb-3 border-b border-slate-900/10 dark:border-white/10">
              <Share2 className="w-4 h-4 text-emerald-500" />
              {t.shareTitle}
            </h3>

            <div className="flex flex-col md:flex-row gap-5 items-stretch">
              <div className="flex-1 bg-gradient-to-br from-slate-900 via-slate-900 to-[#0B2A5A] text-white rounded-2xl p-4 sm:p-5 border border-white/15 flex flex-col justify-between shadow-md min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold tracking-wider text-[#60A5FA] uppercase font-mono truncate">
                    System Vocab Certificate
                  </span>
                  <Flame className="w-4 h-4 text-orange-400 fill-orange-400 shrink-0" />
                </div>

                <div className="my-4 sm:my-5 space-y-1">
                  <p className="text-[11px] font-semibold text-slate-400">Current Standing</p>
                  <h4 className="text-base sm:text-lg font-bold tracking-tight text-white">
                    {language === AppLanguage.JA ? 'システム英単語を特訓中' : 'Learning System English Vocab'}
                  </h4>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-2 pt-3 border-t border-white/10 mt-3 text-center tabular-nums">
                    <div>
                      <p className="text-[10px] font-semibold text-slate-400">Streak</p>
                      <p className="text-xs sm:text-sm font-extrabold text-orange-400">{stats.streakDays}d</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold text-slate-400">Accuracy</p>
                      <p className="text-xs sm:text-sm font-extrabold text-emerald-400">{overallAccuracy}%</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold text-slate-400">30s Best</p>
                      <p className="text-xs sm:text-sm font-extrabold text-amber-400">{bestSprintScore}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-semibold text-slate-400">Points</p>
                      <p className="text-xs sm:text-sm font-extrabold text-[#60A5FA] truncate">{stats.pointsXP.toLocaleString()}</p>
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex-1 flex flex-col justify-between gap-4 py-1">
                <div className="space-y-1.5">
                  <p className="text-sm font-bold text-slate-900 dark:text-white">{t.share}</p>
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {t.shareDesc} SNSハッシュタグを付加したテキストがクリップボードにコピーされます。
                  </p>
                </div>

                <GlassButton
                  id="share-record-copy-btn"
                  material="tinted"
                  size="lg"
                  onClick={handleCopyShare}
                  icon={copied ? <ClipboardCheck className="w-4 h-4" /> : <Share2 className="w-4 h-4" />}
                  iconPosition="start"
                  className={`w-full text-white ${
                    copied ? 'bg-emerald-600 dark:bg-emerald-500' : 'bg-[#007AFF] dark:bg-[#0A84FF]'
                  }`}
                >
                  {copied ? t.copySuccess : 'シェア用テキストをコピー'}
                </GlassButton>
              </div>
            </div>
          </GlassCard>
        </div>
      )}

      {/* ================= 2. PUBLIC GLOBAL RANKING ================= */}
      {subTab === 'ranking' && (
        <div className="space-y-5">
          <GlassCard className="p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <Trophy className="w-5 h-5 text-amber-500" />
                  {t.rankingTitle}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {t.rankingDesc}
                </p>
              </div>

              {!user && (
                <div className="flex items-center gap-2 shrink-0 flex-wrap w-full sm:w-auto">
                  <GlassButton
                    id="ranking-signin-btn"
                    material="tinted"
                    size="sm"
                    disabled={authLoading}
                    onClick={onSignIn}
                    icon={authLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5" />}
                    iconPosition="start"
                    className="w-full sm:w-auto bg-[#007AFF] dark:bg-[#0A84FF] text-white"
                  >
                    {authLoading ? t.signingIn : t.signInGoogle}
                  </GlassButton>
                </div>
              )}
            </div>

            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-3 border-t border-slate-900/10 dark:border-white/10">
              <div className="text-xs font-bold text-slate-700 dark:text-slate-200 tabular-nums flex items-center gap-2 flex-wrap">
                {user ? (
                  <>
                    <span>
                      あなたの順位:{' '}
                      <span className="text-[#007AFF] dark:text-[#60A5FA] text-sm font-black">
                        {myRankIndex >= 0
                          ? `#${myRankIndex + 1}`
                          : hideFromLeaderboard
                            ? '削除済み（非公開）'
                            : '記録作成中'}
                      </span>
                    </span>
                    <span className="opacity-35">·</span>
                    <span>総正解数: {stats.correctAnswersCount.toLocaleString()}問</span>
                    <span className="opacity-35">·</span>
                    <span>累計正答率: {overallAccuracy}%</span>
                    <span className="opacity-35">·</span>
                    <span>30秒ベスト: {bestSprintScore}問</span>
                    {myEntry && onDeleteLeaderboardEntry && (
                      <GlassButton
                        id="ranking-delete-self-btn"
                        size="sm"
                        material="clear"
                        onClick={() => setConfirmDeleteOpen(true)}
                        icon={<Trash2 className="w-3.5 h-3.5" />}
                        iconPosition="start"
                        className="text-rose-600 dark:text-rose-400 !px-3 text-xs"
                      >
                        自分の記録を削除
                      </GlassButton>
                    )}
                    {!myEntry && onJoinLeaderboard && (
                      <GlassButton
                        id="ranking-rejoin-btn"
                        size="sm"
                        material="clear"
                        disabled={joiningRanking}
                        onClick={handleRejoinLeaderboard}
                        icon={
                          joiningRanking ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <UserPlus className="w-3.5 h-3.5" />
                          )
                        }
                        iconPosition="start"
                        className="text-[#007AFF] dark:text-[#60A5FA] !px-3 text-xs"
                      >
                        ランキングに登録する
                      </GlassButton>
                    )}
                  </>
                ) : (
                  <span className="text-slate-500 dark:text-slate-400 font-medium">
                    {t.rankingSignInPrompt}
                  </span>
                )}
              </div>

              <GlassTabs<RankingSortKey>
                aria-label="ランキング並び替え"
                value={rankingSort}
                onValueChange={setRankingSort}
                size="sm"
                className="w-full lg:w-auto grid grid-cols-4 lg:inline-flex shrink-0"
                itemClassName="min-w-0 !px-1 sm:!px-3 text-[11px] sm:text-xs"
                options={[
                  { value: 'accuracy', label: '正答率' },
                  { value: 'totalCorrect', label: '総正解数' },
                  { value: 'bestScore', label: '30秒' },
                  { value: 'xp', label: '総XP' },
                ]}
              />
            </div>
          </GlassCard>

          {rankingNotice && (
            <div className="p-3.5 rounded-2xl bg-emerald-500/12 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs font-bold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{rankingNotice}</span>
            </div>
          )}

          {leaderboardError && (
            <div className="p-4 rounded-2xl bg-rose-500/12 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{leaderboardError}</span>
            </div>
          )}

          <GlassCard className="p-3 sm:p-6">
            {leaderboardLoading ? (
              <div className="py-12 flex items-center justify-center gap-2 text-xs font-bold text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin" />
                読み込み中...
              </div>
            ) : sortedLeaderboard.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-10 text-center">
                {t.rankingEmpty}
              </p>
            ) : (
              <div className="divide-y divide-slate-900/10 dark:divide-white/10">
                {sortedLeaderboard.map((entry, idx) => {
                  const rank = idx + 1;
                  const isMe = Boolean(user && entry.ownerId === user.uid);
                  const safePhoto = getSafePhotoUrl(entry.photoURL);
                  const initial = entry.displayName.charAt(0).toUpperCase();

                  return (
                    <div
                      key={entry.ownerId}
                      className={`py-3 sm:py-3.5 px-1.5 sm:px-2.5 rounded-2xl flex items-center justify-between gap-2 sm:gap-3 ${
                        isMe ? 'bg-[#007AFF]/10 dark:bg-[#0A84FF]/15' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
                        <div
                          className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center font-black text-[11px] sm:text-xs shrink-0 tabular-nums ${
                            rank === 1
                              ? 'bg-amber-400/25 text-amber-600 dark:text-amber-300'
                              : rank === 2
                                ? 'bg-slate-400/25 text-slate-600 dark:text-slate-200'
                                : rank === 3
                                  ? 'bg-orange-400/25 text-orange-600 dark:text-orange-300'
                                  : 'bg-slate-900/5 dark:bg-white/10 text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {rank <= 3 ? <Medal className="w-3.5 h-3.5 sm:w-4 sm:h-4" /> : `#${rank}`}
                        </div>

                        {safePhoto ? (
                          <img
                            src={safePhoto}
                            alt={entry.displayName}
                            className="w-8 h-8 sm:w-9 sm:h-9 rounded-full object-cover shrink-0 border border-slate-900/10 dark:border-white/15"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-[#007AFF] text-white text-xs font-extrabold flex items-center justify-center shrink-0">
                            {initial}
                          </div>
                        )}

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white truncate">
                              {entry.displayName}
                            </span>
                            {isMe && (
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#007AFF] text-white shrink-0">
                                あなた
                              </span>
                            )}
                          </div>
                          <p className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                            総正解 {entry.totalCorrect.toLocaleString()}問 · 30秒 {entry.bestScore}問 · {entry.pointsXP.toLocaleString()} XP
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 sm:gap-2 shrink-0 tabular-nums max-w-[8rem] sm:max-w-none">
                        <div className="text-right min-w-0">
                          {rankingSort === 'totalCorrect' ? (
                            <>
                              <p className="text-base sm:text-lg font-black text-emerald-600 dark:text-emerald-400">
                                {entry.totalCorrect.toLocaleString()}
                                <span className="text-[11px] sm:text-xs font-bold ml-0.5">問</span>
                              </p>
                              <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                                正答率 {entry.cumulativeAccuracy}% · 30秒 {entry.bestScore}問
                              </p>
                            </>
                          ) : rankingSort === 'bestScore' ? (
                            <>
                              <p className="text-base sm:text-lg font-black text-amber-600 dark:text-amber-400">
                                {entry.bestScore}
                                <span className="text-[11px] sm:text-xs font-bold ml-0.5">問</span>
                              </p>
                              <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                                正答率 {entry.cumulativeAccuracy}% · 総正解 {entry.totalCorrect.toLocaleString()}
                              </p>
                            </>
                          ) : rankingSort === 'xp' ? (
                            <>
                              <p className="text-base sm:text-lg font-black text-emerald-600 dark:text-emerald-400">
                                {entry.pointsXP.toLocaleString()}
                                <span className="text-[11px] sm:text-xs font-bold ml-0.5">XP</span>
                              </p>
                              <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                                正答率 {entry.cumulativeAccuracy}% · 総正解 {entry.totalCorrect.toLocaleString()}
                              </p>
                            </>
                          ) : (
                            <>
                              <p className="text-base sm:text-lg font-black text-[#007AFF] dark:text-[#60A5FA]">
                                {entry.cumulativeAccuracy}%
                              </p>
                              <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                                総正解 {entry.totalCorrect.toLocaleString()} · 30秒 {entry.bestScore}
                              </p>
                            </>
                          )}
                        </div>

                        {isMe && onDeleteLeaderboardEntry && (
                          <button
                            type="button"
                            id="ranking-row-delete-self-btn"
                            onClick={() => setConfirmDeleteOpen(true)}
                            title="ランキングから自分の記録を削除"
                            aria-label="ランキングから自分の記録を削除"
                            className="p-1.5 sm:p-2 rounded-full text-rose-500 hover:bg-rose-500/15 transition-colors cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </GlassCard>

          <GlassDialog alert open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
            <GlassDialogContent>
              <GlassDialogIcon className="text-rose-500">
                <Trash2 />
              </GlassDialogIcon>
              <GlassDialogTitle>ランキングから記録を削除しますか？</GlassDialogTitle>
              <GlassDialogDescription>
                公開ランキングからあなたの表示のみを削除します。アカウント内の学習履歴や統計データは消えません。後でいつでも再登録できます。
              </GlassDialogDescription>
              <GlassDialogFooter>
                <GlassDialogClose disabled={deletingEntry}>キャンセル</GlassDialogClose>
                <GlassDialogClose
                  id="confirm-delete-ranking-btn"
                  variant="destructive"
                  disabled={deletingEntry}
                  action={handleConfirmDeleteSelf}
                >
                  {deletingEntry ? '削除中...' : '削除する'}
                </GlassDialogClose>
              </GlassDialogFooter>
            </GlassDialogContent>
          </GlassDialog>
        </div>
      )}
    </div>
  );
};
