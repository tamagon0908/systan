/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface Word {
  id: number;
  word: string;
  meaning: string;
  partOfSpeech: string; // 動詞, 名詞, 形容詞, 副詞, etc.
  example: string;
  exampleTranslation: string;
  chapter: number; // 1, 2, 3, 4 (core stages), 5 (user-added words)
}

export enum QuizType {
  JP_TO_EN = 'jp_to_en', // Japanese -> English (Typing)
  EN_TO_JP = 'en_to_jp', // English -> Japanese (Multiple choice)
}

export interface QuizQuestion {
  word: Word;
  options: string[]; // for EN_TO_JP multiple choice
  correctOptionIndex?: number;
}

export interface QuizSession {
  chapter: number | 'all' | 'weak' | 'custom' | 'added'; // stage number, all, weak-words review mode, custom range, or added words
  customRange?: { start: number; end: number };
  favoritesOnly?: boolean;
  quizType: QuizType;
  questions: QuizQuestion[];
  currentIndex: number;
  userAnswers: {
    questionIndex: number;
    userTypedAnswer?: string;
    selectedOptionIndex?: number;
    isCorrect: boolean;
  }[];
  isFinished: boolean;
  score: number;
}

export interface Badge {
  id: string;
  title: string;
  titleEn: string;
  description: string;
  descriptionEn: string;
  icon: string; // Lucide icon name
  unlocked: boolean;
  unlockedAt?: string;
}

export interface UserStats {
  solvedQuizzesCount: number;
  correctAnswersCount: number;
  totalAnswersCount: number;
  streakDays: number;
  lastStudyDate?: string; // YYYY-MM-DD
  pointsXP: number;
  badgedIds: string[];
  lastBonusClaimedDate?: string; // YYYY-MM-DD
  // Word specific tracking
  viewedWordsCount: number;
  // Dynamic history of correct / incorrect count for each word ID
  wordProgress: {
    [wordId: number]: {
      correctCount: number;
      incorrectCount: number;
      lastTested?: string;
      nextReviewAt?: string;
      intervalDays?: number;
      easeFactor?: number;
      repetitions?: number;
    };
  };
  xpHistory?: { [dateStr: string]: number };
  studyTimeHistory?: { [dateStr: string]: number };
  favoriteWordIds?: number[];
  // 30-second speed quiz & mode-specific cumulative counters
  bestSprintScore?: number;
  sprintRunsCount?: number;
  sprintCorrectTotal?: number;
  sprintAnswersTotal?: number;
  sprintLastScore?: number;
  jpToEnCorrect?: number;
  jpToEnTotal?: number;
  enToJpCorrect?: number;
  enToJpTotal?: number;
  customWords?: Word[];
}

export interface LeaderboardEntry {
  ownerId: string;
  displayName: string;
  photoURL: string;
  bestScore: number;
  bestAccuracy: number;
  lastScore: number;
  totalRuns: number;
  totalCorrect: number;
  totalAnswers: number;
  cumulativeAccuracy: number;
  pointsXP: number;
  streakDays: number;
  masteredCount: number;
  solvedQuizzesCount: number;
  quizType: QuizType;
  achievedAtMs: number;
  updatedAtMs: number;
}

export interface SprintRunSummary {
  id: string;
  uid: string;
  displayName: string;
  email: string;
  score: number;
  answeredCount: number;
  accuracy: number;
  quizType: QuizType;
  durationSec: number;
  createdAt: string;
}

export interface UserQuizLog {
  id: string;
  mode: 'standard' | 'sprint' | 'battle';
  quizType: QuizType;
  score: number;
  total: number;
  accuracy: number;
  durationSec: number;
  chapterLabel: string;
  attemptedAt: string;
}

