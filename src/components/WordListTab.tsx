/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { LayoutGroup, motion } from 'motion/react';
import type { User } from 'firebase/auth';
import {
  Search,
  Volume2,
  AlertCircle,
  Play,
  Eye,
  BookOpenCheck,
  Star,
  X,
  ChevronDown,
  Check,
  Plus,
  Languages,
  Loader2,
  Trash2,
  Sparkles,
  Cpu,
  Download,
  ListPlus,
  CheckCircle2,
  Flag,
  Send,
  Globe,
  Share2,
  RefreshCw,
  Pencil,
  Layers,
  List,
  SlidersHorizontal,
  ChevronUp,
  ArrowUp,
} from 'lucide-react';
import { FlashcardDeck } from './FlashcardDeck';
import { Word, UserStats, AppTranslation, FeedbackCategory, SharedWordbook, GlobalWordStatsMap } from '../types';
import {
  translateSingleWord,
  translateWordsBulk,
  getChromePairAvailability,
  prepareChromeTranslators,
  ChromeTranslatorStatus,
  TranslationEngine,
  BulkTranslationItemInput,
} from '../lib/translator';
import { GlassCard } from './liquid-glass/glass-card';
import { GlassButton } from './liquid-glass/glass-button';
import { GlassInput } from './liquid-glass/glass-input';
import { GlassTabs } from './liquid-glass/glass-tabs';
import { Switch } from './liquid-glass/controls/Switch';
import {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  GlassDropdownMenuItem,
  GlassDropdownMenuTrigger,
} from './liquid-glass/glass-dropdown-menu';
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from './liquid-glass/glass-dialog';

interface WordListTabProps {
  words: Word[];
  stats: UserStats;
  globalWordStats?: GlobalWordStatsMap;
  user?: User | null;
  customWordsCount?: number;
  onAddWord?: (newWord: Omit<Word, 'id' | 'chapter'>) => Word;
  onAddWordsBatch?: (newWords: Array<Omit<Word, 'id' | 'chapter'>>) => {
    added: Word[];
    skippedDuplicates: number;
  };
  onUpdateCustomWord?: (wordId: number, updates: Omit<Word, 'id' | 'chapter'>) => Word | null;
  onDeleteCustomWord?: (wordId: number) => void;
  onTrackWordView: (wordId: number) => void;
  onFlashcardReview?: (wordId: number, isKnown: boolean) => void;
  audioSpeed: number;
  onToggleFavorite?: (wordId: number) => void;
  onSetFavorite?: (wordId: number, isFavorite: boolean) => void;
  onFlushSync?: () => void;
  isActive?: boolean;
  t: AppTranslation;
}

const POS_CHOICES = ['名詞', '動詞', '形容詞', '副詞', 'その他'] as const;
const POS_CHOICE_SET = new Set<string>(POS_CHOICES);
const AUTO_TRANSLATE_STORAGE_KEY = 'system_vocab_auto_translate';
const MAX_BULK_LINES = 200;
const JAPANESE_CHAR_REGEX = /[\u3040-\u30FF\u4E00-\u9FFF]/;

interface ParsedBulkRow {
  rawLine: string;
  word: string;
  meaning: string;
  partOfSpeech: string;
  example: string;
  exampleTranslation: string;
  needsTranslation: boolean;
  direction?: 'en_to_ja' | 'ja_to_en';
}

function normalizePosChoice(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (POS_CHOICE_SET.has(trimmed)) return trimmed;
  return 'その他';
}

function parseBulkLines(rawText: string): ParsedBulkRow[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, MAX_BULK_LINES);

  return lines.map((line) => {
    // Support Tab, ASCII/fullwidth comma, pipe, or equals sign while keeping Japanese '、' intact
    const parts = line
      .split(/\t|,|，|\||=/)
      .map((part) => part.trim());

    if (parts.length >= 2 && parts[0].length > 0 && parts[1].length > 0) {
      const firstIsJa = JAPANESE_CHAR_REGEX.test(parts[0]);
      const secondIsJa = JAPANESE_CHAR_REGEX.test(parts[1]);
      const word = firstIsJa && !secondIsJa ? parts[1] : parts[0];
      const meaning = firstIsJa && !secondIsJa ? parts[0] : parts[1];
      return {
        rawLine: line,
        word: word.slice(0, 120),
        meaning: meaning.slice(0, 200),
        partOfSpeech: normalizePosChoice(parts[2]),
        example: (parts[3] || '').slice(0, 300),
        exampleTranslation: (parts[4] || '').slice(0, 300),
        needsTranslation: false,
      };
    }

    const singleValue = (parts[0] || line).trim();
    const isJapanese = JAPANESE_CHAR_REGEX.test(singleValue);
    return {
      rawLine: line,
      word: isJapanese ? '' : singleValue.slice(0, 120),
      meaning: isJapanese ? singleValue.slice(0, 200) : '',
      partOfSpeech: normalizePosChoice(parts[2]),
      example: '',
      exampleTranslation: '',
      needsTranslation: true,
      direction: isJapanese ? 'ja_to_en' : 'en_to_ja',
    };
  });
}

