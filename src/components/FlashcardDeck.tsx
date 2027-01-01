/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useMotionValue, useTransform, animate } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  List,
  Pencil,
  RefreshCw,
  RotateCcw,
  Shuffle,
  Star,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type { GlobalWordStatsMap, UserStats, Word } from '../types';
import { GlassButton } from './liquid-glass/glass-button';
import { GlassCard } from './liquid-glass/glass-card';
import { DeleteCustomWordDialog, EditCustomWordDialog } from './CustomWordDialogs';

interface FlashcardDeckProps {
  words: Word[];
  filterKey?: string;
  stats: UserStats;
  globalWordStats?: GlobalWordStatsMap;
  audioSpeed: number;
  isActive?: boolean;
  onSetFavorite: (wordId: number, isFavorite: boolean) => void;
  onTrackWordView?: (wordId: number) => void;
  onReviewCard?: (wordId: number, isKnown: boolean) => void;
  onUpdateCustomWord?: (wordId: number, updates: Omit<Word, 'id' | 'chapter'>) => Word | null;
  onDeleteCustomWord?: (wordId: number) => void;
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
  filterKey = '',
  stats,
  globalWordStats,
  audioSpeed,
  isActive = true,
  onSetFavorite,
  onTrackWordView,
  onReviewCard,
  onUpdateCustomWord,
  onDeleteCustomWord,
  onExitToList,
  onSessionFlush,
}) => {
  const [direction, setDirection] = useState<DirectionMode>('en_to_ja');
  const [isShuffled, setIsShuffled] = useState<boolean>(false);
  const [unfavoriteOnKnown, setUnfavoriteOnKnown] = useState<boolean>(false);
  const [rangeStart, setRangeStart] = useState<string>('');
  const [rangeEnd, setRangeEnd] = useState<string>('');
  const [showMobileRange, setShowMobileRange] = useState<boolean>(false);
  const [deck, setDeck] = useState<Word[]>(() => words);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [isFlipped, setIsFlipped] = useState<boolean>(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [knownCount, setKnownCount] = useState<number>(0);
  const [unknownWords, setUnknownWords] = useState<Word[]>([]);
  const [addedFavCount, setAddedFavCount] = useState<number>(0);
  const [feedbackLabel, setFeedbackLabel] = useState<{ text: string; tone: 'emerald' | 'amber' } | null>(null);
  const [isAnimatingOut, setIsAnimatingOut] = useState<boolean>(false);
  const [editTargetWord, setEditTargetWord] = useState<Word | null>(null);
  const [deleteTargetWord, setDeleteTargetWord] = useState<Word | null>(null);

  const cardElRef = useRef<HTMLDivElement | null>(null);
  const isAnimatingOutRef = useRef<boolean>(false);
  const activeAnimationRef = useRef<ReturnType<typeof animate> | null>(null);
  const commitFallbackTimerRef = useRef<number | null>(null);
  const deckVersionRef = useRef<number>(0);
  const feedbackTimerRef = useRef<number | null>(null);
  const flushedOnCompleteRef = useRef<boolean>(false);
  const commitDecisionRef = useRef<(decision: SwipeDecision) => void>(() => {});
  const suppressNextClickRef = useRef<boolean>(false);

  const favoriteSet = useMemo(() => new Set(stats.favoriteWordIds || []), [stats.favoriteWordIds]);

  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const rotate = useTransform(x, [-240, 0, 240], [-14, 0, 14]);
  const rightStampOpacity = useTransform(x, [16, 72], [0, 1]);
  const leftStampOpacity = useTransform(x, [-72, -16], [1, 0]);
  const cardTintRight = useTransform(x, [0, 96], [0, 0.14]);
  const cardTintLeft = useTransform(x, [-96, 0], [0.16, 0]);
  const nextCardScale = useTransform(x, [-220, 0, 220], [1, 0.955, 1]);
  const nextCardY = useTransform(x, [-220, 0, 220], [0, 8, 0]);
  const nextCardOpacity = useTransform(x, [-180, 0, 180], [1, 0.72, 1]);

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
      activeAnimationRef.current?.stop();
      activeAnimationRef.current = null;
      if (commitFallbackTimerRef.current !== null) {
        window.clearTimeout(commitFallbackTimerRef.current);
      }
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

  // Rebuild the session deck ONLY when user changes filters, range, or shuffle,
  // or when hydrating from an initially empty deck. Favorite toggles inside the deck
  // must NEVER reset currentIndex or history.
  const deckRebuildKey = `${filterKey}|${isShuffled ? 's' : 'o'}|${rangeStart.trim()}|${rangeEnd.trim()}`;
  const prevRebuildKeyRef = useRef<string>(deckRebuildKey);
  useEffect(() => {
    const rebuildKeyChanged = prevRebuildKeyRef.current !== deckRebuildKey;
    const hydratedFromEmpty = deck.length === 0 && rangedWords.length > 0;
    if (!rebuildKeyChanged && !hydratedFromEmpty) {
      return;
    }
    prevRebuildKeyRef.current = deckRebuildKey;
    deckVersionRef.current += 1;
    activeAnimationRef.current?.stop();
    activeAnimationRef.current = null;
    if (commitFallbackTimerRef.current !== null) {
      window.clearTimeout(commitFallbackTimerRef.current);
      commitFallbackTimerRef.current = null;
    }
    isAnimatingOutRef.current = false;
    setIsAnimatingOut(false);
    x.stop();
    y.stop();
    x.set(0);
    y.set(0);
    const nextDeck = isShuffled ? shuffleWords(rangedWords) : rangedWords.slice();
    setDeck(nextDeck);
    setCurrentIndex(0);
    setIsFlipped(false);
    setHistory([]);
    setKnownCount(0);
    setUnknownWords([]);
    setAddedFavCount(0);
    flushedOnCompleteRef.current = false;
  }, [deckRebuildKey, deck.length, isShuffled, rangedWords, x, y]);

  const currentWord = deck[currentIndex] || null;
  const nextWord = deck[currentIndex + 1] || null;
  const thirdWord = deck[currentIndex + 2] || null;
  const isFinished = deck.length > 0 && currentIndex >= deck.length;

  const handleCustomWordUpdated = useCallback(
    (updated: Word) => {
      setDeck((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
      setUnknownWords((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
      setHistory((prev) =>
        prev.map((entry) => (entry.word.id === updated.id ? { ...entry, word: updated } : entry))
      );
      showToast(`「${updated.word}」を更新しました`, 'emerald');
    },
    [showToast]
  );

  const handleCustomWordDeleted = useCallback(
    (target: Word) => {
      onDeleteCustomWord?.(target.id);
      deckVersionRef.current += 1;
      activeAnimationRef.current?.stop();
      activeAnimationRef.current = null;
      if (commitFallbackTimerRef.current !== null) {
        window.clearTimeout(commitFallbackTimerRef.current);
        commitFallbackTimerRef.current = null;
      }
      isAnimatingOutRef.current = false;
      setIsAnimatingOut(false);
      x.stop();
      y.stop();
      x.set(0);
      y.set(0);
      setIsFlipped(false);
      setDeck((prev) => {
        const nextDeck = prev.filter((w) => w.id !== target.id);
        setCurrentIndex((idx) => Math.min(idx, nextDeck.length));
        return nextDeck;
      });
      setUnknownWords((prev) => prev.filter((w) => w.id !== target.id));
      setHistory((prev) => prev.filter((entry) => entry.word.id !== target.id));
      setDeleteTargetWord(null);
      showToast(`「${target.word}」を削除しました`, 'amber');
    },
    [onDeleteCustomWord, showToast, x, y]
  );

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
      if (onReviewCard) {
        onReviewCard(word.id, decision === 'known');
      } else {
        onTrackWordView?.(word.id);
      }

      const exitX = decision === 'known' ? 420 : -420;
      const versionAtStart = deckVersionRef.current;
      let settled = false;
      const finishAdvance = () => {
        if (settled) return;
        settled = true;
        if (commitFallbackTimerRef.current !== null) {
          window.clearTimeout(commitFallbackTimerRef.current);
          commitFallbackTimerRef.current = null;
        }
        activeAnimationRef.current = null;
        if (deckVersionRef.current !== versionAtStart) return;
        x.stop();
        y.stop();
        x.set(0);
        y.set(0);
        setCurrentIndex((idx) => idx + 1);
        setIsFlipped(false);
        isAnimatingOutRef.current = false;
        setIsAnimatingOut(false);
      };

      activeAnimationRef.current?.stop();
      if (commitFallbackTimerRef.current !== null) {
        window.clearTimeout(commitFallbackTimerRef.current);
      }
      // Guarantee card advancement even if browser throttles animation callbacks
      commitFallbackTimerRef.current = window.setTimeout(finishAdvance, 320);
      activeAnimationRef.current = animate(x, exitX, {
        duration: 0.22,
        ease: [0.32, 0.72, 0, 1],
        onComplete: finishAdvance,
      });
    },
    [
      currentWord,
      favoriteSet,
      onSetFavorite,
      onTrackWordView,
      onReviewCard,
      showToast,
      unfavoriteOnKnown,
      x,
      y,
    ]
  );

  commitDecisionRef.current = commitDecision;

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
    x.stop();
    y.stop();
    x.set(0);
    y.set(0);
    setCurrentIndex((idx) => Math.max(0, idx - 1));
    setIsFlipped(false);
    flushedOnCompleteRef.current = false;
  }, [history, onSetFavorite, unfavoriteOnKnown, x, y]);

  const restartDeck = useCallback(
    (source: Word[], shuffle: boolean) => {
      deckVersionRef.current += 1;
      activeAnimationRef.current?.stop();
      activeAnimationRef.current = null;
      if (commitFallbackTimerRef.current !== null) {
        window.clearTimeout(commitFallbackTimerRef.current);
        commitFallbackTimerRef.current = null;
      }
      isAnimatingOutRef.current = false;
      setIsAnimatingOut(false);
      x.stop();
      y.stop();
      x.set(0);
      y.set(0);
      const next = shuffle ? shuffleWords(source) : source.slice();
      setDeck(next);
      setCurrentIndex(0);
      setIsFlipped(false);
      setHistory([]);
      setKnownCount(0);
      setUnknownWords([]);
      setAddedFavCount(0);
      flushedOnCompleteRef.current = false;
    },
    [x, y]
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

  // Unified native touch + mouse drag controller so sliding works reliably in
  // mobile WebViews, Chrome Custom Tabs, iOS Safari, and desktop browsers.
  const currentWordId = currentWord?.id ?? null;
  useEffect(() => {
    const el = cardElRef.current;
    if (!el || currentWordId === null || isFinished) return;

    let activeTouchId: number | null = null;
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let moved = false;
    let isScrollable = false;

    const resetSpring = () => {
      animate(x, 0, { type: 'spring', stiffness: 420, damping: 32 });
      animate(y, 0, { type: 'spring', stiffness: 420, damping: 32 });
    };

    const resolveGesture = (endX: number, endY: number, isCancel: boolean) => {
      if (isCancel) {
        resetSpring();
        return;
      }
      const dx = endX - startX;
      const dy = endY - startY;
      const elapsed = Math.max(16, performance.now() - startTime);
      const vx = dx / elapsed;

      const isRightSwipe = dx >= 55 || (dx >= 28 && vx >= 0.25);
      const isLeftSwipe = dx <= -55 || (dx <= -28 && vx <= -0.25);
      const isVerticalFlip =
        !isScrollable && Math.abs(dy) >= 44 && Math.abs(dy) > Math.abs(dx) * 1.25;

      if (isRightSwipe && Math.abs(dx) >= Math.abs(dy) * 0.55) {
        suppressNextClickRef.current = true;
        y.set(0);
        commitDecisionRef.current('known');
        return;
      }
      if (isLeftSwipe && Math.abs(dx) >= Math.abs(dy) * 0.55) {
        suppressNextClickRef.current = true;
        y.set(0);
        commitDecisionRef.current('unknown');
        return;
      }

      resetSpring();

      if (isVerticalFlip || !moved) {
        suppressNextClickRef.current = true;
        setIsFlipped((prev) => !prev);
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (isAnimatingOutRef.current) return;
      if (e.touches.length > 1) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button')) return;

      const touch = e.touches[0];
      if (!touch) return;

      x.stop();
      y.stop();

      const scrollContainer = target?.closest('[data-flashcard-scroll]') as HTMLElement | null;
      isScrollable = Boolean(
        scrollContainer && scrollContainer.scrollHeight > scrollContainer.clientHeight + 4
      );

      activeTouchId = touch.identifier;
      startX = touch.clientX;
      startY = touch.clientY;
      startTime = performance.now();
      moved = false;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (activeTouchId === null) return;
      const touch = Array.from(e.touches).find((t) => t.identifier === activeTouchId);
      if (!touch) return;

      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
        moved = true;
      }

      const horizontalIntent = Math.abs(dx) >= Math.abs(dy) * 0.55 || Math.abs(dx) > 10;
      if (horizontalIntent || !isScrollable) {
        if (e.cancelable) e.preventDefault();
      }

      if (horizontalIntent) {
        x.set(dx);
        y.set(dy * 0.14);
      } else if (!isScrollable) {
        x.set(dx * 0.25);
        y.set(Math.max(-48, Math.min(48, dy * 0.45)));
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (activeTouchId === null) return;
      const touch = Array.from(e.changedTouches).find((t) => t.identifier === activeTouchId);
      if (!touch) return;
      activeTouchId = null;
      resolveGesture(touch.clientX, touch.clientY, false);
    };

    const onTouchCancel = () => {
      if (activeTouchId === null) return;
      activeTouchId = null;
      resolveGesture(startX, startY, true);
    };

    let activePointerId: number | null = null;

    const onWindowPointerMove = (e: PointerEvent) => {
      if (activePointerId === null || e.pointerId !== activePointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
        moved = true;
      }
      if (Math.abs(dx) >= Math.abs(dy) * 0.55 || Math.abs(dx) > 10) {
        x.set(dx);
        y.set(dy * 0.14);
      } else if (!isScrollable) {
        x.set(dx * 0.25);
        y.set(Math.max(-48, Math.min(48, dy * 0.45)));
      }
    };

    const cleanupWindowPointer = () => {
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerCancel);
    };

    const onWindowPointerUp = (e: PointerEvent) => {
      if (activePointerId === null || e.pointerId !== activePointerId) return;
      activePointerId = null;
      cleanupWindowPointer();
      resolveGesture(e.clientX, e.clientY, false);
    };

    const onWindowPointerCancel = (e: PointerEvent) => {
      if (activePointerId === null || e.pointerId !== activePointerId) return;
      activePointerId = null;
      cleanupWindowPointer();
      resolveGesture(startX, startY, true);
    };

    const onPointerDown = (e: PointerEvent) => {
      // Touch is handled directly by non-passive touch listeners above
      if (e.pointerType === 'touch') return;
      if (e.button !== 0 || isAnimatingOutRef.current) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button')) return;

      x.stop();
      y.stop();

      const scrollContainer = target?.closest('[data-flashcard-scroll]') as HTMLElement | null;
      isScrollable = Boolean(
        scrollContainer && scrollContainer.scrollHeight > scrollContainer.clientHeight + 4
      );

      activePointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      startTime = performance.now();
      moved = false;

      window.addEventListener('pointermove', onWindowPointerMove);
      window.addEventListener('pointerup', onWindowPointerUp);
      window.addEventListener('pointercancel', onWindowPointerCancel);
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchCancel, { passive: true });
    el.addEventListener('pointerdown', onPointerDown);

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
      el.removeEventListener('pointerdown', onPointerDown);
      cleanupWindowPointer();
    };
  }, [currentWordId, currentIndex, isFinished, x, y]);

  const handleCardClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement)?.closest('button')) return;
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (!isAnimatingOutRef.current) {
      setIsFlipped((prev) => !prev);
    }
  };

  if (deck.length === 0 && words.length === 0) {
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
  const nextGlobalStat =
    nextWord && nextWord.id < 10000 && globalWordStats
      ? globalWordStats[String(nextWord.id)]
      : undefined;
  const currentIsFavorited = currentWord ? favoriteSet.has(currentWord.id) : false;
  const nextIsFavorited = nextWord ? favoriteSet.has(nextWord.id) : false;

  const hasActiveRange = Boolean(rangeStart.trim() || rangeEnd.trim());

  return (
    <div className="max-w-2xl mx-auto space-y-2 sm:space-y-3 select-none">
      {/* Compact Deck Toolbar (single row on mobile to avoid scrolling) */}
      <div className="flex items-center justify-between gap-1.5 sm:gap-2 text-[11px] sm:text-xs">
        <div className="flex items-center gap-1 sm:gap-1.5 overflow-x-auto [scrollbar-width:none] min-w-0">
          <button
            type="button"
            id="flashcard-direction-toggle"
            onClick={() => {
              setDirection((d) => (d === 'en_to_ja' ? 'ja_to_en' : 'en_to_ja'));
              setIsFlipped(false);
            }}
            className="px-2 sm:px-2.5 py-1.5 rounded-lg bg-white/75 dark:bg-white/10 border border-black/10 dark:border-white/15 font-bold text-slate-800 dark:text-slate-100 hover:border-[#007AFF]/50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {direction === 'en_to_ja' ? '英 → 日' : '日 → 英'}
          </button>

          <button
            type="button"
            id="flashcard-shuffle-toggle"
            onClick={() => setIsShuffled((prev) => !prev)}
            className={`inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-lg border font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              isShuffled
                ? 'bg-[#007AFF] text-white border-[#007AFF]'
                : 'bg-white/75 dark:bg-white/10 border-black/10 dark:border-white/15 text-slate-700 dark:text-slate-200 hover:border-[#007AFF]/50'
            }`}
          >
            <Shuffle className="w-3 h-3 sm:w-3.5 sm:h-3.5 shrink-0" />
            <span className="hidden sm:inline">シャッフル</span>
            <span className="sm:hidden">ランダム</span>
          </button>

          <button
            type="button"
            id="flashcard-unfav-on-known-toggle"
            onClick={() => setUnfavoriteOnKnown((prev) => !prev)}
            className={`inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-lg border font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              unfavoriteOnKnown
                ? 'bg-emerald-500 text-white border-emerald-500'
                : 'bg-white/75 dark:bg-white/10 border-black/10 dark:border-white/15 text-slate-700 dark:text-slate-200 hover:border-emerald-500/50'
            }`}
            title="「わかる」にしたときにお気に入り登録を解除します"
          >
            <Star className={`w-3 h-3 sm:w-3.5 sm:h-3.5 shrink-0 ${unfavoriteOnKnown ? 'fill-white' : 'text-amber-500'}`} />
            わかるで解除
          </button>

          <button
            type="button"
            id="flashcard-mobile-range-toggle"
            onClick={() => setShowMobileRange((prev) => !prev)}
            className={`sm:hidden inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
              hasActiveRange || showMobileRange
                ? 'bg-[#007AFF]/12 text-[#007AFF] dark:text-[#60A5FA] border-[#007AFF]/40'
                : 'bg-white/75 dark:bg-white/10 border-black/10 dark:border-white/15 text-slate-700 dark:text-slate-200'
            }`}
          >
            番号{hasActiveRange ? '●' : ''}
          </button>
        </div>

        {/* Desktop inline number range */}
        <div className="hidden sm:flex items-center gap-1.5 tabular-nums shrink-0">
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

      {/* Expandable mobile number range */}
      {showMobileRange && (
        <div className="flex sm:hidden items-center gap-1.5 text-xs tabular-nums">
          <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 shrink-0">番号</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            placeholder="開始"
            value={rangeStart}
            onChange={(e) => setRangeStart(e.target.value)}
            className="w-20 px-2 py-1 rounded-lg bg-white/80 dark:bg-white/10 border border-black/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-[#007AFF]"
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
            className="w-20 px-2 py-1 rounded-lg bg-white/80 dark:bg-white/10 border border-black/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-[#007AFF]"
            aria-label="終了番号"
          />
          {hasActiveRange && (
            <button
              type="button"
              onClick={() => {
                setRangeStart('');
                setRangeEnd('');
              }}
              className="ml-auto text-[11px] font-bold text-[#007AFF] dark:text-[#60A5FA] cursor-pointer"
            >
              クリア
            </button>
          )}
        </div>
      )}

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
      {deck.length === 0 && rangedWords.length === 0 ? (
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
            {rangedWords.length > 0 && (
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
            )}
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
        <div className="space-y-2 sm:space-y-3">
          {/* Card Stack sized dynamically to fit mobile viewports without scrolling */}
          <div className="relative h-[clamp(210px,calc(100dvh-295px),340px)] sm:h-[290px] w-full flex items-center justify-center">
            {thirdWord && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-4 top-3 bottom-[-6px] rounded-[26px] sm:rounded-[28px] bg-white/45 dark:bg-slate-900/40 border border-black/[0.06] dark:border-white/10 scale-[0.91] opacity-60"
              />
            )}

            {nextWord && (
              <motion.div
                key={`preview-${nextWord.id}-${currentIndex + 1}`}
                aria-hidden="true"
                style={{ scale: nextCardScale, y: nextCardY, opacity: nextCardOpacity }}
                className="pointer-events-none select-none absolute inset-0 z-[5] w-full h-full rounded-[26px] sm:rounded-[28px] backdrop-blur-xl bg-white/94 dark:bg-slate-900/92 border border-black/10 dark:border-white/15 shadow-md overflow-hidden flex flex-col justify-between p-4 sm:p-6"
              >
                <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                  <div className="flex items-center gap-1.5 min-w-0 truncate">
                    <span className="font-mono">
                      {nextWord.id >= 10001
                        ? '追加'
                        : nextWord.id >= 5001
                        ? '承認追加'
                        : `No. ${nextWord.id}`}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{nextWord.partOfSpeech}</span>
                    {nextGlobalStat && nextGlobalStat.total > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>全体 {nextGlobalStat.accuracy}%</span>
                      </>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0 opacity-60">
                    <span className="p-2 rounded-full text-slate-500 dark:text-slate-300">
                      <Volume2 className="w-4 h-4" />
                    </span>
                    <span
                      className={`p-2 rounded-full ${
                        nextIsFavorited ? 'text-amber-500' : 'text-slate-400'
                      }`}
                    >
                      <Star className={`w-4 h-4 ${nextIsFavorited ? 'fill-amber-500' : ''}`} />
                    </span>
                  </div>
                </div>

                <div className="flex-1 min-h-0 flex flex-col items-center justify-center text-center gap-1.5 sm:gap-2.5 px-1">
                  <p className="text-2xl sm:text-4xl font-black tracking-tight text-slate-900 dark:text-white break-words max-w-full">
                    {direction === 'en_to_ja' ? nextWord.word : nextWord.meaning}
                  </p>
                  <p className="text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                    タップ・上下スライドでめくる
                  </p>
                </div>

                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400 dark:text-slate-500 opacity-75">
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

            {currentWord && (
              <motion.div
                ref={cardElRef}
                key={`${currentWord.id}-${currentIndex}`}
                id={`flashcard-active-${currentWord.id}`}
                initial={false}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                style={{ x, y, rotate, touchAction: 'none' }}
                onDragStart={(e) => e.preventDefault()}
                onClick={handleCardClick}
                className="relative z-10 w-full h-full rounded-[26px] sm:rounded-[28px] backdrop-blur-xl bg-white/94 dark:bg-slate-900/92 border border-black/10 dark:border-white/15 shadow-lg cursor-grab active:cursor-grabbing overflow-hidden flex flex-col justify-between p-4 sm:p-6 select-none"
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

                  <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
                    {currentWord.id >= 10001 && onUpdateCustomWord && (
                      <button
                        type="button"
                        id={`flashcard-edit-btn-${currentWord.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditTargetWord(currentWord);
                        }}
                        className="p-2 rounded-full text-slate-400 dark:text-slate-400 hover:text-[#007AFF] hover:bg-slate-900/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                        aria-label="単語を編集"
                        title="単語を編集"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                    )}
                    {currentWord.id >= 10001 && onDeleteCustomWord && (
                      <button
                        type="button"
                        id={`flashcard-delete-btn-${currentWord.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteTargetWord(currentWord);
                        }}
                        className="p-2 rounded-full text-slate-400 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                        aria-label="単語を削除"
                        title="単語を削除"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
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
                <div
                  data-flashcard-scroll=""
                  style={{ touchAction: isFlipped ? 'pan-y' : 'none' }}
                  className="relative z-10 flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center text-center gap-1.5 sm:gap-2.5 px-1"
                >
                  <AnimatePresence mode="wait" initial={false}>
                    {!isFlipped ? (
                      <motion.div
                        key="front"
                        initial={{ opacity: 0, scale: 0.96, y: 6 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96, y: -6 }}
                        transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                        className="flex flex-col items-center gap-1.5 sm:gap-2.5 max-w-full"
                      >
                        <p className="text-2xl sm:text-4xl font-black tracking-tight text-slate-900 dark:text-white break-words max-w-full">
                          {direction === 'en_to_ja' ? currentWord.word : currentWord.meaning}
                        </p>
                        <p className="text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                          タップ・上下スライドでめくる
                        </p>
                      </motion.div>
                    ) : (
                      <motion.div
                        key="back"
                        initial={{ opacity: 0, scale: 0.96, y: 6 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96, y: -6 }}
                        transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                        className="flex flex-col items-center gap-1.5 sm:gap-2 max-w-full"
                      >
                        <p className="text-base sm:text-xl font-bold text-slate-500 dark:text-slate-400 break-words max-w-full">
                          {direction === 'en_to_ja' ? currentWord.word : currentWord.meaning}
                        </p>
                        <p className="text-xl sm:text-3xl font-black text-[#007AFF] dark:text-[#60A5FA] break-words max-w-full">
                          {direction === 'en_to_ja' ? currentWord.meaning : currentWord.word}
                        </p>
                        {currentWord.example && (
                          <div className="mt-1 pt-1.5 sm:pt-2 border-t border-slate-900/8 dark:border-white/10 max-w-md space-y-0.5">
                            <p className="text-[11.5px] sm:text-sm font-medium text-slate-700 dark:text-slate-200 leading-snug">
                              {currentWord.example}
                            </p>
                            {currentWord.exampleTranslation && (
                              <p className="text-[10.5px] sm:text-xs text-slate-500 dark:text-slate-400 leading-snug">
                                {currentWord.exampleTranslation}
                              </p>
                            )}
                          </div>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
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
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 sm:gap-3 pt-0.5">
            <button
              type="button"
              id="flashcard-unknown-btn"
              disabled={isAnimatingOut}
              onClick={() => commitDecision('unknown')}
              className="min-h-11 sm:min-h-13 px-3 sm:px-4 rounded-2xl bg-amber-500/14 hover:bg-amber-500/22 active:scale-[0.98] border border-amber-500/35 text-amber-700 dark:text-amber-300 font-extrabold text-sm sm:text-base flex items-center justify-center gap-1.5 sm:gap-2 transition-all cursor-pointer disabled:opacity-50"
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
              className="h-11 w-11 sm:h-13 sm:w-13 rounded-2xl bg-white/75 dark:bg-white/10 hover:bg-white dark:hover:bg-white/15 border border-black/10 dark:border-white/15 text-slate-600 dark:text-slate-200 flex items-center justify-center transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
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
              className="min-h-11 sm:min-h-13 px-3 sm:px-4 rounded-2xl bg-emerald-500/14 hover:bg-emerald-500/22 active:scale-[0.98] border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 font-extrabold text-sm sm:text-base flex items-center justify-center gap-1.5 sm:gap-2 transition-all cursor-pointer disabled:opacity-50"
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
    </div>
  );
};