export interface AdminUserRecord {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  cumulativeAccuracy: number;
  correctAnswersCount: number;
  incorrectAnswersCount: number;
  totalAnswersCount: number;
  jpToEnCorrect: number;
  jpToEnTotal: number;
  jpToEnAccuracy: number;
  enToJpCorrect: number;
  enToJpTotal: number;
  enToJpAccuracy: number;
  bestSprintScore: number;
  sprintLastScore: number;
  sprintRunsCount: number;
  sprintCorrectTotal: number;
  sprintAnswersTotal: number;
  sprintAccuracy: number;
  solvedQuizzesCount: number;
  viewedWordsCount: number;
  masteredCount: number;
  favoriteCount: number;
  weakWordsCount: number;
  pointsXP: number;
  streakDays: number;
  lastStudyDate: string;
  firstSeenAt: string;
  lastQuizAt: string;
  totalQuizSeconds: number;
  updatedAt: string;
  quizLogs: UserQuizLog[];
  banned?: boolean;
  banReason?: string;
  bannedAt?: string;
}

export interface BannedAccountRecord {
  key: string;
  uid: string;
  email: string;
  displayName: string;
  reason: string;
  bannedAt: string;
}

export interface AccountBanStatus {
  banned: boolean;
  reason?: string;
  bannedAt?: string;
}

export interface AdminOverviewResponse {
  summary: {
    totalUsers: number;
    totalAnswers: number;
    totalCorrect: number;
    globalAccuracy: number;
    topSprintScore: number;
    totalSprintRuns: number;
    totalXP: number;
    totalMasteredWords: number;
    totalQuizSeconds: number;
    pendingFeedbackCount?: number;
    bannedUsersCount?: number;
  };
  users: AdminUserRecord[];
  recentSprintRuns: SprintRunSummary[];
  bannedAccounts?: BannedAccountRecord[];
}

export type FeedbackCategory =
  | 'add_word'
  | 'pos_issue'
  | 'meaning_issue'
  | 'other_issue';

export type FeedbackStatus = 'pending' | 'approved' | 'rejected';

export interface WordFeedbackReport {
  id: string;
  category: FeedbackCategory;
  status: FeedbackStatus;
  targetWordId: number | null;
  targetWord: string;
  targetMeaning: string;
  targetPartOfSpeech: string;
  targetChapter: number | null;
  proposedWord: string;
  proposedMeaning: string;
  proposedPartOfSpeech: string;
  proposedExample: string;
  proposedExampleTranslation: string;
  proposedChapter: number;
  comment: string;
  reporterUid: string;
  reporterName: string;
  reporterEmail: string;
  createdAt: string;
  reviewedAt?: string;
  adminNote?: string;
  appliedWordId?: number;
}

export interface WordbookOverrideEntry {
  wordId: number;
  word?: string;
  meaning?: string;
  partOfSpeech?: string;
  example?: string;
  exampleTranslation?: string;
  updatedAt: string;
}

export interface CommunityWordbookPayload {
  additions: Word[];
  overrides: Record<string, WordbookOverrideEntry>;
  updatedAt: string;
}

export interface AdminFeedbackResponse {
  reports: WordFeedbackReport[];
  additions: Word[];
  overrides: Record<string, WordbookOverrideEntry>;
}

export interface GlobalWordStatEntry {
  correct: number;
  incorrect: number;
  total: number;
  accuracy: number;
}

export type GlobalWordStatsMap = Record<string, GlobalWordStatEntry>;

export interface SharedWordbookWord {
  word: string;
  meaning: string;
  partOfSpeech: string;
  example: string;
  exampleTranslation: string;
}

export interface SharedWordbook {
  id: string;
  title: string;
  description: string;
  authorName: string;
  authorPhotoURL: string;
  wordCount: number;
  importCount: number;
  words: SharedWordbookWord[];
  createdAt: string;
  updatedAt: string;
  isMine: boolean;
}

export enum AppTab {
  QUIZ = 'quiz',
  BATTLE = 'battle',
  WORDBOOK = 'wordbook',
  STATS = 'stats',
  SETTINGS = 'settings',
}

