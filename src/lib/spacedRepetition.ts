/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import type { UserStats, Word } from '../types';

export type WordProgressEntry = UserStats['wordProgress'][number];

export const DAILY_GOAL_PRESETS = [10, 20, 30, 50, 100] as const;
export const DEFAULT_DAILY_GOAL = 20;

const DAILY_GOAL_STORAGE_KEY = 'system_vocab_daily_goal_words';
const DAILY_REVIEW_HISTORY_KEY = 'system_vocab_daily_review_counts';
const DAILY_GOAL_EVENT = 'system-vocab-daily-goal-changed';

export function getTodayDateStr(): string {
  return new Date().toISOString().split('T')[0];
}

function addDaysToDateStr(dateStr: string, days: number): string {
  const parts = dateStr.split('-').map(Number);
  const d =
    parts.length === 3 && parts.every((n) => Number.isFinite(n))
      ? new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]))
      : new Date();
  d.setUTCDate(d.getUTCDate() + Math.max(0, Math.round(days)));
  return d.toISOString().split('T')[0];
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

export function clampDailyGoal(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_DAILY_GOAL;
  return Math.min(100, Math.max(10, Math.round(n)));
}

/**
 * Simple SM-2 spaced repetition calculation for binary recall (correct / missed).
 */
export function computeNextSM2(
  prev: Partial<WordProgressEntry> | undefined,
  isCorrect: boolean,
  todayStr: string = getTodayDateStr()
): Pick<WordProgressEntry, 'nextReviewAt' | 'intervalDays' | 'easeFactor' | 'repetitions'> {
  const prevEase =
    typeof prev?.easeFactor === 'number' && Number.isFinite(prev.easeFactor)
      ? Math.min(3.0, Math.max(1.3, prev.easeFactor))
      : 2.5;
  const prevInterval =
    typeof prev?.intervalDays === 'number' && Number.isFinite(prev.intervalDays) && prev.intervalDays >= 1
      ? Math.min(365, Math.round(prev.intervalDays))
      : 1;
  const prevReps =
    typeof prev?.repetitions === 'number' && Number.isFinite(prev.repetitions) && prev.repetitions >= 0
      ? Math.min(1000, Math.floor(prev.repetitions))
      : 0;

  if (!isCorrect) {
    return {
      repetitions: 0,
      intervalDays: 1,
      easeFactor: Math.max(1.3, round2(prevEase - 0.2)),
      // Keep missed words immediately eligible in today's due-review queue
      nextReviewAt: todayStr,
    };
  }

  const nextReps = prevReps + 1;
  let nextInterval: number;
  if (nextReps === 1) {
    nextInterval = 1;
  } else if (nextReps === 2) {
    nextInterval = 6;
  } else {
    nextInterval = Math.min(365, Math.max(7, Math.round(prevInterval * prevEase)));
  }

  const nextEase =
    nextReps >= 3 ? Math.min(3.0, round2(prevEase + 0.05)) : prevEase;

  return {
    repetitions: nextReps,
    intervalDays: nextInterval,
    easeFactor: nextEase,
    nextReviewAt: addDaysToDateStr(todayStr, nextInterval),
  };
}

/**
 * Returns studied words whose SM-2 review date has arrived (or legacy missed words).
 * Sorted most overdue first, then by net misses descending.
 */
