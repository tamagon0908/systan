/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, useMotionValue, useTransform, animate } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  List,
  RefreshCw,
  RotateCcw,
  Shuffle,
  Star,
  Volume2,
  X,
} from 'lucide-react';
import type { GlobalWordStatsMap, UserStats, Word } from '../types';
import { GlassButton } from './liquid-glass/glass-button';
import { GlassCard } from './liquid-glass/glass-card';

interface FlashcardDeckProps {
  words: Word[];
  stats: UserStats;
  globalWordStats?: GlobalWordStatsMap;
  audioSpeed: number;
  isActive?: boolean;
  onSetFavorite: (wordId: number, isFavorite: boolean) => void;
  onTrackWordView?: (wordId: number) => void;
  onExitToList: () => void;
  onSessionFlush?: () => void;
}

type DirectionMode = 'en_to_ja' | 'ja_to_en';
type SwipeDecision = 'known' | 'unknown';

interface HistoryEntry {
  word: Word;
  decision: SwipeDecision;
  prevFavorited: boolean;
}

function shuffleWords(list: Word[]): Word[] {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export const FlashcardDeck: React.FC<FlashcardDeckProps> = ({
  words,
  stats,
  globalWordStats,
  audioSpeed,
  isActive = true,
  onSetFavorite,
  onTrackWordView,
  onExitToList,
  onSessionFlush,
}) => {
  const [direction, setDirection] = useState<DirectionMode>('en_to_ja');
  const [isShuffled, setIsShuffled] = useState<boolean>(false);
  const [unfavoriteOnKnown, setUnfavoriteOnKnown] = useState<boolean>(false);
  const [rangeStart, setRangeStart] = useState<string>('');
  const [rangeEnd, setRangeEnd] = useState<string>('');
  const [deck, setDeck] = useState<Word[]>(() => words);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [isFlipped, setIsFlipped] = useState<boolean>(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [knownCount, setKnownCount] = useState<number>(0);
  const [unknownWords, setUnknownWords] = useState<Word[]>([]);
  const [addedFavCount, setAddedFavCount] = useState<number>(0);
  const [feedbackLabel, setFeedbackLabel] = useState<{ text: string; tone: 'emerald' | 'amber' } | null>(null);
  const [isAnimatingOut, setIsAnimatingOut] = useState<boolean>(false);

  const dragMovedRef = useRef<boolean>(false);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const isAnimatingOutRef = useRef<boolean>(false);
  const feedbackTimerRef = useRef<number | null>(null);
  const flushedOnCompleteRef = useRef<boolean>(false);

  const favoriteSet = useMemo(() => new Set(stats.favoriteWordIds || []), [stats.favoriteWordIds]);

  const x = useMotionValue(0);
  const rotate = useTransform(x, [-240, 0, 240], [-14, 0, 14]);
  const rightStampOpacity = useTransform(x, [25, 110], [0, 1]);
  const leftStampOpacity = useTransform(x, [-110, -25], [1, 0]);
  const cardTintRight = useTransform(x, [0, 120], [0, 0.14]);
  const cardTintLeft = useTransform(x, [-120, 0], [0.16, 0]);

  const showToast = useCallback((text: string, tone: 'emerald' | 'amber') => {
    setFeedbackLabel({ text, tone });
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedbackLabel(null);
      feedbackTimerRef.current = null;
    }, 1100);
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  // Build filtered deck whenever source words, shuffle toggle, or number range changes
  const rangedWords = useMemo(() => {
    const startNum = rangeStart.trim() ? Number(rangeStart) : null;
    const endNum = rangeEnd.trim() ? Number(rangeEnd) : null;
    const hasStart = startNum !== null && Number.isFinite(startNum) && startNum > 0;
    const hasEnd = endNum !== null && Number.isFinite(endNum) && endNum > 0;
    if (!hasStart && !hasEnd) return words;
    const minId = hasStart ? startNum! : 0;
    const maxId = hasEnd ? endNum! : Number.MAX_SAFE_INTEGER;
    return words.filter((w) => w.id >= minId && w.id <= maxId);
  }, [words, rangeStart, rangeEnd]);

  // Use a stable signature of word IDs so favorite updates inside the deck NEVER reset progress!
  const rangedSignature = useMemo(
    () => `${rangedWords.length}:${rangedWords[0]?.id ?? 0}:${rangedWords[rangedWords.length - 1]?.id ?? 0}`,
    [rangedWords]
  );

  const prevSignatureRef = useRef<string>('');
  const prevShuffleRef = useRef<boolean>(isShuffled);
  useEffect(() => {
    if (prevSignatureRef.current === rangedSignature && prevShuffleRef.current === isShuffled) {
      return;
    }
    prevSignatureRef.current = rangedSignature;
    prevShuffleRef.current = isShuffled;
    const nextDeck = isShuffled ? shuffleWords(rangedWords) : rangedWords;
    setDeck(nextDeck);
    setCurrentIndex(0);
    setIsFlipped(false);
    setHistory([]);
    setKnownCount(0);
    setUnknownWords([]);
    setAddedFavCount(0);
    flushedOnCompleteRef.current = false;
    x.set(0);
  }, [rangedSignature, isShuffled, rangedWords, x]);

  const currentWord = deck[currentIndex] || null;
  const nextWord = deck[currentIndex + 1] || null;
  const isFinished = deck.length > 0 && currentIndex >= deck.length;

  useEffect(() => {
    if (isFinished && !flushedOnCompleteRef.current) {
      flushedOnCompleteRef.current = true;
      onSessionFlush?.();
    }
  }, [isFinished, onSessionFlush]);

  const speakWord = useCallback(
    (text: string, lang = 'en-US') => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = lang;
        utterance.rate = audioSpeed;
        window.speechSynthesis.speak(utterance);
      } catch {
        // Ignore synthesis failures
      }
    },
    [audioSpeed]
  );

  const commitDecision = useCallback(
    (decision: SwipeDecision) => {
      if (!currentWord || isAnimatingOutRef.current) return;
      isAnimatingOutRef.current = true;
      setIsAnimatingOut(true);

      const word = currentWord;
      const prevFavorited = favoriteSet.has(word.id);

      if (decision === 'unknown') {
        if (!prevFavorited) {
          onSetFavorite(word.id, true);
          setAddedFavCount((c) => c + 1);
          showToast('わからない → お気に入りに登録', 'amber');
        } else {
          showToast('わからない（お気に入り登録済み）', 'amber');
        }
        setUnknownWords((prev) => (prev.some((w) => w.id === word.id) ? prev : [...prev, word]));
      } else {
        setKnownCount((c) => c + 1);
        if (unfavoriteOnKnown && prevFavorited) {
          onSetFavorite(word.id, false);
          showToast('わかる（お気に入り解除）', 'emerald');
        } else {
          showToast('わかる！', 'emerald');
        }
      }

      setHistory((prev) => [...prev, { word, decision, prevFavorited }]);
      onTrackWordView?.(word.id);

      const exitX = decision === 'known' ? 420 : -420;
      animate(x, exitX, {
        duration: 0.22,
        ease: [0.32, 0.72, 0, 1],
        onComplete: () => {
          setCurrentIndex((idx) => idx + 1);
          setIsFlipped(false);
          x.set(0);
          isAnimatingOutRef.current = false;
          setIsAnimatingOut(false);
        },
      });
    },
    [
      currentWord,
      favoriteSet,
      onSetFavorite,
      onTrackWordView,
      showToast,
      unfavoriteOnKnown,
      x,
    ]
  );

  const handleUndo = useCallback(() => {
    if (isAnimatingOutRef.current || history.length === 0) return;
    const last = history[history.length - 1];
    setHistory((prev) => prev.slice(0, -1));
    if (last.decision === 'unknown') {
      if (!last.prevFavorited) {
        onSetFavorite(last.word.id, false);
        setAddedFavCount((c) => Math.max(0, c - 1));
      }
      setUnknownWords((prev) => prev.filter((w) => w.id !== last.word.id));
    } else {
      setKnownCount((c) => Math.max(0, c - 1));
      if (unfavoriteOnKnown && last.prevFavorited) {
        onSetFavorite(last.word.id, true);
      }
    }
    setCurrentIndex((idx) => Math.max(0, idx - 1));
    setIsFlipped(false);
    x.set(0);
    flushedOnCompleteRef.current = false;
  }, [history, onSetFavorite, unfavoriteOnKnown, x]);

  const restartDeck = useCallback(
    (source: Word[], shuffle: boolean) => {
      const next = shuffle ? shuffleWords(source) : source.slice();
      setDeck(next);
      setCurrentIndex(0);
      setIsFlipped(false);
      setHistory([]);
      setKnownCount(0);
      setUnknownWords([]);
      setAddedFavCount(0);
      flushedOnCompleteRef.current = false;
      x.set(0);
    },
    [x]
  );

  // Keyboard shortcuts when card mode is active
  useEffect(() => {
    if (!isActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;
      if (!currentWord) return;

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        commitDecision('known');
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        commitDecision('unknown');
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        setIsFlipped((prev) => !prev);
      } else if (e.key === 'Backspace' || e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      } else if (e.key.toLowerCase() === 'a') {
        e.preventDefault();
        speakWord(currentWord.word);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, currentWord, commitDecision, handleUndo, speakWord]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isAnimatingOutRef.current || !currentWord) return;
    if ((e.target as HTMLElement)?.closest('button')) return;
    activePointerIdRef.current = e.pointerId;
    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
    dragMovedRef.current = false;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture issues
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId || !pointerDownPosRef.current) return;
    const dx = e.clientX - pointerDownPosRef.current.x;
    const dy = e.clientY - pointerDownPosRef.current.y;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
      dragMovedRef.current = true;
    }
    if (Math.abs(dx) >= Math.abs(dy) * 0.7 || Math.abs(dx) > 12) {
      x.set(dx);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    const dx = x.get();
    activePointerIdRef.current = null;
    pointerDownPosRef.current = null;

    if (dx > 85) {
      commitDecision('known');
      return;
    }
    if (dx < -85) {
      commitDecision('unknown');
      return;
    }
    animate(x, 0, { type: 'spring', stiffness: 420, damping: 32 });
    if (!dragMovedRef.current) {
      setIsFlipped((prev) => !prev);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    pointerDownPosRef.current = null;
    animate(x, 0, { type: 'spring', stiffness: 420, damping: 32 });
  };

  if (words.length === 0) {
    return (
      <GlassCard className="max-w-xl mx-auto text-center py-10 px-5 space-y-3">
        <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">
          条件に一致する単語がありません。絞り込みや検索条件を変更してください。
        </p>
        <div className="flex justify-center">
          <GlassButton
            size="sm"
            material="clear"
            onClick={() => {
              onSessionFlush?.();
              onExitToList();
            }}
            icon={<List className="w-4 h-4" />}
            iconPosition="start"
          >
            一覧に戻る
          </GlassButton>
        </div>
      </GlassCard>
    );
  }

  const progressPct = deck.length > 0 ? Math.min(100, Math.round((currentIndex / deck.length) * 100)) : 0;
  const globalStat =
    currentWord && currentWord.id < 10000 && globalWordStats
      ? globalWordStats[String(currentWord.id)]
      : undefined;
  const currentIsFavorited = currentWord ? favoriteSet.has(currentWord.id) : false;

  return (
    <div className="max-w-2xl mx-auto space-y-3 select-none">
      {/* Compact Deck Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            id="flashcard-direction-toggle"
            onClick={() => {
              setDirection((d) => (d === 'en_to_ja' ? 'ja_to_en' : 'en_to_ja'));
              setIsFlipped(false);
            }}
            className="px-2.5 py-1.5 rounded-lg bg-white/75 dark:bg-white/10 border border-black/10 dark:border-white/15 font-bold text-slate-800 dark:text-slate-100 hover:border-[#007AFF]/50 transition-colors cursor-pointer whitespace-nowrap"
          >
            {direction === 'en_to_ja' ? '英 → 日' : '日 → 英'}
          </button>

          <button
            type="button"
            id="flashcard-shuffle-toggle"
            onClick={() => setIsShuffled((prev) => !prev)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border font-bold transition-colors cursor-pointer whitespace-nowrap ${
              isShuffled
                ? 'bg-[#007AFF] text-white border-[#007AFF]'
                : 'bg-white/75 dark:bg-white/10 border-black/10 dark:border-white/15 text-slate-700 dark:text-slate-200 hover:border-[#007AFF]/50'
            }`}
          >
            <Shuffle className="w-3.5 h-3.5" />
            シャッフル
          </button>

          <button
            type="button"
            id="flashcard-unfav-on-known-toggle"
            onClick={() => setUnfavoriteOnKnown((prev) => !prev)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border font-bold transition-colors cursor-pointer whitespace-nowrap ${
              unfavoriteOnKnown
                ? 'bg-emerald-500 text-white border-emerald-500'
                : 'bg-white/75 dark:bg-white/10 border-black/10 dark:border-white/15 text-slate-700 dark:text-slate-200 hover:border-emerald-500/50'
            }`}
            title="「わかる」にしたときにお気に入り登録を解除します"
          >
            <Star className={`w-3.5 h-3.5 ${unfavoriteOnKnown ? 'fill-white' : 'text-amber-500'}`} />
            わかるで解除
          </button>
        </div>

        <div className="flex items-center gap-1.5 tabular-nums">
          <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">番号</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            placeholder="開始"
            value={rangeStart}
            onChange={(e) => setRangeStart(e.target.value)}
            className="w-16 px-2 py-1 rounded-lg bg-white/75 dark:bg-white/10 border border-black/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-[#007AFF]"
            aria-label="開始番号"
          />
          <span className="text-slate-400">〜</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            placeholder="終了"
            value={rangeEnd}
            onChange={(e) => setRangeEnd(e.target.value)}
            className="w-16 px-2 py-1 rounded-lg bg-white/75 dark:bg-white/10 border border-black/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-[#007AFF]"
            aria-label="終了番号"
          />
        </div>
      </div>

      {/* Slim Progress Row (unboxed metadata) */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[11px] sm:text-xs font-bold text-slate-600 dark:text-slate-300 tabular-nums">
          <div className="flex items-center gap-2">
            <span>
              {Math.min(currentIndex + 1, deck.length)} / {deck.length} 枚
            </span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
            <span className="text-emerald-600 dark:text-emerald-400">わかる {knownCount}</span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
            <span className="text-amber-600 dark:text-amber-400">わからない {unknownWords.length}</span>
          </div>
          {feedbackLabel && (
            <span
              className={
                feedbackLabel.tone === 'emerald'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
              }
            >
              {feedbackLabel.text}
            </span>
          )}
        </div>
        <div className="h-1.5 w-full rounded-full bg-slate-900/10 dark:bg-white/10 overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-[#007AFF] to-emerald-500 transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* Main Card Area / Summary */}
      {rangedWords.length === 0 ? (
        <GlassCard className="text-center py-10 px-5 space-y-3">
          <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">
            指定した番号範囲に一致する単語がありません。
          </p>
          <div className="flex justify-center">
            <GlassButton
              size="sm"
              material="clear"
              onClick={() => {
                setRangeStart('');
                setRangeEnd('');
              }}
            >
              番号指定をクリア
            </GlassButton>
          </div>
        </GlassCard>
      ) : isFinished ? (
        <GlassCard className="p-6 sm:p-8 text-center space-y-5">
          <div className="space-y-1">
            <h3 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white">
              単語カード完了！
            </h3>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              テスト成績には影響しません。「わからない」にした単語はお気に入りに登録されました。
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3 max-w-md mx-auto tabular-nums">
            <div className="py-3 px-2 rounded-2xl bg-emerald-500/10">
              <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400">
                {knownCount}
              </div>
              <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">わかる</div>
            </div>
            <div className="py-3 px-2 rounded-2xl bg-amber-500/10">
              <div className="text-2xl font-black text-amber-600 dark:text-amber-400">
                {unknownWords.length}
              </div>
              <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">わからない</div>
            </div>
            <div className="py-3 px-2 rounded-2xl bg-[#007AFF]/10">
              <div className="text-2xl font-black text-[#007AFF] dark:text-[#60A5FA]">
                +{addedFavCount}
              </div>
              <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">★新規追加</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {unknownWords.length > 0 && (
              <GlassButton
                id="flashcard-retry-unknown-btn"
                size="md"
                material="tinted"
                onClick={() => restartDeck(unknownWords, false)}
                icon={<RefreshCw className="w-4 h-4" />}
                iconPosition="start"
                className="bg-amber-500 text-white"
              >
                わからない{unknownWords.length}語をもう一度
              </GlassButton>
            )}
            <GlassButton
              id="flashcard-restart-shuffled-btn"
              size="md"
              material="clear"
              onClick={() => restartDeck(rangedWords, true)}
              icon={<Shuffle className="w-4 h-4" />}
              iconPosition="start"
            >
              シャッフルでやり直す
            </GlassButton>
            <GlassButton
              id="flashcard-back-to-list-btn"
              size="md"
              material="clear"
              onClick={() => {
                onSessionFlush?.();
                onExitToList();
              }}
              icon={<List className="w-4 h-4" />}
              iconPosition="start"
            >
              一覧に戻る
            </GlassButton>
          </div>
        </GlassCard>
      ) : (
        <div className="space-y-3">
          {/* Card Stack */}
          <div className="relative h-[260px] sm:h-[290px] w-full flex items-center justify-center">
            {nextWord && (
              <div
                aria-hidden="true"
                className="absolute inset-x-3 top-2.5 bottom-0 rounded-[28px] bg-white/45 dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/10 scale-[0.96] pointer-events-none"
              />
            )}

            {currentWord && (
              <motion.div
                key={currentWord.id}
                id={`flashcard-active-${currentWord.id}`}
                style={{ x, rotate, touchAction: 'pan-y' }}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerCancel}
                className="relative z-10 w-full h-full rounded-[28px] backdrop-blur-xl bg-white/88 dark:bg-slate-900/75 border border-black/10 dark:border-white/15 shadow-lg cursor-grab active:cursor-grabbing overflow-hidden flex flex-col justify-between p-5 sm:p-6"
              >
                {/* Subtle swipe tint overlays */}
                <motion.div
                  aria-hidden="true"
                  style={{ opacity: cardTintRight }}
                  className="pointer-events-none absolute inset-0 bg-emerald-500"
                />
                <motion.div
                  aria-hidden="true"
                  style={{ opacity: cardTintLeft }}
                  className="pointer-events-none absolute inset-0 bg-amber-500"
                />

                {/* Swipe Decision Stamps */}
                <motion.div
                  aria-hidden="true"
                  style={{ opacity: rightStampOpacity }}
                  className="pointer-events-none absolute top-4 left-4 z-20 inline-flex items-center gap-1 px-3 py-1 rounded-xl border-2 border-emerald-500 text-emerald-600 dark:text-emerald-400 font-black text-sm -rotate-12 bg-white/85 dark:bg-slate-900/85"
                >
                  <Check className="w-4 h-4 stroke-[3]" />
                  わかる
                </motion.div>
                <motion.div
                  aria-hidden="true"
                  style={{ opacity: leftStampOpacity }}
                  className="pointer-events-none absolute top-4 right-4 z-20 inline-flex items-center gap-1 px-3 py-1 rounded-xl border-2 border-amber-500 text-amber-600 dark:text-amber-400 font-black text-sm rotate-12 bg-white/85 dark:bg-slate-900/85"
                >
                  <Star className="w-4 h-4 fill-amber-500" />
                  わからない・★登録
                </motion.div>

                {/* Top Unboxed Metadata Row */}
                <div className="relative z-10 flex items-center justify-between gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                  <div className="flex items-center gap-1.5 min-w-0 truncate">
                    <span className="font-mono">
                      {currentWord.id >= 10001
                        ? '追加'
                        : currentWord.id >= 5001
                        ? '承認追加'
                        : `No. ${currentWord.id}`}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{currentWord.partOfSpeech}</span>
                    {globalStat && globalStat.total > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>全体 {globalStat.accuracy}%</span>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      id="flashcard-speak-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        speakWord(currentWord.word);
                      }}
                      className="p-2 rounded-full text-slate-500 dark:text-slate-300 hover:text-[#007AFF] hover:bg-slate-900/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                      aria-label="音声を再生"
                      title="音声を再生 (A)"
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      id="flashcard-favorite-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSetFavorite(currentWord.id, !currentIsFavorited);
                      }}
                      className={`p-2 rounded-full transition-colors cursor-pointer ${
                        currentIsFavorited
                          ? 'text-amber-500 bg-amber-500/12'
                          : 'text-slate-400 hover:text-amber-500 hover:bg-slate-900/5 dark:hover:bg-white/10'
                      }`}
                      aria-label={currentIsFavorited ? 'お気に入り解除' : 'お気に入り登録'}
                      title={currentIsFavorited ? 'お気に入り解除' : 'お気に入り登録'}
                    >
                      <Star className={`w-4 h-4 ${currentIsFavorited ? 'fill-amber-500' : ''}`} />
                    </button>
                  </div>
                </div>

                {/* Center Prompt / Answer */}
                <div className="relative z-10 flex-1 flex flex-col items-center justify-center text-center gap-2.5 px-1">
                  {!isFlipped ? (
                    <>
                      <p className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900 dark:text-white break-words max-w-full">
                        {direction === 'en_to_ja' ? currentWord.word : currentWord.meaning}
                      </p>
                      <p className="text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                        タップして意味を表示
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-lg sm:text-xl font-bold text-slate-500 dark:text-slate-400 break-words max-w-full">
                        {direction === 'en_to_ja' ? currentWord.word : currentWord.meaning}
                      </p>
                      <p className="text-2xl sm:text-3xl font-black text-[#007AFF] dark:text-[#60A5FA] break-words max-w-full">
                        {direction === 'en_to_ja' ? currentWord.meaning : currentWord.word}
                      </p>
                      {currentWord.example && (
                        <div className="mt-1 pt-2 border-t border-slate-900/8 dark:border-white/10 max-w-md space-y-0.5">
                          <p className="text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 leading-snug">
                            {currentWord.example}
                          </p>
                          {currentWord.exampleTranslation && (
                            <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 leading-snug">
                              {currentWord.exampleTranslation}
                            </p>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>

                {/* Subtle Bottom Gesture Hint */}
                <div className="relative z-10 flex items-center justify-between text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                  <span className="inline-flex items-center gap-1">
                    <ArrowLeft className="w-3 h-3 text-amber-500" />
                    わからない・★登録
                  </span>
                  <span className="inline-flex items-center gap-1">
                    わかる
                    <ArrowRight className="w-3 h-3 text-emerald-500" />
                  </span>
                </div>
              </motion.div>
            )}
          </div>

          {/* Primary Swipe Buttons Row */}
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2.5 sm:gap-3 pt-0.5">
            <button
              type="button"
              id="flashcard-unknown-btn"
              disabled={isAnimatingOut}
              onClick={() => commitDecision('unknown')}
              className="min-h-12 sm:min-h-13 px-3 sm:px-4 rounded-2xl bg-amber-500/14 hover:bg-amber-500/22 active:scale-[0.98] border border-amber-500/35 text-amber-700 dark:text-amber-300 font-extrabold text-sm sm:text-base flex items-center justify-center gap-1.5 sm:gap-2 transition-all cursor-pointer disabled:opacity-50"
            >
              <X className="w-4 h-4 sm:w-5 sm:h-5 stroke-[2.5] shrink-0" />
              <span className="truncate">わからない</span>
              <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500 shrink-0 hidden sm:inline" />
            </button>

            <button
              type="button"
              id="flashcard-undo-btn"
              disabled={history.length === 0 || isAnimatingOut}
              onClick={handleUndo}
              className="h-12 w-12 sm:h-13 sm:w-13 rounded-2xl bg-white/75 dark:bg-white/10 hover:bg-white dark:hover:bg-white/15 border border-black/10 dark:border-white/15 text-slate-600 dark:text-slate-200 flex items-center justify-center transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
              aria-label="1つ戻す"
              title="1つ戻す (Z)"
            >
              <RotateCcw className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>

            <button
              type="button"
              id="flashcard-known-btn"
              disabled={isAnimatingOut}
              onClick={() => commitDecision('known')}
              className="min-h-12 sm:min-h-13 px-3 sm:px-4 rounded-2xl bg-emerald-500/14 hover:bg-emerald-500/22 active:scale-[0.98] border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 font-extrabold text-sm sm:text-base flex items-center justify-center gap-1.5 sm:gap-2 transition-all cursor-pointer disabled:opacity-50"
            >
              <Check className="w-4 h-4 sm:w-5 sm:h-5 stroke-[2.5] shrink-0" />
              <span className="truncate">わかる</span>
            </button>
          </div>

          <p className="hidden sm:block text-center text-[11px] font-medium text-slate-400 dark:text-slate-500">
            キーボード操作: ← わからない（★登録） / Space めくる / → わかる / Z 戻す / A 音声
          </p>
        </div>
      )}
    </div>
  );
};
