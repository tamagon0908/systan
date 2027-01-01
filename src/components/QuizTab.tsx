/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useMemo } from 'react';
import type { User } from 'firebase/auth';
import { getLocalClientHeaders } from '../lib/localClient';
import {
  detectAbnormalSprintRun,
  MAX_VALID_SPRINT_ANSWERED,
  MIN_SPRINT_ANSWER_COOLDOWN_MS,
} from '../lib/anomalyDetector';
import {
  PencilLine,
  Check,
  X,
  Volume2,
  VolumeX,
  Trophy,
  RefreshCw,
  AlertCircle,
  ArrowRight,
  CornerDownLeft,
  Play,
  Star,
  ChevronDown,
  Timer,
  Zap,
  Award,
  SkipForward,
  Flag,
  BarChart3,
  Loader2,
  Pencil,
  Send,
  Trash2,
} from 'lucide-react';
import { AppLanguage, Word, QuizType, QuizQuestion, QuizSession, UserStats, AppTranslation, GlobalWordStatsMap } from '../types';
import { getDueReviewWords } from '../lib/spacedRepetition';
import { DailyGoalCard } from './DailyGoalCard';
import { DeleteCustomWordDialog, EditCustomWordDialog } from './CustomWordDialogs';
import { GlassCard } from './liquid-glass/glass-card';
import { GlassButton } from './liquid-glass/glass-button';
import { GlassTabs } from './liquid-glass/glass-tabs';
import {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  GlassDropdownMenuItem,
  GlassDropdownMenuSeparator,
  GlassDropdownMenuTrigger,
} from './liquid-glass/glass-dropdown-menu';
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogTitle,
} from './liquid-glass/glass-dialog';
import { Switch } from './liquid-glass/controls/Switch';

type QuizFeedbackCategory = 'meaning_issue' | 'pos_issue' | 'other_issue';
const QUIZ_POS_CHOICES = ['名詞', '動詞', '形容詞', '副詞', 'その他'] as const;
const QUIZ_POS_SET = new Set<string>(QUIZ_POS_CHOICES);

interface QuizTabProps {
  words: Word[];
  stats: UserStats;
  globalWordStats?: GlobalWordStatsMap;
  onUpdateStats: (
    isCorrect: boolean,
    wordId: number,
    xpEarned: number,
    quizType?: QuizType,
    isSprint?: boolean
  ) => void;
  onCompleteSprint?: (
    score: number,
    answeredCount: number,
    quizType: QuizType,
    answerTimestampsMs?: number[]
  ) => void;
  onRejectAbnormalSprint?: (baselineStats: UserStats | null) => void;
  onCompleteStandardQuiz?: (payload: {
    score: number;
    total: number;
    quizType: QuizType;
    durationSec: number;
    chapterLabel: string;
  }) => void;
  onOpenLeaderboard?: () => void;
  user?: User | null;
  nickname?: string;
  hideFromLeaderboard?: boolean;
  audioSpeed: number;
  audioEnabled: boolean;
  setAudioEnabled: (enabled: boolean) => void;
  onToggleFavorite?: (wordId: number) => void;
  onUpdateCustomWord?: (wordId: number, updates: Omit<Word, 'id' | 'chapter'>) => Word | null;
  onDeleteCustomWord?: (wordId: number) => void;
  isActive?: boolean;
  t: AppTranslation;
}

type ChapterSelection = number | 'all' | 'weak' | 'custom' | 'added';
type ChapterTabValue = '1' | '2' | '3' | '4' | 'all' | 'custom' | 'weak' | 'added';
type QuestionCountPreset = 10 | 20 | 30 | 50 | 'all' | 'custom';
type QuestionCountTabValue = '10' | '20' | '30' | '50' | 'all' | 'custom';
type QuizModeTab = 'standard' | 'sprint';

interface SprintHistoryItem {
  word: Word;
  isCorrect: boolean;
  skipped?: boolean;
  userAnswer?: string;
}

interface SprintSession {
  quizType: QuizType;
  pool: Word[];
  currentQuestion: QuizQuestion;
  score: number;
  answeredCount: number;
  previousBestScore: number;
  isNewBest: boolean;
  isFinished: boolean;
  anomalyRejected?: boolean;
  history: SprintHistoryItem[];
  lastFeedback: {
    isCorrect: boolean;
    skipped?: boolean;
    word: string;
    meaning: string;
  } | null;
}

const SPRINT_DURATION_MS = 30_000;
const IGNORE_TRAILING_PERIOD_KEY = 'system_vocab_ignore_trailing_period';

function stripTrailingPeriods(text: string): string {
  const trimmed = text.trim();
  const stripped = trimmed.replace(/\.+$/, '');
  return stripped.length > 0 ? stripped : trimmed;
}

function shuffleList<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function buildSingleQuestion(word: Word, allWords: Word[], quizType: QuizType): QuizQuestion {
  if (quizType === QuizType.EN_TO_JP) {
    let pool = allWords.filter(
      (w) => w.id !== word.id && w.partOfSpeech === word.partOfSpeech && w.chapter === word.chapter
    );
    if (pool.length < 3) {
      pool = allWords.filter((w) => w.id !== word.id && w.chapter === word.chapter);
    }
    if (pool.length < 3) {
      pool = allWords.filter((w) => w.id !== word.id);
    }
    const distractors = shuffleList(pool)
      .slice(0, 3)
      .map((w) => w.meaning);
    const options = shuffleList([...distractors, word.meaning]);
    return {
      word,
      options,
      correctOptionIndex: options.indexOf(word.meaning),
    };
  }
  return { word, options: [] };
}

