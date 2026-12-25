import type { LeaderboardEntry, UserStats } from '../types';

/**
 * Shared anomaly-detection thresholds for 30-second sprints and standard quizzes.
 * Anything exceeding humanly plausible limits (e.g., 50 questions in 30s) is rejected
 * and automatically deleted/purged.
 */
export const MAX_VALID_SPRINT_SCORE = 40;
export const MAX_VALID_SPRINT_ANSWERED = 45;
export const MIN_SPRINT_ANSWER_COOLDOWN_MS = 120;
export const MIN_SPRINT_AVG_INTERVAL_MS = 500;
export const MIN_SPRINT_SAMPLES_FOR_AVG_CHECK = 15;
export const MIN_STANDARD_QUIZ_SEC_PER_QUESTION = 0.35;

export interface SprintAnomalyCheckResult {
  abnormal: boolean;
  reasons: string[];
}

export function detectAbnormalSprintRun(
  score: number,
  answeredCount: number,
  answerTimestampsMs?: number[]
): SprintAnomalyCheckResult {
  const reasons: string[] = [];

  if (!Number.isFinite(score) || !Number.isFinite(answeredCount)) {
    return { abnormal: true, reasons: ['invalid_numbers'] };
  }
  if (score < 0 || answeredCount < 0) {
    reasons.push('negative_count');
  }
  if (score > answeredCount) {
    reasons.push('score_exceeds_answered');
  }
  if (score > MAX_VALID_SPRINT_SCORE) {
    reasons.push('sprint_score_above_limit');
  }
  if (answeredCount > MAX_VALID_SPRINT_ANSWERED) {
    reasons.push('sprint_answered_above_limit');
  }

  if (Array.isArray(answerTimestampsMs) && answerTimestampsMs.length >= MIN_SPRINT_SAMPLES_FOR_AVG_CHECK) {
    const sorted = answerTimestampsMs
      .filter((ts) => Number.isFinite(ts))
      .slice()
      .sort((a, b) => a - b);
    if (sorted.length >= MIN_SPRINT_SAMPLES_FOR_AVG_CHECK) {
      const spanMs = Math.max(1, sorted[sorted.length - 1] - sorted[0]);
      const avgIntervalMs = spanMs / (sorted.length - 1);
      if (avgIntervalMs < MIN_SPRINT_AVG_INTERVAL_MS) {
        reasons.push('inhuman_answer_speed');
      }
      let fastBurstCount = 0;
      for (let i = 1; i < sorted.length; i += 1) {
        if (sorted[i] - sorted[i - 1] < MIN_SPRINT_ANSWER_COOLDOWN_MS) {
          fastBurstCount += 1;
        }
      }
      if (fastBurstCount >= 3) {
        reasons.push('macro_burst_detected');
      }
    }
  }

  return { abnormal: reasons.length > 0, reasons };
}

export function isAbnormalStandardQuizRun(
  score: number,
  total: number,
  durationSec: number
): boolean {
  if (!Number.isFinite(score) || !Number.isFinite(total) || !Number.isFinite(durationSec)) {
    return true;
  }
  if (score < 0 || total < 0 || durationSec < 0) return true;
  if (score > total) return true;
  if (total > 5000) return true;
  if (total >= 10 && durationSec < Math.ceil(total * MIN_STANDARD_QUIZ_SEC_PER_QUESTION)) {
    return true;
  }
  return false;
}

export interface StatsAnomalyCleanupResult {
  stats: UserStats;
  anomaliesRemoved: string[];
  changed: boolean;
}

/**
 * Inspects UserStats for impossible / tampered metrics and deletes abnormal values.
 * Abnormal sprint records (e.g. bestSprintScore > 40) are wiped to 0 rather than
 * silently clamped to the max, ensuring cheated high scores never appear in rankings.
 */