export const WordListTab: React.FC<WordListTabProps> = ({
  words,
  stats,
  globalWordStats,
  user,
  customWordsCount = 0,
  onAddWord,
  onAddWordsBatch,
  onUpdateCustomWord,
  onDeleteCustomWord,
  onTrackWordView,
  onFlashcardReview,
  audioSpeed,
  onToggleFavorite,
  onSetFavorite,
  onFlushSync,
  isActive = true,
  t,
}) => {
  const [viewMode, setViewMode] = useState<'list' | 'cards'>('list');
  const [mobileCardFiltersOpen, setMobileCardFiltersOpen] = useState<boolean>(false);
  const [isSearchExpanded, setIsSearchExpanded] = useState<boolean>(false);
  const [showScrollTop, setShowScrollTop] = useState<boolean>(false);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(max-width: 639px)').matches;
  });
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 639px)');
    const handleChange = (e: MediaQueryListEvent) => setIsMobileViewport(e.matches);
    setIsMobileViewport(mq.matches);
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);
  const [activeChapter, setActiveChapter] = useState<string>('1');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activePosFilter, setActivePosFilter] = useState<string>('all');
  const [showFavoritesOnly, setShowFavoritesOnly] = useState<boolean>(false);
  const [selectedWord, setSelectedWord] = useState<Word | null>(null);
  const [visibleCount, setVisibleCount] = useState<number>(48);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchOpen = isSearchExpanded || searchQuery.length > 0;

  const handleOpenSearch = () => {
    setIsSearchExpanded(true);
    window.requestAnimationFrame(() => {
      searchInputRef.current?.focus({ preventScroll: true });
    });
  };

  const handleCloseSearch = () => {
    setSearchQuery('');
    setIsSearchExpanded(false);
    searchInputRef.current?.blur();
  };

  // Show scroll-to-top button after scrolling down in word list mode
  useEffect(() => {
    if (!isActive || viewMode !== 'list') {
      setShowScrollTop(false);
      return;
    }
    const updateScrollState = () => {
      setShowScrollTop(window.scrollY > 360);
    };
    updateScrollState();
    window.addEventListener('scroll', updateScrollState, { passive: true });
    return () => window.removeEventListener('scroll', updateScrollState);
  }, [isActive, viewMode]);

  // Expand & focus the search bar on PC when pressing '/'
  useEffect(() => {
    if (!isActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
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
      e.preventDefault();
      if (window.scrollY > 120) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      setIsSearchExpanded(true);
      window.requestAnimationFrame(() => {
        searchInputRef.current?.focus({ preventScroll: true });
      });
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive]);

  const handleScrollToTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSetFavoriteSafe = (wordId: number, nextFav: boolean) => {
    if (onSetFavorite) {
      onSetFavorite(wordId, nextFav);
      return;
    }
    const currentlyFav = (stats.favoriteWordIds || []).includes(wordId);
    if (currentlyFav !== nextFav) {
      onToggleFavorite?.(wordId);
    }
  };

  const handleViewModeChange = (nextMode: 'list' | 'cards') => {
    if (viewMode === 'cards' && nextMode === 'list') {
      onFlushSync?.();
    }
    if (nextMode === 'cards') {
      setMobileCardFiltersOpen(false);
    }
    setViewMode(nextMode);
  };

  // Add Word Modal state
  const [isAddModalOpen, setIsAddModalOpen] = useState<boolean>(false);
  const [addMode, setAddMode] = useState<'single' | 'bulk'>('single');
  const [autoTranslate, setAutoTranslate] = useState<boolean>(() => {
    const saved = localStorage.getItem(AUTO_TRANSLATE_STORAGE_KEY);
    return saved === null ? true : saved === 'true';
  });
  const [englishInput, setEnglishInput] = useState<string>('');
  const [japaneseInput, setJapaneseInput] = useState<string>('');
  const [posInput, setPosInput] = useState<string>('名詞');
  const [exampleInput, setExampleInput] = useState<string>('');
  const [exampleTranslationInput, setExampleTranslationInput] = useState<string>('');
  const [translatingDirection, setTranslatingDirection] = useState<'en_to_ja' | 'ja_to_en' | null>(null);
  const [isSubmittingWord, setIsSubmittingWord] = useState<boolean>(false);
  const [addWordError, setAddWordError] = useState<string>('');
  const [deleteTargetWord, setDeleteTargetWord] = useState<Word | null>(null);
  const [editTargetWord, setEditTargetWord] = useState<Word | null>(null);
  const [editEnglishInput, setEditEnglishInput] = useState<string>('');
  const [editJapaneseInput, setEditJapaneseInput] = useState<string>('');
  const [editPosInput, setEditPosInput] = useState<string>('名詞');
  const [editExampleInput, setEditExampleInput] = useState<string>('');
  const [editExampleTranslationInput, setEditExampleTranslationInput] = useState<string>('');
  const [editWordError, setEditWordError] = useState<string>('');
  const [editTranslatingDir, setEditTranslatingDir] = useState<'en_to_ja' | 'ja_to_en' | null>(null);

  // Chrome Built-in AI & Bulk Addition state
  const [chromeStatus, setChromeStatus] = useState<ChromeTranslatorStatus | 'checking'>('checking');
  const [chromeDownloadProgress, setChromeDownloadProgress] = useState<number | null>(null);
  const [isPreparingChrome, setIsPreparingChrome] = useState<boolean>(false);
  const [lastEngine, setLastEngine] = useState<TranslationEngine | null>(null);

  const [bulkText, setBulkText] = useState<string>('');
  const [isBulkTranslating, setIsBulkTranslating] = useState<boolean>(false);
  const [isBulkSubmitting, setIsBulkSubmitting] = useState<boolean>(false);
  const [bulkProgress, setBulkProgress] = useState<{ completed: number; total: number } | null>(null);
  const [bulkNotice, setBulkNotice] = useState<string>('');

  // User Feedback / Suggestion Modal state
  const [isFeedbackOpen, setIsFeedbackOpen] = useState<boolean>(false);
  const [feedbackCategory, setFeedbackCategory] = useState<FeedbackCategory>('add_word');
  const [feedbackTargetWord, setFeedbackTargetWord] = useState<Word | null>(null);
  const [feedbackWordSearch, setFeedbackWordSearch] = useState<string>('');
  const [feedbackWordInput, setFeedbackWordInput] = useState<string>('');
  const [feedbackMeaningInput, setFeedbackMeaningInput] = useState<string>('');
  const [feedbackPosInput, setFeedbackPosInput] = useState<string>('名詞');
  const [feedbackExampleInput, setFeedbackExampleInput] = useState<string>('');
  const [feedbackExampleJaInput, setFeedbackExampleJaInput] = useState<string>('');
  const [feedbackChapterInput, setFeedbackChapterInput] = useState<number>(5);
  const [feedbackComment, setFeedbackComment] = useState<string>('');
  const [feedbackReporterName, setFeedbackReporterName] = useState<string>('');
  const [isSubmittingFeedback, setIsSubmittingFeedback] = useState<boolean>(false);
  const [feedbackError, setFeedbackError] = useState<string>('');

  // Shared / Published Wordbooks Modal state
  const [isSharedModalOpen, setIsSharedModalOpen] = useState<boolean>(false);
  const [sharedModalTab, setSharedModalTab] = useState<'browse' | 'publish'>('browse');
  const [sharedBooks, setSharedBooks] = useState<SharedWordbook[]>([]);
  const [isLoadingSharedBooks, setIsLoadingSharedBooks] = useState<boolean>(false);
  const [sharedBooksError, setSharedBooksError] = useState<string>('');
  const [sharedBooksNotice, setSharedBooksNotice] = useState<string>('');
  const [sharedSearchQuery, setSharedSearchQuery] = useState<string>('');
  const [expandedSharedBookId, setExpandedSharedBookId] = useState<string | null>(null);
  const [importingBookId, setImportingBookId] = useState<string | null>(null);
  const [deletingSharedBookId, setDeletingSharedBookId] = useState<string | null>(null);
  const [publishTitle, setPublishTitle] = useState<string>('');
  const [publishDescription, setPublishDescription] = useState<string>('');
  const [publishAuthorName, setPublishAuthorName] = useState<string>('');
  const [publishReplaceBookId, setPublishReplaceBookId] = useState<string>('');
  const [selectedPublishWordIds, setSelectedPublishWordIds] = useState<Set<number>>(new Set());
  const [isPublishingBook, setIsPublishingBook] = useState<boolean>(false);
  const [publishBookError, setPublishBookError] = useState<string>('');

  const debounceTimerRef = useRef<number | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef<number>(0);
  const autoFilledSideRef = useRef<'en' | 'ja' | null>(null);
  const posEditedManuallyRef = useRef<boolean>(false);
  const exampleEditedManuallyRef = useRef<boolean>(false);
  const bulkExamplesRef = useRef<Map<string, { example: string; exampleTranslation: string }>>(new Map());

  useEffect(() => {
    localStorage.setItem(AUTO_TRANSLATE_STORAGE_KEY, String(autoTranslate));
  }, [autoTranslate]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
      }
      abortControllerRef.current?.abort();
    };
  }, []);

  const stage5Count = useMemo(
    () => words.filter((w) => w.chapter === 5).length,
    [words]
  );

  const stageOptions = useMemo(
    () => [
      { value: '1', label: 'Stage 1 (1-600)' },
      { value: '2', label: 'Stage 2 (601-1200)' },
      { value: '3', label: 'Stage 3 (1201-1700)' },
      { value: '4', label: 'Stage 4 (1701-2027)' },
      { value: '5', label: `${t.addedWordsTab} (${stage5Count})` },
    ],
    [t.addedWordsTab, stage5Count]
  );

  const posOptions = useMemo(
    () => [
      { value: 'all', label: t.allWords },
      { value: '動詞', label: '動詞' },
      { value: '名詞', label: '名詞' },
      { value: '形容詞', label: '形容詞' },
      { value: '副詞', label: '副詞' },
    ],
    [t.allWords]
  );

  const favoriteSet = useMemo(() => new Set(stats.favoriteWordIds || []), [stats.favoriteWordIds]);

  const filteredWords = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const chapterNum = Number(activeChapter);

    return words.filter((w) => {
      if (showFavoritesOnly && !favoriteSet.has(w.id)) {
        return false;
      }

      if (query.length > 0) {
        return w.word.toLowerCase().includes(query) || w.meaning.toLowerCase().includes(query);
      }

      const isCorrectChapter = w.chapter === chapterNum;
      const matchesPos = activePosFilter === 'all' || w.partOfSpeech === activePosFilter;

      return isCorrectChapter && matchesPos;
    });
  }, [words, activeChapter, searchQuery, activePosFilter, showFavoritesOnly, favoriteSet]);

  useEffect(() => {
    setVisibleCount(48);
  }, [activeChapter, searchQuery, activePosFilter, showFavoritesOnly]);

  const displayedWords = useMemo(
    () => filteredWords.slice(0, visibleCount),
    [filteredWords, visibleCount]
  );

  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!sentinel || visibleCount >= filteredWords.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleCount((prev) => Math.min(filteredWords.length, prev + 48));
        }
      },
      { rootMargin: '500px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [visibleCount, filteredWords.length]);

  const handleTTS = (text: string, lang = 'en-US') => {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang;
      utterance.rate = audioSpeed;
      window.speechSynthesis.speak(utterance);
    }
  };

  const handleWordSelect = (word: Word) => {
    setSelectedWord(word);
    onTrackWordView(word.id);
  };

  const getWordProgressStats = (wordId: number) => {
    const entry = stats.wordProgress[wordId];
    if (!entry) return { correct: 0, incorrect: 0, ratio: 0, count: 0 };
    const total = entry.correctCount + entry.incorrectCount;
    const ratio = total > 0 ? Math.round((entry.correctCount / total) * 100) : 0;
    return {
      correct: entry.correctCount,
      incorrect: entry.incorrectCount,
      ratio,
      count: total,
    };
  };

  const parsedBulkRows = useMemo(() => parseBulkLines(bulkText), [bulkText]);
  const bulkRawNonEmptyCount = useMemo(
    () =>
      bulkText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0).length,
    [bulkText]
  );
  const bulkPendingCount = useMemo(
    () => parsedBulkRows.filter((row) => row.needsTranslation).length,
    [parsedBulkRows]
  );

  const refreshChromeAvailability = async () => {
    try {
      const pair = await getChromePairAvailability();
      setChromeStatus(pair.summary);
    } catch {
      setChromeStatus('unsupported');
    }
  };

  useEffect(() => {
    if (!isAddModalOpen) return;
    setChromeStatus('checking');
    void refreshChromeAvailability();
  }, [isAddModalOpen]);

  const cancelPendingTranslation = () => {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    requestSeqRef.current += 1;
    setTranslatingDirection(null);
    setIsBulkTranslating(false);
    setBulkProgress(null);
  };

  const resetAddWordForm = () => {
    cancelPendingTranslation();
    setEnglishInput('');
    setJapaneseInput('');
    setPosInput('名詞');
    setExampleInput('');
    setExampleTranslationInput('');
    setBulkText('');
    setBulkProgress(null);
    setIsBulkTranslating(false);
    setIsBulkSubmitting(false);
    setAddWordError('');
    setIsSubmittingWord(false);
    setChromeDownloadProgress(null);
    setLastEngine(null);
    autoFilledSideRef.current = null;
    posEditedManuallyRef.current = false;
    exampleEditedManuallyRef.current = false;
    bulkExamplesRef.current.clear();
  };

  const handleOpenAddModal = () => {
    resetAddWordForm();
    setAddMode('single');
    setIsAddModalOpen(true);
  };

  const handlePrepareChromeAi = async () => {
    if (isPreparingChrome) return;
    setIsPreparingChrome(true);
    setAddWordError('');
    setChromeDownloadProgress(0);
    try {
      await prepareChromeTranslators((pct) => {
        setChromeDownloadProgress(pct);
      });
      await refreshChromeAvailability();
    } catch {
      await refreshChromeAvailability();
      setAddWordError('Chrome Built-in AIの初期化に失敗しました（非対応時はサーバーAIで翻訳します）。');
    } finally {
      setIsPreparingChrome(false);
      setChromeDownloadProgress(null);
    }
  };

  const requestTranslation = async (
    text: string,
    direction: 'en_to_ja' | 'ja_to_en',
    allowChromeDownload = false
  ) => {
    const trimmed = text.trim();
    if (!trimmed) return null;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const seq = ++requestSeqRef.current;

    setTranslatingDirection(direction);
    setAddWordError('');

    try {
      const result = await translateSingleWord(trimmed, direction, {
        signal: controller.signal,
        preferChromeAi: true,
        allowChromeDownload,
        onDownloadProgress: (pct) => setChromeDownloadProgress(pct),
        localWords: words,
      });

      if (seq !== requestSeqRef.current) return null;

      setChromeDownloadProgress(null);
      setLastEngine(result.engine);
      if (result.engine === 'chrome_ai' && chromeStatus !== 'available') {
        void refreshChromeAvailability();
      }

      if (direction === 'en_to_ja') {
        autoFilledSideRef.current = 'ja';
        setJapaneseInput(result.translatedText);
      } else {
        autoFilledSideRef.current = 'en';
        setEnglishInput(result.translatedText);
      }

      if (!posEditedManuallyRef.current && result.partOfSpeech) {
        setPosInput(result.partOfSpeech);
      }
      if (!exampleEditedManuallyRef.current) {
        setExampleInput(result.example);
        setExampleTranslationInput(result.exampleTranslation);
      }

      return result;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return null;
      }
      if (seq === requestSeqRef.current) {
        const message = err instanceof Error ? err.message : '';
        setAddWordError(message || '自動翻訳に失敗しました。手動で入力してください。');
      }
      return null;
    } finally {
      if (seq === requestSeqRef.current) {
        setTranslatingDirection(null);
      }
    }
  };

  const scheduleAutoTranslation = (text: string, direction: 'en_to_ja' | 'ja_to_en') => {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const trimmed = text.trim();
    if (!autoTranslate || !trimmed) {
      if (!trimmed) {
        abortControllerRef.current?.abort();
        setTranslatingDirection(null);
      }
      return;
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void requestTranslation(trimmed, direction, false);
    }, 550);
  };

  const handleEnglishChange = (nextVal: string) => {
    setEnglishInput(nextVal);
    setAddWordError('');
    if (autoFilledSideRef.current === 'en') {
      autoFilledSideRef.current = null;
    }
    if (!nextVal.trim() && autoFilledSideRef.current === 'ja') {
      autoFilledSideRef.current = null;
      setJapaneseInput('');
      if (!exampleEditedManuallyRef.current) {
        setExampleInput('');
        setExampleTranslationInput('');
      }
      cancelPendingTranslation();
      return;
    }
    const shouldAutoFillJa = !japaneseInput.trim() || autoFilledSideRef.current === 'ja';
    if (autoTranslate && shouldAutoFillJa) {
      scheduleAutoTranslation(nextVal, 'en_to_ja');
    } else if (!nextVal.trim() && translatingDirection === 'en_to_ja') {
      cancelPendingTranslation();
    }
  };

  const handleJapaneseChange = (nextVal: string) => {
    setJapaneseInput(nextVal);
    setAddWordError('');
    if (autoFilledSideRef.current === 'ja') {
      autoFilledSideRef.current = null;
    }
    if (!nextVal.trim() && autoFilledSideRef.current === 'en') {
      autoFilledSideRef.current = null;
      setEnglishInput('');
      if (!exampleEditedManuallyRef.current) {
        setExampleInput('');
        setExampleTranslationInput('');
      }
      cancelPendingTranslation();
      return;
    }
    const shouldAutoFillEn = !englishInput.trim() || autoFilledSideRef.current === 'en';
    if (autoTranslate && shouldAutoFillEn) {
      scheduleAutoTranslation(nextVal, 'ja_to_en');
    } else if (!nextVal.trim() && translatingDirection === 'ja_to_en') {
      cancelPendingTranslation();
    }
  };

  const handleToggleAutoTranslate = (enabled: boolean) => {
    setAutoTranslate(enabled);
    setAddWordError('');
    if (!enabled) {
      cancelPendingTranslation();
      return;
    }
    if (addMode === 'single') {
      const trimmedEn = englishInput.trim();
      const trimmedJa = japaneseInput.trim();
      if (trimmedEn && !trimmedJa) {
        void requestTranslation(trimmedEn, 'en_to_ja', true);
      } else if (trimmedJa && !trimmedEn) {
        void requestTranslation(trimmedJa, 'ja_to_en', true);
      }
    }
  };

  const handleAddWordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingWord || !onAddWord) return;

    let en = englishInput.trim();
    let ja = japaneseInput.trim();
    let pos = posInput.trim() || '名詞';
    let ex = exampleInput.trim();
    let exJa = exampleTranslationInput.trim();

    if (!en && !ja) {
      setAddWordError('英語または日本語の意味を入力してください。');
      return;
    }

    if (!en || !ja) {
      if (!autoTranslate) {
        setAddWordError('自動翻訳がオフのため、英語と日本語の意味を両方入力してください。');
        return;
      }

      setIsSubmittingWord(true);
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const direction = en ? 'en_to_ja' : 'ja_to_en';
      const sourceText = en || ja;
      const result = await requestTranslation(sourceText, direction, true);
      setIsSubmittingWord(false);

      if (!result) {
        return;
      }
      if (direction === 'en_to_ja') {
        ja = result.translatedText;
      } else {
        en = result.translatedText;
      }
      if (!posEditedManuallyRef.current && result.partOfSpeech) {
        pos = result.partOfSpeech;
      }
      if (!exampleEditedManuallyRef.current) {
        ex = result.example;
        exJa = result.exampleTranslation;
      }
    }

    cancelPendingTranslation();

    onAddWord({
      word: en,
      meaning: ja,
      partOfSpeech: pos,
      example: ex,
      exampleTranslation: exJa,
    });

    setIsAddModalOpen(false);
    resetAddWordForm();
    setActiveChapter('5');
    setSearchQuery('');
    setActivePosFilter('all');
    setShowFavoritesOnly(false);
  };

  const handleBulkPreviewTranslate = async () => {
    if (isBulkTranslating || isBulkSubmitting) return;
    if (parsedBulkRows.length === 0) {
      setAddWordError('翻訳する単語を1行以上入力してください。');
      return;
    }
    const pendingEntries = parsedBulkRows
      .map((row, idx) => ({ row, idx }))
      .filter(({ row }) => row.needsTranslation && row.direction);

    if (pendingEntries.length === 0) {
      setAddWordError('すべての行に英語と日本語の両方が入力済みです。');
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setAddWordError('');
    setIsBulkTranslating(true);
    setBulkProgress({ completed: 0, total: pendingEntries.length });

    try {
      const items: BulkTranslationItemInput[] = pendingEntries.map(({ row }) => ({
        text: (row.word || row.meaning).trim(),
        direction: row.direction || 'en_to_ja',
      }));

      const results = await translateWordsBulk(items, {
        signal: controller.signal,
        preferChromeAi: true,
        onItemProgress: (completed, total) => setBulkProgress({ completed, total }),
        onDownloadProgress: (pct) => setChromeDownloadProgress(pct),
        localWords: words,
      });

      const translatedMap = new Map<number, (typeof results)[number]>();
      pendingEntries.forEach(({ idx }, posIdx) => {
        translatedMap.set(idx, results[posIdx]);
      });

      let usedChrome = false;
      let usedServer = false;
      let usedDictionary = false;
      let usedLocal = false;
      let failedCount = 0;
      let firstError = '';

      const nextLines = parsedBulkRows.map((row, idx) => {
        if (!row.needsTranslation) {
          return `${row.word}, ${row.meaning}, ${row.partOfSpeech}`;
        }
        const res = translatedMap.get(idx);
        if (!res || 'error' in res) {
          failedCount += 1;
          if (!firstError && res && 'error' in res) firstError = res.error;
          return row.rawLine;
        }
        if (res.engine === 'chrome_ai') usedChrome = true;
        if (res.engine === 'server_ai') usedServer = true;
        if (res.engine === 'dictionary_ai') usedDictionary = true;
        if (res.engine === 'local_vocab') usedLocal = true;

        const word = (row.direction === 'en_to_ja' ? row.word : res.translatedText)
          .replace(/,/g, ' ')
          .trim();
        const meaning = (row.direction === 'en_to_ja' ? res.translatedText : row.meaning)
          .replace(/,/g, '、')
          .trim();
        const pos = normalizePosChoice(res.partOfSpeech);

        if (res.example || res.exampleTranslation) {
          bulkExamplesRef.current.set(`${word.toLowerCase()}:::${meaning.toLowerCase()}`, {
            example: res.example,
            exampleTranslation: res.exampleTranslation,
          });
        }
        return `${word}, ${meaning}, ${pos}`;
      });

      setBulkText(nextLines.join('\n'));
      setChromeDownloadProgress(null);
      if (usedChrome) {
        setLastEngine('chrome_ai');
        void refreshChromeAvailability();
      } else if (usedServer) {
        setLastEngine('server_ai');
      } else if (usedDictionary) {
        setLastEngine('dictionary_ai');
      } else if (usedLocal) {
        setLastEngine('local_vocab');
      }

      if (failedCount > 0) {
        setAddWordError(
          firstError
            ? `${failedCount}行の翻訳に失敗しました（${firstError}）`
            : `${failedCount}行の翻訳に失敗しました。手動で補完するか再度お試しください。`
        );
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setAddWordError('一括翻訳中にエラーが発生しました。');
      }
    } finally {
      setIsBulkTranslating(false);
      setBulkProgress(null);
    }
  };

  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isBulkSubmitting || isBulkTranslating || (!onAddWordsBatch && !onAddWord)) return;

    if (parsedBulkRows.length === 0) {
      setAddWordError('追加する単語を1行以上入力してください。');
      return;
    }

    if (bulkPendingCount > 0 && !autoTranslate) {
      setAddWordError(
        '自動翻訳がオフのため、「英語, 日本語」の形式で入力するか、自動翻訳をオンにしてください。'
      );
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setAddWordError('');
    setIsBulkSubmitting(true);

    try {
      const pendingEntries = parsedBulkRows
        .map((row, idx) => ({ row, idx }))
        .filter(({ row }) => row.needsTranslation && row.direction);

      const translatedMap = new Map<
        number,
        | {
            translatedText: string;
            partOfSpeech: string;
            example: string;
            exampleTranslation: string;
            engine: TranslationEngine;
          }
        | { error: string }
      >();

      if (pendingEntries.length > 0) {
        setBulkProgress({ completed: 0, total: pendingEntries.length });
        const items: BulkTranslationItemInput[] = pendingEntries.map(({ row }) => ({
          text: (row.word || row.meaning).trim(),
          direction: row.direction || 'en_to_ja',
        }));

        const results = await translateWordsBulk(items, {
          signal: controller.signal,
          preferChromeAi: true,
          onItemProgress: (completed, total) => setBulkProgress({ completed, total }),
          onDownloadProgress: (pct) => setChromeDownloadProgress(pct),
          localWords: words,
        });

        pendingEntries.forEach(({ idx }, posIdx) => {
          translatedMap.set(idx, results[posIdx]);
        });
      }

      const wordsToSave: Array<Omit<Word, 'id' | 'chapter'>> = [];
      const failedLines: string[] = [];
      let firstError = '';
      let usedChrome = false;
      let usedServer = false;
      let usedDictionary = false;
      let usedLocal = false;

      parsedBulkRows.forEach((row, idx) => {
        if (!row.needsTranslation) {
          const cachedExample = bulkExamplesRef.current.get(
            `${row.word.toLowerCase()}:::${row.meaning.toLowerCase()}`
          );
          wordsToSave.push({
            word: row.word,
            meaning: row.meaning,
            partOfSpeech: row.partOfSpeech,
            example: row.example || cachedExample?.example || '',
            exampleTranslation: row.exampleTranslation || cachedExample?.exampleTranslation || '',
          });
          return;
        }

        const res = translatedMap.get(idx);
        if (!res || 'error' in res) {
          failedLines.push(row.rawLine);
          if (!firstError && res && 'error' in res) firstError = res.error;
          return;
        }

        if (res.engine === 'chrome_ai') usedChrome = true;
        if (res.engine === 'server_ai') usedServer = true;
        if (res.engine === 'dictionary_ai') usedDictionary = true;
        if (res.engine === 'local_vocab') usedLocal = true;

        const en = row.direction === 'en_to_ja' ? row.word : res.translatedText;
        const ja = row.direction === 'en_to_ja' ? res.translatedText : row.meaning;

        wordsToSave.push({
          word: en.slice(0, 120),
          meaning: ja.slice(0, 200),
          partOfSpeech: normalizePosChoice(res.partOfSpeech),
          example: (res.example || '').slice(0, 300),
          exampleTranslation: (res.exampleTranslation || '').slice(0, 300),
        });
      });

      setChromeDownloadProgress(null);
      if (usedChrome) {
        setLastEngine('chrome_ai');
        void refreshChromeAvailability();
      } else if (usedServer) {
        setLastEngine('server_ai');
      } else if (usedDictionary) {
        setLastEngine('dictionary_ai');
      } else if (usedLocal) {
        setLastEngine('local_vocab');
      }

      let addedCount = 0;
      let skippedDuplicates = 0;

      if (wordsToSave.length > 0) {
        if (onAddWordsBatch) {
          const batchResult = onAddWordsBatch(wordsToSave);
          addedCount = batchResult.added.length;
          skippedDuplicates = batchResult.skippedDuplicates;
        } else if (onAddWord) {
          for (const w of wordsToSave) {
            onAddWord(w);
            addedCount += 1;
          }
        }
      }

      if (failedLines.length > 0) {
        setBulkText(failedLines.join('\n'));
        setAddWordError(
          addedCount > 0
            ? `${addedCount}語を追加しましたが、${failedLines.length}行の翻訳に失敗したため残しました。`
            : firstError || `${failedLines.length}行の翻訳に失敗しました。手動で補完してください。`
        );
        if (addedCount > 0) {
          setActiveChapter('5');
        }
        return;
      }

      const noticeParts = [`${addedCount}語を追加しました`];
      if (skippedDuplicates > 0) {
        noticeParts.push(`重複${skippedDuplicates}件をスキップ`);
      }
      if (addedCount === 0 && skippedDuplicates > 0) {
        setBulkNotice(`入力された単語はすでにすべて登録済みでした（重複${skippedDuplicates}件）。`);
      } else {
        setBulkNotice(noticeParts.join('（') + (skippedDuplicates > 0 ? '）' : '。'));
      }

      setIsAddModalOpen(false);
      resetAddWordForm();
      setActiveChapter('5');
      setSearchQuery('');
      setActivePosFilter('all');
      setShowFavoritesOnly(false);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setAddWordError('一括追加中にエラーが発生しました。');
      }
    } finally {
      setIsBulkSubmitting(false);
      setBulkProgress(null);
    }
  };

  const handleConfirmDeleteWord = () => {
    if (!deleteTargetWord || !onDeleteCustomWord) return;
    onDeleteCustomWord(deleteTargetWord.id);
    if (selectedWord?.id === deleteTargetWord.id) {
      setSelectedWord(null);
    }
    setDeleteTargetWord(null);
  };

  const openEditWordModal = (wordToEdit: Word) => {
    if (wordToEdit.id < 10001) return;
    setEditTargetWord(wordToEdit);
    setEditEnglishInput(wordToEdit.word);
    setEditJapaneseInput(wordToEdit.meaning);
    setEditPosInput(POS_CHOICE_SET.has(wordToEdit.partOfSpeech) ? wordToEdit.partOfSpeech : 'その他');
    setEditExampleInput(wordToEdit.example || '');
    setEditExampleTranslationInput(wordToEdit.exampleTranslation || '');
    setEditWordError('');
    setEditTranslatingDir(null);
  };

  const handleTranslateEditField = async (direction: 'en_to_ja' | 'ja_to_en') => {
    const query = direction === 'en_to_ja' ? editEnglishInput.trim() : editJapaneseInput.trim();
    if (!query || editTranslatingDir) return;
    setEditTranslatingDir(direction);
    setEditWordError('');
    try {
      const result = await translateSingleWord(query, direction);
      if (result.translatedText) {
        if (direction === 'en_to_ja') {
          setEditJapaneseInput(result.translatedText);
        } else {
          setEditEnglishInput(result.translatedText);
        }
        if (result.partOfSpeech && POS_CHOICE_SET.has(result.partOfSpeech)) {
          setEditPosInput(result.partOfSpeech);
        }
        if (result.example && !editExampleInput.trim()) {
          setEditExampleInput(result.example);
          if (result.exampleTranslation) {
            setEditExampleTranslationInput(result.exampleTranslation);
          }
        }
      } else {
        setEditWordError('翻訳結果を取得できませんでした。手動で入力してください。');
      }
    } catch {
      setEditWordError('翻訳中にエラーが発生しました。');
    } finally {
      setEditTranslatingDir(null);
    }
  };

  const handleSaveEditedWord = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTargetWord || !onUpdateCustomWord) return;

    const cleanWord = editEnglishInput.trim();
    const cleanMeaning = editJapaneseInput.trim();
    if (!cleanWord || !cleanMeaning) {
      setEditWordError('英単語と日本語の意味の両方を入力してください。');
      return;
    }

    const updated = onUpdateCustomWord(editTargetWord.id, {
      word: cleanWord,
      meaning: cleanMeaning,
      partOfSpeech: editPosInput,
      example: editExampleInput.trim(),
      exampleTranslation: editExampleTranslationInput.trim(),
    });

    if (!updated) {
      setEditWordError('単語の更新に失敗しました。');
      return;
    }

    if (selectedWord?.id === editTargetWord.id) {
      setSelectedWord(updated);
    }
    setEditTargetWord(null);
    setBulkNotice(`「${updated.word}」を更新しました。`);
  };

  const officialWordsForFeedback = useMemo(
    () => words.filter((w) => w.id < 10001),
    [words]
  );

  const feedbackSearchResults = useMemo(() => {
    const q = feedbackWordSearch.trim().toLowerCase();
    if (!q) return [];
    return officialWordsForFeedback
      .filter(
        (w) =>
          w.word.toLowerCase().includes(q) ||
          w.meaning.toLowerCase().includes(q) ||
          String(w.id) === q
      )
      .slice(0, 8);
  }, [officialWordsForFeedback, feedbackWordSearch]);

  const applyTargetWordToFeedback = (target: Word | null) => {
    setFeedbackTargetWord(target);
    setFeedbackWordSearch('');
    if (target) {
      setFeedbackWordInput(target.word);
      setFeedbackMeaningInput(target.meaning);
      setFeedbackPosInput(POS_CHOICE_SET.has(target.partOfSpeech) ? target.partOfSpeech : 'その他');
      setFeedbackExampleInput('');
      setFeedbackExampleJaInput('');
    } else {
      setFeedbackWordInput('');
      setFeedbackMeaningInput('');
      setFeedbackPosInput('名詞');
      setFeedbackExampleInput('');
      setFeedbackExampleJaInput('');
    }
  };

  const openFeedbackModal = (
    initialCategory: FeedbackCategory = 'add_word',
    targetWord: Word | null = null
  ) => {
    setFeedbackCategory(initialCategory);
    setFeedbackError('');
    setFeedbackComment('');
    setFeedbackChapterInput(5);
    if (initialCategory === 'add_word') {
      applyTargetWordToFeedback(null);
    } else {
      applyTargetWordToFeedback(targetWord);
    }
    setIsFeedbackOpen(true);
  };

  const handleFeedbackCategoryChange = (nextCategory: FeedbackCategory) => {
    setFeedbackCategory(nextCategory);
    setFeedbackError('');
    if (nextCategory === 'add_word') {
      setFeedbackTargetWord(null);
      setFeedbackWordInput('');
      setFeedbackMeaningInput('');
      setFeedbackPosInput('名詞');
      setFeedbackExampleInput('');
      setFeedbackExampleJaInput('');
    } else if (feedbackTargetWord) {
      setFeedbackWordInput(feedbackTargetWord.word);
      setFeedbackMeaningInput(feedbackTargetWord.meaning);
      setFeedbackPosInput(
        POS_CHOICE_SET.has(feedbackTargetWord.partOfSpeech)
          ? feedbackTargetWord.partOfSpeech
          : 'その他'
      );
    }
  };

  const handleSubmitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingFeedback) return;
    setFeedbackError('');

    const cleanWord = feedbackWordInput.trim();
    const cleanMeaning = feedbackMeaningInput.trim();
    const cleanComment = feedbackComment.trim();

    if (feedbackCategory === 'add_word') {
      if (!cleanWord || !cleanMeaning) {
        setFeedbackError('追加を提案する英単語と日本語の意味を入力してください。');
        return;
      }
    } else {
      if (!feedbackTargetWord) {
        setFeedbackError('指摘対象の単語を選択してください。');
        return;
      }
      const hasChange =
        (cleanWord && cleanWord !== feedbackTargetWord.word) ||
        (cleanMeaning && cleanMeaning !== feedbackTargetWord.meaning) ||
        (feedbackPosInput && feedbackPosInput !== feedbackTargetWord.partOfSpeech) ||
        Boolean(feedbackExampleInput.trim()) ||
        Boolean(feedbackExampleJaInput.trim());

      if (!hasChange && !cleanComment) {
        setFeedbackError('修正案または指摘内容を入力してください。');
        return;
      }
    }

    setIsSubmittingFeedback(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (user && user.emailVerified) {
        try {
          const idToken = await user.getIdToken();
          if (idToken) {
            headers.Authorization = `Bearer ${idToken}`;
          }
        } catch {
          // Proceed anonymously if ID token fetch fails
        }
      }

      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          category: feedbackCategory,
          targetWordId: feedbackTargetWord?.id ?? null,
          targetWord: feedbackTargetWord?.word ?? '',
          targetMeaning: feedbackTargetWord?.meaning ?? '',
          targetPartOfSpeech: feedbackTargetWord?.partOfSpeech ?? '',
          proposedWord: cleanWord,
          proposedMeaning: cleanMeaning,
          proposedPartOfSpeech: feedbackPosInput,
          proposedExample: feedbackExampleInput.trim(),
          proposedExampleTranslation: feedbackExampleJaInput.trim(),
          proposedChapter: feedbackChapterInput,
          comment: cleanComment,
          reporterName: feedbackReporterName.trim(),
        }),
      });

      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setFeedbackError(data.message || '送信に失敗しました。少し待ってから再度お試しください。');
        return;
      }

      setIsFeedbackOpen(false);
      setBulkNotice('指摘・提案を送信しました。管理者の確認・承認後に単語帳へ反映されます。');
    } catch {
      setFeedbackError('通信エラーが発生しました。もう一度お試しください。');
    } finally {
      setIsSubmittingFeedback(false);
    }
  };

  const personalCustomWords = useMemo(
    () => stats.customWords || [],
    [stats.customWords]
  );

  const myPublishedBooks = useMemo(
    () => sharedBooks.filter((b) => b.isMine),
    [sharedBooks]
  );

  const filteredSharedBooks = useMemo(() => {
    const q = sharedSearchQuery.trim().toLowerCase();
    if (!q) return sharedBooks;
    return sharedBooks.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.description.toLowerCase().includes(q) ||
        b.authorName.toLowerCase().includes(q) ||
        b.words.some(
          (w) => w.word.toLowerCase().includes(q) || w.meaning.toLowerCase().includes(q)
        )
    );
  }, [sharedBooks, sharedSearchQuery]);

  const getOptionalAuthHeaders = async (includeJson = false): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {};
    if (includeJson) {
      headers['Content-Type'] = 'application/json';
    }
    if (user) {
      try {
        const idToken = await user.getIdToken();
        if (idToken) {
          headers.Authorization = `Bearer ${idToken}`;
        }
      } catch {
        // Proceed without token if unavailable
      }
    }
    return headers;
  };

  const fetchSharedBooks = async () => {
    setIsLoadingSharedBooks(true);
    setSharedBooksError('');
    try {
      const headers = await getOptionalAuthHeaders(false);
      const res = await fetch('/api/shared-wordbooks', { headers });
      if (!res.ok) {
        setSharedBooksError('公開単語帳の読み込みに失敗しました。');
        return;
      }
      const data = (await res.json()) as { books?: SharedWordbook[] };
      setSharedBooks(Array.isArray(data.books) ? data.books : []);
    } catch {
      setSharedBooksError('通信エラーが発生しました。');
    } finally {
      setIsLoadingSharedBooks(false);
    }
  };

  const openSharedModal = (initialTab: 'browse' | 'publish' = 'browse') => {
    setSharedModalTab(initialTab);
    setSharedBooksError('');
    setSharedBooksNotice('');
    setPublishBookError('');
    setPublishReplaceBookId('');
    setSelectedPublishWordIds(new Set(personalCustomWords.map((w) => w.id)));
    setIsSharedModalOpen(true);
    void fetchSharedBooks();
  };

  const togglePublishWordSelection = (wordId: number) => {
    setSelectedPublishWordIds((prev) => {
      const next = new Set(prev);
      if (next.has(wordId)) {
        next.delete(wordId);
      } else {
        next.add(wordId);
      }
      return next;
    });
  };

  const handleToggleAllPublishWords = () => {
    if (selectedPublishWordIds.size === personalCustomWords.length) {
      setSelectedPublishWordIds(new Set());
    } else {
      setSelectedPublishWordIds(new Set(personalCustomWords.map((w) => w.id)));
    }
  };

  const handleSelectReplaceBook = (bookId: string) => {
    setPublishReplaceBookId(bookId);
    setPublishBookError('');
    if (!bookId) return;
    const found = myPublishedBooks.find((b) => b.id === bookId);
    if (found) {
      setPublishTitle(found.title);
      setPublishDescription(found.description);
    }
  };

  const handlePublishWordbook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isPublishingBook) return;
    setPublishBookError('');

    const cleanTitle = publishTitle.trim();
    if (!cleanTitle) {
      setPublishBookError('公開する単語帳のタイトルを入力してください。');
      return;
    }

    const selectedWords = personalCustomWords.filter((w) => selectedPublishWordIds.has(w.id));
    if (selectedWords.length === 0) {
      setPublishBookError('公開する単語を1語以上選択してください。');
      return;
    }

    setIsPublishingBook(true);
    try {
      const headers = await getOptionalAuthHeaders(true);
      const res = await fetch('/api/shared-wordbooks', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: cleanTitle,
          description: publishDescription.trim(),
          authorName: publishAuthorName.trim(),
          replaceBookId: publishReplaceBookId || undefined,
          words: selectedWords.slice(0, 500).map((w) => ({
            word: w.word,
            meaning: w.meaning,
            partOfSpeech: w.partOfSpeech,
            example: w.example,
            exampleTranslation: w.exampleTranslation,
          })),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        book?: SharedWordbook;
        updated?: boolean;
        error?: string;
      };
      if (!res.ok || !data.book) {
        setPublishBookError(
          data.error === 'ACCOUNT_BANNED'
            ? 'このアカウントは現在停止されているため、単語帳を公開できません。'
            : data.error === 'PUBLISH_RATE_LIMITED'
              ? '公開回数の上限に達しました。しばらく待ってから再度お試しください。'
              : '単語帳の公開に失敗しました。内容を確認してください。'
        );
        return;
      }

      const published = data.book;
      setSharedBooks((prev) => {
        const filtered = prev.filter((b) => b.id !== published.id);
        return [published, ...filtered];
      });
      setPublishTitle('');
      setPublishDescription('');
      setPublishReplaceBookId('');
      setSharedSearchQuery('');
      setExpandedSharedBookId(published.id);
      setSharedModalTab('browse');
      setSharedBooksNotice(
        data.updated
          ? `「${published.title}」を更新しました（${published.wordCount}語）。`
          : `「${published.title}」を公開しました（${published.wordCount}語）！`
      );
    } catch {
      setPublishBookError('通信エラーが発生しました。もう一度お試しください。');
    } finally {
      setIsPublishingBook(false);
    }
  };

  const handleImportSharedBook = async (book: SharedWordbook) => {
    if (importingBookId) return;
    setImportingBookId(book.id);
    setSharedBooksError('');
    try {
      const payload = book.words.map((w) => ({
        word: w.word,
        meaning: w.meaning,
        partOfSpeech: POS_CHOICE_SET.has(w.partOfSpeech) ? w.partOfSpeech : 'その他',
        example: w.example || '',
        exampleTranslation: w.exampleTranslation || '',
      }));

      let addedCount = 0;
      let skippedDuplicates = 0;
      if (onAddWordsBatch) {
        const result = onAddWordsBatch(payload);
        addedCount = result.added.length;
        skippedDuplicates = result.skippedDuplicates;
      } else if (onAddWord) {
        for (const item of payload) {
          onAddWord(item);
          addedCount += 1;
        }
      }

      try {
        const res = await fetch(`/api/shared-wordbooks/${encodeURIComponent(book.id)}/import`, {
          method: 'POST',
        });
        if (res.ok) {
          const data = (await res.json()) as { importCount?: number };
          if (typeof data.importCount === 'number') {
            setSharedBooks((prev) =>
              prev.map((b) => (b.id === book.id ? { ...b, importCount: data.importCount! } : b))
            );
          }
        }
      } catch {
        // Non-blocking import counter update
      }

      if (addedCount === 0 && skippedDuplicates > 0) {
        setBulkNotice(
          `「${book.title}」の単語はすでに自分の単語帳にすべて登録済みでした（重複${skippedDuplicates}件）。`
        );
      } else if (skippedDuplicates > 0) {
        setBulkNotice(
          `「${book.title}」から${addedCount}語を自分の単語帳に取り込みました（重複${skippedDuplicates}件をスキップ）。`
        );
      } else {
        setBulkNotice(`「${book.title}」から${addedCount}語を自分の単語帳に取り込みました！`);
      }

      setIsSharedModalOpen(false);
      setActiveChapter('5');
      setSearchQuery('');
      setActivePosFilter('all');
      setShowFavoritesOnly(false);
    } finally {
      setImportingBookId(null);
    }
  };

  const handleDeleteOwnSharedBook = async (book: SharedWordbook) => {
    if (deletingSharedBookId) return;
    setDeletingSharedBookId(book.id);
    setSharedBooksError('');
    try {
      const headers = await getOptionalAuthHeaders(false);
      const res = await fetch(`/api/shared-wordbooks/${encodeURIComponent(book.id)}`, {
        method: 'DELETE',
        headers,
      });
      if (!res.ok) {
        setSharedBooksError('公開停止に失敗しました。ログイン状態を確認してください。');
        return;
      }
      setSharedBooks((prev) => prev.filter((b) => b.id !== book.id));
      if (expandedSharedBookId === book.id) {
        setExpandedSharedBookId(null);
      }
      setSharedBooksNotice(`「${book.title}」の公開を停止しました。`);
    } catch {
      setSharedBooksError('通信エラーが発生しました。');
    } finally {
      setDeletingSharedBookId(null);
    }
  };

  const currentStageLabel = stageOptions.find((s) => s.value === activeChapter)?.label || 'Stage 1';
  const currentPosLabel = posOptions.find((p) => p.value === activePosFilter)?.label || t.allWords;
  const isMobileCardCompact = isMobileViewport && viewMode === 'cards' && !mobileCardFiltersOpen;
  const mobileGlideTransition = { duration: 0.25, ease: [0.22, 1, 0.36, 1] as const };
  const mobileChipBase =
    'inline-flex items-center justify-center rounded-full border border-slate-900/10 dark:border-white/18 bg-white/92 dark:bg-[#243247]/92 text-slate-800 dark:text-slate-100 font-semibold shadow-xs active:scale-[0.97] transition-transform duration-100 cursor-pointer select-none whitespace-nowrap shrink-0';

  return (
    <div
      className={`max-w-5xl mx-auto px-3 sm:px-4 overflow-x-clip ${
        viewMode === 'cards' ? 'pt-1.5 pb-1 sm:py-4 space-y-2 sm:space-y-4' : 'py-4 space-y-4 sm:space-y-5'
      }`}
    >
      {isMobileViewport ? (
        /* Lightweight Mobile Liquid Glass Dock — only the 2 shared controls glide via GPU transform */
        <LayoutGroup id="mobile-wordbook-dock">
          <div className={`relative ${isMobileCardCompact ? 'p-0' : 'p-3.5'}`}>
            {/* Static-blur frosted backdrop sheet that toggles via GPU opacity only (no scale/reflow) */}
            <div
              aria-hidden
              className={`pointer-events-none absolute inset-0 rounded-[24px] border border-slate-900/8 dark:border-white/20 bg-white/90 dark:bg-[#1e293b]/88 shadow-[0_6px_20px_rgba(15,23,42,0.07)] dark:shadow-[0_8px_22px_rgba(0,0,0,0.3)] transition-opacity duration-[188ms] ease-out ${
                isMobileCardCompact ? 'opacity-0' : 'opacity-100'
              }`}
            />

            <div className="relative z-10 flex flex-wrap items-center gap-2">
              {searchOpen && !isMobileCardCompact && (
                <motion.div
                  key="mobile-search-expanded"
                  initial={{ opacity: 0.7, x: -6, clipPath: 'inset(0 78% 0 0 round 999px)' }}
                  animate={{
                    opacity: 1,
                    x: 0,
                    clipPath: 'inset(0 0% 0 0 round 999px)',
                    transitionEnd: { clipPath: 'none' },
                  }}
                  transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                  onAnimationComplete={() => {
                    searchInputRef.current?.closest('[data-glass-host]')?.dispatchEvent(new Event('glass-measure'));
                  }}
                  style={{ order: 1 }}
                  className="basis-full flex items-center gap-2 min-w-0"
                >
                  <div className="relative flex-1 min-w-0">
                    <GlassInput
                      ref={searchInputRef}
                      id="wordbook-search-input"
                      type="search"
                      size="md"
                      autoFocus
                      value={searchQuery}
                      onValueChange={(next) => setSearchQuery(next)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          handleCloseSearch();
                        }
                      }}
                      onBlur={(e) => {
                        const host = e.currentTarget.closest('[data-glass-host]');
                        if (host && e.relatedTarget instanceof Node && host.contains(e.relatedTarget)) {
                          return;
                        }
                        if (searchQuery.trim().length === 0) {
                          window.setTimeout(() => {
                            setIsSearchExpanded(false);
                          }, 120);
                        }
                      }}
                      start={<Search className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA]" />}
                      clearable
                      clearLabel="検索語をクリア"
                      tint={0.86}
                      blur={10}
                      placeholder={t.searchPlaceholder}
                      className="w-full min-w-0 shrink!"
                      inputClassName="text-slate-900 dark:text-white font-semibold"
                      autoComplete="off"
                      enterKeyHint="search"
                    />
                    <span
                      aria-hidden
                      className="pointer-events-none absolute inset-0 overflow-hidden rounded-full"
                    >
                      <span className="animate-glass-sheen absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/55 dark:via-white/25 to-transparent" />
                    </span>
                  </div>
                  <GlassButton
                    id="wordbook-search-close-btn"
                    type="button"
                    size="md"
                    material="clear"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={handleCloseSearch}
                    className="shrink-0 px-3.5! text-xs"
                  >
                    閉じる
                  </GlassButton>
                </motion.div>
              )}

              {!searchOpen && !isMobileCardCompact && (
                <button
                  id="wordbook-search-expand-btn"
                  type="button"
                  onClick={handleOpenSearch}
                  aria-label="単語を検索"
                  title="単語を検索"
                  style={{ order: 1 }}
                  className={`${mobileChipBase} w-10 h-10 p-0`}
                >
                  <Search className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA]" />
                </button>
              )}

              {!(searchOpen && !isMobileCardCompact) && (
                <motion.div
                  key="mobile-view-tabs"
                  layout="position"
                  transition={mobileGlideTransition}
                  style={{ order: 2 }}
                  className={`shrink-0 ${isMobileCardCompact ? 'ml-auto' : ''}`}
                >
                  <GlassTabs<'list' | 'cards'>
                    aria-label="表示モード"
                    value={viewMode}
                    onValueChange={handleViewModeChange}
                    size="sm"
                    className="shrink-0"
                    itemClassName="px-2.5! text-xs whitespace-nowrap"
                    options={[
                      {
                        value: 'list',
                        label: '一覧',
                        icon: <List className="w-3.5 h-3.5 shrink-0" />,
                      },
                      {
                        value: 'cards',
                        label: 'カード',
                        icon: <Layers className="w-3.5 h-3.5 shrink-0" />,
                      },
                    ]}
                  />
                </motion.div>
              )}

              {!searchOpen && !isMobileCardCompact && (onAddWord || onAddWordsBatch) && (
                <button
                  id="open-add-word-modal-btn"
                  type="button"
                  onClick={handleOpenAddModal}
                  style={{ order: 3 }}
                  className="ml-auto shrink-0 inline-flex items-center justify-center gap-1.5 h-10 px-3.5 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] text-white text-xs font-semibold shadow-xs active:scale-[0.97] transition-transform duration-100 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-4 h-4 shrink-0" />
                  <span>追加</span>
                </button>
              )}

              {!isMobileCardCompact && (
                <div
                  aria-hidden
                  style={{ order: 4 }}
                  className="basis-full h-0 -my-1 pointer-events-none"
                />
              )}

              {/* Shared Stage selector / compact card filter toggle — glides smoothly via GPU transform */}
              <motion.div
                key="mobile-stage-control"
                layout="position"
                transition={mobileGlideTransition}
                style={{ order: isMobileCardCompact ? 1 : 5 }}
                className="flex-1 min-w-0"
              >
                {isMobileCardCompact ? (
                  <button
                    type="button"
                    id="mobile-card-filter-toggle-btn"
                    onClick={() => setMobileCardFiltersOpen(true)}
                    className="w-full min-w-0 h-9 px-3 rounded-full bg-white/92 dark:bg-[#243247]/92 border border-black/10 dark:border-white/18 shadow-xs flex items-center justify-between gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100 active:scale-[0.98] transition-transform duration-100 cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                      <SlidersHorizontal className="w-3.5 h-3.5 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
                      <span className="truncate">
                        {currentStageLabel}
                        {activePosFilter !== 'all' ? ` · ${currentPosLabel}` : ''}
                        {showFavoritesOnly ? ' · ★' : ''}
                      </span>
                    </span>
                    <ChevronDown className="w-3.5 h-3.5 opacity-70 shrink-0" />
                  </button>
                ) : (
                  <GlassDropdownMenu>
                    <GlassDropdownMenuTrigger className="w-full min-w-0 justify-between px-2.5! text-xs h-10 bg-white/92! dark:bg-[#243247]/92!">
                      <span className="truncate">{currentStageLabel}</span>
                      <ChevronDown className="w-3.5 h-3.5 opacity-70 shrink-0" />
                    </GlassDropdownMenuTrigger>
                    <GlassDropdownMenuContent align="start">
                      {stageOptions.map((opt) => (
                        <GlassDropdownMenuItem
                          key={opt.value}
                          onSelect={() => {
                            setActiveChapter(opt.value);
                            setSearchQuery('');
                          }}
                          className="justify-between"
                        >
                          <span>{opt.label}</span>
                          {activeChapter === opt.value && <Check className="w-4 h-4 text-[#007AFF]" />}
                        </GlassDropdownMenuItem>
                      ))}
                    </GlassDropdownMenuContent>
                  </GlassDropdownMenu>
                )}
              </motion.div>

              {!isMobileCardCompact && (
                <div style={{ order: 6 }} className="shrink-0">
                  <GlassDropdownMenu>
                    <GlassDropdownMenuTrigger className="justify-between px-2.5! text-xs shrink-0 max-w-[7rem] h-10 bg-white/92! dark:bg-[#243247]/92!">
                      <span className="truncate max-w-[4.75rem]">{currentPosLabel}</span>
                      <ChevronDown className="w-3.5 h-3.5 opacity-70 shrink-0" />
                    </GlassDropdownMenuTrigger>
                    <GlassDropdownMenuContent align="end">
                      {posOptions.map((opt) => (
                        <GlassDropdownMenuItem
                          key={opt.value}
                          onSelect={() => setActivePosFilter(opt.value)}
                          className="justify-between"
                        >
                          <span>{opt.label}</span>
                          {activePosFilter === opt.value && <Check className="w-4 h-4 text-[#007AFF]" />}
                        </GlassDropdownMenuItem>
                      ))}
                    </GlassDropdownMenuContent>
                  </GlassDropdownMenu>
                </div>
              )}

              {!isMobileCardCompact && (
                <button
                  id="favorites-only-toggle-mobile"
                  type="button"
                  onClick={() => setShowFavoritesOnly(!showFavoritesOnly)}
                  style={{ order: 7 }}
                  className={`h-10 px-2.5 rounded-full inline-flex items-center justify-center gap-1 text-xs font-semibold shrink-0 whitespace-nowrap active:scale-[0.97] transition-transform duration-100 cursor-pointer ${
                    showFavoritesOnly
                      ? 'bg-amber-500 text-white border border-amber-500 shadow-xs'
                      : 'bg-white/92 dark:bg-[#243247]/92 text-slate-800 dark:text-slate-100 border border-slate-900/10 dark:border-white/18 shadow-xs'
                  }`}
                >
                  <Star className={`w-3.5 h-3.5 shrink-0 ${showFavoritesOnly ? 'fill-white' : 'text-amber-500 fill-amber-500'}`} />
                  <span>{stats.favoriteWordIds?.length || 0}</span>
                </button>
              )}

              {!isMobileCardCompact && (
                <div
                  style={{ order: 8 }}
                  className="basis-full space-y-2 pt-1.5 border-t border-slate-900/8 dark:border-white/10"
                >
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      id="open-shared-wordbooks-mobile-btn"
                      type="button"
                      onClick={() => openSharedModal('browse')}
                      className={`${mobileChipBase} w-full h-8 gap-1.5 px-2 text-xs text-slate-700 dark:text-slate-200`}
                    >
                      <Globe className="w-3.5 h-3.5 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
                      <span>みんなの単語帳</span>
                    </button>
                    <button
                      id="open-feedback-modal-mobile-btn"
                      type="button"
                      onClick={() => openFeedbackModal('add_word', null)}
                      className={`${mobileChipBase} w-full h-8 gap-1.5 px-2 text-xs text-slate-700 dark:text-slate-200`}
                    >
                      <Flag className="w-3.5 h-3.5 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
                      <span>提案・指摘</span>
                    </button>
                  </div>

                  {viewMode === 'cards' && mobileCardFiltersOpen && (
                    <button
                      type="button"
                      id="mobile-card-filter-collapse-btn"
                      onClick={() => setMobileCardFiltersOpen(false)}
                      className="w-full h-8 rounded-full bg-slate-900/6 dark:bg-white/10 active:bg-slate-900/12 dark:active:bg-white/15 flex items-center justify-center gap-1 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer"
                    >
                      <ChevronUp className="w-3.5 h-3.5" />
                      <span>フィルターを折りたたむ</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </LayoutGroup>
      ) : (
        /* Desktop Floating Liquid Glass Search & Filter Dock */
        <GlassCard className="rounded-[24px] p-5 space-y-3.5">
        <div className="flex items-center gap-2 min-h-10">
          {searchOpen ? (
            <motion.div
              key="search-expanded"
              initial={{ opacity: 0.7, x: -6, clipPath: 'inset(0 82% 0 0 round 999px)' }}
              animate={{
                opacity: 1,
                x: 0,
                clipPath: 'inset(0 0% 0 0 round 999px)',
                transitionEnd: { clipPath: 'none' },
              }}
              transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
              onAnimationComplete={() => {
                searchInputRef.current?.closest('[data-glass-host]')?.dispatchEvent(new Event('glass-measure'));
              }}
              className="flex-1 min-w-0 flex items-center gap-2"
            >
              <div className="relative flex-1 min-w-0">
                <GlassInput
                  ref={searchInputRef}
                  id="wordbook-search-input"
                  type="search"
                  size="md"
                  autoFocus
                  value={searchQuery}
                  onValueChange={(next) => setSearchQuery(next)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      handleCloseSearch();
                    }
                  }}
                  onBlur={(e) => {
                    const host = e.currentTarget.closest('[data-glass-host]');
                    if (host && e.relatedTarget instanceof Node && host.contains(e.relatedTarget)) {
                      return;
                    }
                    if (searchQuery.trim().length === 0) {
                      window.setTimeout(() => {
                        setIsSearchExpanded(false);
                      }, 120);
                    }
                  }}
                  start={<Search className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA]" />}
                  clearable
                  clearLabel="検索語をクリア"
                  tint={0.86}
                  blur={10}
                  placeholder={t.searchPlaceholder}
                  className="w-full min-w-0 shrink!"
                  inputClassName="text-slate-900 dark:text-white font-semibold"
                  autoComplete="off"
                  enterKeyHint="search"
                />
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-0 overflow-hidden rounded-full"
                >
                  <span className="animate-glass-sheen absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/55 dark:via-white/25 to-transparent" />
                </span>
              </div>
              <GlassButton
                id="wordbook-search-close-btn"
                type="button"
                size="md"
                material="clear"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleCloseSearch}
                className="shrink-0 px-3.5! text-xs sm:text-sm"
              >
                閉じる
              </GlassButton>
            </motion.div>
            ) : (
              <motion.div
                key="search-collapsed"
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -6 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                className="w-full flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <GlassButton
                    id="wordbook-search-expand-btn"
                    type="button"
                    size="md"
                    material="clear"
                    onClick={handleOpenSearch}
                    aria-label="単語を検索"
                    title="単語を検索 (/)"
                    className="w-10! h-10! p-0! gap-0! shrink-0 rounded-full"
                  >
                    <Search className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA]" />
                  </GlassButton>

                  <GlassTabs<'list' | 'cards'>
                    aria-label="表示モード"
                    value={viewMode}
                    onValueChange={handleViewModeChange}
                    size="sm"
                    className="shrink-0"
                    itemClassName="!px-3 sm:!px-3.5 text-xs whitespace-nowrap"
                    options={[
                      {
                        value: 'list',
                        label: '一覧',
                        icon: <List className="w-3.5 h-3.5 shrink-0" />,
                      },
                      {
                        value: 'cards',
                        label: 'カード',
                        icon: <Layers className="w-3.5 h-3.5 shrink-0" />,
                      },
                    ]}
                  />
                </div>

                {(onAddWord || onAddWordsBatch) && (
                  <GlassButton
                    id="open-add-word-modal-btn"
                    material="tinted"
                    size="md"
                    onClick={handleOpenAddModal}
                    icon={<Plus className="w-4 h-4" />}
                    iconPosition="start"
                    className="bg-[#007AFF] dark:bg-[#0A84FF] text-white shrink-0 whitespace-nowrap !px-3.5 sm:!px-4 text-xs sm:text-sm"
                  >
                    <span className="hidden sm:inline">{t.addWordBtn}</span>
                    <span className="sm:hidden">追加</span>
                  </GlassButton>
                )}
              </motion.div>
            )}
        </div>

        {/* Desktop Stage Tabs with sliding GlassLens */}
        <div className="hidden sm:block overflow-x-auto pb-0.5 [scrollbar-width:none]">
          <GlassTabs
            aria-label="Stage selector"
            value={activeChapter}
            onValueChange={(val) => {
              setActiveChapter(val);
              setSearchQuery('');
            }}
            size="md"
            className="w-full grid grid-cols-5"
            itemClassName="min-w-0 px-2 text-xs"
            options={stageOptions}
          />
        </div>

        {/* Desktop Part of Speech Tabs, Shared Wordbooks, Feedback & Favorites Toggle */}
        <div className="hidden sm:flex items-center justify-between gap-2.5 pt-2 border-t border-slate-900/10 dark:border-white/10">
          <GlassTabs
            aria-label="Part of speech filter"
            value={activePosFilter}
            onValueChange={setActivePosFilter}
            size="sm"
            options={posOptions}
          />

          <div className="flex items-center gap-1.5 shrink-0">
            <GlassButton
              id="open-shared-wordbooks-btn"
              size="sm"
              material="clear"
              onClick={() => openSharedModal('browse')}
              icon={<Globe className="w-3.5 h-3.5 text-[#007AFF] dark:text-[#60A5FA]" />}
              iconPosition="start"
              className="whitespace-nowrap shrink-0 text-slate-700 dark:text-slate-200"
            >
              みんなの単語帳
            </GlassButton>

            <GlassButton
              id="open-feedback-modal-btn"
              size="sm"
              material="clear"
              onClick={() => openFeedbackModal('add_word', null)}
              icon={<Flag className="w-3.5 h-3.5 text-[#007AFF] dark:text-[#60A5FA]" />}
              iconPosition="start"
              className="whitespace-nowrap shrink-0 text-slate-700 dark:text-slate-200"
            >
              提案・指摘
            </GlassButton>

            <GlassButton
              id="favorites-only-toggle"
              size="sm"
              material={showFavoritesOnly ? 'tinted' : 'clear'}
              onClick={() => setShowFavoritesOnly(!showFavoritesOnly)}
              icon={<Star className={`w-3.5 h-3.5 ${showFavoritesOnly ? 'fill-white' : 'text-amber-500 fill-amber-500'}`} />}
              iconPosition="start"
              className={`whitespace-nowrap shrink-0 ${
                showFavoritesOnly ? 'bg-amber-500 text-white' : ''
              }`}
            >
              お気に入り ({stats.favoriteWordIds?.length || 0})
            </GlassButton>
          </div>
        </div>
      </GlassCard>
      )}

      {viewMode === 'cards' ? (
        <motion.div
          key="view-cards"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
        >
          <FlashcardDeck
            words={filteredWords}
            filterKey={`${activeChapter}|${activePosFilter}|${searchQuery.trim()}|${showFavoritesOnly ? 'fav' : 'all'}`}
            stats={stats}
            globalWordStats={globalWordStats}
            audioSpeed={audioSpeed}
            isActive={isActive && viewMode === 'cards'}
            onSetFavorite={handleSetFavoriteSafe}
            onTrackWordView={onTrackWordView}
            onReviewCard={onFlashcardReview}
            onUpdateCustomWord={onUpdateCustomWord}
            onDeleteCustomWord={onDeleteCustomWord}
            onExitToList={() => handleViewModeChange('list')}
            onSessionFlush={onFlushSync}
          />
        </motion.div>
      ) : (
        <motion.div
          key="view-list"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          className="space-y-5"
        >
      {bulkNotice && (
        <GlassCard className="rounded-2xl px-4 py-3 flex items-center justify-between gap-3 border border-emerald-500/30 bg-emerald-500/10 dark:bg-emerald-500/15">
          <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{bulkNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setBulkNotice('')}
            className="p-1 rounded-full text-emerald-700/70 dark:text-emerald-300/70 hover:text-emerald-900 dark:hover:text-white cursor-pointer"
            aria-label="閉じる"
          >
            <X className="w-4 h-4" />
          </button>
        </GlassCard>
      )}

      {activeChapter === '5' && !searchQuery.trim() && (
        <GlassCard className="rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border border-[#007AFF]/20 bg-[#007AFF]/[0.05] dark:bg-[#0A84FF]/[0.08]">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <Share2 className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA] shrink-0 mt-0.5 sm:mt-0" />
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                {personalCustomWords.length > 0
                  ? `自分の追加単語（${personalCustomWords.length}語）をまとめて公開できます`
                  : '他のユーザーが公開した単語帳を自分の単語帳に取り入れられます'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                作成した単語セットの共有や、公開中の単語帳のインポートに対応しています。
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <GlassButton
              id="stage5-browse-shared-btn"
              size="sm"
              material="clear"
              onClick={() => openSharedModal('browse')}
              icon={<Globe className="w-3.5 h-3.5" />}
              iconPosition="start"
              className="text-xs whitespace-nowrap"
            >
              みんなの単語帳
            </GlassButton>
            {personalCustomWords.length > 0 && (
              <GlassButton
                id="stage5-publish-wordbook-btn"
                size="sm"
                material="tinted"
                onClick={() => openSharedModal('publish')}
                icon={<Share2 className="w-3.5 h-3.5" />}
                iconPosition="start"
                className="text-xs whitespace-nowrap bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                まとめて公開
              </GlassButton>
            )}
          </div>
        </GlassCard>
      )}

      {/* Main Words Grid */}
      {filteredWords.length === 0 ? (
        <GlassCard className="text-center py-14 px-4 space-y-4">
          <BookOpenCheck className="w-12 h-12 text-slate-400 dark:text-slate-500 mx-auto" />
          <p className="text-slate-600 dark:text-slate-300 font-medium text-sm">
            {activeChapter === '5' && !searchQuery.trim() && customWordsCount === 0
              ? 'まだ追加された単語がありません。右上の「単語を追加」から登録できます。'
              : '一致する単語が見つかりませんでした。'}
          </p>
          {activeChapter === '5' && !searchQuery.trim() && customWordsCount === 0 && (onAddWord || onAddWordsBatch) && (
            <div className="flex justify-center">
              <GlassButton
                material="tinted"
                size="md"
                onClick={handleOpenAddModal}
                icon={<Plus className="w-4 h-4" />}
                iconPosition="start"
                className="bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                {t.addWordBtn}
              </GlassButton>
            </div>
          )}
        </GlassCard>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {displayedWords.map((w) => {
              const prog = getWordProgressStats(w.id);
              const needsReview = prog.incorrect > prog.correct;
              const isFavorited = favoriteSet.has(w.id);
              const isPersonalCustomWord = w.id >= 10001;
              const isSharedAddedWord = w.id >= 5001 && w.id < 10000;
              const globalStat =
                !isPersonalCustomWord && globalWordStats ? globalWordStats[String(w.id)] : undefined;

              return (
                <div
                  key={w.id}
                  id={`word-card-${w.id}`}
                  onClick={() => handleWordSelect(w)}
                  className="wordbook-card-surface group relative flex flex-col justify-between p-4 rounded-2xl backdrop-blur-md bg-white/75 dark:bg-white/[0.07] border border-black/[0.08] dark:border-white/15 hover:border-[#007AFF]/60 dark:hover:border-[#60A5FA]/60 hover:shadow-md transition-all duration-200 cursor-pointer min-w-0 [content-visibility:auto] [contain-intrinsic-size:auto_165px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums min-w-0">
                      <span className="font-mono">
                        {isPersonalCustomWord ? '追加' : isSharedAddedWord ? '承認追加' : `No. ${w.id}`}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="text-[#007AFF] dark:text-[#60A5FA] truncate">{w.partOfSpeech}</span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {needsReview && (
                        <span className="text-[10px] font-bold text-rose-600 dark:text-rose-400 inline-flex items-center gap-0.5">
                          <AlertCircle className="w-3 h-3" />
                          復習
                        </span>
                      )}

                      {isPersonalCustomWord && onUpdateCustomWord && (
                        <button
                          type="button"
                          id={`edit-custom-word-${w.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditWordModal(w);
                          }}
                          className="p-1 rounded-md text-slate-400 dark:text-slate-500 hover:text-[#007AFF] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                          title="追加した単語を編集"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      )}

                      {isPersonalCustomWord && onDeleteCustomWord && (
                        <button
                          type="button"
                          id={`delete-custom-word-${w.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeleteTargetWord(w);
                          }}
                          className="p-1 rounded-md text-slate-400 dark:text-slate-500 hover:text-rose-500 transition-colors cursor-pointer"
                          title="追加した単語を削除"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}

                      {!isPersonalCustomWord && (
                        <button
                          type="button"
                          id={`report-word-btn-${w.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            openFeedbackModal('meaning_issue', w);
                          }}
                          className="p-1 rounded-md text-slate-400 dark:text-slate-500 hover:text-[#007AFF] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                          title="和訳・品詞などを指摘"
                        >
                          <Flag className="w-3.5 h-3.5" />
                        </button>
                      )}

                      <button
                        type="button"
                        id={`fav-btn-${w.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleFavorite?.(w.id);
                        }}
                        className={`p-1 rounded-md transition-transform hover:scale-110 cursor-pointer ${
                          isFavorited
                            ? 'text-amber-500'
                            : 'text-slate-400 dark:text-slate-500 hover:text-amber-400'
                        }`}
                        title="お気に入りに追加/削除"
                      >
                        <Star className={`w-4 h-4 ${isFavorited ? 'fill-amber-500' : ''}`} />
                      </button>
                    </div>
                  </div>

                  {/* English word */}
                  <div className="my-3 flex items-baseline justify-between gap-2 min-w-0">
                    <span className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white group-hover:text-[#007AFF] dark:group-hover:text-[#60A5FA] transition-colors break-words min-w-0">
                      {w.word}
                    </span>
                    <button
                      type="button"
                      id={`speak-btn-${w.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleTTS(w.word);
                      }}
                      className="p-1.5 rounded-full text-slate-500 dark:text-slate-400 hover:text-[#007AFF] dark:hover:text-[#60A5FA] hover:bg-slate-900/5 dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                      title="音声を再生"
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Japanese meaning */}
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-200 break-words">
                    {w.meaning}
                  </p>

                  {/* Footer summary */}
                  <div className="mt-3.5 pt-2.5 border-t border-slate-900/8 dark:border-white/10 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Eye className="w-3 h-3" />
                      {stats.wordProgress[w.id] ? '学習中' : '未学習'}
                    </span>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 ml-auto">
                      {prog.count > 0 && (
                        <span>
                          自分{' '}
                          <span
                            className={
                              prog.ratio >= 80
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : prog.ratio < 55
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }
                          >
                            {prog.ratio}%
                          </span>{' '}
                          <span className="text-[10px] opacity-75">({prog.correct}/{prog.count})</span>
                        </span>
                      )}
                      {!isPersonalCustomWord && (
                        <span>
                          {globalStat && globalStat.total > 0 ? (
                            <>
                              全体{' '}
                              <span
                                className={
                                  globalStat.accuracy >= 80
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : globalStat.accuracy < 55
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : 'text-[#007AFF] dark:text-[#60A5FA]'
                                }
                              >
                                {globalStat.accuracy}%
                              </span>{' '}
                              <span className="text-[10px] opacity-75">({globalStat.total})</span>
                            </>
                          ) : (
                            <span className="opacity-70">全体: 記録なし</span>
                          )}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {visibleCount < filteredWords.length && (
            <div ref={loadMoreRef} aria-hidden="true" className="h-4 w-full" />
          )}
        </>
      )}
        </motion.div>
      )}

      {/* Add Word Dialog (Single + Bulk + Chrome Built-in AI Translator) */}
      <GlassDialog
        open={isAddModalOpen}
        onOpenChange={(open) => {
          setIsAddModalOpen(open);
          if (!open) {
            resetAddWordForm();
          }
        }}
      >
        <GlassDialogContent
          className={
            addMode === 'bulk'
              ? 'p-4 sm:p-6 max-w-[min(36rem,calc(100%-1.5rem))]!'
              : 'p-4 sm:p-6'
          }
        >
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <GlassDialogTitle className="text-xl font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                {addMode === 'bulk' ? (
                  <ListPlus className="w-5 h-5 text-[#007AFF] dark:text-[#60A5FA]" />
                ) : (
                  <Plus className="w-5 h-5 text-[#007AFF] dark:text-[#60A5FA]" />
                )}
                {t.addWordTitle}
              </GlassDialogTitle>
              <GlassDialogDescription className="mt-0! text-xs font-medium">
                {addMode === 'bulk'
                  ? '1行に1単語（英語・日本語、または「英語, 日本語」）でまとめて追加できます。'
                  : t.addWordDesc}
              </GlassDialogDescription>
            </div>
            <GlassDialogClose
              id="close-add-word-btn"
              variant="quiet"
              className="h-9 w-9 p-0! shrink-0"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </GlassDialogClose>
          </div>

          <GlassTabs
            aria-label="追加モード切替"
            value={addMode}
            onValueChange={(val) => {
              const nextMode = val === 'bulk' ? 'bulk' : 'single';
              cancelPendingTranslation();
              setAddWordError('');
              setAddMode(nextMode);
            }}
            size="sm"
            className="w-full grid grid-cols-2"
            options={[
              { value: 'single', label: '1単語ずつ' },
              { value: 'bulk', label: '一括追加' },
            ]}
          />

          <div className="space-y-3 min-h-0 overflow-y-auto pr-0.5">
            {/* Auto-Translate ON/OFF Switch + Chrome Built-in AI Translator Status */}
            <div className="p-3.5 rounded-2xl bg-slate-900/[0.045] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900 dark:text-white">
                    <Languages className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
                    <span>{t.autoTranslateLabel}</span>
                    <span
                      className={`text-[10px] font-black px-1.5 py-0.5 rounded-full ${
                        autoTranslate
                          ? 'bg-[#007AFF]/15 text-[#007AFF] dark:text-[#60A5FA]'
                          : 'bg-slate-500/15 text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {autoTranslate ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                    {t.autoTranslateDesc}
                  </p>
                </div>
                <Switch
                  checked={autoTranslate}
                  onChange={handleToggleAutoTranslate}
                  label=""
                  color="#007AFF"
                  size="md"
                />
              </div>

              {autoTranslate && (
                <div className="pt-2 border-t border-slate-900/10 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5 min-w-0 text-slate-600 dark:text-slate-300 font-semibold">
                    <Cpu className="w-3.5 h-3.5 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
                    <span className="truncate">
                      {chromeStatus === 'checking' && 'Chrome Built-in AI 確認中...'}
                      {chromeStatus === 'available' && 'Chrome Built-in AI 利用可能（端末内で高速翻訳）'}
                      {chromeStatus === 'downloadable' &&
                        (isPreparingChrome
                          ? `Chrome AI モデル準備中${chromeDownloadProgress !== null ? ` (${chromeDownloadProgress}%)` : '...'}`
                          : 'Chrome Built-in AI 対応（未準備時は辞書・AIで自動翻訳）')}
                      {chromeStatus === 'downloading' &&
                        `Chrome AI モデルダウンロード中${chromeDownloadProgress !== null ? ` (${chromeDownloadProgress}%)` : '...'}`}
                      {(chromeStatus === 'unavailable' || chromeStatus === 'unsupported') &&
                        '翻訳エンジン: 辞書API / サーバーAI（自動連携）'}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {lastEngine && (
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          lastEngine === 'chrome_ai'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : lastEngine === 'dictionary_ai'
                              ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                              : lastEngine === 'local_vocab'
                                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                : 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                        }`}
                      >
                        {lastEngine === 'chrome_ai'
                          ? 'Chrome AI使用'
                          : lastEngine === 'dictionary_ai'
                            ? '辞書API使用'
                            : lastEngine === 'local_vocab'
                              ? '単語帳一致'
                              : 'サーバーAI使用'}
                      </span>
                    )}
                    {chromeStatus === 'downloadable' && (
                      <button
                        type="button"
                        id="prepare-chrome-ai-btn"
                        disabled={isPreparingChrome}
                        onClick={handlePrepareChromeAi}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-[#007AFF] dark:bg-[#0A84FF] text-white hover:opacity-90 disabled:opacity-60 cursor-pointer"
                      >
                        {isPreparingChrome ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Download className="w-3 h-3" />
                        )}
                        モデル準備
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {addMode === 'single' ? (
              <form id="single-add-word-form" onSubmit={handleAddWordSubmit} className="space-y-4">
                {/* English Word Input */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="add-word-en-input"
                      className="text-xs font-bold text-slate-700 dark:text-slate-200"
                    >
                      英語 (English)
                    </label>
                    {translatingDirection === 'ja_to_en' && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#007AFF] dark:text-[#60A5FA]">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        英語に自動翻訳中...
                      </span>
                    )}
                  </div>
                  <input
                    id="add-word-en-input"
                    type="text"
                    maxLength={120}
                    value={englishInput}
                    onChange={(e) => handleEnglishChange(e.target.value)}
                    placeholder="例: persevere / give up"
                    className="w-full px-4 py-2.5 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:ring-2 focus:ring-[#3291FF]"
                  />
                </div>

                {/* Japanese Meaning Input */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="add-word-ja-input"
                      className="text-xs font-bold text-slate-700 dark:text-slate-200"
                    >
                      日本語の意味
                    </label>
                    {translatingDirection === 'en_to_ja' && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#007AFF] dark:text-[#60A5FA]">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        日本語に自動翻訳中...
                      </span>
                    )}
                  </div>
                  <input
                    id="add-word-ja-input"
                    type="text"
                    maxLength={200}
                    value={japaneseInput}
                    onChange={(e) => handleJapaneseChange(e.target.value)}
                    placeholder="例: やり抜く、諦める"
                    className="w-full px-4 py-2.5 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:ring-2 focus:ring-[#3291FF]"
                  />
                </div>

                {/* Part of Speech Selector */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                      {t.partOfSpeech}
                    </span>
                    {autoTranslate && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                        <Sparkles className="w-3 h-3 text-[#007AFF] dark:text-[#60A5FA]" />
                        自動翻訳時に自動選択
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {POS_CHOICES.map((pos) => {
                      const selected = posInput === pos;
                      return (
                        <button
                          key={pos}
                          type="button"
                          onClick={() => {
                            posEditedManuallyRef.current = true;
                            setPosInput(pos);
                          }}
                          className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer border ${
                            selected
                              ? 'bg-[#007AFF] dark:bg-[#0A84FF] text-white border-transparent shadow-sm'
                              : 'bg-slate-900/[0.04] dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 border-slate-900/10 dark:border-white/15 hover:bg-slate-900/[0.08] dark:hover:bg-white/[0.12]'
                          }`}
                        >
                          {pos}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Optional Example Fields */}
                <div className="space-y-2 p-3 rounded-2xl bg-slate-900/[0.03] dark:bg-white/[0.04] border border-slate-900/8 dark:border-white/10">
                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 block">
                    例文 (任意)
                  </span>
                  <input
                    id="add-word-example-input"
                    type="text"
                    maxLength={300}
                    value={exampleInput}
                    onChange={(e) => {
                      exampleEditedManuallyRef.current = true;
                      setExampleInput(e.target.value);
                    }}
                    placeholder="Example sentence (optional)"
                    className="w-full px-3.5 py-2 rounded-xl bg-white/80 dark:bg-white/[0.07] border border-slate-900/10 dark:border-white/15 text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:ring-2 focus:ring-[#3291FF]"
                  />
                  <input
                    id="add-word-example-ja-input"
                    type="text"
                    maxLength={300}
                    value={exampleTranslationInput}
                    onChange={(e) => {
                      exampleEditedManuallyRef.current = true;
                      setExampleTranslationInput(e.target.value);
                    }}
                    placeholder="例文の日本語訳 (任意)"
                    className="w-full px-3.5 py-2 rounded-xl bg-white/80 dark:bg-white/[0.07] border border-slate-900/10 dark:border-white/15 text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:ring-2 focus:ring-[#3291FF]"
                  />
                </div>

                {addWordError && (
                  <p className="text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1.5 px-1">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{addWordError}</span>
                  </p>
                )}

                <GlassDialogFooter className="mx-0!">
                  <GlassDialogClose type="button" className="px-4 text-sm">
                    キャンセル
                  </GlassDialogClose>
                  <GlassButton
                    id="submit-add-word-btn"
                    type="submit"
                    material="tinted"
                    disabled={
                      isSubmittingWord ||
                      (!englishInput.trim() && !japaneseInput.trim())
                    }
                    icon={
                      isSubmittingWord ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Plus className="w-3.5 h-3.5" />
                      )
                    }
                    iconPosition="start"
                    className="!h-12 !px-4 text-sm max-w-full bg-[#007AFF] dark:bg-[#0A84FF] text-white"
                  >
                    {isSubmittingWord ? '追加中...' : '追加する'}
                  </GlassButton>
                </GlassDialogFooter>
              </form>
            ) : (
              <form id="bulk-add-word-form" onSubmit={handleBulkSubmit} className="space-y-3.5">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="bulk-add-words-textarea"
                      className="text-xs font-bold text-slate-700 dark:text-slate-200"
                    >
                      まとめて入力（最大{MAX_BULK_LINES}行 / Excel・スプレッドシート貼り付け対応）
                    </label>
                    <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                      {parsedBulkRows.length} / {MAX_BULK_LINES}行
                    </span>
                  </div>
                  <textarea
                    id="bulk-add-words-textarea"
                    rows={7}
                    maxLength={15000}
                    value={bulkText}
                    onChange={(e) => {
                      setBulkText(e.target.value);
                      setAddWordError('');
                    }}
                    placeholder={
                      'abandon\n持続可能性\npersevere, やり抜く, 動詞\nefficient\t効率的な\t形容詞'
                    }
                    className="w-full px-4 py-3 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs sm:text-sm font-medium leading-relaxed text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:ring-2 focus:ring-[#3291FF] resize-y"
                  />
                  {bulkRawNonEmptyCount > MAX_BULK_LINES && (
                    <p className="text-[11px] font-bold text-amber-600 dark:text-amber-400">
                      1回あたり先頭{MAX_BULK_LINES}行まで処理されます（残りは2回目に追加してください）。
                    </p>
                  )}
                </div>

                {/* Live Parsed Summary Badges */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded-full bg-slate-900/[0.06] dark:bg-white/10 font-bold text-slate-700 dark:text-slate-200 tabular-nums">
                      入力 {parsedBulkRows.length}件
                    </span>
                    {bulkPendingCount > 0 && (
                      <span
                        className={`px-2 py-0.5 rounded-full font-bold tabular-nums ${
                          autoTranslate
                            ? 'bg-[#007AFF]/15 text-[#007AFF] dark:text-[#60A5FA]'
                            : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {autoTranslate
                          ? `翻訳対象 ${bulkPendingCount}件`
                          : `片側のみ ${bulkPendingCount}件（手動補完が必要）`}
                      </span>
                    )}
                    {parsedBulkRows.length - bulkPendingCount > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold tabular-nums">
                        ペア入力済み {parsedBulkRows.length - bulkPendingCount}件
                      </span>
                    )}
                  </div>

                  {autoTranslate && bulkPendingCount > 0 && (
                    <button
                      type="button"
                      id="bulk-preview-translate-btn"
                      disabled={isBulkTranslating || isBulkSubmitting}
                      onClick={handleBulkPreviewTranslate}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-900/[0.07] dark:bg-white/12 text-slate-800 dark:text-white hover:bg-slate-900/[0.12] dark:hover:bg-white/20 disabled:opacity-50 cursor-pointer"
                    >
                      {isBulkTranslating ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Languages className="w-3 h-3 text-[#007AFF] dark:text-[#60A5FA]" />
                      )}
                      先に翻訳して確認
                    </button>
                  )}
                </div>

                {/* Progress Indicator */}
                {bulkProgress && bulkProgress.total > 0 && (
                  <div className="p-2.5 rounded-xl bg-[#007AFF]/10 dark:bg-[#0A84FF]/15 border border-[#007AFF]/20 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-bold text-[#007AFF] dark:text-[#60A5FA] tabular-nums">
                      <span className="inline-flex items-center gap-1.5">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        翻訳中...
                      </span>
                      <span>
                        {bulkProgress.completed} / {bulkProgress.total}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-900/10 dark:bg-white/10 overflow-hidden">
                      <div
                        className="h-full bg-[#007AFF] dark:bg-[#0A84FF] transition-all duration-200"
                        style={{
                          width: `${Math.round((bulkProgress.completed / bulkProgress.total) * 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {addWordError && (
                  <p className="text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1.5 px-1">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{addWordError}</span>
                  </p>
                )}

                <GlassDialogFooter className="mx-0!">
                  <GlassDialogClose type="button" className="px-4 text-sm">
                    キャンセル
                  </GlassDialogClose>
                  <GlassButton
                    id="submit-bulk-add-words-btn"
                    type="submit"
                    material="tinted"
                    disabled={
                      isBulkSubmitting ||
                      isBulkTranslating ||
                      parsedBulkRows.length === 0
                    }
                    icon={
                      isBulkSubmitting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ListPlus className="w-3.5 h-3.5" />
                      )
                    }
                    iconPosition="start"
                    className="!h-12 !px-4 text-xs sm:text-sm max-w-full bg-[#007AFF] dark:bg-[#0A84FF] text-white"
                  >
                    {isBulkSubmitting
                      ? bulkProgress
                        ? `翻訳中 (${bulkProgress.completed}/${bulkProgress.total})`
                        : '追加中...'
                      : `まとめて追加 (${parsedBulkRows.length}件)`}
                  </GlassButton>
                </GlassDialogFooter>
              </form>
            )}
          </div>
        </GlassDialogContent>
      </GlassDialog>

      {/* Delete Custom Word Confirmation Dialog */}
      <GlassDialog
        alert
        open={!!deleteTargetWord}
        onOpenChange={(open) => {
          if (!open) setDeleteTargetWord(null);
        }}
      >
        <GlassDialogContent>
          <GlassDialogIcon className="text-rose-600 dark:text-rose-400">
            <Trash2 />
          </GlassDialogIcon>
          <GlassDialogTitle>追加した単語を削除しますか？</GlassDialogTitle>
          <GlassDialogDescription>
            {deleteTargetWord
              ? `「${deleteTargetWord.word}（${deleteTargetWord.meaning}）」を単語帳から削除します。`
              : ''}
          </GlassDialogDescription>
          <GlassDialogFooter>
            <GlassDialogClose>キャンセル</GlassDialogClose>
            <GlassDialogClose
              id="confirm-delete-custom-word-btn"
              variant="destructive"
              onClick={handleConfirmDeleteWord}
            >
              削除する
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassDialogContent>
      </GlassDialog>

      {/* Liquid Glass Word Inspector Dialog */}
      <GlassDialog
        open={!!selectedWord}
        onOpenChange={(open) => {
          if (!open) setSelectedWord(null);
        }}
      >
        {selectedWord && (() => {
          const prog = getWordProgressStats(selectedWord.id);
          const isFav = stats.favoriteWordIds?.includes(selectedWord.id);
          const isPersonalCustomWord = selectedWord.id >= 10001;
          const isSharedAddedWord = selectedWord.id >= 5001 && selectedWord.id < 10000;

          return (
            <GlassDialogContent className="p-4 sm:p-6">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono font-semibold text-slate-500 dark:text-slate-400 tabular-nums min-w-0 truncate">
                    {isPersonalCustomWord
                      ? `${t.addedWordsTab} · ${selectedWord.partOfSpeech}`
                      : isSharedAddedWord
                        ? `承認追加 (${selectedWord.chapter === 5 ? t.addedWordsTab : `Stage ${selectedWord.chapter}`}) · ${selectedWord.partOfSpeech}`
                        : `No. ${selectedWord.id} · Stage ${selectedWord.chapter} · ${selectedWord.partOfSpeech}`}
                  </span>

                  <div className="flex items-center gap-0.5 shrink-0">
                    {isPersonalCustomWord && onUpdateCustomWord && (
                      <button
                        type="button"
                        id="modal-edit-custom-word-btn"
                        onClick={() => openEditWordModal(selectedWord)}
                        className="p-1.5 rounded-full text-slate-400 dark:text-slate-500 hover:text-[#007AFF] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                        title="編集"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                    )}
                    {isPersonalCustomWord && onDeleteCustomWord && (
                      <button
                        type="button"
                        id="modal-delete-custom-word-btn"
                        onClick={() => setDeleteTargetWord(selectedWord)}
                        className="p-1.5 rounded-full text-slate-400 dark:text-slate-500 hover:text-rose-500 transition-colors cursor-pointer"
                        title="削除"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                    {!isPersonalCustomWord && (
                      <button
                        type="button"
                        id="modal-report-word-btn"
                        onClick={() => {
                          const target = selectedWord;
                          setSelectedWord(null);
                          openFeedbackModal('meaning_issue', target);
                        }}
                        className="p-1.5 rounded-full text-slate-400 dark:text-slate-500 hover:text-[#007AFF] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                        title="和訳・品詞などを指摘"
                      >
                        <Flag className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      id="modal-fav-btn"
                      onClick={() => onToggleFavorite?.(selectedWord.id)}
                      className={`p-1.5 rounded-full transition-transform hover:scale-110 cursor-pointer ${
                        isFav
                          ? 'text-amber-500'
                          : 'text-slate-400 dark:text-slate-500 hover:text-amber-400'
                      }`}
                      title="お気に入りに追加/削除"
                    >
                      <Star className={`w-5 h-5 ${isFav ? 'fill-amber-500' : ''}`} />
                    </button>
                    <GlassDialogClose
                      id="close-inspector-btn"
                      variant="quiet"
                      className="h-9 w-9 p-0!"
                      aria-label="Close"
                    >
                      <X className="w-4 h-4" />
                    </GlassDialogClose>
                  </div>
                </div>

                <GlassDialogTitle className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white break-words">
                  {selectedWord.word}
                </GlassDialogTitle>
              </div>

              <div className="flex items-center justify-between gap-3 py-3 px-3.5 sm:px-4 rounded-2xl bg-slate-900/[0.045] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15">
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    日本語の意味
                  </p>
                  <p className="text-base sm:text-lg font-bold text-slate-900 dark:text-white mt-0.5 break-words">
                    {selectedWord.meaning}
                  </p>
                </div>

                <GlassButton
                  id="modal-speak-word-btn"
                  material="tinted"
                  size="sm"
                  onClick={() => handleTTS(selectedWord.word)}
                  icon={<Volume2 className="w-4 h-4" />}
                  className="bg-[#007AFF] dark:bg-[#0A84FF] text-white shrink-0"
                  aria-label="Pronounce word"
                >
                  発音
                </GlassButton>
              </div>

              {/* High-contrast Example Sentence */}
              {selectedWord.example.trim().length > 0 && (
                <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-900/[0.045] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-900/10 dark:border-white/10">
                    <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                      例文 · Context Practice
                    </span>
                    <GlassButton
                      id="modal-speak-sentence-btn"
                      size="sm"
                      pull={false}
                      onClick={() => handleTTS(selectedWord.example)}
                      icon={<Play className="w-3 h-3 fill-current" />}
                      iconPosition="start"
                    >
                      読上げ
                    </GlassButton>
                  </div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white leading-relaxed pt-0.5 break-words">
                    {selectedWord.example}
                  </p>
                  {selectedWord.exampleTranslation.trim().length > 0 && (
                    <p className="text-xs font-medium text-slate-600 dark:text-slate-300 leading-relaxed break-words">
                      {selectedWord.exampleTranslation}
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-1.5 pt-2 text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>クイズ正解数: {prog.correct}回 / 不正解: {prog.incorrect}回</span>
                  <span>あなたの正答率: {prog.ratio}%</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {!isPersonalCustomWord ? (() => {
                    const modalGlobalStat = globalWordStats ? globalWordStats[String(selectedWord.id)] : undefined;
                    return (
                      <span>
                        全体の正答率:{' '}
                        {modalGlobalStat && modalGlobalStat.total > 0 ? (
                          <span
                            className={`font-bold ${
                              modalGlobalStat.accuracy >= 80
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : modalGlobalStat.accuracy < 55
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-[#007AFF] dark:text-[#60A5FA]'
                            }`}
                          >
                            {modalGlobalStat.accuracy}% ({modalGlobalStat.correct}/{modalGlobalStat.total}回)
                          </span>
                        ) : (
                          <span>まだ記録なし</span>
                        )}
                      </span>
                    );
                  })() : (
                    <span />
                  )}
                  {!isPersonalCustomWord ? (
                    <button
                      type="button"
                      onClick={() => {
                        const target = selectedWord;
                        setSelectedWord(null);
                        openFeedbackModal('meaning_issue', target);
                      }}
                      className="text-[11px] font-bold text-[#007AFF] dark:text-[#60A5FA] hover:underline cursor-pointer"
                    >
                      指摘・修正を提案
                    </button>
                  ) : (
                    onUpdateCustomWord && (
                      <button
                        type="button"
                        onClick={() => openEditWordModal(selectedWord)}
                        className="text-[11px] font-bold text-[#007AFF] dark:text-[#60A5FA] hover:underline cursor-pointer inline-flex items-center gap-1"
                      >
                        <Pencil className="w-3 h-3" />
                        単語を編集
                      </button>
                    )
                  )}
                </div>
              </div>
            </GlassDialogContent>
          );
        })()}
      </GlassDialog>

      {/* Edit Custom Word Dialog */}
      <GlassDialog
        open={!!editTargetWord}
        onOpenChange={(open) => {
          if (!open) {
            setEditTargetWord(null);
            setEditWordError('');
          }
        }}
      >
        <GlassDialogContent className="p-4 sm:p-6 max-w-lg max-h-[90vh] flex flex-col overflow-hidden">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-full bg-[#007AFF]/15 text-[#007AFF] dark:text-[#60A5FA] flex items-center justify-center shrink-0">
                <Pencil className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <GlassDialogTitle className="text-lg font-extrabold text-slate-900 dark:text-white">
                  追加した単語を編集
                </GlassDialogTitle>
                <GlassDialogDescription className="text-xs">
                  英単語・日本語の意味・品詞・例文を変更できます（削除や学習履歴はリセットされません）。
                </GlassDialogDescription>
              </div>
            </div>

            <GlassDialogClose
              id="close-edit-word-modal-btn"
              variant="quiet"
              className="h-9 w-9 p-0! shrink-0"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </GlassDialogClose>
          </div>

          <form
            id="edit-custom-word-form"
            onSubmit={handleSaveEditedWord}
            className="space-y-3.5 min-h-0 overflow-y-auto pr-0.5 pt-1"
          >
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="edit-word-english-input"
                  className="text-xs font-bold text-slate-700 dark:text-slate-200"
                >
                  英単語 (必須)
                </label>
                <button
                  type="button"
                  disabled={!editEnglishInput.trim() || editTranslatingDir !== null}
                  onClick={() => handleTranslateEditField('en_to_ja')}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-[#007AFF] dark:text-[#60A5FA] hover:underline disabled:opacity-40 cursor-pointer"
                >
                  {editTranslatingDir === 'en_to_ja' ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Languages className="w-3 h-3" />
                  )}
                  英→和 翻訳
                </button>
              </div>
              <input
                id="edit-word-english-input"
                type="text"
                maxLength={120}
                value={editEnglishInput}
                onChange={(e) => setEditEnglishInput(e.target.value)}
                placeholder="例: resilient"
                className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="edit-word-japanese-input"
                  className="text-xs font-bold text-slate-700 dark:text-slate-200"
                >
                  日本語の意味 (必須)
                </label>
                <button
                  type="button"
                  disabled={!editJapaneseInput.trim() || editTranslatingDir !== null}
                  onClick={() => handleTranslateEditField('ja_to_en')}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-[#007AFF] dark:text-[#60A5FA] hover:underline disabled:opacity-40 cursor-pointer"
                >
                  {editTranslatingDir === 'ja_to_en' ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Languages className="w-3 h-3" />
                  )}
                  和→英 翻訳
                </button>
              </div>
              <input
                id="edit-word-japanese-input"
                type="text"
                maxLength={200}
                value={editJapaneseInput}
                onChange={(e) => setEditJapaneseInput(e.target.value)}
                placeholder="例: 回復力のある、しなやかな"
                className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
              />
            </div>

            <div className="space-y-1.5">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200 block">
                品詞グループ
              </span>
              <div className="flex flex-wrap gap-1.5">
                {POS_CHOICES.map((pos) => {
                  const selected = editPosInput === pos;
                  return (
                    <button
                      key={pos}
                      type="button"
                      onClick={() => setEditPosInput(pos)}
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

            <div className="space-y-2 p-3 rounded-2xl bg-slate-900/[0.03] dark:bg-white/[0.04] border border-slate-900/8 dark:border-white/10">
              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 block">
                例文 (任意)
              </span>
              <input
                id="edit-word-example-input"
                type="text"
                maxLength={300}
                value={editExampleInput}
                onChange={(e) => setEditExampleInput(e.target.value)}
                placeholder="英語の例文 (任意)"
                className="w-full px-3 py-2 rounded-xl bg-white/80 dark:bg-white/[0.07] border border-slate-900/10 dark:border-white/15 text-xs font-medium text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
              />
              <input
                id="edit-word-example-ja-input"
                type="text"
                maxLength={300}
                value={editExampleTranslationInput}
                onChange={(e) => setEditExampleTranslationInput(e.target.value)}
                placeholder="例文の日本語訳 (任意)"
                className="w-full px-3 py-2 rounded-xl bg-white/80 dark:bg-white/[0.07] border border-slate-900/10 dark:border-white/15 text-xs font-medium text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
              />
            </div>

            {editWordError && (
              <p className="text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1.5 px-1">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{editWordError}</span>
              </p>
            )}

            <GlassDialogFooter className="mx-0!">
              <GlassDialogClose type="button" className="px-4 text-sm">
                キャンセル
              </GlassDialogClose>
              <GlassButton
                id="save-edited-custom-word-btn"
                type="submit"
                material="tinted"
                disabled={!editEnglishInput.trim() || !editJapaneseInput.trim()}
                icon={<Check className="w-3.5 h-3.5" />}
                iconPosition="start"
                className="!h-11 !px-5 text-sm bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                変更を保存
              </GlassButton>
            </GlassDialogFooter>
          </form>
        </GlassDialogContent>
      </GlassDialog>

      {/* User Feedback / Suggestion Dialog */}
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
                  単語の提案・内容の指摘
                </GlassDialogTitle>
                <GlassDialogDescription className="text-xs">
                  単語の追加提案や品詞・和訳の誤りを管理者に報告できます。
                </GlassDialogDescription>
              </div>
            </div>

            <GlassDialogClose
              id="close-feedback-modal-btn"
              variant="quiet"
              className="h-9 w-9 p-0! shrink-0"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </GlassDialogClose>
          </div>

          <GlassTabs<FeedbackCategory>
            aria-label="指摘種別"
            value={feedbackCategory}
            onValueChange={handleFeedbackCategoryChange}
            size="sm"
            className="w-full grid grid-cols-2 sm:grid-cols-4"
            itemClassName="min-w-0 !px-1 text-[11px]"
            options={[
              { value: 'add_word', label: '単語追加提案' },
              { value: 'pos_issue', label: '品詞の指摘' },
              { value: 'meaning_issue', label: '和訳の指摘' },
              { value: 'other_issue', label: 'その他' },
            ]}
          />

          <form
            id="word-feedback-form"
            onSubmit={handleSubmitFeedback}
            className="space-y-3.5 min-h-0 overflow-y-auto pr-0.5"
          >
            {feedbackCategory !== 'add_word' && (
              <div className="space-y-2 p-3 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.06] border border-slate-900/10 dark:border-white/15">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    指摘対象の単語
                  </span>
                  {feedbackTargetWord && (
                    <button
                      type="button"
                      onClick={() => applyTargetWordToFeedback(null)}
                      className="text-[11px] font-bold text-[#007AFF] dark:text-[#60A5FA] hover:underline cursor-pointer"
                    >
                      別の単語を選ぶ
                    </button>
                  )}
                </div>

                {feedbackTargetWord ? (
                  <div className="p-2.5 rounded-xl bg-white/80 dark:bg-white/[0.07] border border-slate-900/10 dark:border-white/15 text-xs space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-extrabold text-sm text-slate-900 dark:text-white">
                        {feedbackTargetWord.word}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#007AFF]/15 text-[#007AFF] dark:text-[#60A5FA]">
                        現在の品詞: {feedbackTargetWord.partOfSpeech}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300 font-medium">
                      現在の意味: {feedbackTargetWord.meaning}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        id="feedback-word-search-input"
                        type="text"
                        value={feedbackWordSearch}
                        onChange={(e) => setFeedbackWordSearch(e.target.value)}
                        placeholder="英単語・意味・単語番号で検索..."
                        className="w-full pl-8 pr-3 py-2 rounded-xl bg-white/80 dark:bg-white/[0.07] border border-slate-900/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                      />
                    </div>
                    {feedbackSearchResults.length > 0 && (
                      <div className="max-h-36 overflow-y-auto divide-y divide-slate-900/10 dark:divide-white/10 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-slate-900/10 dark:border-white/15">
                        {feedbackSearchResults.map((w) => (
                          <button
                            key={w.id}
                            type="button"
                            onClick={() => applyTargetWordToFeedback(w)}
                            className="w-full text-left px-3 py-2 text-xs hover:bg-[#007AFF]/10 flex items-center justify-between gap-2 cursor-pointer"
                          >
                            <span className="font-bold text-slate-900 dark:text-white truncate">
                              {w.word}{' '}
                              <span className="font-normal text-slate-500 dark:text-slate-400">
                                ({w.meaning})
                              </span>
                            </span>
                            <span className="text-[10px] font-bold text-[#007AFF] dark:text-[#60A5FA] shrink-0">
                              {w.partOfSpeech}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {(feedbackCategory === 'add_word' ||
              feedbackCategory === 'meaning_issue' ||
              feedbackCategory === 'other_issue') && (
              <div className="space-y-3">
                <div className="space-y-1">
                  <label
                    htmlFor="feedback-word-input"
                    className="text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    {feedbackCategory === 'add_word' ? '英単語 (必須)' : '英単語 (修正案・任意)'}
                  </label>
                  <input
                    id="feedback-word-input"
                    type="text"
                    maxLength={120}
                    value={feedbackWordInput}
                    onChange={(e) => setFeedbackWordInput(e.target.value)}
                    placeholder="例: resilient"
                    className="w-full px-3.5 py-2 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="feedback-meaning-input"
                    className="text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    {feedbackCategory === 'add_word'
                      ? '日本語の意味 (必須)'
                      : '正しい和訳・修正案'}
                  </label>
                  <input
                    id="feedback-meaning-input"
                    type="text"
                    maxLength={200}
                    value={feedbackMeaningInput}
                    onChange={(e) => setFeedbackMeaningInput(e.target.value)}
                    placeholder="例: 回復力のある、しなやかな"
                    className="w-full px-3.5 py-2 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                  />
                </div>
              </div>
            )}

            {/* Part of Speech selector */}
            <div className="space-y-1.5">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200 block">
                {feedbackCategory === 'pos_issue' ? '正しい品詞グループを選択' : '品詞グループ'}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {POS_CHOICES.map((pos) => {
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

            {feedbackCategory === 'add_word' && (
              <div className="space-y-2 p-3 rounded-2xl bg-slate-900/[0.03] dark:bg-white/[0.04] border border-slate-900/8 dark:border-white/10">
                <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 block">
                  例文・補足 (任意)
                </span>
                <input
                  id="feedback-example-input"
                  type="text"
                  maxLength={300}
                  value={feedbackExampleInput}
                  onChange={(e) => setFeedbackExampleInput(e.target.value)}
                  placeholder="Example sentence (optional)"
                  className="w-full px-3 py-2 rounded-xl bg-white/80 dark:bg-white/[0.07] border border-slate-900/10 dark:border-white/15 text-xs font-medium text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                />
                <input
                  id="feedback-example-ja-input"
                  type="text"
                  maxLength={300}
                  value={feedbackExampleJaInput}
                  onChange={(e) => setFeedbackExampleJaInput(e.target.value)}
                  placeholder="例文の日本語訳 (任意)"
                  className="w-full px-3 py-2 rounded-xl bg-white/80 dark:bg-white/[0.07] border border-slate-900/10 dark:border-white/15 text-xs font-medium text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                />
              </div>
            )}

            <div className="space-y-1">
              <label
                htmlFor="feedback-comment-input"
                className="text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                {feedbackCategory === 'add_word' ? '提案理由・コメント (任意)' : '指摘内容・詳細'}
              </label>
              <textarea
                id="feedback-comment-input"
                rows={3}
                maxLength={600}
                value={feedbackComment}
                onChange={(e) => setFeedbackComment(e.target.value)}
                placeholder={
                  feedbackCategory === 'pos_issue'
                    ? '例: テスト上では名詞として扱われるべきです / 動詞用法が抜けています'
                    : feedbackCategory === 'meaning_issue'
                      ? '例: 受験でよく出る意味が抜けています / 誤訳があります'
                      : '詳細な内容や背景があればご記入ください'
                }
                className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs sm:text-sm font-medium text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF] resize-y"
              />
            </div>

            {!user && (
              <div className="space-y-1">
                <label
                  htmlFor="feedback-reporter-input"
                  className="text-xs font-bold text-slate-700 dark:text-slate-200"
                >
                  お名前 / ニックネーム (任意)
                </label>
                <input
                  id="feedback-reporter-input"
                  type="text"
                  maxLength={40}
                  value={feedbackReporterName}
                  onChange={(e) => setFeedbackReporterName(e.target.value)}
                  placeholder="未入力の場合は「ゲスト」として送信"
                  className="w-full px-3.5 py-2 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                />
              </div>
            )}

            {feedbackError && (
              <p className="text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1.5 px-1">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{feedbackError}</span>
              </p>
            )}

            <GlassDialogFooter className="mx-0!">
              <GlassDialogClose type="button" className="px-4 text-sm">
                キャンセル
              </GlassDialogClose>
              <GlassButton
                id="submit-word-feedback-btn"
                type="submit"
                material="tinted"
                disabled={isSubmittingFeedback}
                icon={
                  isSubmittingFeedback ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )
                }
                iconPosition="start"
                className="!h-12 !px-4 text-sm max-w-full bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                {isSubmittingFeedback ? '送信中...' : '管理者に送信する'}
              </GlassButton>
            </GlassDialogFooter>
          </form>
        </GlassDialogContent>
      </GlassDialog>

      {/* Shared Wordbooks (Browse / Import & Publish) Dialog */}
      <GlassDialog
        open={isSharedModalOpen}
        onOpenChange={(open) => {
          setIsSharedModalOpen(open);
          if (!open) {
            setSharedBooksError('');
            setPublishBookError('');
          }
        }}
      >
        <GlassDialogContent className="p-4 sm:p-6 max-w-[min(42rem,calc(100%-1.5rem))]!">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <GlassDialogTitle className="text-xl font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                <Globe className="w-5 h-5 text-[#007AFF] dark:text-[#60A5FA]" />
                みんなの単語帳
              </GlassDialogTitle>
              <GlassDialogDescription className="mt-0! text-xs font-medium">
                自分の追加単語をまとめて公開したり、他のユーザーが公開した単語帳をワンタップで取り入れられます。
              </GlassDialogDescription>
            </div>
            <GlassDialogClose
              id="close-shared-wordbooks-btn"
              variant="quiet"
              className="h-9 w-9 p-0! shrink-0"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </GlassDialogClose>
          </div>

          <GlassTabs
            aria-label="みんなの単語帳タブ"
            value={sharedModalTab}
            onValueChange={(val) => {
              setSharedBooksError('');
              setPublishBookError('');
              setSharedModalTab(val === 'publish' ? 'publish' : 'browse');
            }}
            size="sm"
            className="w-full grid grid-cols-2"
            itemClassName="min-w-0 !px-1.5 sm:!px-2 text-[11px] sm:text-xs"
            options={[
              { value: 'browse', label: `公開中 (${sharedBooks.length})` },
              { value: 'publish', label: `自分で公開 (${personalCustomWords.length})` },
            ]}
          />

          {sharedBooksNotice && (
            <div className="rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 bg-emerald-500/12 border border-emerald-500/25 text-xs font-bold text-emerald-700 dark:text-emerald-300">
              <div className="flex items-center gap-1.5 min-w-0">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span className="truncate">{sharedBooksNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setSharedBooksNotice('')}
                className="p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
                aria-label="閉じる"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {sharedBooksError && (
            <p className="text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1.5 px-1">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{sharedBooksError}</span>
            </p>
          )}

          {sharedModalTab === 'browse' ? (
            <div className="space-y-3 min-h-0 flex-1 flex flex-col">
              <div className="flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  <GlassInput
                    id="shared-wordbook-search-input"
                    size="sm"
                    start={<Search className="w-3.5 h-3.5" />}
                    placeholder="タイトル・作成者・収録単語で検索"
                    value={sharedSearchQuery}
                    onValueChange={setSharedSearchQuery}
                    clearLabel="検索をクリア"
                    className="w-full"
                  />
                </div>
                <GlassButton
                  id="refresh-shared-wordbooks-btn"
                  size="sm"
                  material="clear"
                  disabled={isLoadingSharedBooks}
                  onClick={() => void fetchSharedBooks()}
                  icon={
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoadingSharedBooks ? 'animate-spin' : ''}`} />
                  }
                  iconPosition="start"
                  className="shrink-0"
                >
                  更新
                </GlassButton>
              </div>

              <div className="space-y-2.5 min-h-0 max-h-[54vh] overflow-y-auto pr-0.5">
                {isLoadingSharedBooks && sharedBooks.length === 0 ? (
                  <div className="py-12 text-center text-xs font-semibold text-slate-500 dark:text-slate-400 flex flex-col items-center gap-2">
                    <Loader2 className="w-5 h-5 animate-spin text-[#007AFF]" />
                    <span>公開中の単語帳を読み込み中...</span>
                  </div>
                ) : filteredSharedBooks.length === 0 ? (
                  <div className="py-10 px-4 text-center rounded-2xl bg-slate-900/[0.03] dark:bg-white/[0.05] border border-slate-900/8 dark:border-white/10 space-y-2">
                    <Globe className="w-8 h-8 mx-auto text-slate-400" />
                    <p className="text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200">
                      {sharedSearchQuery.trim()
                        ? '条件に一致する公開単語帳が見つかりませんでした。'
                        : 'まだ公開されている単語帳がありません。'}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      自分が追加した単語を「自分の単語帳を公開」タブからみんなに共有できます。
                    </p>
                  </div>
                ) : (
                  filteredSharedBooks.map((book) => {
                    const isExpanded = expandedSharedBookId === book.id;
                    const isImporting = importingBookId === book.id;
                    const isDeleting = deletingSharedBookId === book.id;

                    return (
                      <div
                        key={book.id}
                        id={`shared-wordbook-card-${book.id}`}
                        className="p-3.5 sm:p-4 rounded-2xl bg-slate-900/[0.035] dark:bg-white/[0.06] border border-slate-900/10 dark:border-white/12 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white break-words">
                                {book.title}
                              </h3>
                              {book.isMine && (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#007AFF]/15 text-[#007AFF] dark:text-[#60A5FA]">
                                  自分の公開
                                </span>
                              )}
                            </div>

                            {book.description && (
                              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed break-words">
                                {book.description}
                              </p>
                            )}

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                              <span className="inline-flex items-center gap-1.5">
                                {book.authorPhotoURL && (
                                  <img
                                    src={book.authorPhotoURL}
                                    alt={book.authorName}
                                    className="w-4 h-4 rounded-full object-cover"
                                    referrerPolicy="no-referrer"
                                  />
                                )}
                                作成: {book.authorName}
                              </span>
                              <span>収録: {book.wordCount}語</span>
                              <span>取り込み: {book.importCount}回</span>
                            </div>
                          </div>

                          {book.isMine && (
                            <button
                              type="button"
                              id={`delete-shared-book-${book.id}`}
                              disabled={isDeleting}
                              onClick={() => void handleDeleteOwnSharedBook(book)}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                              title="公開を停止"
                            >
                              {isDeleting ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                              ) : (
                                <Trash2 className="w-4 h-4" />
                              )}
                            </button>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setExpandedSharedBookId(isExpanded ? null : book.id)}
                            className="inline-flex items-center gap-1 text-xs font-bold text-[#007AFF] dark:text-[#60A5FA] hover:underline cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>{isExpanded ? '単語一覧を閉じる' : `収録単語を見る (${book.wordCount}語)`}</span>
                          </button>

                          <GlassButton
                            id={`import-shared-book-${book.id}`}
                            size="sm"
                            material="tinted"
                            disabled={isImporting}
                            onClick={() => void handleImportSharedBook(book)}
                            icon={
                              isImporting ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Download className="w-3.5 h-3.5" />
                              )
                            }
                            iconPosition="start"
                            className="text-xs bg-[#007AFF] dark:bg-[#0A84FF] text-white whitespace-nowrap"
                          >
                            {isImporting ? '取り込み中...' : '自分の単語帳に取り入れる'}
                          </GlassButton>
                        </div>

                        {isExpanded && (
                          <div className="pt-2 border-t border-slate-900/8 dark:border-white/10 max-h-48 overflow-y-auto space-y-1.5">
                            {book.words.map((w, idx) => (
                              <div
                                key={`${book.id}-${w.word}-${idx}`}
                                className="px-2.5 py-1.5 rounded-xl bg-white/75 dark:bg-white/[0.06] flex items-center justify-between gap-2 text-xs"
                              >
                                <div className="min-w-0">
                                  <span className="font-bold text-slate-900 dark:text-white mr-2">
                                    {w.word}
                                  </span>
                                  <span className="text-slate-600 dark:text-slate-300">
                                    {w.meaning}
                                  </span>
                                </div>
                                <span className="text-[10px] font-bold text-[#007AFF] dark:text-[#60A5FA] shrink-0">
                                  {w.partOfSpeech}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : personalCustomWords.length === 0 ? (
            <div className="py-10 px-4 text-center rounded-2xl bg-slate-900/[0.03] dark:bg-white/[0.05] border border-slate-900/8 dark:border-white/10 space-y-3">
              <Share2 className="w-9 h-9 mx-auto text-slate-400" />
              <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                まだ自分で追加した単語（Stage 5）がありません
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                まずは「単語を追加」から英単語や一括単語リストを追加すると、まとめて公開できるようになります。
              </p>
              {(onAddWord || onAddWordsBatch) && (
                <div className="flex justify-center pt-1">
                  <GlassButton
                    size="sm"
                    material="tinted"
                    onClick={() => {
                      setIsSharedModalOpen(false);
                      handleOpenAddModal();
                    }}
                    icon={<Plus className="w-3.5 h-3.5" />}
                    iconPosition="start"
                    className="bg-[#007AFF] dark:bg-[#0A84FF] text-white"
                  >
                    単語を追加する
                  </GlassButton>
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={handlePublishWordbook} className="space-y-3 min-h-0 max-h-[60vh] overflow-y-auto pr-0.5">
              {myPublishedBooks.length > 0 && (
                <div className="space-y-1">
                  <label
                    htmlFor="publish-replace-select"
                    className="text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    公開方法
                  </label>
                  <select
                    id="publish-replace-select"
                    value={publishReplaceBookId}
                    onChange={(e) => handleSelectReplaceBook(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                  >
                    <option value="">新しい単語帳として公開</option>
                    {myPublishedBooks.map((b) => (
                      <option key={b.id} value={b.id}>
                        「{b.title}」を上書き更新
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="space-y-1">
                <label
                  htmlFor="publish-book-title-input"
                  className="text-xs font-bold text-slate-700 dark:text-slate-200"
                >
                  単語帳タイトル <span className="text-rose-500">*</span>
                </label>
                <input
                  id="publish-book-title-input"
                  type="text"
                  maxLength={60}
                  value={publishTitle}
                  onChange={(e) => setPublishTitle(e.target.value)}
                  placeholder="例: 共通テスト直前・苦手動詞50選"
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs sm:text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="publish-book-desc-input"
                  className="text-xs font-bold text-slate-700 dark:text-slate-200"
                >
                  説明・メモ (任意)
                </label>
                <textarea
                  id="publish-book-desc-input"
                  rows={2}
                  maxLength={240}
                  value={publishDescription}
                  onChange={(e) => setPublishDescription(e.target.value)}
                  placeholder="どんな人におすすめか・覚えるポイントなど"
                  className="w-full px-3.5 py-2 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs sm:text-sm font-medium text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF] resize-y"
                />
              </div>

              {!user && (
                <div className="space-y-1">
                  <label
                    htmlFor="publish-book-author-input"
                    className="text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    作成者名 / ニックネーム (任意)
                  </label>
                  <input
                    id="publish-book-author-input"
                    type="text"
                    maxLength={40}
                    value={publishAuthorName}
                    onChange={(e) => setPublishAuthorName(e.target.value)}
                    placeholder="未入力の場合は「ゲスト」として公開"
                    className="w-full px-3.5 py-2 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                  />
                </div>
              )}

              <div className="space-y-2 p-3 rounded-2xl bg-slate-900/[0.035] dark:bg-white/[0.05] border border-slate-900/10 dark:border-white/10">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                    公開する単語を選択 ({selectedPublishWordIds.size} / {personalCustomWords.length}語)
                  </span>
                  <button
                    type="button"
                    onClick={handleToggleAllPublishWords}
                    className="text-xs font-bold text-[#007AFF] dark:text-[#60A5FA] hover:underline cursor-pointer"
                  >
                    {selectedPublishWordIds.size === personalCustomWords.length ? 'すべて解除' : 'すべて選択'}
                  </button>
                </div>

                <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
                  {personalCustomWords.map((w) => {
                    const checked = selectedPublishWordIds.has(w.id);
                    return (
                      <label
                        key={w.id}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-white/75 dark:bg-white/[0.06] cursor-pointer text-xs hover:bg-white dark:hover:bg-white/[0.1]"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePublishWordSelection(w.id)}
                            className="rounded accent-[#007AFF] shrink-0"
                          />
                          <span className="font-bold text-slate-900 dark:text-white truncate">
                            {w.word}
                          </span>
                          <span className="text-slate-500 dark:text-slate-400 truncate">
                            {w.meaning}
                          </span>
                        </div>
                        <span className="text-[10px] font-bold text-[#007AFF] dark:text-[#60A5FA] shrink-0">
                          {w.partOfSpeech}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {publishBookError && (
                <p className="text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1.5 px-1">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{publishBookError}</span>
                </p>
              )}

              <GlassDialogFooter className="mx-0!">
                <GlassDialogClose type="button" className="px-4 text-sm">
                  キャンセル
                </GlassDialogClose>
                <GlassButton
                  id="submit-publish-wordbook-btn"
                  type="submit"
                  material="tinted"
                  disabled={isPublishingBook || selectedPublishWordIds.size === 0}
                  icon={
                    isPublishingBook ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Share2 className="w-3.5 h-3.5" />
                    )
                  }
                  iconPosition="start"
                  className="!h-12 !px-4 text-sm max-w-full bg-[#007AFF] dark:bg-[#0A84FF] text-white"
                >
                  {isPublishingBook
                    ? '公開中...'
                    : publishReplaceBookId
                      ? '公開単語帳を更新する'
                      : `まとめて公開 (${selectedPublishWordIds.size}語)`}
                </GlassButton>
              </GlassDialogFooter>
            </form>
          )}
        </GlassDialogContent>
      </GlassDialog>

      {/* Floating Scroll-to-Top Button (Word List mode) */}
      {isActive && viewMode === 'list' && showScrollTop && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          onAnimationComplete={() => {
            document
              .getElementById('wordbook-scroll-top-btn')
              ?.closest('[data-glass-host]')
              ?.dispatchEvent(new Event('glass-measure'));
          }}
          className="fixed right-3 sm:right-6 bottom-[4.75rem] md:bottom-6 z-40"
        >
          <GlassButton
            id="wordbook-scroll-top-btn"
            type="button"
            size="md"
            material="clear"
            onClick={handleScrollToTop}
            aria-label="一番上に戻る"
            title="一番上に戻る"
            className="w-11! h-11! p-0! gap-0! rounded-full shadow-lg"
          >
            <ArrowUp className="w-4 h-4 sm:w-5 sm:h-5 text-[#007AFF] dark:text-[#60A5FA]" />
          </GlassButton>
        </motion.div>
      )}
    </div>
  );
};