export const QuizTab: React.FC<QuizTabProps> = ({
  words,
  stats,
  globalWordStats,
  onUpdateStats,
  onCompleteSprint,
  onRejectAbnormalSprint,
  onCompleteStandardQuiz,
  onOpenLeaderboard,
  user,
  nickname,
  hideFromLeaderboard = false,
  audioSpeed,
  audioEnabled,
  setAudioEnabled,
  onToggleFavorite,
  onUpdateCustomWord,
  onDeleteCustomWord,
  isActive = true,
  t,
}) => {
  const [quizMode, setQuizMode] = useState<QuizModeTab>('standard');
  const [selectedChapter, setSelectedChapter] = useState<ChapterSelection>(1);
  const [customStartStr, setCustomStartStr] = useState<string>('1');
  const [customEndStr, setCustomEndStr] = useState<string>('100');
  const [questionCountPreset, setQuestionCountPreset] = useState<QuestionCountPreset>(10);
  const [customCountStr, setCustomCountStr] = useState<string>('15');
  const [selectedQuizType, setSelectedQuizType] = useState<QuizType>(QuizType.JP_TO_EN);
  const [prioritizeMissed, setPrioritizeMissed] = useState<boolean>(false);
  const [favoritesOnly, setFavoritesOnly] = useState<boolean>(false);
  const [ignoreTrailingPeriod, setIgnoreTrailingPeriod] = useState<boolean>(() => {
    try {
      return localStorage.getItem(IGNORE_TRAILING_PERIOD_KEY) === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(IGNORE_TRAILING_PERIOD_KEY, String(ignoreTrailingPeriod));
    } catch {
      // Ignore storage errors
    }
  }, [ignoreTrailingPeriod]);

  const [session, setSession] = useState<QuizSession | null>(null);
  const [typedAnswer, setTypedAnswer] = useState<string>('');
  const [hasSubmitted, setHasSubmitted] = useState<boolean>(false);
  const [isAnswerCorrect, setIsAnswerCorrect] = useState<boolean>(false);
  const [selectedOption, setSelectedOption] = useState<number | null>(null);

  // 30-Second Sprint State
  const [sprintSession, setSprintSession] = useState<SprintSession | null>(null);
  const [sprintTyped, setSprintTyped] = useState<string>('');
  const [sprintRemainingMs, setSprintRemainingMs] = useState<number>(SPRINT_DURATION_MS);

  // Quiz Feedback / Mistake Report Modal State
  const [isFeedbackOpen, setIsFeedbackOpen] = useState<boolean>(false);
  const [feedbackCategory, setFeedbackCategory] = useState<QuizFeedbackCategory>('meaning_issue');
  const [feedbackTargetWord, setFeedbackTargetWord] = useState<Word | null>(null);
  const [feedbackWordInput, setFeedbackWordInput] = useState<string>('');
  const [feedbackMeaningInput, setFeedbackMeaningInput] = useState<string>('');
  const [feedbackPosInput, setFeedbackPosInput] = useState<string>('名詞');
  const [feedbackComment, setFeedbackComment] = useState<string>('');
  const [feedbackReporterName, setFeedbackReporterName] = useState<string>('');
  const [feedbackSubmitting, setFeedbackSubmitting] = useState<boolean>(false);
  const [feedbackError, setFeedbackError] = useState<string>('');
  const [quizFeedbackNotice, setQuizFeedbackNotice] = useState<string>('');
  const [editTargetWord, setEditTargetWord] = useState<Word | null>(null);
  const [deleteTargetWord, setDeleteTargetWord] = useState<Word | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const sprintInputRef = useRef<HTMLInputElement>(null);
  const lastSubmitTimeRef = useRef<number>(0);
  const quizStartedAtRef = useRef<number>(Date.now());
  const sprintDeadlineRef = useRef<number>(0);
  const sprintDeckRef = useRef<Word[]>([]);
  const sprintDeckIndexRef = useRef<number>(0);
  const sprintCompletedRef = useRef<boolean>(false);
  const sprintDidFinalizeRef = useRef<boolean>(false);
  const sprintAnswerTimestampsRef = useRef<number[]>([]);
  const sprintLastAnswerAtRef = useRef<number>(0);
  const sprintBaselineStatsRef = useRef<UserStats | null>(null);

  const coreWords = useMemo(() => words.filter((w) => w.chapter !== 5), [words]);
  const customWords = useMemo(() => words.filter((w) => w.chapter === 5), [words]);
  const maxWordId = coreWords.length > 0 ? coreWords[coreWords.length - 1].id : 2027;

  const getGlobalStat = (wordId: number) => {
    if (wordId < 1 || wordId >= 10000 || !globalWordStats) return null;
    return globalWordStats[String(wordId)] || null;
  };

  const openQuizReportModal = (
    targetWord: Word,
    category: QuizFeedbackCategory = 'meaning_issue'
  ) => {
    if (targetWord.id >= 10001) return;
    setFeedbackTargetWord(targetWord);
    setFeedbackCategory(category);
    setFeedbackWordInput(targetWord.word);
    setFeedbackMeaningInput(targetWord.meaning);
    setFeedbackPosInput(QUIZ_POS_SET.has(targetWord.partOfSpeech) ? targetWord.partOfSpeech : 'その他');
    setFeedbackComment('');
    setFeedbackError('');
    setIsFeedbackOpen(true);
  };

  const handleSubmitQuizFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (feedbackSubmitting || !feedbackTargetWord) return;
    setFeedbackError('');

    const cleanWord = feedbackWordInput.trim();
    const cleanMeaning = feedbackMeaningInput.trim();
    const cleanComment = feedbackComment.trim();
    const hasChange =
      (cleanWord && cleanWord !== feedbackTargetWord.word) ||
      (cleanMeaning && cleanMeaning !== feedbackTargetWord.meaning) ||
      (feedbackPosInput && feedbackPosInput !== feedbackTargetWord.partOfSpeech);

    if (!hasChange && !cleanComment) {
      setFeedbackError('修正案または指摘内容を入力してください。');
      return;
    }

    setFeedbackSubmitting(true);
    try {
      const headers = getLocalClientHeaders(true);
      if (user) {
        try {
          headers.Authorization = `Bearer ${await user.getIdToken()}`;
        } catch {
          // Proceed cleanly without auth header if token lookup fails
        }
      }
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          category: feedbackCategory,
          targetWordId: feedbackTargetWord.id,
          targetWord: feedbackTargetWord.word,
          targetMeaning: feedbackTargetWord.meaning,
          targetPartOfSpeech: feedbackTargetWord.partOfSpeech,
          proposedWord: cleanWord,
          proposedMeaning: cleanMeaning,
          proposedPartOfSpeech: feedbackPosInput,
          proposedExample: '',
          proposedExampleTranslation: '',
          proposedChapter: feedbackTargetWord.chapter,
          comment: cleanComment,
          reporterName: feedbackReporterName.trim() || nickname?.trim() || '',
        }),
      });

      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setFeedbackError(data.message || '送信に失敗しました。少し待ってから再度お試しください。');
        return;
      }

      setIsFeedbackOpen(false);
      setQuizFeedbackNotice(
        `「${feedbackTargetWord.word}」の間違い報告を管理者に送信しました。ご協力ありがとうございます！`
      );
    } catch {
      setFeedbackError('通信エラーが発生しました。もう一度お試しください。');
    } finally {
      setFeedbackSubmitting(false);
    }
  };

  const quizFeedbackDialog = (
    <GlassDialog
      open={isFeedbackOpen}
      onOpenChange={(open) => {
        setIsFeedbackOpen(open);
        if (!open) setFeedbackError('');
      }}
    >
      <GlassDialogContent className="p-4 sm:p-6 max-w-lg max-h-[90vh] flex flex-col overflow-hidden">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-full bg-[#007AFF]/15 text-[#007AFF] dark:text-[#60A5FA] flex items-center justify-center shrink-0">
              <Flag className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <GlassDialogTitle className="text-lg font-extrabold text-slate-900 dark:text-white">
                問題の間違いを報告
              </GlassDialogTitle>
              <GlassDialogDescription className="text-xs">
                和訳・品詞・スペルなどの誤りを管理者に直接送信できます。
              </GlassDialogDescription>
            </div>
          </div>

          <GlassDialogClose
            id="quiz-close-feedback-modal-btn"
            variant="quiet"
            className="h-9 w-9 p-0! shrink-0"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </GlassDialogClose>
        </div>

        <GlassTabs<QuizFeedbackCategory>
          aria-label="報告種別"
          value={feedbackCategory}
          onValueChange={(next) => {
            setFeedbackCategory(next);
            setFeedbackError('');
          }}
          size="sm"
          className="w-full grid grid-cols-3"
          itemClassName="min-w-0 !px-1 text-[11px]"
          options={[
            { value: 'meaning_issue', label: '和訳の間違い' },
            { value: 'pos_issue', label: '品詞の間違い' },
            { value: 'other_issue', label: 'その他' },
          ]}
        />

        {feedbackTargetWord && (
          <form
            id="quiz-feedback-form"
            onSubmit={handleSubmitQuizFeedback}
            className="space-y-3.5 min-h-0 overflow-y-auto pr-0.5"
          >
            <div className="p-2.5 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.06] border border-slate-900/10 dark:border-white/15 text-xs space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-extrabold text-sm text-slate-900 dark:text-white break-words min-w-0">
                  No. {feedbackTargetWord.id} · {feedbackTargetWord.word}
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#007AFF]/15 text-[#007AFF] dark:text-[#60A5FA] shrink-0">
                  現在: {feedbackTargetWord.partOfSpeech}
                </span>
              </div>
              <p className="text-slate-600 dark:text-slate-300 font-medium break-words">
                現在の意味: {feedbackTargetWord.meaning}
              </p>
            </div>

            {feedbackCategory !== 'pos_issue' && (
              <div className="space-y-2.5">
                <div className="space-y-1">
                  <label
                    htmlFor="quiz-feedback-word-input"
                    className="text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    英単語 (修正案・任意)
                  </label>
                  <input
                    id="quiz-feedback-word-input"
                    type="text"
                    maxLength={120}
                    value={feedbackWordInput}
                    onChange={(e) => setFeedbackWordInput(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="quiz-feedback-meaning-input"
                    className="text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    正しい和訳・修正案
                  </label>
                  <input
                    id="quiz-feedback-meaning-input"
                    type="text"
                    maxLength={200}
                    value={feedbackMeaningInput}
                    onChange={(e) => setFeedbackMeaningInput(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                  />
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200 block">
                {feedbackCategory === 'pos_issue' ? '正しい品詞グループを選択' : '品詞グループ'}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {QUIZ_POS_CHOICES.map((pos) => {
                  const selected = feedbackPosInput === pos;
                  return (
                    <button
                      key={pos}
                      type="button"
                      onClick={() => setFeedbackPosInput(pos)}
                      className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer border ${
                        selected
                          ? 'bg-[#007AFF] dark:bg-[#0A84FF] text-white border-transparent shadow-sm'
                          : 'bg-slate-900/[0.04] dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 border-slate-900/10 dark:border-white/15 hover:bg-slate-900/[0.08]'
                      }`}
                    >
                      {pos}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="quiz-feedback-comment-input"
                className="text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                間違いの内容・コメント
              </label>
              <textarea
                id="quiz-feedback-comment-input"
                rows={3}
                maxLength={600}
                value={feedbackComment}
                onChange={(e) => setFeedbackComment(e.target.value)}
                placeholder="例: 出題の日本語訳が不自然 / 選択肢の紛らわしさ / 品詞が違う など"
                className="w-full px-3.5 py-2 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF] resize-none"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="quiz-feedback-reporter-input"
                className="text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                お名前・ニックネーム (任意)
              </label>
              <input
                id="quiz-feedback-reporter-input"
                type="text"
                maxLength={60}
                value={feedbackReporterName}
                onChange={(e) => setFeedbackReporterName(e.target.value)}
                placeholder={nickname?.trim() || 'ゲスト'}
                className="w-full px-3.5 py-2 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
              />
            </div>

            {feedbackError && (
              <p className="text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{feedbackError}</span>
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <GlassButton
                type="button"
                material="clear"
                onClick={() => setIsFeedbackOpen(false)}
                className="!px-3.5 text-xs sm:text-sm"
              >
                キャンセル
              </GlassButton>
              <GlassButton
                id="quiz-submit-feedback-btn"
                type="submit"
                material="tinted"
                disabled={feedbackSubmitting}
                icon={feedbackSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                iconPosition="start"
                className="!px-3.5 text-xs sm:text-sm bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                {feedbackSubmitting ? '送信中...' : '管理者に報告'}
              </GlassButton>
            </div>
          </form>
        )}
      </GlassDialogContent>
    </GlassDialog>
  );

  useEffect(() => {
    if (selectedChapter === 'added' && customWords.length === 0) {
      setSelectedChapter(1);
    }
  }, [selectedChapter, customWords.length]);

  const getNormalizedRange = () => {
    const rawStart = parseInt(customStartStr, 10);
    const rawEnd = parseInt(customEndStr, 10);
    const s = Number.isFinite(rawStart) ? Math.min(maxWordId, Math.max(1, rawStart)) : 1;
    const e = Number.isFinite(rawEnd) ? Math.min(maxWordId, Math.max(1, rawEnd)) : maxWordId;
    return {
      start: Math.min(s, e),
      end: Math.max(s, e),
    };
  };

  useEffect(() => {
    if (session && session.quizType === QuizType.JP_TO_EN && !hasSubmitted) {
      setTimeout(() => {
        inputRef.current?.focus();
      }, 100);
    }
  }, [session?.currentIndex, session?.quizType, hasSubmitted]);

  useEffect(() => {
    if (sprintSession && !sprintSession.isFinished && sprintSession.quizType === QuizType.JP_TO_EN) {
      setTimeout(() => {
        sprintInputRef.current?.focus();
      }, 20);
    }
  }, [sprintSession?.answeredCount, sprintSession?.isFinished, sprintSession?.quizType]);

  // High-precision countdown loop for 30s Sprint
  useEffect(() => {
    if (!sprintSession || sprintSession.isFinished) return;

    const tick = () => {
      const remaining = Math.max(0, sprintDeadlineRef.current - Date.now());
      setSprintRemainingMs(remaining);
      if (remaining <= 0 && !sprintCompletedRef.current) {
        sprintCompletedRef.current = true;
        if ('speechSynthesis' in window) {
          window.speechSynthesis.cancel();
        }
        const timestamps = sprintAnswerTimestampsRef.current;
        setSprintSession((prev) => {
          if (!prev || prev.isFinished) return prev;
          const anomalyCheck = detectAbnormalSprintRun(prev.score, prev.answeredCount, timestamps);
          const isNewBest =
            !anomalyCheck.abnormal && prev.score > prev.previousBestScore && prev.score > 0;
          return {
            ...prev,
            isFinished: true,
            isNewBest,
            anomalyRejected: anomalyCheck.abnormal,
          };
        });
      }
    };

    tick();
    const timer = window.setInterval(tick, 50);
    return () => window.clearInterval(timer);
  }, [sprintSession?.isFinished, sprintSession !== null]);

  // Finalize or roll back sprint exactly once when finished
  useEffect(() => {
    if (!sprintSession || !sprintSession.isFinished || sprintDidFinalizeRef.current) return;
    sprintDidFinalizeRef.current = true;
    const timestamps = [...sprintAnswerTimestampsRef.current];
    const anomalyCheck =
      sprintSession.anomalyRejected ||
      detectAbnormalSprintRun(sprintSession.score, sprintSession.answeredCount, timestamps).abnormal;
    if (anomalyCheck) {
      onRejectAbnormalSprint?.(sprintBaselineStatsRef.current);
    } else {
      onCompleteSprint?.(
        sprintSession.score,
        sprintSession.answeredCount,
        sprintSession.quizType,
        timestamps
      );
    }
  }, [sprintSession]);

  useEffect(() => {
    if (!isActive) return;
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        if (!session || session.isFinished) return;

        if (!hasSubmitted) {
          if (session.quizType === QuizType.JP_TO_EN) {
            if (typedAnswer.trim().length > 0) {
              e.preventDefault();
              handleSubmitAnswer();
            }
          } else {
            if (selectedOption !== null) {
              e.preventDefault();
              handleSubmitAnswer();
            }
          }
        } else {
          if (Date.now() - lastSubmitTimeRef.current < 500) {
            e.preventDefault();
            return;
          }
          e.preventDefault();
          handleNextWord();
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, [isActive, hasSubmitted, session, typedAnswer, selectedOption, audioEnabled]);

  const handleTTS = (text: string, lang = 'en-US') => {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang;
      utterance.rate = audioSpeed;
      window.speechSynthesis.speak(utterance);
    }
  };

  const handleToggleQuizAudio = () => {
    const next = !audioEnabled;
    setAudioEnabled(next);
    if (!next && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  };

  const weakWordIds = useMemo(
    () =>
      Object.keys(stats.wordProgress)
        .map(Number)
        .filter((id) => {
          const entry = stats.wordProgress[id];
          return entry && entry.incorrectCount > 0;
        }),
    [stats.wordProgress]
  );

  const favoriteWordIdSet = useMemo(
    () => new Set<number>(stats.favoriteWordIds || []),
    [stats.favoriteWordIds]
  );

  const totalFavoriteCount = useMemo(
    () => words.reduce((acc, w) => acc + (favoriteWordIdSet.has(w.id) ? 1 : 0), 0),
    [words, favoriteWordIdSet]
  );

  const dueReviewWords = useMemo(
    () => getDueReviewWords(words, stats.wordProgress),
    [words, stats.wordProgress]
  );

  const getCandidateWords = (): Word[] => {
    let base: Word[];
    if (selectedChapter === 'weak') {
      base = words.filter((w) => weakWordIds.includes(w.id));
    } else if (selectedChapter === 'added') {
      base = [...customWords];
    } else if (selectedChapter === 'all') {
      base = [...words];
    } else if (selectedChapter === 'custom') {
      const { start, end } = getNormalizedRange();
      base = coreWords.filter((w) => w.id >= start && w.id <= end);
    } else {
      base = words.filter((w) => w.chapter === selectedChapter);
    }

    if (favoritesOnly) {
      return base.filter((w) => favoriteWordIdSet.has(w.id));
    }
    return base;
  };

  const getDesiredQuestionCount = (availableCount: number): number => {
    if (availableCount <= 0) return 0;
    if (questionCountPreset === 'all') return availableCount;
    if (questionCountPreset === 'custom') {
      const parsed = parseInt(customCountStr, 10);
      const count = Number.isFinite(parsed) && parsed > 0 ? parsed : 10;
      return Math.min(availableCount, count);
    }
    return Math.min(availableCount, questionCountPreset);
  };

  // --- STANDARD QUIZ HANDLERS ---
  const startQuiz = () => {
    const candidateWords = getCandidateWords();
    if (candidateWords.length === 0) return;

    if (prioritizeMissed && selectedChapter !== 'weak') {
      candidateWords.sort((a, b) => {
        const aProg = stats.wordProgress[a.id];
        const bProg = stats.wordProgress[b.id];
        const aWrong = aProg ? aProg.incorrectCount : 0;
        const bWrong = bProg ? bProg.incorrectCount : 0;
        if (bWrong !== aWrong) return bWrong - aWrong;
        return 0.5 - Math.random();
      });
    } else {
      candidateWords.sort(() => 0.5 - Math.random());
    }

    const limit = getDesiredQuestionCount(candidateWords.length);
    const finalWords = candidateWords.slice(0, limit);

    const questions: QuizQuestion[] = finalWords.map((word) =>
      buildSingleQuestion(word, words, selectedQuizType)
    );

    quizStartedAtRef.current = Date.now();
    setSession({
      chapter: selectedChapter,
      customRange: selectedChapter === 'custom' ? getNormalizedRange() : undefined,
      favoritesOnly,
      quizType: selectedQuizType,
      questions,
      currentIndex: 0,
      userAnswers: [],
      isFinished: false,
      score: 0,
    });
    setTypedAnswer('');
    setSelectedOption(null);
    setHasSubmitted(false);
  };

  const startDueReviewQuiz = () => {
    if (dueReviewWords.length === 0) return;
    const finalWords = dueReviewWords.slice(0, Math.min(dueReviewWords.length, 20));
    const questions: QuizQuestion[] = finalWords.map((word) =>
      buildSingleQuestion(word, words, selectedQuizType)
    );
    quizStartedAtRef.current = Date.now();
    setSession({
      chapter: 'weak',
      favoritesOnly: false,
      quizType: selectedQuizType,
      questions,
      currentIndex: 0,
      userAnswers: [],
      isFinished: false,
      score: 0,
    });
    setTypedAnswer('');
    setSelectedOption(null);
    setHasSubmitted(false);
  };

  const handleSubmitAnswer = () => {
    if (!session || hasSubmitted) return;
    lastSubmitTimeRef.current = Date.now();

    const currentQuestion = session.questions[session.currentIndex];
    const correctWordObj = currentQuestion.word;
    let isCorrect = false;

    if (session.quizType === QuizType.JP_TO_EN) {
      const fullUsersGuess = typedAnswer.toLowerCase().trim();
      const actualCorrectWord = correctWordObj.word.toLowerCase().trim();
      if (ignoreTrailingPeriod) {
        isCorrect = stripTrailingPeriods(fullUsersGuess) === stripTrailingPeriods(actualCorrectWord);
      } else {
        isCorrect = fullUsersGuess === actualCorrectWord;
      }
    } else {
      isCorrect = selectedOption === currentQuestion.correctOptionIndex;
    }

    setIsAnswerCorrect(isCorrect);
    setHasSubmitted(true);

    if (audioEnabled) {
      handleTTS(correctWordObj.word);
    }

    const xpReward = isCorrect ? 20 : 0;
    onUpdateStats(isCorrect, correctWordObj.id, xpReward, session.quizType, false);
  };

  const handleNextWord = () => {
    if (!session) return;

    const nextAnswersList = [
      ...session.userAnswers,
      {
        questionIndex: session.currentIndex,
        userTypedAnswer: typedAnswer,
        selectedOptionIndex: selectedOption ?? undefined,
        isCorrect: isAnswerCorrect,
      },
    ];

    const nextIndex = session.currentIndex + 1;
    const isQuizOver = nextIndex >= session.questions.length;
    const nextScore = session.score + (isAnswerCorrect ? 1 : 0);

    setSession({
      ...session,
      currentIndex: nextIndex,
      userAnswers: nextAnswersList,
      isFinished: isQuizOver,
      score: nextScore,
    });

    setTypedAnswer('');
    setSelectedOption(null);
    setHasSubmitted(false);

    if (isQuizOver) {
      const durationSec = Math.max(1, Math.round((Date.now() - quizStartedAtRef.current) / 1000));
      const ch = session.chapter;
      const baseChapterLabel =
        ch === 1
          ? 'Stage 1'
          : ch === 2
            ? 'Stage 2'
            : ch === 3
              ? 'Stage 3'
              : ch === 4
                ? 'Stage 4'
                : ch === 'all'
                  ? '全範囲'
                  : ch === 'added'
                    ? t.addedWordsTab
                    : ch === 'custom' && session.customRange
                      ? `No.${session.customRange.start}-${session.customRange.end}`
                      : '復習';
      const chapterLabel = session.favoritesOnly
        ? `${baseChapterLabel} · お気に入り`
        : baseChapterLabel;
      onCompleteStandardQuiz?.({
        score: nextScore,
        total: session.questions.length,
        quizType: session.quizType,
        durationSec,
        chapterLabel,
      });
    } else if (audioEnabled) {
      const nextWord = session.questions[nextIndex].word;
      if (session.quizType === QuizType.EN_TO_JP) {
        handleTTS(nextWord.word);
      }
    }
  };

  const quitSession = () => {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSession(null);
    setTypedAnswer('');
    setSelectedOption(null);
    setHasSubmitted(false);
  };

  // --- 30-SECOND SPRINT HANDLERS ---
  const drawNextSprintQuestion = (
    pool: Word[],
    quizType: QuizType,
    lastWordId: number
  ): QuizQuestion => {
    if (sprintDeckIndexRef.current >= sprintDeckRef.current.length) {
      const reshuffled = shuffleList(pool);
      if (reshuffled.length > 1 && reshuffled[0].id === lastWordId) {
        const tmp = reshuffled[0];
        reshuffled[0] = reshuffled[1];
        reshuffled[1] = tmp;
      }
      sprintDeckRef.current = reshuffled;
      sprintDeckIndexRef.current = 0;
    }
    const nextWord = sprintDeckRef.current[sprintDeckIndexRef.current];
    sprintDeckIndexRef.current += 1;
    return buildSingleQuestion(nextWord, words, quizType);
  };

  const startSprint = () => {
    const candidateWords = getCandidateWords();
    if (candidateWords.length === 0) return;

    const deck = shuffleList(candidateWords);
    sprintDeckRef.current = deck;
    sprintDeckIndexRef.current = 1;
    sprintCompletedRef.current = false;
    sprintDidFinalizeRef.current = false;
    sprintAnswerTimestampsRef.current = [];
    sprintLastAnswerAtRef.current = 0;
    sprintBaselineStatsRef.current = stats;

    const firstQ = buildSingleQuestion(deck[0], words, selectedQuizType);
    sprintDeadlineRef.current = Date.now() + SPRINT_DURATION_MS;
    setSprintRemainingMs(SPRINT_DURATION_MS);
    setSprintTyped('');
    setSprintSession({
      quizType: selectedQuizType,
      pool: candidateWords,
      currentQuestion: firstQ,
      score: 0,
      answeredCount: 0,
      previousBestScore: stats.bestSprintScore || 0,
      isNewBest: false,
      isFinished: false,
      anomalyRejected: false,
      history: [],
      lastFeedback: null,
    });

    if (audioEnabled && selectedQuizType === QuizType.EN_TO_JP) {
      handleTTS(firstQ.word.word);
    }
  };

  const submitSprintAnswer = (choiceIdx?: number, skipped = false) => {
    if (!sprintSession || sprintSession.isFinished || sprintCompletedRef.current) return;
    const now = Date.now();
    if (now >= sprintDeadlineRef.current) return;
    if (now - sprintLastAnswerAtRef.current < MIN_SPRINT_ANSWER_COOLDOWN_MS) return;

    const currentWord = sprintSession.currentQuestion.word;
    let isCorrect = false;
    let recordedUserAnswer = '';

    if (!skipped) {
      if (sprintSession.quizType === QuizType.JP_TO_EN) {
        const guess = sprintTyped.toLowerCase().trim();
        if (!guess) return;
        recordedUserAnswer = sprintTyped.trim();
        const actual = currentWord.word.toLowerCase().trim();
        isCorrect = ignoreTrailingPeriod
          ? stripTrailingPeriods(guess) === stripTrailingPeriods(actual)
          : guess === actual;
      } else {
        if (choiceIdx === undefined) return;
        recordedUserAnswer = sprintSession.currentQuestion.options[choiceIdx] || '';
        isCorrect = choiceIdx === sprintSession.currentQuestion.correctOptionIndex;
      }
    }

    sprintLastAnswerAtRef.current = now;
    sprintAnswerTimestampsRef.current.push(now);

    const nextAnsweredCount = sprintSession.answeredCount + 1;
    const nextScore = sprintSession.score + (isCorrect ? 1 : 0);

    if (nextAnsweredCount > MAX_VALID_SPRINT_ANSWERED) {
      sprintCompletedRef.current = true;
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      setSprintTyped('');
      setSprintSession((prev) => {
        if (!prev || prev.isFinished) return prev;
        return {
          ...prev,
          score: nextScore,
          answeredCount: nextAnsweredCount,
          isFinished: true,
          isNewBest: false,
          anomalyRejected: true,
        };
      });
      return;
    }

    onUpdateStats(isCorrect, currentWord.id, isCorrect ? 20 : 0, sprintSession.quizType, true);

    const nextQ = drawNextSprintQuestion(sprintSession.pool, sprintSession.quizType, currentWord.id);
    setSprintTyped('');

    if (audioEnabled) {
      if (sprintSession.quizType === QuizType.EN_TO_JP) {
        handleTTS(nextQ.word.word);
      } else if (isCorrect) {
        handleTTS(currentWord.word);
      }
    }

    setSprintSession((prev) => {
      if (!prev || prev.isFinished) return prev;
      return {
        ...prev,
        currentQuestion: nextQ,
        score: prev.score + (isCorrect ? 1 : 0),
        answeredCount: prev.answeredCount + 1,
        history: [
          {
            word: currentWord,
            isCorrect,
            skipped,
            userAnswer: recordedUserAnswer,
          },
          ...prev.history,
        ],
        lastFeedback: {
          isCorrect,
          skipped,
          word: currentWord.word,
          meaning: currentWord.meaning,
        },
      };
    });
  };

  const quitSprint = () => {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    sprintCompletedRef.current = true;
    setSprintSession(null);
    setSprintTyped('');
    setSprintRemainingMs(SPRINT_DURATION_MS);
  };

  const updateQuestionWord = (q: QuizQuestion, updated: Word, quizType: QuizType): QuizQuestion => {
    if (q.word.id !== updated.id) return q;
    if (quizType === QuizType.EN_TO_JP && q.correctOptionIndex !== undefined) {
      const nextOptions = q.options.slice();
      if (q.correctOptionIndex >= 0 && q.correctOptionIndex < nextOptions.length) {
        nextOptions[q.correctOptionIndex] = updated.meaning;
      }
      return { ...q, word: updated, options: nextOptions };
    }
    return { ...q, word: updated };
  };

  const handleCustomWordUpdated = (updated: Word) => {
    setSession((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        questions: prev.questions.map((q) => updateQuestionWord(q, updated, prev.quizType)),
      };
    });

    sprintDeckRef.current = sprintDeckRef.current.map((w) => (w.id === updated.id ? updated : w));
    setSprintSession((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        pool: prev.pool.map((w) => (w.id === updated.id ? updated : w)),
        currentQuestion: updateQuestionWord(prev.currentQuestion, updated, prev.quizType),
        history: prev.history.map((item) =>
          item.word.id === updated.id ? { ...item, word: updated } : item
        ),
      };
    });

    setQuizFeedbackNotice(`「${updated.word}」を更新しました。`);
  };

  const handleCustomWordDeleted = (target: Word) => {
    onDeleteCustomWord?.(target.id);
    setDeleteTargetWord(null);

    if (session) {
      const removedIndex = session.questions.findIndex((q) => q.word.id === target.id);
      if (removedIndex !== -1) {
        const nextQuestions = session.questions.filter((q) => q.word.id !== target.id);
        if (nextQuestions.length === 0) {
          quitSession();
        } else {
          const nextAnswers = session.userAnswers
            .filter((ans) => ans.questionIndex !== removedIndex)
            .map((ans) =>
              ans.questionIndex > removedIndex
                ? { ...ans, questionIndex: ans.questionIndex - 1 }
                : ans
            );
          const nextScore = nextAnswers.filter((ans) => ans.isCorrect).length;
          if (session.isFinished) {
            setSession({
              ...session,
              questions: nextQuestions,
              userAnswers: nextAnswers,
              score: nextScore,
            });
          } else {
            const nextIndex =
              removedIndex < session.currentIndex
                ? Math.max(0, session.currentIndex - 1)
                : Math.min(session.currentIndex, nextQuestions.length - 1);
            const shouldFinish =
              removedIndex === session.currentIndex && session.currentIndex >= nextQuestions.length;
            setSession({
              ...session,
              questions: nextQuestions,
              userAnswers: nextAnswers,
              score: nextScore,
              currentIndex: shouldFinish ? nextQuestions.length : nextIndex,
              isFinished: shouldFinish,
            });
            if (removedIndex === session.currentIndex) {
              setTypedAnswer('');
              setSelectedOption(null);
              setHasSubmitted(false);
            }
          }
        }
      }
    }

    if (sprintSession) {
      const nextPool = sprintSession.pool.filter((w) => w.id !== target.id);
      sprintDeckRef.current = sprintDeckRef.current.filter((w) => w.id !== target.id);
      if (sprintDeckIndexRef.current > sprintDeckRef.current.length) {
        sprintDeckIndexRef.current = sprintDeckRef.current.length;
      }
      const nextHistory = sprintSession.history.filter((item) => item.word.id !== target.id);

      if (sprintSession.isFinished) {
        setSprintSession({
          ...sprintSession,
          pool: nextPool,
          history: nextHistory,
        });
      } else if (sprintSession.currentQuestion.word.id === target.id) {
        if (nextPool.length === 0) {
          quitSprint();
        } else {
          const nextQ = drawNextSprintQuestion(nextPool, sprintSession.quizType, target.id);
          setSprintTyped('');
          if (audioEnabled && sprintSession.quizType === QuizType.EN_TO_JP) {
            handleTTS(nextQ.word.word);
          }
          setSprintSession({
            ...sprintSession,
            pool: nextPool,
            currentQuestion: nextQ,
            history: nextHistory,
          });
        }
      } else {
        setSprintSession({
          ...sprintSession,
          pool: nextPool,
          history: nextHistory,
        });
      }
    }

    setQuizFeedbackNotice(`「${target.word}」を削除しました。`);
  };

  const customWordDialogs = (
    <>
      {onUpdateCustomWord && (
        <EditCustomWordDialog
          word={editTargetWord}
          onOpenChange={(open) => {
            if (!open) setEditTargetWord(null);
          }}
          onSave={onUpdateCustomWord}
          onSaved={handleCustomWordUpdated}
        />
      )}
      {onDeleteCustomWord && (
        <DeleteCustomWordDialog
          word={deleteTargetWord}
          onOpenChange={(open) => {
            if (!open) setDeleteTargetWord(null);
          }}
          onConfirm={handleCustomWordDeleted}
        />
      )}
    </>
  );

  const activeQuestion = session?.questions[session.currentIndex];
  const activeWordObj = activeQuestion?.word;

  // --- 30-SECOND SPRINT FINISHED SUMMARY SCREEN ---
  if (sprintSession && sprintSession.isFinished) {
    const isAnomalyRejected = Boolean(sprintSession.anomalyRejected);
    const displayedScore = isAnomalyRejected ? 0 : sprintSession.score;
    const runAccuracy =
      !isAnomalyRejected && sprintSession.answeredCount > 0
        ? Math.round((sprintSession.score / sprintSession.answeredCount) * 100)
        : 0;
    const totalXP = isAnomalyRejected ? 0 : sprintSession.score * 30;
    const displayBest = isAnomalyRejected
      ? sprintSession.previousBestScore
      : Math.max(sprintSession.previousBestScore, sprintSession.score);

    return (
      <div className="max-w-2xl mx-auto px-3 sm:px-6 py-6">
        <div className="text-center space-y-6">
          <div className={`inline-flex items-center justify-center w-16 h-16 rounded-full mx-auto ${isAnomalyRejected ? 'bg-rose-500/15 text-rose-500' : 'bg-amber-500/15 text-amber-500'}`}>
            {isAnomalyRejected ? <AlertCircle className="w-8 h-8" /> : <Zap className="w-8 h-8" />}
          </div>

          <div className="space-y-1.5">
            {sprintSession.isNewBest && !isAnomalyRejected && (
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-extrabold bg-amber-500/20 text-amber-600 dark:text-amber-300 border border-amber-500/30">
                <Award className="w-3.5 h-3.5" />
                {t.sprintNewBest}
              </span>
            )}
            <h3 className="text-xl font-extrabold text-slate-900 dark:text-white">
              {isAnomalyRejected ? '異常な記録を自動削除しました' : t.sprintCompleted}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-medium leading-relaxed">
              {isAnomalyRejected
                ? '30秒間の通常解答可能数を超える異常なスコア・解答速度が検出されたため、今回の結果はランキングや統計から自動的に除外されました。'
                : hideFromLeaderboard
                  ? 'ランキング非公開設定のため、学習統計のみに反映されました'
                  : '公開ランキングおよび学習統計に反映されました'}
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-4 border-y border-slate-900/10 dark:border-white/10 tabular-nums">
            <div>
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                30秒正解数
              </p>
              <p className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-0.5">
                {displayedScore}問
              </p>
            </div>
            <div>
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                {t.sprintAccuracy}
              </p>
              <p className="text-2xl font-black text-slate-900 dark:text-white mt-0.5">
                {runAccuracy}%
              </p>
            </div>
            <div>
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                {t.sprintBestScore}
              </p>
              <p className="text-2xl font-black text-amber-600 dark:text-amber-400 mt-0.5">
                {displayBest}問
              </p>
            </div>
            <div>
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                獲得XP
              </p>
              <p className="text-2xl font-black text-[#007AFF] dark:text-[#60A5FA] mt-0.5">
                +{totalXP}
              </p>
            </div>
          </div>

          {sprintSession.history.length > 0 && (
            <div className="text-left space-y-2">
              <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
                解答した単語 ({sprintSession.answeredCount}問)
              </p>
              <div className="max-h-56 overflow-y-auto space-y-2 pr-1 divide-y divide-slate-900/10 dark:divide-white/10 text-xs">
                {sprintSession.history.map((item, idx) => {
                  const isFav = stats.favoriteWordIds?.includes(item.word.id);
                  const gStat = getGlobalStat(item.word.id);
                  return (
                    <div key={`${item.word.id}-${idx}`} className="pt-2.5 flex items-center justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap font-mono text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                          <span>
                            {item.word.chapter === 5 ? t.addedWordsTab : `No. ${item.word.id} · Stage ${item.word.chapter}`}
                          </span>
                          {gStat && gStat.total > 0 && (
                            <span className="text-[#007AFF] dark:text-[#60A5FA] font-sans font-bold">
                              · 全体 {gStat.accuracy}%
                            </span>
                          )}
                        </div>
                        <div className="flex items-baseline gap-2 flex-wrap min-w-0">
                          <span className="font-bold text-slate-900 dark:text-white break-words">{item.word.word}</span>
                          <span className="text-slate-600 dark:text-slate-300 text-[11px] truncate max-w-full">
                            {item.word.meaning}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                        {item.word.id < 10001 && (
                          <button
                            type="button"
                            onClick={() => openQuizReportModal(item.word)}
                            className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-[#007AFF] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                            title="間違いを報告"
                          >
                            <Flag className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {item.word.id >= 10001 && onUpdateCustomWord && (
                          <button
                            type="button"
                            onClick={() => setEditTargetWord(item.word)}
                            className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-[#007AFF] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                            title="単語を編集"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {item.word.id >= 10001 && onDeleteCustomWord && (
                          <button
                            type="button"
                            onClick={() => setDeleteTargetWord(item.word)}
                            className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
                            title="単語を削除"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onToggleFavorite?.(item.word.id)}
                          className={`p-1.5 rounded-lg transition-transform hover:scale-110 cursor-pointer ${
                            isFav
                              ? 'text-amber-500'
                              : 'text-slate-400 dark:text-slate-500 hover:text-amber-400'
                          }`}
                          title="お気に入りに追加/削除"
                        >
                          <Star className={`w-4 h-4 ${isFav ? 'fill-amber-500' : ''}`} />
                        </button>
                        <span
                          className={`inline-flex items-center gap-1 text-[11px] font-bold ${
                            item.isCorrect
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {item.isCorrect ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />}
                          {item.isCorrect ? '正解' : item.skipped ? 'スキップ' : '不正解'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {quizFeedbackNotice && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 text-xs font-bold text-emerald-700 dark:text-emerald-300 text-left">
              <span className="min-w-0 break-words">{quizFeedbackNotice}</span>
              <button
                type="button"
                onClick={() => setQuizFeedbackNotice('')}
                className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 shrink-0 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="space-y-2.5 pt-1">
            <div className="grid grid-cols-2 gap-2 sm:gap-3">
              <GlassButton
                id="sprint-retry-btn"
                material="tinted"
                onClick={startSprint}
                icon={<RefreshCw className="w-3.5 h-3.5" />}
                iconPosition="start"
                className="w-full whitespace-normal !h-auto min-h-10 py-2 !px-2 sm:!px-4 text-xs sm:text-sm bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                もう一度挑戦
              </GlassButton>
              <GlassButton
                id="sprint-quit-btn"
                material="clear"
                onClick={quitSprint}
                className="w-full whitespace-normal !h-auto min-h-10 py-2 !px-2 sm:!px-4 text-xs sm:text-sm"
              >
                メニューに戻る
              </GlassButton>
            </div>
            {onOpenLeaderboard && (
              <GlassButton
                id="sprint-open-ranking-btn"
                size="md"
                onClick={() => {
                  quitSprint();
                  onOpenLeaderboard();
                }}
                icon={<Trophy className="w-4 h-4 text-amber-500" />}
                iconPosition="start"
                className="w-full whitespace-normal !h-auto min-h-10 py-2 !px-3 sm:!px-5 text-xs sm:text-sm"
              >
                {t.sprintViewRanking}
              </GlassButton>
            )}
          </div>
        </div>
        {quizFeedbackDialog}
        {customWordDialogs}
      </div>
    );
  }

  // --- ACTIVE 30-SECOND SPRINT SCREEN ---
  if (sprintSession && !sprintSession.isFinished) {
    const q = sprintSession.currentQuestion;
    const wordObj = q.word;
    const secondsFormatted = (sprintRemainingMs / 1000).toFixed(1);
    const timePercent = Math.max(0, Math.min(100, (sprintRemainingMs / SPRINT_DURATION_MS) * 100));
    const isUrgent = sprintRemainingMs < 5_000;
    const isWarning = sprintRemainingMs >= 5_000 && sprintRemainingMs < 10_000;
    const liveAcc =
      sprintSession.answeredCount > 0
        ? Math.round((sprintSession.score / sprintSession.answeredCount) * 100)
        : 100;

    return (
      <div className="max-w-4xl mx-auto px-3 sm:px-6 py-2 space-y-2.5 sm:space-y-3">
        {/* Top Countdown & Live Score Bar */}
        <GlassCard className="rounded-2xl sm:rounded-full px-3 sm:px-4 py-1.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 sm:gap-3 text-xs font-bold tabular-nums min-w-0">
            <span
              id="sprint-timer-display"
              className={`inline-flex items-center gap-1 sm:gap-1.5 text-sm font-black shrink-0 ${
                isUrgent
                  ? 'text-rose-600 dark:text-rose-400'
                  : isWarning
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-[#007AFF] dark:text-[#60A5FA]'
              }`}
            >
              <Timer className="w-4 h-4" />
              {secondsFormatted}s
            </span>
            <span aria-hidden="true" className="opacity-35">·</span>
            <span className="text-slate-700 dark:text-slate-200 truncate">
              正解{' '}
              <span className="text-emerald-600 dark:text-emerald-400 font-black text-sm">
                {sprintSession.score}
              </span>
              <span className="text-slate-400 dark:text-slate-500">/{sprintSession.answeredCount}</span>
            </span>
            <span aria-hidden="true" className="hidden sm:inline opacity-35">·</span>
            <span className="hidden sm:inline text-slate-500 dark:text-slate-400">
              {liveAcc}%
            </span>
          </div>

          <GlassButton
            id="sprint-audio-toggle-btn"
            size="sm"
            material={audioEnabled ? 'tinted' : 'clear'}
            pull={false}
            onClick={handleToggleQuizAudio}
            icon={audioEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            iconPosition="start"
            className={`shrink-0 !h-8 !px-2.5 sm:!px-3 text-xs ${
              audioEnabled
                ? 'bg-[#007AFF] dark:bg-[#0A84FF] text-white'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            {audioEnabled ? t.audioOn : t.audioOff}
          </GlassButton>
        </GlassCard>

        {/* Smooth Time Remaining Bar */}
        <div className="w-full h-1.5 bg-slate-900/10 dark:bg-white/10 rounded-full overflow-hidden">
          <div
            style={{ width: `${timePercent}%` }}
            className={`h-full rounded-full transition-[width] duration-75 ${
              isUrgent
                ? 'bg-rose-500'
                : isWarning
                  ? 'bg-amber-500'
                  : 'bg-gradient-to-r from-[#007AFF] to-emerald-500'
            }`}
          />
        </div>

        {/* Non-blocking Last Answer Toast Strip */}
        {sprintSession.lastFeedback && (
          <div
            className={`px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-2 ${
              sprintSession.lastFeedback.isCorrect
                ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-rose-500/12 border-rose-500/30 text-rose-700 dark:text-rose-300'
            }`}
          >
            <span className="flex items-center gap-1.5 min-w-0 truncate">
              {sprintSession.lastFeedback.isCorrect ? (
                <Check className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <X className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="truncate">
                {sprintSession.lastFeedback.isCorrect
                  ? `正解！ ${sprintSession.lastFeedback.word}`
                  : `${sprintSession.lastFeedback.skipped ? 'スキップ' : '不正解'}: ${sprintSession.lastFeedback.word} (${sprintSession.lastFeedback.meaning})`}
              </span>
            </span>
            {sprintSession.lastFeedback.isCorrect && <span className="shrink-0">+20 XP</span>}
          </div>
        )}

        {/* Active Sprint Question Area */}
        <div className="py-1 sm:py-2 space-y-3 sm:space-y-4">
          <div className="text-center space-y-1.5 pb-2.5 sm:pb-3 border-b border-slate-900/10 dark:border-white/10 relative">
            <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 px-8 sm:px-10 text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
              <span className="font-mono">No. {wordObj.id}</span>
              <span aria-hidden="true">·</span>
              <span>{wordObj.partOfSpeech}</span>
              {wordObj.id < 10001 && (() => {
                const sprintGlobalStat = getGlobalStat(wordObj.id);
                return (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {sprintGlobalStat && sprintGlobalStat.total > 0 ? (
                        <>
                          全体{' '}
                          <span
                            className={
                              sprintGlobalStat.accuracy >= 80
                                ? 'text-emerald-600 dark:text-emerald-400 font-bold'
                                : sprintGlobalStat.accuracy < 55
                                ? 'text-rose-600 dark:text-rose-400 font-bold'
                                : 'text-amber-600 dark:text-amber-400 font-bold'
                            }
                          >
                            {sprintGlobalStat.accuracy}%
                          </span>{' '}
                          <span className="opacity-75">
                            ({sprintGlobalStat.correct}/{sprintGlobalStat.total})
                          </span>
                        </>
                      ) : (
                        <span>全体 記録なし</span>
                      )}
                    </span>
                  </>
                );
              })()}
            </div>

            <div className="absolute right-0 top-0 flex items-center gap-0.5">
              {wordObj.id < 10001 && (
                <button
                  type="button"
                  id={`sprint-report-word-btn-${wordObj.id}`}
                  onClick={() => openQuizReportModal(wordObj)}
                  className="p-1.5 rounded-full text-slate-400 dark:text-slate-500 hover:text-[#007AFF] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                  title="間違いを報告"
                >
                  <Flag className="w-4 h-4" />
                </button>
              )}
              {wordObj.id >= 10001 && onUpdateCustomWord && (
                <button
                  type="button"
                  id={`sprint-edit-word-btn-${wordObj.id}`}
                  onClick={() => setEditTargetWord(wordObj)}
                  className="p-1.5 rounded-full text-slate-400 dark:text-slate-500 hover:text-[#007AFF] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                  title="単語を編集"
                >
                  <Pencil className="w-4 h-4" />
                </button>
              )}
              {wordObj.id >= 10001 && onDeleteCustomWord && (
                <button
                  type="button"
                  id={`sprint-delete-word-btn-${wordObj.id}`}
                  onClick={() => setDeleteTargetWord(wordObj)}
                  className="p-1.5 rounded-full text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
                  title="単語を削除"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>

            {sprintSession.quizType === QuizType.EN_TO_JP ? (
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-0.5">
                <h3 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white break-words">
                  {wordObj.word}
                </h3>
                <GlassButton
                  size="sm"
                  pull={false}
                  onClick={() => handleTTS(wordObj.word)}
                  icon={<Volume2 className="w-3.5 h-3.5" />}
                  iconPosition="start"
                  className="!h-8 !px-2.5 text-xs"
                >
                  音声
                </GlassButton>
              </div>
            ) : (
              <div className="space-y-0.5 pt-0.5">
                <h3 className="text-lg sm:text-2xl font-extrabold text-slate-900 dark:text-white leading-snug break-words">
                  {wordObj.meaning}
                </h3>
              </div>
            )}
          </div>

          {sprintSession.quizType === QuizType.JP_TO_EN ? (() => {
            const sprintTargetRaw = wordObj.word.trim();
            const sprintTargetDisplay = ignoreTrailingPeriod
              ? stripTrailingPeriods(sprintTargetRaw)
              : sprintTargetRaw;
            const sprintBlanksCount = sprintTargetDisplay.length;
            return (
            <div className="space-y-3">
              <div
                className="flex items-center flex-wrap gap-1 sm:gap-1.5 justify-center cursor-text select-none"
                onClick={() => sprintInputRef.current?.focus()}
              >
                {Array.from({ length: sprintBlanksCount }).map((_, index) => {
                  const ch = sprintTyped.toLowerCase().charAt(index);
                  const isFilled = ch !== '';
                  const isFirstHint = index === 0 && !isFilled;
                  return (
                    <div
                      key={index}
                      className={`w-7 h-9 sm:w-8 sm:h-10 flex items-center justify-center text-sm sm:text-base font-black rounded-lg border-2 ${
                        isFilled
                          ? 'bg-slate-900/10 dark:bg-white/15 border-[#007AFF] dark:border-[#60A5FA] text-slate-900 dark:text-white'
                          : isFirstHint
                            ? 'bg-[#007AFF]/10 border-[#007AFF]/40 text-[#007AFF] dark:text-[#60A5FA] border-dashed'
                            : 'bg-slate-900/[0.04] dark:bg-white/[0.06] border-slate-900/15 dark:border-white/15 text-transparent'
                      }`}
                    >
                      {isFilled ? ch.toUpperCase() : isFirstHint ? sprintTargetDisplay.charAt(0).toUpperCase() : ''}
                    </div>
                  );
                })}
              </div>

              <div className="max-w-xs mx-auto">
                <input
                  id="quiz-sprint-typing-input"
                  ref={sprintInputRef}
                  type="text"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  value={sprintTyped}
                  onChange={(e) => {
                    const val = e.target.value
                      .replace(/，/g, ',')
                      .replace(/．/g, '.')
                      .replace(/？/g, '?')
                      .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
                      .replace(/[^a-zA-Z0-9\s'.,?-]/g, '');
                    if (val.length <= sprintTargetRaw.length) {
                      setSprintTyped(val);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (sprintTyped.trim().length > 0) {
                        submitSprintAnswer();
                      }
                    }
                  }}
                  className="w-full px-4 py-2 rounded-full bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-center text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:ring-2 focus:ring-[#3291FF]"
                  placeholder="スペルを入力して Enter"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <GlassButton
                  material="clear"
                  size="sm"
                  onClick={quitSprint}
                  className="!px-2.5 sm:!px-3.5 text-xs sm:text-sm"
                >
                  {t.quit}
                </GlassButton>
                <div className="flex items-center gap-1.5 sm:gap-2">
                  <GlassButton
                    id="sprint-skip-btn"
                    size="sm"
                    onClick={() => submitSprintAnswer(undefined, true)}
                    icon={<SkipForward className="w-3.5 h-3.5" />}
                    iconPosition="start"
                    className="!px-2.5 sm:!px-3.5 text-xs sm:text-sm"
                  >
                    {t.sprintSkip}
                  </GlassButton>
                  <GlassButton
                    id="sprint-submit-btn"
                    material="tinted"
                    size="sm"
                    disabled={sprintTyped.trim().length === 0}
                    onClick={() => submitSprintAnswer()}
                    icon={<CornerDownLeft className="w-3.5 h-3.5" />}
                    iconPosition="start"
                    className="!px-2.5 sm:!px-4 text-xs sm:text-sm bg-[#007AFF] dark:bg-[#0A84FF] text-white"
                  >
                    {t.submit}
                  </GlassButton>
                </div>
              </div>
            </div>
            );
          })() : (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {q.options.map((opt, idx) => (
                  <button
                    key={idx}
                    type="button"
                    id={`sprint-option-${idx}`}
                    onClick={() => submitSprintAnswer(idx, false)}
                    className="w-full py-2.5 sm:py-3 px-3.5 rounded-xl border border-slate-900/10 dark:border-white/15 bg-slate-900/[0.03] dark:bg-white/[0.06] text-slate-900 dark:text-white hover:bg-[#007AFF]/12 dark:hover:bg-[#0A84FF]/20 hover:border-[#007AFF] text-left text-xs sm:text-sm font-semibold transition-all cursor-pointer break-words min-h-[2.75rem]"
                  >
                    {opt}
                  </button>
                ))}
              </div>
              <div className="flex justify-start">
                <GlassButton material="clear" size="sm" onClick={quitSprint}>
                  {t.quit}
                </GlassButton>
              </div>
            </div>
          )}
        </div>
        {quizFeedbackDialog}
        {customWordDialogs}
      </div>
    );
  }

  // --- SETUP SCREEN ---
  if (!session) {
    const isWeakEmpty = weakWordIds.length === 0;
    const normalizedRange = getNormalizedRange();
    const candidateCount = getCandidateWords().length;
    const effectiveQuestionCount = getDesiredQuestionCount(candidateCount);

    const getChapterLabel = (ch: ChapterSelection): string => {
      if (ch === 1) return 'Stage 1 (1–600)';
      if (ch === 2) return 'Stage 2 (601–1200)';
      if (ch === 3) return 'Stage 3 (1201–1700)';
      if (ch === 4) return 'Stage 4 (1701–2027)';
      if (ch === 'added') return `${t.addedWordsTab} (${customWords.length}語)`;
      if (ch === 'all') return `${t.allWords} (${words.length}語)`;
      if (ch === 'custom') return `${t.customRange} (${normalizedRange.start}–${normalizedRange.end})`;
      return `復習モード (${weakWordIds.length}語)`;
    };

    const getCountLabel = (preset: QuestionCountPreset): string => {
      if (preset === 'all') return `${t.allQuestions} (${candidateCount}問)`;
      if (preset === 'custom') return `${customCountStr || '15'}問 (指定)`;
      return `${preset}問`;
    };

    const getChapterRangeSummary = (): string => {
      const baseSummary =
        selectedChapter === 1
          ? 'No. 1–600'
          : selectedChapter === 2
            ? 'No. 601–1200'
            : selectedChapter === 3
              ? 'No. 1201–1700'
              : selectedChapter === 4
                ? 'No. 1701–2027'
                : selectedChapter === 'added'
                  ? t.addedWordsTab
                  : selectedChapter === 'all'
                    ? `全${words.length}語`
                    : selectedChapter === 'custom'
                      ? `No. ${normalizedRange.start}–${normalizedRange.end}`
                      : '要復習';
      return favoritesOnly ? `${baseSummary} · お気に入り` : baseSummary;
    };

    const bestSprint = stats.bestSprintScore || 0;
    const sprintRuns = stats.sprintRunsCount || 0;

    return (
      <div className="max-w-5xl mx-auto px-3 sm:px-6 py-2 sm:py-3">
        <div className="space-y-3 sm:space-y-3.5">
          {/* Daily Study Goal & SM-2 Due Review Queue */}
          <DailyGoalCard
            language={t.quiz === '単語テスト' ? AppLanguage.JA : AppLanguage.EN}
            dueCount={dueReviewWords.length}
            variant="compact"
            onStartDueReview={startDueReviewQuiz}
          />

          {/* Mode Selector + Inline Sprint Summary */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-slate-900/10 dark:border-white/10">
            <GlassTabs<QuizModeTab>
              aria-label="Quiz mode"
              value={quizMode}
              onValueChange={setQuizMode}
              size="sm"
              className="w-full sm:w-auto grid grid-cols-2 sm:inline-flex"
              itemClassName="min-w-0 !px-2 sm:!px-3.5 text-xs sm:text-[13px]"
              options={[
                {
                  value: 'standard',
                  icon: <PencilLine className="w-3.5 h-3.5" />,
                  label: t.quizModeStandard,
                },
                {
                  value: 'sprint',
                  icon: <Zap className="w-3.5 h-3.5 text-amber-500" />,
                  label: t.quizModeSprint,
                },
              ]}
            />

            {quizMode === 'sprint' && (
              <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2.5 tabular-nums">
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                  <Timer className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  <span>
                    {t.sprintBestScore}{' '}
                    <span className="text-amber-600 dark:text-amber-400 font-black">{bestSprint}問</span>{' '}
                    <span className="opacity-70">({sprintRuns}回)</span>
                  </span>
                </span>
                {onOpenLeaderboard && (
                  <GlassButton
                    id="setup-open-ranking-btn"
                    size="sm"
                    onClick={onOpenLeaderboard}
                    icon={<Trophy className="w-3.5 h-3.5 text-amber-500" />}
                    iconPosition="start"
                    className="!h-8 text-xs shrink-0"
                  >
                    {t.sprintViewRanking}
                  </GlassButton>
                )}
              </div>
            )}
          </div>

          {/* 1. Stage / Custom Range Selector */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                1. 出題範囲
              </label>
              <span className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                {getChapterRangeSummary()} · 対象 {candidateCount}語
              </span>
            </div>

            {/* Mobile: Liquid Glass DropdownMenu */}
            <div className="sm:hidden">
              <GlassDropdownMenu>
                <GlassDropdownMenuTrigger className="w-full justify-between px-3.5">
                  <span className="truncate">{getChapterLabel(selectedChapter)}</span>
                  <ChevronDown className="w-4 h-4 opacity-70" />
                </GlassDropdownMenuTrigger>
                <GlassDropdownMenuContent align="start" className="w-[calc(100vw-4.5rem)] max-w-sm">
                  {[
                    { id: 1 as const, label: 'Stage 1 (1–600)' },
                    { id: 2 as const, label: 'Stage 2 (601–1200)' },
                    { id: 3 as const, label: 'Stage 3 (1201–1700)' },
                    { id: 4 as const, label: 'Stage 4 (1701–2027)' },
                  ].map((item) => (
                    <GlassDropdownMenuItem
                      key={item.id}
                      onSelect={() => setSelectedChapter(item.id)}
                      className="justify-between"
                    >
                      <span>{item.label}</span>
                      {selectedChapter === item.id && <Check className="w-4 h-4 text-[#007AFF]" />}
                    </GlassDropdownMenuItem>
                  ))}
                  <GlassDropdownMenuSeparator />
                  {customWords.length > 0 && (
                    <GlassDropdownMenuItem
                      onSelect={() => setSelectedChapter('added')}
                      className="justify-between text-[#007AFF] dark:text-[#60A5FA]"
                    >
                      <span>{t.addedWordsTab} ({customWords.length}語)</span>
                      {selectedChapter === 'added' && <Check className="w-4 h-4 text-[#007AFF]" />}
                    </GlassDropdownMenuItem>
                  )}
                  <GlassDropdownMenuItem
                    onSelect={() => setSelectedChapter('all')}
                    className="justify-between"
                  >
                    <span>{t.allWords} ({words.length}語)</span>
                    {selectedChapter === 'all' && <Check className="w-4 h-4 text-[#007AFF]" />}
                  </GlassDropdownMenuItem>
                  <GlassDropdownMenuItem
                    onSelect={() => setSelectedChapter('custom')}
                    className="justify-between"
                  >
                    <span>{t.customRange} (No. 1〜{maxWordId})</span>
                    {selectedChapter === 'custom' && <Check className="w-4 h-4 text-[#007AFF]" />}
                  </GlassDropdownMenuItem>
                  <GlassDropdownMenuItem
                    onSelect={() => setSelectedChapter('weak')}
                    className="justify-between text-rose-600 dark:text-rose-400"
                  >
                    <span>復習モード ({weakWordIds.length}語)</span>
                    {selectedChapter === 'weak' && <Check className="w-4 h-4" />}
                  </GlassDropdownMenuItem>
                </GlassDropdownMenuContent>
              </GlassDropdownMenu>
            </div>

            {/* Desktop: Single spacious row on PC (lg+), clean 4-col fallback on narrow tablets */}
            <div className="hidden sm:block">
              <GlassTabs<ChapterTabValue>
                aria-label="出題範囲を選択"
                value={String(selectedChapter) as ChapterTabValue}
                onValueChange={(val) => {
                  if (val === '1' || val === '2' || val === '3' || val === '4') {
                    setSelectedChapter(Number(val));
                  } else {
                    setSelectedChapter(val);
                  }
                }}
                size="md"
                className="w-full grid grid-cols-4 lg:flex rounded-2xl lg:rounded-full"
                itemClassName="min-w-0 lg:flex-1 w-full rounded-xl lg:rounded-full px-2.5 lg:px-3.5 text-[13px] gap-1 whitespace-nowrap"
                options={[
                  { value: '1', label: 'Stage 1' },
                  { value: '2', label: 'Stage 2' },
                  { value: '3', label: 'Stage 3' },
                  { value: '4', label: 'Stage 4' },
                  ...(customWords.length > 0
                    ? [
                        {
                          value: 'added' as const,
                          label:
                            t.quiz === '単語テスト'
                              ? `追加(${customWords.length})`
                              : `Added(${customWords.length})`,
                        },
                      ]
                    : []),
                  { value: 'all', label: t.quiz === '単語テスト' ? '全範囲' : 'All' },
                  { value: 'custom', label: t.customRange },
                  {
                    value: 'weak',
                    icon: <AlertCircle className="w-3.5 h-3.5 text-rose-500" />,
                    label:
                      t.quiz === '単語テスト'
                        ? `復習(${weakWordIds.length})`
                        : `Weak(${weakWordIds.length})`,
                  },
                ]}
              />
            </div>

            {/* Compact Favorites + Optional Custom Range Row */}
            <div className={`grid grid-cols-1 gap-2 ${selectedChapter === 'custom' ? 'lg:grid-cols-2' : ''}`}>
              <div className="flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl bg-amber-500/[0.06] dark:bg-amber-400/[0.07] border border-amber-500/20 dark:border-amber-400/20">
                <div className="min-w-0 flex-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <Star
                      className={`w-3.5 h-3.5 shrink-0 ${
                        favoritesOnly
                          ? 'text-amber-500 fill-amber-500'
                          : 'text-amber-500/80 dark:text-amber-400/80'
                      }`}
                    />
                    <span>{t.quiz === '単語テスト' ? 'お気に入りのみ' : 'Favorites Only'}</span>
                  </p>
                  <span className="text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                    {totalFavoriteCount === 0
                      ? t.quiz === '単語テスト'
                        ? '登録なし (★で追加)'
                        : 'None saved'
                      : favoritesOnly
                        ? t.quiz === '単語テスト'
                          ? `範囲内 ${candidateCount} / 全 ${totalFavoriteCount}語`
                          : `${candidateCount} / ${totalFavoriteCount} saved`
                        : t.quiz === '単語テスト'
                          ? `全 ${totalFavoriteCount}語 · 範囲と併用可`
                          : `${totalFavoriteCount} saved`}
                  </span>
                </div>
                <div className="shrink-0">
                  <Switch
                    checked={favoritesOnly}
                    onChange={setFavoritesOnly}
                    label=""
                    color="#F59E0B"
                    size="sm"
                  />
                </div>
              </div>

              {selectedChapter === 'custom' && (
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-900/[0.04] dark:bg-white/[0.07] border border-slate-900/10 dark:border-white/15">
                  <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                    No.
                  </span>
                  <input
                    id="custom-range-start"
                    type="number"
                    min={1}
                    max={maxWordId}
                    value={customStartStr}
                    onChange={(e) => setCustomStartStr(e.target.value)}
                    onBlur={() => setCustomStartStr(String(getNormalizedRange().start))}
                    className="w-full min-w-0 px-2.5 py-1 rounded-lg bg-white/80 dark:bg-white/10 border border-slate-900/10 dark:border-white/15 text-xs sm:text-sm font-bold text-slate-900 dark:text-white tabular-nums outline-none focus:ring-2 focus:ring-[#3291FF]"
                  />
                  <span className="text-xs font-bold text-slate-400">〜</span>
                  <input
                    id="custom-range-end"
                    type="number"
                    min={1}
                    max={maxWordId}
                    value={customEndStr}
                    onChange={(e) => setCustomEndStr(e.target.value)}
                    onBlur={() => setCustomEndStr(String(getNormalizedRange().end))}
                    className="w-full min-w-0 px-2.5 py-1 rounded-lg bg-white/80 dark:bg-white/10 border border-slate-900/10 dark:border-white/15 text-xs sm:text-sm font-bold text-slate-900 dark:text-white tabular-nums outline-none focus:ring-2 focus:ring-[#3291FF]"
                  />
                </div>
              )}
            </div>
          </div>

          {/* 2 & 3. Question Count + Quiz Direction side-by-side on desktop */}
          <div className={`grid grid-cols-1 gap-3 pt-2.5 border-t border-slate-900/10 dark:border-white/10 ${quizMode === 'standard' ? 'md:grid-cols-2 md:gap-4' : ''}`}>
            {quizMode === 'standard' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-1.5">
                  <label className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                    2. {t.questionCount}
                  </label>
                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                    {effectiveQuestionCount}問
                  </span>
                </div>

                {/* Mobile: DropdownMenu */}
                <div className="sm:hidden">
                  <GlassDropdownMenu>
                    <GlassDropdownMenuTrigger className="w-full justify-between px-3.5">
                      <span>{getCountLabel(questionCountPreset)}</span>
                      <ChevronDown className="w-4 h-4 opacity-70" />
                    </GlassDropdownMenuTrigger>
                    <GlassDropdownMenuContent align="start" className="w-[calc(100vw-4.5rem)] max-w-sm">
                      {([10, 20, 30, 50] as const).map((cnt) => (
                        <GlassDropdownMenuItem
                          key={cnt}
                          onSelect={() => setQuestionCountPreset(cnt)}
                          className="justify-between"
                        >
                          <span>{cnt}問</span>
                          {questionCountPreset === cnt && <Check className="w-4 h-4 text-[#007AFF]" />}
                        </GlassDropdownMenuItem>
                      ))}
                      <GlassDropdownMenuItem
                        onSelect={() => setQuestionCountPreset('all')}
                        className="justify-between"
                      >
                        <span>{t.allQuestions} ({candidateCount}問)</span>
                        {questionCountPreset === 'all' && <Check className="w-4 h-4 text-[#007AFF]" />}
                      </GlassDropdownMenuItem>
                      <GlassDropdownMenuSeparator />
                      <GlassDropdownMenuItem
                        onSelect={() => setQuestionCountPreset('custom')}
                        className="justify-between"
                      >
                        <span>自由入力 (問題数を指定)</span>
                        {questionCountPreset === 'custom' && <Check className="w-4 h-4 text-[#007AFF]" />}
                      </GlassDropdownMenuItem>
                    </GlassDropdownMenuContent>
                  </GlassDropdownMenu>
                </div>

                {/* Desktop: Liquid Glass Tabs */}
                <div className="hidden sm:block">
                  <GlassTabs<QuestionCountTabValue>
                    aria-label={t.questionCount}
                    value={String(questionCountPreset) as QuestionCountTabValue}
                    onValueChange={(val) => {
                      if (val === '10' || val === '20' || val === '30' || val === '50') {
                        setQuestionCountPreset(Number(val) as 10 | 20 | 30 | 50);
                      } else {
                        setQuestionCountPreset(val);
                      }
                    }}
                    size="sm"
                    className="w-full grid grid-cols-[repeat(6,minmax(0,1fr))]"
                    itemClassName="min-w-0 w-full px-1.5 text-xs tabular-nums whitespace-nowrap"
                    options={[
                      { value: '10', label: '10' },
                      { value: '20', label: '20' },
                      { value: '30', label: '30' },
                      { value: '50', label: '50' },
                      { value: 'all', label: t.quiz === '単語テスト' ? '全問' : 'All' },
                      { value: 'custom', label: '指定' },
                    ]}
                  />
                </div>

                {questionCountPreset === 'custom' && (
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      id="custom-question-count-input"
                      type="number"
                      min={1}
                      max={Math.max(1, candidateCount)}
                      value={customCountStr}
                      onChange={(e) => setCustomCountStr(e.target.value)}
                      className="w-24 px-2.5 py-1 rounded-lg bg-white/80 dark:bg-white/10 border border-slate-900/10 dark:border-white/15 text-xs sm:text-sm font-bold text-slate-900 dark:text-white tabular-nums outline-none focus:ring-2 focus:ring-[#3291FF]"
                    />
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      / 最大 {candidateCount}問
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white block">
                {quizMode === 'standard' ? '3.' : '2.'} {t.quizTypeSelector}
              </label>
              <GlassTabs<QuizType>
                aria-label={t.quizTypeSelector}
                value={selectedQuizType}
                onValueChange={setSelectedQuizType}
                size="sm"
                className="w-full grid grid-cols-2"
                itemClassName="min-w-0 !px-2 text-xs sm:text-[13px] whitespace-nowrap"
                options={[
                  { value: QuizType.JP_TO_EN, label: '日 → 英 (入力)' },
                  { value: QuizType.EN_TO_JP, label: '英 → 日 (4択)' },
                ]}
              />
            </div>
          </div>

          {/* Compact Inline Switches Row */}
          <div className={`grid grid-cols-1 gap-2 pt-2.5 border-t border-slate-900/10 dark:border-white/10 ${quizMode === 'standard' && selectedChapter !== 'weak' ? 'sm:grid-cols-2 sm:gap-4' : ''}`}>
            <div className="flex items-center justify-between gap-2.5 py-1">
              <div className="min-w-0 flex-1">
                <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  {audioEnabled ? (
                    <Volume2 className="w-3.5 h-3.5 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  )}
                  <span className="truncate">{t.quizAudio}</span>
                </p>
              </div>
              <div className="shrink-0">
                <Switch
                  checked={audioEnabled}
                  onChange={setAudioEnabled}
                  label=""
                  color="#007AFF"
                  size="sm"
                />
              </div>
            </div>

            {quizMode === 'standard' && selectedChapter !== 'weak' && (
              <div className="flex items-center justify-between gap-2.5 py-1">
                <div className="min-w-0 flex-1">
                  <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
                    {t.incorrectPriorty}
                  </p>
                </div>
                <div className="shrink-0">
                  <Switch
                    checked={prioritizeMissed}
                    onChange={setPrioritizeMissed}
                    label=""
                    color="#10B981"
                    size="sm"
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-2.5 py-1 sm:col-span-2">
              <div className="min-w-0 flex-1">
                <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                  {t.quiz === '単語テスト'
                    ? '末尾のピリオド（.）を省略許容'
                    : 'Allow omitting trailing period (.)'}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                  {t.quiz === '単語テスト'
                    ? '記述問題で最後の「.」の枠をなくし、入力なしでも正解にします（例: etc. → etc）'
                    : 'Hides the trailing "." slot and accepts answers without it (e.g. etc. → etc)'}
                </p>
              </div>
              <div className="shrink-0">
                <Switch
                  checked={ignoreTrailingPeriod}
                  onChange={setIgnoreTrailingPeriod}
                  label=""
                  color="#007AFF"
                  size="sm"
                />
              </div>
            </div>
          </div>

          {/* Start Action */}
          <div className="pt-1">
            {selectedChapter === 'weak' && isWeakEmpty ? (
              <div className="text-center p-3 bg-emerald-500/10 border border-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-xs font-bold rounded-xl leading-relaxed">
                {t.noWeakWords}
              </div>
            ) : favoritesOnly && candidateCount === 0 ? (
              <div className="text-center p-3 bg-amber-500/10 border border-amber-500/25 text-amber-800 dark:text-amber-300 text-xs font-bold rounded-xl leading-relaxed space-y-2">
                <p>
                  {totalFavoriteCount === 0
                    ? t.quiz === '単語テスト'
                      ? 'お気に入りに登録された単語がまだありません。単語一覧やテスト画面の★アイコンから追加してください。'
                      : 'No favorite words yet. Add words with the ★ button in Word List or Quiz.'
                    : t.quiz === '単語テスト'
                      ? '現在の出題範囲にはお気に入り単語がありません。'
                      : 'No favorite words in the current range.'}
                </p>
                {totalFavoriteCount > 0 && selectedChapter !== 'all' && (
                  <GlassButton
                    size="sm"
                    onClick={() => setSelectedChapter('all')}
                    icon={<Star className="w-3.5 h-3.5 text-amber-500 fill-amber-500" />}
                    iconPosition="start"
                  >
                    {t.quiz === '単語テスト'
                      ? `全範囲のお気に入りで出題 (${totalFavoriteCount}語)`
                      : `Use All Favorites (${totalFavoriteCount})`}
                  </GlassButton>
                )}
              </div>
            ) : quizMode === 'sprint' ? (
              <GlassButton
                id="start-sprint-session-btn"
                material="tinted"
                size="md"
                disabled={candidateCount === 0}
                onClick={startSprint}
                icon={<Zap className="w-4 h-4" />}
                iconPosition="start"
                className="w-full min-h-11 bg-amber-500 dark:bg-amber-500 text-white font-bold"
              >
                {t.sprintStartBtn}
              </GlassButton>
            ) : (
              <GlassButton
                id="start-quiz-session-btn"
                material="tinted"
                size="md"
                disabled={effectiveQuestionCount === 0}
                onClick={startQuiz}
                icon={<PencilLine className="w-4 h-4" />}
                iconPosition="start"
                className="w-full min-h-11 bg-[#007AFF] dark:bg-[#0A84FF] text-white font-bold"
              >
                {t.startQuiz} ({effectiveQuestionCount}問)
              </GlassButton>
            )}
          </div>
        </div>
      </div>
    );
  }

  // --- STANDARD FINISHED SUMMARY SCREEN ---
  if (session.isFinished) {
    const gainedXP = session.score * 20;

    return (
      <div className="max-w-2xl mx-auto px-3 sm:px-6 py-6">
        <div className="text-center space-y-6">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-amber-500/15 text-amber-500 mx-auto">
            <Trophy className="w-8 h-8" />
          </div>

          <div className="space-y-1">
            <h3 className="text-xl font-extrabold text-slate-900 dark:text-white">
              {t.quizCompleted}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
              スコアおよびXPは自動的に統計に同期されました
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4 py-4 border-y border-slate-900/10 dark:border-white/10 tabular-nums">
            <div>
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                {t.currentScore}
              </p>
              <p className="text-2xl font-black text-slate-900 dark:text-white mt-1">
                {session.score} / {session.questions.length}
              </p>
            </div>
            <div className="border-l border-slate-900/10 dark:border-white/10">
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                獲得XP
              </p>
              <p className="text-2xl font-black text-[#007AFF] dark:text-[#60A5FA] mt-1">
                +{gainedXP} XP
              </p>
            </div>
          </div>

          <div className="text-left space-y-2">
            <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
              今回のテスト履歴 · Question History
            </p>
            <div className="max-h-60 overflow-y-auto space-y-2 pr-1 divide-y divide-slate-900/10 dark:divide-white/10 text-xs">
              {session.questions.map((q, qIndex) => {
                const answerObj = session.userAnswers[qIndex];
                const isCorrect = answerObj?.isCorrect;
                const isFav = stats.favoriteWordIds?.includes(q.word.id);
                const gStat = getGlobalStat(q.word.id);

                return (
                  <div key={q.word.id} className="pt-2.5 flex items-center justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap font-mono text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                        <span>
                          {q.word.chapter === 5 ? t.addedWordsTab : `No. ${q.word.id} · Stage ${q.word.chapter}`}
                        </span>
                        {gStat && gStat.total > 0 && (
                          <span className="text-[#007AFF] dark:text-[#60A5FA] font-sans font-bold">
                            · 全体 {gStat.accuracy}%
                          </span>
                        )}
                      </div>
                      <div className="flex items-baseline gap-2 flex-wrap min-w-0">
                        <span className="font-bold text-slate-900 dark:text-white break-words">{q.word.word}</span>
                        <span className="text-slate-600 dark:text-slate-300 text-[11px] truncate max-w-full">{q.word.meaning}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                      {q.word.id < 10001 && (
                        <button
                          type="button"
                          id={`quiz-summary-report-${q.word.id}`}
                          onClick={() => openQuizReportModal(q.word)}
                          className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-[#007AFF] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                          title="間違いを報告"
                        >
                          <Flag className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {q.word.id >= 10001 && onUpdateCustomWord && (
                        <button
                          type="button"
                          id={`quiz-summary-edit-${q.word.id}`}
                          onClick={() => setEditTargetWord(q.word)}
                          className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-[#007AFF] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                          title="単語を編集"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {q.word.id >= 10001 && onDeleteCustomWord && (
                        <button
                          type="button"
                          id={`quiz-summary-delete-${q.word.id}`}
                          onClick={() => setDeleteTargetWord(q.word)}
                          className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
                          title="単語を削除"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        id={`quiz-fav-btn-${q.word.id}`}
                        onClick={() => onToggleFavorite?.(q.word.id)}
                        className={`p-1.5 rounded-lg transition-transform hover:scale-110 cursor-pointer ${
                          isFav
                            ? 'text-amber-500'
                            : 'text-slate-400 dark:text-slate-500 hover:text-amber-400'
                        }`}
                        title="お気に入りに追加/削除"
                      >
                        <Star className={`w-4 h-4 ${isFav ? 'fill-amber-500' : ''}`} />
                      </button>

                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-bold ${
                          isCorrect
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {isCorrect ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />}
                        {isCorrect ? '正解' : '不正解'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {quizFeedbackNotice && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 text-xs font-bold text-emerald-700 dark:text-emerald-300 text-left">
              <span className="min-w-0 break-words">{quizFeedbackNotice}</span>
              <button
                type="button"
                onClick={() => setQuizFeedbackNotice('')}
                className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 shrink-0 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 sm:gap-3 pt-2">
            <GlassButton
              id="quiz-retry-btn"
              material="tinted"
              onClick={startQuiz}
              icon={<RefreshCw className="w-3.5 h-3.5" />}
              iconPosition="start"
              className="w-full whitespace-normal !h-auto min-h-10 py-2 !px-2 sm:!px-4 text-xs sm:text-sm bg-[#007AFF] dark:bg-[#0A84FF] text-white"
            >
              もう一度解く
            </GlassButton>
            <GlassButton
              id="quiz-quit-btn"
              material="clear"
              onClick={quitSession}
              className="w-full whitespace-normal !h-auto min-h-10 py-2 !px-2 sm:!px-4 text-xs sm:text-sm"
            >
              メニューに戻る
            </GlassButton>
          </div>
        </div>
        {quizFeedbackDialog}
        {customWordDialogs}
      </div>
    );
  }

  // --- ACTIVE STANDARD QUIZ SCREEN ---
  const totalQuestions = session.questions.length;
  const progressRatio = totalQuestions > 0 ? Math.round((session.currentIndex / totalQuestions) * 100) : 0;

  const renderJpToEnTypingPanel = () => {
    if (!activeWordObj) return null;

    const englishWord = activeWordObj.word.trim();
    const displayWord = ignoreTrailingPeriod ? stripTrailingPeriods(englishWord) : englishWord;
    const blanksCount = displayWord.length;
    const typedCharList = typedAnswer.toLowerCase().split('');

    return (
      <div className="space-y-3">
        <div className="flex flex-col items-center justify-center">
          <div
            className="flex items-center flex-wrap gap-1 sm:gap-1.5 justify-center cursor-text select-none py-1"
            onClick={() => inputRef.current?.focus()}
          >
            {Array.from({ length: blanksCount }).map((_, index) => {
              const charTyped = typedCharList[index];
              const isFilled = charTyped !== undefined;
              const isFirstHint = index === 0 && !isFilled;

              return (
                <div
                  key={index}
                  className={`w-7 h-9 sm:w-8 sm:h-10 flex items-center justify-center text-sm sm:text-base font-black rounded-lg border-2 transition-all ${
                    hasSubmitted
                      ? isAnswerCorrect
                        ? 'bg-emerald-500/15 border-emerald-500 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-500/15 border-rose-500 text-rose-700 dark:text-rose-300'
                      : isFilled
                      ? 'bg-slate-900/10 dark:bg-white/15 border-[#007AFF] dark:border-[#60A5FA] text-slate-900 dark:text-white scale-105'
                      : isFirstHint
                      ? 'bg-[#007AFF]/10 border-[#007AFF]/40 text-[#007AFF] dark:text-[#60A5FA] font-extrabold border-dashed'
                      : 'bg-slate-900/[0.04] dark:bg-white/[0.06] border-slate-900/15 dark:border-white/15 text-transparent'
                  }`}
                >
                  {isFilled ? charTyped.toUpperCase() : isFirstHint ? displayWord.charAt(0).toUpperCase() : ''}
                </div>
              );
            })}
          </div>
        </div>

        {!hasSubmitted ? (
          <div className="max-w-xs mx-auto">
            <input
              id="quiz-typing-input-field"
              ref={inputRef}
              type="text"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              value={typedAnswer}
              onChange={(e) => {
                const val = e.target.value
                  .replace(/，/g, ',')
                  .replace(/．/g, '.')
                  .replace(/？/g, '?')
                  .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
                  .replace(/[^a-zA-Z0-9\s'.,?-]/g, '');
                if (val.length <= englishWord.length) {
                  setTypedAnswer(val);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (typedAnswer.trim().length > 0) {
                    handleSubmitAnswer();
                  }
                }
              }}
              className="w-full px-4 py-2 rounded-full bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-center text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:ring-2 focus:ring-[#3291FF]"
              placeholder="英語スペルを入力して Enter"
            />
          </div>
        ) : (
          <div
            className={`px-3 py-2.5 rounded-xl text-center flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border ${
              isAnswerCorrect
                ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
                : 'bg-rose-500/12 border-rose-500/30 text-rose-800 dark:text-rose-200'
            }`}
          >
            <h4 className="text-xs sm:text-sm font-bold flex items-center gap-1">
              {isAnswerCorrect ? (
                <>
                  <Check className="w-4 h-4" />
                  {t.correct} (+20 XP)
                </>
              ) : (
                <>
                  <X className="w-4 h-4" />
                  {t.incorrect}
                </>
              )}
            </h4>
            <p className="text-xs font-semibold">
              正解: <span className="font-mono text-sm underline font-black">{activeWordObj.word}</span>
            </p>
          </div>
        )}
      </div>
    );
  };

  const renderEnToJpChoicePanel = () => {
    if (!activeQuestion || !activeWordObj) return null;

    return (
      <div className="space-y-2">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {activeQuestion.options.map((option, index) => {
            const isSelected = selectedOption === index;
            const isCorrectOption = index === activeQuestion.correctOptionIndex;

            let btnStyle =
              'border-slate-900/10 dark:border-white/15 bg-slate-900/[0.03] dark:bg-white/[0.06] text-slate-900 dark:text-white hover:bg-slate-900/[0.07] dark:hover:bg-white/[0.12]';

            if (hasSubmitted) {
              if (isCorrectOption) {
                btnStyle =
                  'border-emerald-500 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 font-bold';
              } else if (isSelected) {
                btnStyle =
                  'border-rose-500 bg-rose-500/15 text-rose-800 dark:text-rose-200';
              } else {
                btnStyle =
                  'border-slate-900/5 dark:border-white/10 bg-transparent text-slate-400 dark:text-slate-500 opacity-60';
              }
            } else if (isSelected) {
              btnStyle =
                'border-[#007AFF] dark:border-[#60A5FA] bg-[#007AFF]/12 dark:bg-[#0A84FF]/20 text-[#0066CC] dark:text-white font-bold';
            }

            return (
              <button
                key={index}
                type="button"
                id={`quiz-option-${index}`}
                onClick={() => {
                  if (!hasSubmitted) {
                    setSelectedOption(index);
                  }
                }}
                disabled={hasSubmitted}
                className={`w-full py-2.5 sm:py-3 px-3.5 rounded-xl border text-left text-xs sm:text-sm font-semibold transition-all flex items-center justify-between gap-2 cursor-pointer min-h-[2.75rem] ${btnStyle}`}
              >
                <span className="min-w-0 break-words">{option}</span>
                {hasSubmitted && isCorrectOption && (
                  <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                )}
                {hasSubmitted && isSelected && !isCorrectOption && (
                  <X className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="max-w-4xl mx-auto px-3 sm:px-6 py-2 space-y-2.5 sm:space-y-3">
      {/* Floating Quiz Status & Audio Control Bar */}
      <GlassCard className="rounded-2xl sm:rounded-full px-3 sm:px-4 py-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 sm:gap-3 text-xs font-bold text-slate-700 dark:text-slate-200 tabular-nums min-w-0">
          <span className="inline-flex items-center gap-1 sm:gap-1.5 truncate">
            <PencilLine className="w-3.5 h-3.5 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
            No. {session.currentIndex + 1}/{totalQuestions}
          </span>
          <span aria-hidden="true" className="opacity-35">·</span>
          <span className="shrink-0">
            正解{' '}
            <span className="text-emerald-600 dark:text-emerald-400 font-extrabold">
              {session.score}
            </span>
          </span>
        </div>

        <GlassButton
          id="quiz-audio-toggle-btn"
          size="sm"
          material={audioEnabled ? 'tinted' : 'clear'}
          pull={false}
          onClick={handleToggleQuizAudio}
          icon={audioEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
          iconPosition="start"
          className={`shrink-0 !h-8 !px-2.5 sm:!px-3 text-xs ${
            audioEnabled
              ? 'bg-[#007AFF] dark:bg-[#0A84FF] text-white'
              : 'text-slate-600 dark:text-slate-300'
          }`}
          aria-pressed={audioEnabled}
          title={t.autoAudioDesc}
        >
          {audioEnabled ? t.audioOn : t.audioOff}
        </GlassButton>
      </GlassCard>

      {/* Progress Track */}
      <div className="w-full h-1.5 bg-slate-900/10 dark:bg-white/10 rounded-full overflow-hidden">
        <div
          id="quiz-progress-filled"
          style={{ width: `${progressRatio}%` }}
          className="h-full bg-gradient-to-r from-[#007AFF] to-emerald-500 rounded-full transition-all duration-300"
        />
      </div>

      {quizFeedbackNotice && (
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/12 border border-emerald-500/30 text-xs font-bold text-emerald-700 dark:text-emerald-300">
          <span className="min-w-0 break-words">{quizFeedbackNotice}</span>
          <button
            type="button"
            onClick={() => setQuizFeedbackNotice('')}
            className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Primary Question Area */}
      <div className="py-1 sm:py-2 space-y-3 sm:space-y-4">
        <div className="text-center space-y-1.5 pb-2.5 sm:pb-3 border-b border-slate-900/10 dark:border-white/10 relative">
          <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 px-14 sm:px-16 text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
            <span className="font-mono">No. {activeWordObj.id}</span>
            <span aria-hidden="true">·</span>
            <span>{activeWordObj.partOfSpeech}</span>
            {activeWordObj.id < 10001 && (() => {
              const activeGlobalStat = getGlobalStat(activeWordObj.id);
              return (
                <>
                  <span aria-hidden="true">·</span>
                  <span id={`quiz-global-accuracy-${activeWordObj.id}`}>
                    {activeGlobalStat && activeGlobalStat.total > 0 ? (
                      <>
                        全体{' '}
                        <span
                          className={
                            activeGlobalStat.accuracy >= 80
                              ? 'text-emerald-600 dark:text-emerald-400 font-bold'
                              : activeGlobalStat.accuracy < 55
                              ? 'text-rose-600 dark:text-rose-400 font-bold'
                              : 'text-amber-600 dark:text-amber-400 font-bold'
                          }
                        >
                          {activeGlobalStat.accuracy}%
                        </span>{' '}
                        <span className="opacity-75">
                          ({activeGlobalStat.correct}/{activeGlobalStat.total})
                        </span>
                      </>
                    ) : (
                      <span>全体 記録なし</span>
                    )}
                  </span>
                </>
              );
            })()}
          </div>

          <div className="absolute right-0 top-0 flex items-center gap-0.5">
            {activeWordObj.id < 10001 && (
              <button
                type="button"
                id={`quiz-report-word-btn-${activeWordObj.id}`}
                onClick={() => openQuizReportModal(activeWordObj)}
                className="p-1.5 rounded-full text-slate-400 dark:text-slate-500 hover:text-[#007AFF] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                title="間違いを報告"
              >
                <Flag className="w-4 h-4" />
              </button>
            )}
            {activeWordObj.id >= 10001 && onUpdateCustomWord && (
              <button
                type="button"
                id={`quiz-edit-word-btn-${activeWordObj.id}`}
                onClick={() => setEditTargetWord(activeWordObj)}
                className="p-1.5 rounded-full text-slate-400 dark:text-slate-500 hover:text-[#007AFF] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                title="単語を編集"
              >
                <Pencil className="w-4 h-4" />
              </button>
            )}
            {activeWordObj.id >= 10001 && onDeleteCustomWord && (
              <button
                type="button"
                id={`quiz-delete-word-btn-${activeWordObj.id}`}
                onClick={() => setDeleteTargetWord(activeWordObj)}
                className="p-1.5 rounded-full text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
                title="単語を削除"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              id={`quiz-item-fav-${activeWordObj.id}`}
              onClick={() => onToggleFavorite?.(activeWordObj.id)}
              className={`p-1.5 rounded-full transition-transform hover:scale-110 cursor-pointer ${
                stats.favoriteWordIds?.includes(activeWordObj.id)
                  ? 'text-amber-500'
                  : 'text-slate-400 dark:text-slate-500 hover:text-amber-400'
              }`}
              title="お気に入りに追加/削除"
            >
              <Star className={`w-4 h-4 ${stats.favoriteWordIds?.includes(activeWordObj.id) ? 'fill-amber-500' : ''}`} />
            </button>
          </div>

          {session.quizType === QuizType.EN_TO_JP ? (
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-0.5">
              <h3 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white break-words">
                {activeWordObj.word}
              </h3>
              <GlassButton
                id="quiz-read-en-word-btn"
                size="sm"
                pull={false}
                onClick={() => handleTTS(activeWordObj.word)}
                icon={<Volume2 className="w-3.5 h-3.5" />}
                iconPosition="start"
                className="!h-8 !px-2.5 text-xs"
              >
                音声
              </GlassButton>
            </div>
          ) : (
            <div className="pt-0.5">
              <h3 className="text-lg sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight leading-snug break-words">
                {activeWordObj.meaning}
              </h3>
            </div>
          )}
        </div>

        {/* Question Interaction Panel */}
        {session.quizType === QuizType.JP_TO_EN ? renderJpToEnTypingPanel() : renderEnToJpChoicePanel()}

        {/* Compact Context Example Sentence */}
        {hasSubmitted && activeWordObj.example.trim().length > 0 && (
          <div
            id="quiz-example-box"
            className="p-2.5 sm:p-3 rounded-xl bg-slate-900/[0.045] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 space-y-1 animate-fadeIn text-xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white leading-snug break-words">
                  {activeWordObj.example}
                </p>
                {activeWordObj.exampleTranslation.trim().length > 0 && (
                  <p className="text-[11px] sm:text-xs font-medium text-slate-600 dark:text-slate-300 leading-snug break-words">
                    {activeWordObj.exampleTranslation}
                  </p>
                )}
              </div>
              <GlassButton
                id="quiz-speak-example-btn"
                size="sm"
                pull={false}
                onClick={() => handleTTS(activeWordObj.example)}
                icon={<Play className="w-3 h-3 fill-current" />}
                iconPosition="start"
                className="!h-7 !px-2 text-[11px] shrink-0"
              >
                読上げ
              </GlassButton>
            </div>
          </div>
        )}

        {/* Action Bar */}
        <div className="flex items-center justify-between gap-2.5 pt-1">
          <GlassButton
            id="quiz-quit-session-btn"
            material="clear"
            size="sm"
            onClick={quitSession}
          >
            {t.quit}
          </GlassButton>

          {!hasSubmitted ? (
            <GlassButton
              id="quiz-submit-answer-btn"
              material="tinted"
              size="sm"
              onClick={handleSubmitAnswer}
              disabled={session.quizType === QuizType.EN_TO_JP ? selectedOption === null : typedAnswer.trim().length === 0}
              icon={<CornerDownLeft className="w-3.5 h-3.5" />}
              iconPosition="start"
              className="bg-[#007AFF] dark:bg-[#0A84FF] text-white"
            >
              {t.submit}
            </GlassButton>
          ) : (
            <GlassButton
              id="quiz-next-word-btn"
              material="tinted"
              size="sm"
              onClick={handleNextWord}
              icon={<ArrowRight className="w-4 h-4" />}
              iconPosition="end"
              className="bg-emerald-600 dark:bg-emerald-500 text-white"
            >
              {t.next}
            </GlassButton>
          )}
        </div>
      </div>
      {quizFeedbackDialog}
      {customWordDialogs}
    </div>
  );
};
