/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  CheckCircle2,
  Flame,
  RefreshCw,
  SlidersHorizontal,
  Target,
} from 'lucide-react';
import { AppLanguage } from '../types';
import {
  DAILY_GOAL_PRESETS,
  getRecentDaysSeries,
  useDailyGoal,
} from '../lib/spacedRepetition';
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

type GoalTabValue = '10' | '20' | '30' | '50' | '100';

interface DailyGoalCardProps {
  language: AppLanguage;
  dueCount: number;
  variant?: 'compact' | 'full';
  onStartDueReview?: () => void;
}

export const DailyGoalCard: React.FC<DailyGoalCardProps> = ({
  language,
  dueCount,
  variant = 'compact',
  onStartDueReview,
}) => {
  const isJa = language === AppLanguage.JA;
  const { goal, todayCount, history, todayStr, pct, remaining, isCompleted, setGoal } = useDailyGoal();
  const [goalDialogOpen, setGoalDialogOpen] = useState(false);

  const ringSize = variant === 'full' ? 68 : 54;
  const strokeWidth = variant === 'full' ? 6 : 5;
  const radius = (ringSize - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - pct / 100);

  const recentDays = variant === 'full' ? getRecentDaysSeries(history, 7) : [];
  const maxBarCount = Math.max(goal, ...recentDays.map((d) => d.count), 1);

  return (
    <>
      <GlassCard
        className={
          variant === 'full'
            ? 'p-4 sm:p-6 rounded-[24px] space-y-4'
            : 'p-3.5 sm:p-4 rounded-[22px]'
        }
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3.5 min-w-0">
            {/* Circular Progress Ring */}
            <div
              className="relative shrink-0 flex items-center justify-center"
              style={{ width: ringSize, height: ringSize }}
              aria-label={`${isJa ? '今日の目標進捗' : 'Daily goal progress'} ${pct}%`}
            >
              <svg width={ringSize} height={ringSize} className="-rotate-90">
                <circle
                  cx={ringSize / 2}
                  cy={ringSize / 2}
                  r={radius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={strokeWidth}
                  className="text-slate-900/10 dark:text-white/15"
                />
                <circle
                  cx={ringSize / 2}
                  cy={ringSize / 2}
                  r={radius}
                  fill="none"
                  stroke={isCompleted ? '#10B981' : '#007AFF'}
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={dashOffset}
                  className="transition-[stroke-dashoffset] duration-300 ease-out"
                />
              </svg>
              <span
                className={`absolute text-xs font-black tabular-nums ${
                  isCompleted
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-[#007AFF] dark:text-[#60A5FA]'
                }`}
              >
                {pct}%
              </span>
            </div>

            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white inline-flex items-center gap-1">
                  {isCompleted ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                  ) : (
                    <Target className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
                  )}
                  {isJa ? '今日の学習目標' : 'Daily Goal'}
                </span>
                <button
                  id={`daily-goal-adjust-btn-${variant}`}
                  type="button"
                  onClick={() => setGoalDialogOpen(true)}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 dark:text-slate-400 hover:text-[#007AFF] dark:hover:text-[#60A5FA] transition cursor-pointer"
                  title={isJa ? '1日の目標数を変更' : 'Change daily target'}
                >
                  <SlidersHorizontal className="w-3 h-3" />
                  <span>{isJa ? '目標変更' : 'Edit'}</span>
                </button>
              </div>

              <p className="text-sm sm:text-base font-black text-slate-900 dark:text-white tabular-nums">
                {todayCount}
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  {' '}
                  / {goal} {isJa ? '語' : 'words'}
                </span>
              </p>

              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 leading-snug">
                {isCompleted
                  ? isJa
                    ? '今日の目標を達成しました！'
                    : 'Daily goal completed!'
                  : isJa
                    ? `あと ${remaining}語（テスト・カード合算）`
                    : `${remaining} left (quiz + flashcards)`}
              </p>
            </div>
          </div>

          {/* Due-Review Action */}
          <div className="flex items-center gap-2 shrink-0 sm:justify-end">
            {dueCount > 0 ? (
              onStartDueReview ? (
                <GlassButton
                  id={`start-due-review-btn-${variant}`}
                  type="button"
                  size="sm"
                  material="tinted"
                  onClick={onStartDueReview}
                  icon={<RefreshCw className="w-3.5 h-3.5" />}
                  iconPosition="start"
                  className="w-full sm:w-auto bg-rose-500 dark:bg-rose-500 text-white text-xs whitespace-nowrap"
                >
                  {isJa ? `今日の復習 (${dueCount}語)` : `Review Due (${dueCount})`}
                </GlassButton>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-rose-500/12 text-rose-600 dark:text-rose-400 text-xs font-bold tabular-nums">
                  <Flame className="w-3.5 h-3.5 shrink-0" />
                  {isJa ? `復習期限 ${dueCount}語` : `${dueCount} due for review`}
                </span>
              )
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-xs font-bold">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                {isJa ? '復習期限なし' : 'All caught up'}
              </span>
            )}
          </div>
        </div>

        {/* 7-Day Goal Completion Mini Chart (Stats Tab only) */}
        {variant === 'full' && (
          <div className="pt-3 border-t border-slate-900/10 dark:border-white/10 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
              <span>{isJa ? '直近7日間の学習数（目標ライン付き）' : 'Last 7 days vs daily goal'}</span>
              <span className="tabular-nums">
                {isJa ? `目標 ${goal}語/日` : `Goal ${goal}/day`}
              </span>
            </div>
            <div className="relative grid grid-cols-7 gap-1.5 sm:gap-2 items-end h-20 pt-2">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute left-0 right-0 border-t border-dashed border-emerald-500/60"
                style={{ bottom: `calc(${Math.min(100, (goal / maxBarCount) * 100)}% * 0.72 + 1.1rem)` }}
              />
              {recentDays.map((day) => {
                const barPct = Math.max(day.count > 0 ? 8 : 2, Math.round((day.count / maxBarCount) * 100));
                const hit = day.count >= goal;
                const isToday = day.date === todayStr;
                return (
                  <div key={day.date} className="flex flex-col items-center justify-end h-full gap-1 min-w-0">
                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 tabular-nums leading-none">
                      {day.count > 0 ? day.count : ''}
                    </span>
                    <div className="w-full max-w-[2.25rem] flex-1 flex items-end">
                      <div
                        className={`w-full rounded-t-lg transition-all duration-300 ${
                          hit
                            ? 'bg-emerald-500'
                            : isToday
                              ? 'bg-[#007AFF]'
                              : day.count > 0
                                ? 'bg-[#007AFF]/55 dark:bg-[#60A5FA]/55'
                                : 'bg-slate-900/8 dark:bg-white/10'
                        }`}
                        style={{ height: `${barPct}%` }}
                        title={`${day.label}: ${day.count}${isJa ? '語' : ' words'}`}
                      />
                    </div>
                    <span
                      className={`text-[10px] tabular-nums leading-none ${
                        isToday
                          ? 'font-black text-[#007AFF] dark:text-[#60A5FA]'
                          : 'font-semibold text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {day.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </GlassCard>

      <GlassDialog open={goalDialogOpen} onOpenChange={setGoalDialogOpen}>
        <GlassDialogContent>
          <GlassDialogIcon className="text-[#007AFF] dark:text-[#60A5FA]">
            <Target />
          </GlassDialogIcon>
          <GlassDialogTitle>
            {isJa ? '1日の学習目標を設定' : 'Set Daily Study Goal'}
          </GlassDialogTitle>
          <GlassDialogDescription>
            {isJa
              ? 'テスト回答数と単語カード（わかる・わからない）の合計でカウントされます。'
              : 'Counts both quiz answers and flashcard reviews combined.'}
          </GlassDialogDescription>

          <div className="space-y-3 py-1">
            <GlassTabs<GoalTabValue>
              aria-label={isJa ? '目標語数' : 'Daily goal words'}
              value={String(goal) as GoalTabValue}
              onValueChange={(val) => setGoal(Number(val))}
              size="md"
              className="w-full grid grid-cols-5"
              itemClassName="min-w-0 !px-1 text-xs sm:text-sm font-bold tabular-nums"
              options={DAILY_GOAL_PRESETS.map((preset) => ({
                value: String(preset) as GoalTabValue,
                label: `${preset}${isJa ? '語' : ''}`,
              }))}
            />
            <p className="text-center text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
              {isJa
                ? `現在: ${todayCount} / ${goal}語（${pct}%）`
                : `Today: ${todayCount} / ${goal} words (${pct}%)`}
            </p>
          </div>

          <GlassDialogFooter>
            <GlassDialogClose type="button" className="px-4 text-sm">
              {isJa ? '閉じる' : 'Done'}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>
    </>
  );
};