export function sanitizeStatsWithAnomalyCleanup(stats: UserStats): StatsAnomalyCleanupResult {
  const anomaliesRemoved: string[] = [];

  let totalAnswersCount = Math.max(0, Math.trunc(stats.totalAnswersCount || 0));
  let correctAnswersCount = Math.max(0, Math.trunc(stats.correctAnswersCount || 0));
  if (correctAnswersCount > totalAnswersCount) {
    correctAnswersCount = totalAnswersCount;
    anomaliesRemoved.push('correct_exceeds_total');
  }

  let jpToEnTotal = Math.max(0, Math.trunc(stats.jpToEnTotal || 0));
  let jpToEnCorrect = Math.max(0, Math.trunc(stats.jpToEnCorrect || 0));
  if (jpToEnCorrect > jpToEnTotal) {
    jpToEnCorrect = jpToEnTotal;
    anomaliesRemoved.push('jp_to_en_exceeds_total');
  }

  let enToJpTotal = Math.max(0, Math.trunc(stats.enToJpTotal || 0));
  let enToJpCorrect = Math.max(0, Math.trunc(stats.enToJpCorrect || 0));
  if (enToJpCorrect > enToJpTotal) {
    enToJpCorrect = enToJpTotal;
    anomaliesRemoved.push('en_to_jp_exceeds_total');
  }

  let sprintRunsCount = Math.max(0, Math.trunc(stats.sprintRunsCount || 0));
  let bestSprintScore = Math.max(0, Math.trunc(stats.bestSprintScore || 0));
  let sprintLastScore = Math.max(0, Math.trunc(stats.sprintLastScore || 0));
  let sprintCorrectTotal = Math.max(0, Math.trunc(stats.sprintCorrectTotal || 0));
  let sprintAnswersTotal = Math.max(0, Math.trunc(stats.sprintAnswersTotal || 0));

  if (bestSprintScore > MAX_VALID_SPRINT_SCORE) {
    bestSprintScore = 0;
    anomaliesRemoved.push('abnormal_best_sprint_score');
  }
  if (sprintLastScore > MAX_VALID_SPRINT_SCORE) {
    sprintLastScore = 0;
    anomaliesRemoved.push('abnormal_last_sprint_score');
  }
  if (sprintRunsCount === 0 && (bestSprintScore > 0 || sprintLastScore > 0 || sprintCorrectTotal > 0)) {
    bestSprintScore = 0;
    sprintLastScore = 0;
    sprintCorrectTotal = 0;
    sprintAnswersTotal = 0;
    anomaliesRemoved.push('orphan_sprint_score');
  }
  if (sprintCorrectTotal > sprintAnswersTotal) {
    sprintAnswersTotal = sprintCorrectTotal;
    anomaliesRemoved.push('sprint_correct_exceeds_answers');
  }
  if (sprintRunsCount > 0 && sprintAnswersTotal > sprintRunsCount * MAX_VALID_SPRINT_ANSWERED) {
    sprintAnswersTotal = sprintRunsCount * MAX_VALID_SPRINT_ANSWERED;
    sprintCorrectTotal = Math.min(sprintCorrectTotal, sprintAnswersTotal);
    anomaliesRemoved.push('sprint_totals_above_limit');
  }
  if (sprintRunsCount > 0 && sprintCorrectTotal > sprintRunsCount * MAX_VALID_SPRINT_SCORE) {
    sprintCorrectTotal = sprintRunsCount * MAX_VALID_SPRINT_SCORE;
    anomaliesRemoved.push('sprint_correct_above_limit');
  }
  if (sprintCorrectTotal > 0 && bestSprintScore > sprintCorrectTotal) {
    bestSprintScore = 0;
    anomaliesRemoved.push('best_sprint_exceeds_cumulative');
  }
  if (bestSprintScore > correctAnswersCount && correctAnswersCount >= 0 && totalAnswersCount > 0) {
    if (bestSprintScore > totalAnswersCount) {
      bestSprintScore = 0;
      anomaliesRemoved.push('best_sprint_exceeds_total_answers');
    }
  }

  return {
    stats: {
      ...stats,
      totalAnswersCount,
      correctAnswersCount,
      jpToEnCorrect,
      jpToEnTotal,
      enToJpCorrect,
      enToJpTotal,
      bestSprintScore,
      sprintLastScore,
      sprintRunsCount,
      sprintCorrectTotal,
      sprintAnswersTotal,
    },
    anomaliesRemoved,
    changed: anomaliesRemoved.length > 0,
  };
}

export function isAbnormalLeaderboardEntry(entry: LeaderboardEntry): boolean {
  if (!Number.isFinite(entry.bestScore) || !Number.isFinite(entry.lastScore)) return true;
  if (entry.bestScore < 0 || entry.lastScore < 0 || entry.totalAnswers < 0 || entry.totalCorrect < 0) {
    return true;
  }
  if (entry.bestScore > MAX_VALID_SPRINT_SCORE || entry.lastScore > MAX_VALID_SPRINT_SCORE) {
    return true;
  }
  if (entry.bestAccuracy < 0 || entry.bestAccuracy > 100) return true;
  if (entry.cumulativeAccuracy < 0 || entry.cumulativeAccuracy > 100) return true;
  if (entry.totalCorrect > entry.totalAnswers) return true;
  if (entry.totalAnswers === 0 && entry.bestScore > 0) return true;
  if (entry.totalAnswers > 0 && entry.bestScore > entry.totalCorrect) return true;
  if (entry.totalRuns === 0 && entry.bestScore > 0) return true;
  return false;
}