export function getDueReviewWords(
  words: Word[],
  wordProgress: UserStats['wordProgress'],
  todayStr: string = getTodayDateStr()
): Word[] {
  const due: Array<{ word: Word; dueDate: string; missDiff: number }> = [];
  for (const word of words) {
    const prog = wordProgress[word.id];
    if (!prog) continue;
    const isDueBySchedule =
      typeof prog.nextReviewAt === 'string' && prog.nextReviewAt.length > 0 && prog.nextReviewAt <= todayStr;
    const isLegacyWeak = !prog.nextReviewAt && prog.incorrectCount > prog.correctCount;
    if (!isDueBySchedule && !isLegacyWeak) continue;

    due.push({
      word,
      dueDate: prog.nextReviewAt || '0000-00-00',
      missDiff: prog.incorrectCount - prog.correctCount,
    });
  }

  due.sort((a, b) => {
    if (a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
    return b.missDiff - a.missDiff;
  });

  return due.map((item) => item.word);
}

/**
 * Merge SM-2 metadata between two progress entries, preferring the more recently tested record.
 */
export function mergeWordProgressEntry(
  primary: WordProgressEntry,
  secondary: WordProgressEntry
): WordProgressEntry {
  const secNewer = (secondary.lastTested || '') > (primary.lastTested || '');
  const smSource = secNewer ? secondary : primary;
  const fallback = secNewer ? primary : secondary;

  const merged: WordProgressEntry = {
    correctCount: Math.max(primary.correctCount, secondary.correctCount),
    incorrectCount: Math.max(primary.incorrectCount, secondary.incorrectCount),
    lastTested:
      (secondary.lastTested || '') >= (primary.lastTested || '')
        ? secondary.lastTested || primary.lastTested
        : primary.lastTested,
  };

  const nextReviewAt = smSource.nextReviewAt || fallback.nextReviewAt;
  const intervalDays = smSource.intervalDays ?? fallback.intervalDays;
  const easeFactor = smSource.easeFactor ?? fallback.easeFactor;
  const repetitions = smSource.repetitions ?? fallback.repetitions;

  if (nextReviewAt) merged.nextReviewAt = nextReviewAt;
  if (typeof intervalDays === 'number' && Number.isFinite(intervalDays)) merged.intervalDays = intervalDays;
  if (typeof easeFactor === 'number' && Number.isFinite(easeFactor)) merged.easeFactor = easeFactor;
  if (typeof repetitions === 'number' && Number.isFinite(repetitions)) merged.repetitions = repetitions;

  return merged;
}

export function loadDailyGoalWords(): number {
  try {
    const raw = localStorage.getItem(DAILY_GOAL_STORAGE_KEY);
    return raw ? clampDailyGoal(raw) : DEFAULT_DAILY_GOAL;
  } catch {
    return DEFAULT_DAILY_GOAL;
  }
}

export function saveDailyGoalWords(nextGoal: number): number {
  const clamped = clampDailyGoal(nextGoal);
  try {
    localStorage.setItem(DAILY_GOAL_STORAGE_KEY, String(clamped));
  } catch {
    // Ignore storage errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(DAILY_GOAL_EVENT));
  }
  return clamped;
}

export function loadDailyReviewHistory(): Record<string, number> {
  try {
    const raw = localStorage.getItem(DAILY_REVIEW_HISTORY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(k)) {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0) {
          clean[k] = Math.min(100000, Math.floor(n));
        }
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function incrementTodayReviewCount(delta = 1): number {
  if (delta <= 0) return loadDailyReviewHistory()[getTodayDateStr()] || 0;
  const todayStr = getTodayDateStr();
  const history = loadDailyReviewHistory();
  const nextCount = (history[todayStr] || 0) + Math.floor(delta);
  history[todayStr] = nextCount;

  // Retain last 35 days only to keep localStorage tiny
  const keys = Object.keys(history).sort();
  if (keys.length > 35) {
    for (const oldKey of keys.slice(0, keys.length - 35)) {
      delete history[oldKey];
    }
  }

  try {
    localStorage.setItem(DAILY_REVIEW_HISTORY_KEY, JSON.stringify(history));
  } catch {
    // Ignore storage errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(DAILY_GOAL_EVENT));
  }
  return nextCount;
}

export function getRecentDaysSeries(history: Record<string, number>, days = 7): Array<{ date: string; label: string; count: number }> {
  const result: Array<{ date: string; label: string; count: number }> = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    const dateStr = d.toISOString().split('T')[0];
    const month = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    result.push({
      date: dateStr,
      label: `${month}/${day}`,
      count: history[dateStr] || 0,
    });
  }
  return result;
}

export function useDailyGoal() {
  const [goal, setGoalState] = useState<number>(() => loadDailyGoalWords());
  const [history, setHistory] = useState<Record<string, number>>(() => loadDailyReviewHistory());

  useEffect(() => {
    const syncFromStorage = () => {
      setGoalState(loadDailyGoalWords());
      setHistory(loadDailyReviewHistory());
    };
    window.addEventListener(DAILY_GOAL_EVENT, syncFromStorage);
    window.addEventListener('storage', syncFromStorage);
    return () => {
      window.removeEventListener(DAILY_GOAL_EVENT, syncFromStorage);
      window.removeEventListener('storage', syncFromStorage);
    };
  }, []);

  const setGoal = useCallback((nextGoal: number) => {
    const saved = saveDailyGoalWords(nextGoal);
    setGoalState(saved);
  }, []);

  const todayStr = getTodayDateStr();
  const todayCount = history[todayStr] || 0;
  const pct = Math.min(100, Math.round((todayCount / Math.max(1, goal)) * 100));
  const remaining = Math.max(0, goal - todayCount);
  const isCompleted = todayCount >= goal;

  return {
    goal,
    todayCount,
    history,
    todayStr,
    pct,
    remaining,
    isCompleted,
    setGoal,
  };
}