export enum AppLanguage {
  JA = 'ja',
  EN = 'en',
}

export interface AppTranslation {
  title: string;
  subtitle: string;
  quiz: string;
  battle: string;
  wordbook: string;
  stats: string;
  settings: string;
  chapter: string;
  searchPlaceholder: string;
  allWords: string;
  reviewMode: string;
  studyProgress: string;
  streak: string;
  points: string;
  dailyBonus: string;
  claim: string;
  claimed: string;
  badges: string;
  badgedUnlocked: string;
  badgedLocked: string;
  language: string;
  darkmode: string;
  brightness: string;
  brightnessDesc: string;
  animationSpeed: string;
  animationSpeedDesc: string;
  audioSpeed: string;
  resetProgress: string;
  resetSuccess: string;
  startQuiz: string;
  quizTypeSelector: string;
  quizCompleted: string;
  currentScore: string;
  incorrectPriorty: string;
  partOfSpeech: string;
  next: string;
  quit: string;
  submit: string;
  correct: string;
  incorrect: string;
  correctAnswerWas: string;
  yourAnswer: string;
  share: string;
  shareTitle: string;
  shareDesc: string;
  copySuccess: string;
  webSpeechWarning: string;
  reviewWeakBtn: string;
  noWeakWords: string;
  quizAudio: string;
  audioOn: string;
  audioOff: string;
  autoAudioDesc: string;
  customRange: string;
  questionCount: string;
  allQuestions: string;
  battleTitle: string;
  battleSubtitle: string;
  battlePlayerName: string;
  battleCreateRoom: string;
  battleJoinRoom: string;
  battleRoomCode: string;
  battleRoomCodePlaceholder: string;
  battleJoinBtn: string;
  battleWaitingPlayers: string;
  battleWaitingHint: string;
  battleStartMatch: string;
  battleNeedOpponent: string;
  battleLeaveRoom: string;
  battleFirstCorrectWins: string;
  battleYouWinRound: string;
  battleOpponentWinRound: string;
  battleNoWinnerRound: string;
  battleVictory: string;
  battleDefeat: string;
  battleDraw: string;
  battleRematch: string;
  battleBackToLobby: string;
  battleCopyCode: string;
  battleCodeCopied: string;
  battleWrongLocked: string;
  battleWrongCooldown: string;
  battleHostLabel: string;
  battleYouLabel: string;
  battleOpponentLeft: string;
  account: string;
  accountSync: string;
  accountDesc: string;
  signInGoogle: string;
  signOut: string;
  signingIn: string;
  syncIdle: string;
  syncSyncing: string;
  syncSynced: string;
  syncError: string;
  signedInAs: string;
  quizModeStandard: string;
  quizModeSprint: string;
  sprintTitle: string;
  sprintDesc: string;
  sprintStartBtn: string;
  sprintRemainingTime: string;
  sprintBestScore: string;
  sprintNewBest: string;
  sprintViewRanking: string;
  sprintSkip: string;
  sprintAccuracy: string;
  sprintRuns: string;
  sprintCompleted: string;
  statsTabOverview: string;
  statsTabRanking: string;
  statsTabAdmin: string;
  cumulativeAccuracy: string;
  modeAccuracy: string;
  posBreakdown: string;
  weakWordsTop: string;
  rankingTitle: string;
  rankingDesc: string;
  rankingSignInPrompt: string;
  rankingEmpty: string;
  adminTitle: string;
  adminDesc: string;
  adminPasswordPlaceholder: string;
  adminLoginBtn: string;
  adminLogoutBtn: string;
  adminInvalidPassword: string;
  adminRateLimited: string;
  adminRefreshBtn: string;
  addWordBtn: string;
  addWordTitle: string;
  addWordDesc: string;
  autoTranslateLabel: string;
  autoTranslateDesc: string;
  addedWordsTab: string;
  solidGlassMode: string;
  solidGlassModeDesc: string;
}

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error';

