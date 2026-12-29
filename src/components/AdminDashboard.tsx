/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from 'react';
import {
  ShieldCheck,
  RefreshCw,
  LogOut,
  ArrowLeft,
  Users,
  Clock,
  Zap,
  Search,
  AlertCircle,
  Loader2,
  ChevronDown,
  ChevronUp,
  Flag,
  Check,
  X,
  RotateCcw,
  Trash2,
  Globe,
  Eye,
  Ban,
  ShieldOff,
} from 'lucide-react';
import {
  AdminOverviewResponse,
  AdminUserRecord,
  AdminFeedbackResponse,
  BannedAccountRecord,
  WordFeedbackReport,
  FeedbackCategory,
  FeedbackStatus,
  CommunityWordbookPayload,
  SharedWordbook,
  QuizType,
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

import type { User } from 'firebase/auth';
import { BarChart3 } from 'lucide-react';
import type { GlobalWordStatsMap } from '../types';
import {
  fetchAllRegisteredUsersForAdmin,
  rebuildGlobalWordStatsFromAllBackups,
  type AdminCloudUserSnapshot,
} from '../lib/firebase';
import { isVerifiedAdminUser } from '../lib/communitySync';

interface AdminDashboardProps {
  token: string;
  authUser?: User | null;
  onExit: () => void;
  onLogout: () => void;
  onCommunityWordbookUpdated?: (next: CommunityWordbookPayload) => void;
  onGlobalWordStatsRebuilt?: (stats: GlobalWordStatsMap) => void;
  onSessionExpired: () => void;
}

type AdminSection = 'users' | 'feedback' | 'sharedBooks' | 'banned';
type AdminSortKey = 'updatedAt' | 'lastQuizAt' | 'accuracy' | 'bestScore' | 'answers' | 'xp';
type FeedbackFilter = 'pending' | 'approved' | 'rejected' | 'all';

const POS_CHOICES = ['名詞', '動詞', '形容詞', '副詞', 'その他'] as const;

interface FeedbackDraft {
  word: string;
  meaning: string;
  partOfSpeech: string;
  example: string;
  exampleTranslation: string;
  chapter: number;
  adminNote: string;
  applyToWordbook: boolean;
}

function createDraftFromReport(r: WordFeedbackReport): FeedbackDraft {
  return {
    word: r.proposedWord || r.targetWord || '',
    meaning: r.proposedMeaning || r.targetMeaning || '',
    partOfSpeech: r.proposedPartOfSpeech || r.targetPartOfSpeech || 'その他',
    example: r.proposedExample || '',
    exampleTranslation: r.proposedExampleTranslation || '',
    chapter: r.proposedChapter || 5,
    adminNote: r.adminNote || '',
    applyToWordbook: true,
  };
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

function formatDateTime(iso: string | undefined): string {
  if (!iso) return '記録なし';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '記録なし';
  return d.toLocaleString('ja-JP', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return '0秒';
  if (sec < 60) return `${sec}秒`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (min < 60) return rem > 0 ? `${min}分${rem}秒` : `${min}分`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return `${hr}時間${remMin}分`;
}

function getCategoryMeta(cat: FeedbackCategory): { label: string; className: string } {
  switch (cat) {
    case 'add_word':
      return {
        label: '単語追加提案',
        className: 'bg-[#007AFF]/15 text-[#007AFF] dark:text-[#60A5FA]',
      };
    case 'pos_issue':
      return {
        label: '品詞の指摘',
        className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
      };
    case 'meaning_issue':
      return {
        label: '和訳の指摘',
        className: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
      };
    default:
      return {
        label: 'その他の指摘',
        className: 'bg-slate-500/15 text-slate-700 dark:text-slate-300',
      };
  }
}

function getStatusMeta(status: FeedbackStatus): { label: string; className: string } {
  switch (status) {
    case 'approved':
      return {
        label: '承認済み',
        className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
      };
    case 'rejected':
      return {
        label: '却下',
        className: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
      };
    default:
      return {
        label: '未対応',
        className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
      };
  }
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  token,
  authUser,
  onExit,
  onLogout,
  onCommunityWordbookUpdated,
  onGlobalWordStatsRebuilt,
  onSessionExpired,
}) => {
  const [activeSection, setActiveSection] = useState<AdminSection>('users');
  const [rebuildingStats, setRebuildingStats] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [cloudUsers, setCloudUsers] = useState<AdminCloudUserSnapshot[]>([]);
  const [cloudUsersLoaded, setCloudUsersLoaded] = useState<boolean>(false);
  const [cloudUsersNotice, setCloudUsersNotice] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [sortKey, setSortKey] = useState<AdminSortKey>('updatedAt');
  const [expandedUid, setExpandedUid] = useState<string | null>(null);

  // Feedback management state
  const [reports, setReports] = useState<WordFeedbackReport[]>([]);
  const [feedbackFilter, setFeedbackFilter] = useState<FeedbackFilter>('pending');
  const [feedbackSearch, setFeedbackSearch] = useState<string>('');
  const [drafts, setDrafts] = useState<Record<string, FeedbackDraft>>({});
  const [expandedReportIds, setExpandedReportIds] = useState<Record<string, boolean>>({});
  const [processingReportId, setProcessingReportId] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string>('');

  // Published shared wordbooks management state
  const [sharedBooks, setSharedBooks] = useState<SharedWordbook[]>([]);
  const [expandedSharedBookIds, setExpandedSharedBookIds] = useState<Record<string, boolean>>({});
  const [deletingSharedBookId, setDeletingSharedBookId] = useState<string | null>(null);

  // Account BAN management state
  const [banTarget, setBanTarget] = useState<{
    uid?: string;
    email?: string;
    displayName?: string;
  } | null>(null);
  const [banReasonInput, setBanReasonInput] = useState<string>('');
  const [banProcessingKey, setBanProcessingKey] = useState<string | null>(null);
  const [manualBanIdentifier, setManualBanIdentifier] = useState<string>('');
  const [manualBanReason, setManualBanReason] = useState<string>('');

  const fetchAll = async () => {
    setLoading(true);
    setError('');
    setCloudUsersNotice('');
    try {
      const canLoadAllTimeCloud = Boolean(authUser && isVerifiedAdminUser(authUser));
      const cloudPromise = canLoadAllTimeCloud
        ? fetchAllRegisteredUsersForAdmin(authUser!).catch((err) => {
            console.warn('Could not load all-time Firestore users:', err);
            return null;
          })
        : Promise.resolve(null);

      const [overviewRes, feedbackRes, sharedBooksRes, fetchedCloudUsers] = await Promise.all([
        fetch('/api/admin/overview', {
          headers: { Authorization: `Bearer ${token}` },
        }),
        fetch('/api/admin/feedback', {
          headers: { Authorization: `Bearer ${token}` },
        }),
        fetch('/api/shared-wordbooks', {
          headers: { Authorization: `Bearer ${token}` },
        }),
        cloudPromise,
      ]);

      if (overviewRes.status === 401 || feedbackRes.status === 401) {
        onSessionExpired();
        return;
      }
      if (!overviewRes.ok) {
        throw new Error('データの取得に失敗しました。');
      }

      const overviewData = (await overviewRes.json()) as AdminOverviewResponse;
      setOverview(overviewData);

      if (Array.isArray(fetchedCloudUsers)) {
        setCloudUsers(fetchedCloudUsers);
        setCloudUsersLoaded(true);
      } else {
        setCloudUsersLoaded(false);
        if (!canLoadAllTimeCloud) {
          setCloudUsersNotice(
            '全期間の登録ユーザーを取得するには、管理者アカウントでGoogle/メールログインしてください。'
          );
        } else {
          setCloudUsersNotice(
            'Firestoreからの全期間ユーザー取得に失敗しました（サーバーキャッシュのみ表示中）。'
          );
        }
      }

      if (feedbackRes.ok) {
        const fbData = (await feedbackRes.json()) as AdminFeedbackResponse;
        const list = Array.isArray(fbData.reports) ? fbData.reports : [];
        setReports(list);
        setDrafts((prev) => {
          const next: Record<string, FeedbackDraft> = {};
          for (const r of list) {
            next[r.id] = prev[r.id] || createDraftFromReport(r);
          }
          return next;
        });
      }

      if (sharedBooksRes.ok) {
        const sbData = (await sharedBooksRes.json()) as { books?: SharedWordbook[] };
        setSharedBooks(Array.isArray(sbData.books) ? sbData.books : []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'データの取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  const handleRebuildGlobalWordStats = async () => {
    if (!authUser || !isVerifiedAdminUser(authUser) || rebuildingStats) return;
    setRebuildingStats(true);
    setError('');
    setFeedbackMessage('');
    try {
      const serverRes = await fetch('/api/admin/word-progress-backups', {
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => null);
      const serverJson =
        serverRes && serverRes.ok
          ? ((await serverRes.json()) as {
              backups?: Record<string, Record<string, { c: number; i: number }>>;
            })
          : null;

      const result = await rebuildGlobalWordStatsFromAllBackups(authUser, serverJson?.backups);
      onGlobalWordStatsRebuilt?.(result.stats);

      await fetch('/api/admin/word-stats/rebuild', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          stats: result.stats,
          userCount: result.userCount,
        }),
      }).catch(() => undefined);

      setFeedbackMessage(
        `全員のバックアップ（${result.userCount}人・${result.wordCount}語・計${result.totalAnswers.toLocaleString()}回答）から全体正答率を再集計し保存しました。`
      );
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? `再集計に失敗しました: ${err.message}`
          : '全体正答率の再集計に失敗しました。'
      );
    } finally {
      setRebuildingStats(false);
    }
  };

  useEffect(() => {
    void fetchAll();
  }, [token, authUser?.uid]);

  const pendingCount = useMemo(
    () => reports.filter((r) => r.status === 'pending').length,
    [reports]
  );
  const approvedCount = useMemo(
    () => reports.filter((r) => r.status === 'approved').length,
    [reports]
  );
  const rejectedCount = useMemo(
    () => reports.filter((r) => r.status === 'rejected').length,
    [reports]
  );

  const bannedAccounts = useMemo<BannedAccountRecord[]>(
    () => (Array.isArray(overview?.bannedAccounts) ? overview.bannedAccounts : []),
    [overview]
  );

  const bannedLookup = useMemo(() => {
    const uids = new Set<string>();
    const emails = new Set<string>();
    for (const rec of bannedAccounts) {
      if (rec.uid) uids.add(rec.uid);
      if (rec.email) emails.add(rec.email.trim().toLowerCase());
    }
    return { uids, emails };
  }, [bannedAccounts]);

  const isReporterBanned = (r: WordFeedbackReport): boolean => {
    if (r.reporterUid && bannedLookup.uids.has(r.reporterUid)) return true;
    if (r.reporterEmail && bannedLookup.emails.has(r.reporterEmail.trim().toLowerCase())) return true;
    return false;
  };

  const filteredReports = useMemo(() => {
    const statusFiltered =
      feedbackFilter === 'all' ? reports : reports.filter((r) => r.status === feedbackFilter);
    const q = feedbackSearch.trim().toLowerCase();
    if (!q) return statusFiltered;
    return statusFiltered.filter((r) =>
      [
        r.targetWord,
        r.targetMeaning,
        r.proposedWord,
        r.proposedMeaning,
        r.comment,
        r.reporterName,
        r.reporterEmail,
        r.reporterUid,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [reports, feedbackFilter, feedbackSearch]);

  const updateDraft = (report: WordFeedbackReport, patch: Partial<FeedbackDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [report.id]: {
        ...(prev[report.id] || createDraftFromReport(report)),
        ...patch,
      },
    }));
  };

  const handleResolveReport = async (
    report: WordFeedbackReport,
    action: 'approve' | 'reject' | 'reopen'
  ) => {
    if (processingReportId) return;
    setProcessingReportId(report.id);
    setError('');
    setFeedbackMessage('');

    const draft = drafts[report.id] || createDraftFromReport(report);

    try {
      const res = await fetch(`/api/admin/feedback/${encodeURIComponent(report.id)}/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action,
          applyToWordbook: draft.applyToWordbook,
          word: draft.word,
          meaning: draft.meaning,
          partOfSpeech: draft.partOfSpeech,
          example: draft.example,
          exampleTranslation: draft.exampleTranslation,
          chapter: draft.chapter,
          adminNote: draft.adminNote,
        }),
      });

      if (res.status === 401) {
        onSessionExpired();
        return;
      }

      const data = (await res.json().catch(() => ({}))) as {
        report?: WordFeedbackReport;
        community?: CommunityWordbookPayload;
        message?: string;
      };

      if (!res.ok || !data.report) {
        setError(data.message || '処理に失敗しました。');
        return;
      }

      const updatedReport = data.report;
      setReports((prev) =>
        prev.map((item) => (item.id === updatedReport.id ? updatedReport : item))
      );
      setDrafts((prev) => ({
        ...prev,
        [updatedReport.id]: createDraftFromReport(updatedReport),
      }));

      if (data.community && onCommunityWordbookUpdated) {
        onCommunityWordbookUpdated(data.community);
      }

      setFeedbackMessage(
        action === 'approve'
          ? '提案・修正を承認し、単語帳へ反映しました。'
          : action === 'reject'
            ? '指摘・提案を却下しました。'
            : 'ステータスを未対応に戻しました。'
      );
    } catch {
      setError('通信エラーが発生しました。');
    } finally {
      setProcessingReportId(null);
    }
  };

  const handleDeleteReport = async (reportId: string) => {
    if (processingReportId) return;
    setProcessingReportId(reportId);
    setError('');
    setFeedbackMessage('');

    try {
      const res = await fetch(`/api/admin/feedback/${encodeURIComponent(reportId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });

      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      if (!res.ok) {
        setError('削除に失敗しました。');
        return;
      }

      setReports((prev) => prev.filter((r) => r.id !== reportId));
      setFeedbackMessage('指摘レコードを削除しました。');
    } catch {
      setError('通信エラーが発生しました。');
    } finally {
      setProcessingReportId(null);
    }
  };

  const handleDeleteSharedBook = async (book: SharedWordbook) => {
    if (deletingSharedBookId) return;
    setDeletingSharedBookId(book.id);
    setError('');
    setFeedbackMessage('');
    try {
      const res = await fetch(`/api/shared-wordbooks/${encodeURIComponent(book.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      if (!res.ok) {
        setError('公開単語帳の削除に失敗しました。');
        return;
      }
      setSharedBooks((prev) => prev.filter((b) => b.id !== book.id));
      setFeedbackMessage(`公開単語帳「${book.title}」を削除しました。`);
    } catch {
      setError('通信エラーが発生しました。');
    } finally {
      setDeletingSharedBookId(null);
    }
  };

  const openBanDialog = (target: { uid?: string; email?: string; displayName?: string }) => {
    setBanTarget(target);
    setBanReasonInput('');
    setError('');
  };

  const handleConfirmBanUser = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!banTarget || banProcessingKey) return;
    const key = banTarget.uid || banTarget.email || 'ban';
    setBanProcessingKey(key);
    setError('');
    setFeedbackMessage('');
    try {
      const res = await fetch('/api/admin/users/ban', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          uid: banTarget.uid,
          email: banTarget.email,
          displayName: banTarget.displayName,
          reason: banReasonInput.trim(),
        }),
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setError(data.message || 'アカウントのBANに失敗しました。');
        return;
      }
      const label = banTarget.displayName || banTarget.email || banTarget.uid || '対象アカウント';
      setBanTarget(null);
      setBanReasonInput('');
      setFeedbackMessage(`「${label}」をBANしました。`);
      await fetchAll();
    } catch {
      setError('通信エラーが発生しました。');
    } finally {
      setBanProcessingKey(null);
    }
  };

  const handleManualBanSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = manualBanIdentifier.trim();
    if (!id || banProcessingKey) return;
    setBanProcessingKey(`manual:${id}`);
    setError('');
    setFeedbackMessage('');
    try {
      const res = await fetch('/api/admin/users/ban', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          identifier: id,
          reason: manualBanReason.trim(),
        }),
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setError(data.message || 'アカウントのBANに失敗しました。');
        return;
      }
      setManualBanIdentifier('');
      setManualBanReason('');
      setFeedbackMessage(`「${id}」をBANリストに追加しました。`);
      await fetchAll();
    } catch {
      setError('通信エラーが発生しました。');
    } finally {
      setBanProcessingKey(null);
    }
  };

  const handleUnbanUser = async (params: {
    key?: string;
    uid?: string;
    email?: string;
    displayName?: string;
  }) => {
    const busyKey = params.key || params.uid || params.email || 'unban';
    if (banProcessingKey) return;
    setBanProcessingKey(busyKey);
    setError('');
    setFeedbackMessage('');
    try {
      const res = await fetch('/api/admin/users/unban', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          key: params.key,
          uid: params.uid,
          email: params.email,
        }),
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setError(data.message || 'BAN解除に失敗しました。');
        return;
      }
      const label = params.displayName || params.email || params.uid || '対象アカウント';
      setFeedbackMessage(`「${label}」のBANを解除しました。`);
      await fetchAll();
    } catch {
      setError('通信エラーが発生しました。');
    } finally {
      setBanProcessingKey(null);
    }
  };

  const mergedOverview = useMemo<AdminOverviewResponse | null>(() => {
    if (!overview && cloudUsers.length === 0) return null;

    const toPct = (c: number, t: number) => (t > 0 ? Math.round((c / t) * 100) : 0);
    const latestIso = (a: string, b: string) => {
      if (!a) return b;
      if (!b) return a;
      return b.localeCompare(a) > 0 ? b : a;
    };
    const earliestIso = (a: string, b: string) => {
      if (!a) return b;
      if (!b) return a;
      return b.localeCompare(a) < 0 ? b : a;
    };
    const cleanName = (val: string | undefined) => {
      const trimmed = (val || '').trim();
      if (!trimmed || trimmed === 'Learner') return '';
      return trimmed;
    };

    // Fallback names/emails collected from admin feedback reports
    const identityByUid = new Map<string, { displayName: string; email: string }>();
    for (const r of reports) {
      if (!r.reporterUid) continue;
      const prev = identityByUid.get(r.reporterUid) || { displayName: '', email: '' };
      identityByUid.set(r.reporterUid, {
        displayName: prev.displayName || cleanName(r.reporterName),
        email: prev.email || (r.reporterEmail || '').trim(),
      });
    }

    const byUid = new Map<string, AdminUserRecord>();

    for (const srv of overview?.users || []) {
      const extra = identityByUid.get(srv.uid);
      const email = srv.email || extra?.email || '';
      const displayName =
        cleanName(srv.displayName) ||
        extra?.displayName ||
        (email ? email.split('@')[0] : '') ||
        `ユーザー (${srv.uid.slice(0, 6)})`;
      byUid.set(srv.uid, {
        ...srv,
        displayName,
        email,
      });
    }

    for (const cu of cloudUsers) {
      const existing = byUid.get(cu.uid);
      const extra = identityByUid.get(cu.uid);
      if (!existing) {
        const email = extra?.email || '';
        const displayName =
          cleanName(cu.displayName) ||
          extra?.displayName ||
          (email ? email.split('@')[0] : '') ||
          `ユーザー (${cu.uid.slice(0, 6)})`;
        const isBanned =
          bannedLookup.uids.has(cu.uid) ||
          (email ? bannedLookup.emails.has(email.trim().toLowerCase()) : false);
        const banRec = bannedAccounts.find(
          (rec) =>
            rec.uid === cu.uid ||
            (email && rec.email && rec.email.trim().toLowerCase() === email.trim().toLowerCase())
        );

        byUid.set(cu.uid, {
          uid: cu.uid,
          displayName,
          email,
          photoURL: cu.photoURL || '',
          cumulativeAccuracy: toPct(cu.correctAnswersCount, cu.totalAnswersCount),
          correctAnswersCount: cu.correctAnswersCount,
          incorrectAnswersCount: Math.max(0, cu.totalAnswersCount - cu.correctAnswersCount),
          totalAnswersCount: cu.totalAnswersCount,
          jpToEnCorrect: cu.jpToEnCorrect,
          jpToEnTotal: cu.jpToEnTotal,
          jpToEnAccuracy: toPct(cu.jpToEnCorrect, cu.jpToEnTotal),
          enToJpCorrect: cu.enToJpCorrect,
          enToJpTotal: cu.enToJpTotal,
          enToJpAccuracy: toPct(cu.enToJpCorrect, cu.enToJpTotal),
          bestSprintScore: cu.bestSprintScore,
          sprintLastScore: cu.sprintLastScore,
          sprintRunsCount: cu.sprintRunsCount,
          sprintCorrectTotal: cu.sprintCorrectTotal,
          sprintAnswersTotal: cu.sprintAnswersTotal,
          sprintAccuracy: toPct(cu.sprintCorrectTotal, cu.sprintAnswersTotal),
          solvedQuizzesCount: cu.solvedQuizzesCount,
          viewedWordsCount: cu.viewedWordsCount,
          masteredCount: cu.masteredCount,
          favoriteCount: cu.favoriteCount,
          weakWordsCount: cu.weakWordsCount,
          pointsXP: cu.pointsXP,
          streakDays: cu.streakDays,
          lastStudyDate: cu.lastStudyDate,
          firstSeenAt: cu.createdAt || cu.updatedAt,
          lastQuizAt: '',
          totalQuizSeconds: 0,
          updatedAt: cu.updatedAt || cu.createdAt,
          quizLogs: [],
          banned: isBanned,
          banReason: banRec?.reason || '',
          bannedAt: banRec?.bannedAt || '',
        });
      } else {
        const useCloudTotals = cu.totalAnswersCount > existing.totalAnswersCount;
        const totalAnswersCount = useCloudTotals ? cu.totalAnswersCount : existing.totalAnswersCount;
        const correctAnswersCount = useCloudTotals
          ? cu.correctAnswersCount
          : existing.correctAnswersCount;
        const useCloudJp = cu.jpToEnTotal > existing.jpToEnTotal;
        const jpToEnTotal = useCloudJp ? cu.jpToEnTotal : existing.jpToEnTotal;
        const jpToEnCorrect = useCloudJp ? cu.jpToEnCorrect : existing.jpToEnCorrect;
        const useCloudEn = cu.enToJpTotal > existing.enToJpTotal;
        const enToJpTotal = useCloudEn ? cu.enToJpTotal : existing.enToJpTotal;
        const enToJpCorrect = useCloudEn ? cu.enToJpCorrect : existing.enToJpCorrect;
        const useCloudSprint = cu.sprintAnswersTotal > existing.sprintAnswersTotal;
        const sprintAnswersTotal = useCloudSprint
          ? cu.sprintAnswersTotal
          : existing.sprintAnswersTotal;
        const sprintCorrectTotal = useCloudSprint
          ? cu.sprintCorrectTotal
          : existing.sprintCorrectTotal;
        const email = existing.email || extra?.email || '';
        const resolvedName =
          cleanName(existing.displayName) ||
          cleanName(cu.displayName) ||
          extra?.displayName ||
          (email ? email.split('@')[0] : '') ||
          `ユーザー (${cu.uid.slice(0, 6)})`;

        byUid.set(cu.uid, {
          ...existing,
          displayName: resolvedName,
          email,
          photoURL: existing.photoURL || cu.photoURL || '',
          totalAnswersCount,
          correctAnswersCount,
          incorrectAnswersCount: Math.max(0, totalAnswersCount - correctAnswersCount),
          cumulativeAccuracy: toPct(correctAnswersCount, totalAnswersCount),
          jpToEnCorrect,
          jpToEnTotal,
          jpToEnAccuracy: toPct(jpToEnCorrect, jpToEnTotal),
          enToJpCorrect,
          enToJpTotal,
          enToJpAccuracy: toPct(enToJpCorrect, enToJpTotal),
          bestSprintScore: Math.max(existing.bestSprintScore, cu.bestSprintScore),
          sprintLastScore: existing.sprintLastScore || cu.sprintLastScore,
          sprintRunsCount: Math.max(existing.sprintRunsCount, cu.sprintRunsCount),
          sprintCorrectTotal,
          sprintAnswersTotal,
          sprintAccuracy: toPct(sprintCorrectTotal, sprintAnswersTotal),
          solvedQuizzesCount: Math.max(existing.solvedQuizzesCount, cu.solvedQuizzesCount),
          viewedWordsCount: Math.max(existing.viewedWordsCount, cu.viewedWordsCount),
          masteredCount: Math.max(existing.masteredCount, cu.masteredCount),
          favoriteCount: Math.max(existing.favoriteCount, cu.favoriteCount),
          weakWordsCount: Math.max(existing.weakWordsCount, cu.weakWordsCount),
          pointsXP: Math.max(existing.pointsXP, cu.pointsXP),
          streakDays: Math.max(existing.streakDays, cu.streakDays),
          lastStudyDate:
            cu.lastStudyDate && (!existing.lastStudyDate || cu.lastStudyDate > existing.lastStudyDate)
              ? cu.lastStudyDate
              : existing.lastStudyDate,
          firstSeenAt: earliestIso(existing.firstSeenAt, cu.createdAt),
          updatedAt: latestIso(existing.updatedAt, cu.updatedAt),
        });
      }
    }

    const usersList = Array.from(byUid.values());
    let totalAnswers = 0;
    let totalCorrect = 0;
    let topSprintScore = 0;
    let totalSprintRuns = 0;
    let totalXP = 0;
    let totalMasteredWords = 0;
    let totalQuizSeconds = 0;

    for (const u of usersList) {
      totalAnswers += u.totalAnswersCount;
      totalCorrect += u.correctAnswersCount;
      if (u.bestSprintScore > topSprintScore) topSprintScore = u.bestSprintScore;
      totalSprintRuns += u.sprintRunsCount;
      totalXP += u.pointsXP;
      totalMasteredWords += u.masteredCount;
      totalQuizSeconds += u.totalQuizSeconds || 0;
    }

    return {
      summary: {
        totalUsers: usersList.length,
        totalAnswers,
        totalCorrect,
        globalAccuracy: toPct(totalCorrect, totalAnswers),
        topSprintScore,
        totalSprintRuns,
        totalXP,
        totalMasteredWords,
        totalQuizSeconds,
        pendingFeedbackCount: overview?.summary.pendingFeedbackCount ?? pendingCount,
        bannedUsersCount: bannedAccounts.length,
      },
      users: usersList,
      recentSprintRuns: overview?.recentSprintRuns || [],
      bannedAccounts,
    };
  }, [overview, cloudUsers, reports, sharedBooks, bannedAccounts, bannedLookup, pendingCount]);

  const filteredUsers = useMemo(() => {
    if (!mergedOverview) return [];
    const q = search.trim().toLowerCase();
    const list = q
      ? mergedOverview.users.filter(
          (u) =>
            u.displayName.toLowerCase().includes(q) ||
            u.email.toLowerCase().includes(q) ||
            u.uid.toLowerCase().includes(q)
        )
      : [...mergedOverview.users];

    list.sort((a, b) => {
      if (sortKey === 'updatedAt') {
        const at = a.updatedAt || a.lastQuizAt || a.firstSeenAt || '';
        const bt = b.updatedAt || b.lastQuizAt || b.firstSeenAt || '';
        return bt.localeCompare(at);
      }
      if (sortKey === 'lastQuizAt') {
        const at = a.lastQuizAt || a.lastStudyDate || a.updatedAt || '';
        const bt = b.lastQuizAt || b.lastStudyDate || b.updatedAt || '';
        return bt.localeCompare(at);
      }
      if (sortKey === 'accuracy') {
        if (b.cumulativeAccuracy !== a.cumulativeAccuracy) {
          return b.cumulativeAccuracy - a.cumulativeAccuracy;
        }
        return b.totalAnswersCount - a.totalAnswersCount;
      }
      if (sortKey === 'bestScore') {
        if (b.bestSprintScore !== a.bestSprintScore) return b.bestSprintScore - a.bestSprintScore;
        return b.cumulativeAccuracy - a.cumulativeAccuracy;
      }
      if (sortKey === 'answers') {
        return b.totalAnswersCount - a.totalAnswersCount;
      }
      return b.pointsXP - a.pointsXP;
    });
    return list;
  }, [mergedOverview, search, sortKey]);

  const renderUserDetail = (u: AdminUserRecord) => {
    const isBanBusy = banProcessingKey === u.uid || (u.email && banProcessingKey === u.email);
    return (
      <div className="mt-3 p-4 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.06] border border-slate-900/10 dark:border-white/10 space-y-4 text-xs tabular-nums">
        {/* Account Status & Moderation Action */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-slate-900/10 dark:border-white/10">
          <div className="space-y-0.5 min-w-0">
            <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 break-all">
              UID: {u.uid}
              {u.email ? ` · ${u.email}` : ''}
            </p>
            {u.banned ? (
              <p className="text-xs font-bold text-rose-600 dark:text-rose-400">
                BAN中 ({formatDateTime(u.bannedAt)})
                {u.banReason ? ` · 理由: ${u.banReason}` : ''}
              </p>
            ) : (
              <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                アカウント状態: 有効
              </p>
            )}
          </div>
          <div className="shrink-0">
            {u.banned ? (
              <GlassButton
                id={`admin-unban-user-${u.uid}`}
                size="sm"
                material="tinted"
                disabled={Boolean(isBanBusy)}
                onClick={() =>
                  void handleUnbanUser({
                    uid: u.uid,
                    email: u.email,
                    displayName: u.displayName,
                  })
                }
                icon={isBanBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldOff className="w-3.5 h-3.5" />}
                iconPosition="start"
                className="bg-emerald-600 dark:bg-emerald-500 text-white"
              >
                BAN解除
              </GlassButton>
            ) : (
              <GlassButton
                id={`admin-ban-user-${u.uid}`}
                size="sm"
                material="clear"
                disabled={Boolean(isBanBusy)}
                onClick={() =>
                  openBanDialog({
                    uid: u.uid,
                    email: u.email,
                    displayName: u.displayName,
                  })
                }
                icon={<Ban className="w-3.5 h-3.5" />}
                iconPosition="start"
                className="text-rose-600 dark:text-rose-400"
              >
                このアカウントをBAN
              </GlassButton>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <span className="text-slate-500 dark:text-slate-400 block">累計正答率</span>
            <span className="font-extrabold text-[#007AFF] dark:text-[#60A5FA]">
              {u.cumulativeAccuracy}% ({u.correctAnswersCount}/{u.totalAnswersCount} · 誤答{u.incorrectAnswersCount})
            </span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400 block">日→英 (入力)</span>
            <span className="font-extrabold text-slate-900 dark:text-white">
              {u.jpToEnAccuracy}% ({u.jpToEnCorrect}/{u.jpToEnTotal})
            </span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400 block">英→日 (4択)</span>
            <span className="font-extrabold text-slate-900 dark:text-white">
              {u.enToJpAccuracy}% ({u.enToJpCorrect}/{u.enToJpTotal})
            </span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400 block">30秒ベスト / 回数</span>
            <span className="font-extrabold text-amber-600 dark:text-amber-400">
              最高 {u.bestSprintScore}問 · {u.sprintRunsCount}回 ({u.sprintAccuracy}%)
            </span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400 block">最終同期日時</span>
            <span className="font-bold text-slate-900 dark:text-white">
              {formatDateTime(u.updatedAt)}
            </span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400 block">初回登録・同期</span>
            <span className="font-bold text-slate-700 dark:text-slate-300">
              {formatDateTime(u.firstSeenAt)}
            </span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400 block">最終クイズ / 学習日</span>
            <span className="font-bold text-slate-700 dark:text-slate-300">
              {u.lastQuizAt ? formatDateTime(u.lastQuizAt) : u.lastStudyDate || '記録なし'}
            </span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400 block">習得 / 要復習 / ★</span>
            <span className="font-bold text-slate-900 dark:text-white">
              {u.masteredCount} / {u.weakWordsCount} / {u.favoriteCount}
            </span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400 block">XP / 連続日数 / 閲覧</span>
            <span className="font-bold text-slate-900 dark:text-white">
              {u.pointsXP.toLocaleString()} XP · {u.streakDays}日 · {u.viewedWordsCount}語
            </span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400 block">累計クイズ時間 / 回数</span>
            <span className="font-bold text-slate-900 dark:text-white">
              {u.totalQuizSeconds > 0 ? formatDuration(u.totalQuizSeconds) : '-'} · {u.solvedQuizzesCount}回
            </span>
          </div>
        </div>

      {/* Individual User Quiz Attempt History */}
      <div className="pt-3 border-t border-slate-900/10 dark:border-white/10 space-y-2">
        <p className="font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
          <Clock className="w-3.5 h-3.5 text-[#007AFF]" />
          クイズ挑戦履歴 ({u.quizLogs.length}件)
        </p>

        {u.quizLogs.length === 0 ? (
          <p className="text-[11px] text-slate-500 dark:text-slate-400 py-2">
            個別のクイズ完了ログはまだありません（同期済み累計データのみ記録）。
          </p>
        ) : (
          <div className="max-h-52 overflow-y-auto divide-y divide-slate-900/10 dark:divide-white/10">
            {u.quizLogs.map((log) => (
              <div key={log.id} className="py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-bold text-slate-900 dark:text-white">
                    {formatDateTime(log.attemptedAt)}
                    <span className="ml-2 text-[11px] font-semibold text-[#007AFF] dark:text-[#60A5FA]">
                      {log.mode === 'sprint'
                        ? '30秒チャレンジ'
                        : log.mode === 'battle'
                          ? '対戦'
                          : '通常テスト'}
                    </span>
                    {log.chapterLabel && (
                      <span className="ml-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                        · {log.chapterLabel}
                      </span>
                    )}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {log.quizType === QuizType.EN_TO_JP ? '英→日 (4択)' : '日→英 (入力)'} · 所要{' '}
                    {formatDuration(log.durationSec)}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <span className="font-black text-slate-900 dark:text-white">
                    {log.score}/{log.total}
                  </span>
                  <span className="ml-2 font-extrabold text-emerald-600 dark:text-emerald-400">
                    {log.accuracy}%
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
    );
  };

  const renderFeedbackCard = (report: WordFeedbackReport) => {
    const catMeta = getCategoryMeta(report.category);
    const statusMeta = getStatusMeta(report.status);
    const draft = drafts[report.id] || createDraftFromReport(report);
    const isBusy = processingReportId === report.id;
    const showEditor = report.status === 'pending' || Boolean(expandedReportIds[report.id]);

    return (
      <GlassCard
        key={report.id}
        id={`admin-feedback-card-${report.id}`}
        className="p-4 sm:p-5 space-y-3.5"
      >
        {/* Top Row: Badges & Reporter */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${catMeta.className}`}>
              {catMeta.label}
            </span>
            <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${statusMeta.className}`}>
              {statusMeta.label}
            </span>
            {report.appliedWordId && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 tabular-nums">
                反映ID: {report.appliedWordId}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums min-w-0">
            <span className="break-all">
              {formatDateTime(report.createdAt)} · 提出者:{' '}
              <span className="font-bold text-slate-700 dark:text-slate-200">{report.reporterName}</span>
              {report.reporterEmail ? ` (${report.reporterEmail})` : ''}
            </span>
            {(report.reporterUid || report.reporterEmail) && (
              isReporterBanned(report) ? (
                <button
                  type="button"
                  onClick={() =>
                    void handleUnbanUser({
                      uid: report.reporterUid,
                      email: report.reporterEmail,
                      displayName: report.reporterName,
                    })
                  }
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-400 hover:bg-rose-500/25 cursor-pointer transition-colors"
                >
                  <ShieldOff className="w-3 h-3" />
                  <span>BAN中 (解除)</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    openBanDialog({
                      uid: report.reporterUid,
                      email: report.reporterEmail,
                      displayName: report.reporterName,
                    })
                  }
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-900/[0.06] dark:bg-white/[0.1] text-rose-600 dark:text-rose-400 hover:bg-rose-500/15 cursor-pointer transition-colors"
                >
                  <Ban className="w-3 h-3" />
                  <span>提出者をBAN</span>
                </button>
              )
            )}
          </div>
        </div>

        {/* Original Target Summary (when reporting an existing word) */}
        {report.category !== 'add_word' && (
          <div className="p-3 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.06] border border-slate-900/10 dark:border-white/10 text-xs space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                元の登録内容 (ID: {report.targetWordId ?? '-'}
                {report.targetChapter ? ` · Stage ${report.targetChapter}` : ''})
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-900/10 dark:bg-white/15 text-slate-700 dark:text-slate-200">
                現在の品詞: {report.targetPartOfSpeech || '未設定'}
              </span>
            </div>
            <p className="font-extrabold text-sm text-slate-900 dark:text-white">
              {report.targetWord}{' '}
              <span className="font-semibold text-xs text-slate-600 dark:text-slate-300">
                — {report.targetMeaning}
              </span>
            </p>
          </div>
        )}

        {/* User Comment */}
        {report.comment && (
          <div className="px-3.5 py-2.5 rounded-2xl bg-amber-500/[0.08] border border-amber-500/20 text-xs text-slate-800 dark:text-slate-200">
            <span className="font-bold text-amber-700 dark:text-amber-300 mr-1.5">コメント:</span>
            <span className="whitespace-pre-wrap">{report.comment}</span>
          </div>
        )}

        {/* Resolved Summary & Toggle */}
        {report.status !== 'pending' && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
            <div className="text-slate-500 dark:text-slate-400 space-y-0.5">
              <p>
                処理日時: {formatDateTime(report.reviewedAt)}
                {report.adminNote ? ` · メモ: ${report.adminNote}` : ''}
              </p>
              <p className="font-semibold text-slate-700 dark:text-slate-200">
                記録内容: {report.proposedWord || report.targetWord} / {report.proposedMeaning || report.targetMeaning} ({report.proposedPartOfSpeech || report.targetPartOfSpeech})
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <GlassButton
                size="sm"
                material="clear"
                onClick={() =>
                  setExpandedReportIds((prev) => ({
                    ...prev,
                    [report.id]: !prev[report.id],
                  }))
                }
              >
                {showEditor ? '編集を閉じる' : '編集・再承認'}
              </GlassButton>
              <GlassButton
                size="sm"
                material="clear"
                disabled={isBusy}
                onClick={() => handleResolveReport(report, 'reopen')}
                icon={<RotateCcw className="w-3.5 h-3.5" />}
                iconPosition="start"
              >
                未対応に戻す
              </GlassButton>
              <GlassButton
                size="sm"
                material="clear"
                disabled={isBusy}
                onClick={() => handleDeleteReport(report.id)}
                icon={<Trash2 className="w-3.5 h-3.5" />}
                iconPosition="start"
                className="text-rose-600 dark:text-rose-400"
              >
                削除
              </GlassButton>
            </div>
          </div>
        )}

        {/* Review & Approval Editor */}
        {showEditor && (
          <div className="pt-3 border-t border-slate-900/10 dark:border-white/10 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
              <div className="space-y-1">
                <label className="font-bold text-slate-600 dark:text-slate-300 block">
                  英単語
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={draft.word}
                  onChange={(e) => updateDraft(report, { word: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                />
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-600 dark:text-slate-300 block">
                  日本語の意味
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={draft.meaning}
                  onChange={(e) => updateDraft(report, { meaning: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
              <div className="space-y-1">
                <span className="font-bold text-slate-600 dark:text-slate-300 block">品詞</span>
                <div className="flex flex-wrap gap-1.5">
                  {POS_CHOICES.map((pos) => {
                    const selected = draft.partOfSpeech === pos;
                    return (
                      <button
                        key={pos}
                        type="button"
                        onClick={() => updateDraft(report, { partOfSpeech: pos })}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-bold transition-all cursor-pointer border ${
                          selected
                            ? 'bg-[#007AFF] dark:bg-[#0A84FF] text-white border-transparent'
                            : 'bg-slate-900/[0.04] dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 border-slate-900/10 dark:border-white/15'
                        }`}
                      >
                        {pos}
                      </button>
                    );
                  })}
                </div>
              </div>

              {report.category === 'add_word' && (
                <div className="space-y-1 shrink-0">
                  <span className="font-bold text-slate-600 dark:text-slate-300 block">
                    追加先ステージ
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {[1, 2, 3, 4, 5].map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => updateDraft(report, { chapter: st })}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer border ${
                          draft.chapter === st
                            ? 'bg-emerald-600 text-white border-transparent'
                            : 'bg-slate-900/[0.04] dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 border-slate-900/10 dark:border-white/15'
                        }`}
                      >
                        {st === 5 ? '追加単語' : `St.${st}`}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {(report.category === 'add_word' || draft.example || draft.exampleTranslation) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <input
                  type="text"
                  maxLength={300}
                  value={draft.example}
                  onChange={(e) => updateDraft(report, { example: e.target.value })}
                  placeholder="例文 (任意)"
                  className="w-full px-3 py-1.5 rounded-xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                />
                <input
                  type="text"
                  maxLength={300}
                  value={draft.exampleTranslation}
                  onChange={(e) => updateDraft(report, { exampleTranslation: e.target.value })}
                  placeholder="例文和訳 (任意)"
                  className="w-full px-3 py-1.5 rounded-xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-center text-xs">
              <input
                type="text"
                maxLength={300}
                value={draft.adminNote}
                onChange={(e) => updateDraft(report, { adminNote: e.target.value })}
                placeholder="管理者メモ (任意)"
                className="w-full px-3 py-2 rounded-xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
              />

              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={draft.applyToWordbook}
                  onChange={(e) => updateDraft(report, { applyToWordbook: e.target.checked })}
                  className="w-4 h-4 rounded accent-[#007AFF]"
                />
                <span>承認時に全員の単語帳へ即反映する</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <GlassButton
                id={`reject-feedback-btn-${report.id}`}
                size="sm"
                material="clear"
                disabled={isBusy}
                onClick={() => handleResolveReport(report, 'reject')}
                icon={<X className="w-3.5 h-3.5" />}
                iconPosition="start"
                className="text-rose-600 dark:text-rose-400"
              >
                却下
              </GlassButton>
              <GlassButton
                id={`approve-feedback-btn-${report.id}`}
                size="sm"
                material="tinted"
                disabled={isBusy}
                onClick={() => handleResolveReport(report, 'approve')}
                icon={isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                iconPosition="start"
                className="bg-emerald-600 dark:bg-emerald-500 text-white"
              >
                {draft.applyToWordbook ? '承認して反映' : '承認済みにする'}
              </GlassButton>
            </div>
          </div>
        )}
      </GlassCard>
    );
  };

  return (
    <div className="max-w-5xl mx-auto px-3 sm:px-4 py-4 space-y-5">
      <GlassCard className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 min-w-0">
          <GlassButton
            id="admin-back-to-app-btn"
            size="sm"
            material="clear"
            onClick={onExit}
            icon={<ArrowLeft className="w-4 h-4" />}
            iconPosition="start"
          >
            戻る
          </GlassButton>
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
              <span className="truncate">データ管理コンソール</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 break-words">
              ユーザー統計と単語指摘・追加提案の承認を管理できます
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {authUser && isVerifiedAdminUser(authUser) && (
            <GlassButton
              id="admin-rebuild-word-stats-btn"
              size="sm"
              disabled={rebuildingStats}
              onClick={handleRebuildGlobalWordStats}
              icon={
                rebuildingStats ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <BarChart3 className="w-3.5 h-3.5 text-[#007AFF] dark:text-[#60A5FA]" />
                )
              }
              iconPosition="start"
            >
              {rebuildingStats ? '再集計中...' : '正答率を再集計'}
            </GlassButton>
          )}
          <GlassButton
            id="admin-refresh-btn"
            size="sm"
            disabled={loading}
            onClick={fetchAll}
            icon={loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            iconPosition="start"
          >
            更新
          </GlassButton>
          <GlassButton
            id="admin-logout-btn"
            size="sm"
            material="clear"
            onClick={onLogout}
            icon={<LogOut className="w-3.5 h-3.5" />}
            iconPosition="start"
            className="text-rose-600 dark:text-rose-400"
          >
            ロック
          </GlassButton>
        </div>
      </GlassCard>

      {/* Primary Section Switcher */}
      <GlassTabs<AdminSection>
        aria-label="管理セクション"
        value={activeSection}
        onValueChange={(val) => {
          setActiveSection(val);
          setFeedbackMessage('');
          setError('');
        }}
        size="md"
        className="w-full grid grid-cols-2 sm:grid-cols-4"
        itemClassName="min-w-0 !px-1.5 sm:!px-2 text-[11px] sm:text-sm"
        options={[
          {
            value: 'users',
            label: mergedOverview
              ? `ユーザー統計 (${mergedOverview.summary.totalUsers})`
              : 'ユーザー統計',
          },
          {
            value: 'feedback',
            label: pendingCount > 0 ? `指摘・提案 (${pendingCount})` : `指摘・提案 (${reports.length})`,
          },
          {
            value: 'sharedBooks',
            label: sharedBooks.length > 0 ? `公開単語帳 (${sharedBooks.length})` : '公開単語帳',
          },
          {
            value: 'banned',
            label: bannedAccounts.length > 0 ? `BAN管理 (${bannedAccounts.length})` : 'BAN管理',
          },
        ]}
      />

      {error && (
        <div className="p-3.5 rounded-2xl bg-rose-500/12 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {feedbackMessage && (
        <div className="p-3.5 rounded-2xl bg-emerald-500/12 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs font-bold flex items-center justify-between gap-2">
          <span>{feedbackMessage}</span>
          <button
            type="button"
            onClick={() => setFeedbackMessage('')}
            className="p-1 opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {activeSection === 'feedback' ? (
        <div className="space-y-4">
          <GlassCard className="p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200">
                <Flag className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA]" />
                <span>ユーザーからの単語追加提案・誤訳/品詞の指摘（全{reports.length.toLocaleString()}件 · 上限なし）</span>
              </div>

              <GlassTabs<FeedbackFilter>
                aria-label="指摘ステータス絞り込み"
                value={feedbackFilter}
                onValueChange={setFeedbackFilter}
                size="sm"
                className="w-full sm:w-auto grid grid-cols-2 sm:inline-flex"
                itemClassName="min-w-0 !px-2 text-[11px]"
                options={[
                  { value: 'pending', label: `未対応 (${pendingCount})` },
                  { value: 'approved', label: `承認 (${approvedCount})` },
                  { value: 'rejected', label: `却下 (${rejectedCount})` },
                  { value: 'all', label: `全件 (${reports.length})` },
                ]}
              />
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="admin-feedback-search-input"
                type="text"
                value={feedbackSearch}
                onChange={(e) => setFeedbackSearch(e.target.value)}
                placeholder="単語・意味・コメント・提出者名・メール・UIDで検索..."
                className="w-full pl-9 pr-3.5 py-2 rounded-full bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
              />
            </div>
          </GlassCard>

          {filteredReports.length === 0 ? (
            <GlassCard className="p-10 text-center space-y-2">
              <Flag className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                該当する指摘・提案はありません。
              </p>
            </GlassCard>
          ) : (
            <div className="space-y-3">
              {filteredReports.map(renderFeedbackCard)}
            </div>
          )}
        </div>
      ) : activeSection === 'banned' ? (
        <div className="space-y-4">
          <GlassCard className="p-5 space-y-4">
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Ban className="w-4 h-4 text-rose-500" />
                アカウントを手動でBANする
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                メールアドレスまたはFirebase UIDを指定してアカウントの利用を停止できます。停止中はクラウド同期・ランキング・単語帳共有・指摘送信がブロックされます。
              </p>
            </div>

            <form onSubmit={handleManualBanSubmit} className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                id="admin-manual-ban-identifier"
                type="text"
                value={manualBanIdentifier}
                onChange={(e) => setManualBanIdentifier(e.target.value)}
                placeholder="メールアドレス または UID"
                className="w-full px-3.5 py-2 rounded-xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-rose-500"
              />
              <input
                id="admin-manual-ban-reason"
                type="text"
                maxLength={300}
                value={manualBanReason}
                onChange={(e) => setManualBanReason(e.target.value)}
                placeholder="停止理由（任意）"
                className="w-full px-3.5 py-2 rounded-xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-rose-500"
              />
              <GlassButton
                id="admin-manual-ban-submit"
                type="submit"
                size="sm"
                material="tinted"
                disabled={!manualBanIdentifier.trim() || Boolean(banProcessingKey)}
                icon={banProcessingKey?.startsWith('manual:') ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Ban className="w-3.5 h-3.5" />}
                iconPosition="start"
                className="bg-rose-600 dark:bg-rose-500 text-white w-full"
              >
                アカウントをBANする
              </GlassButton>
            </form>
          </GlassCard>

          <GlassCard className="p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2 pb-2 border-b border-slate-900/10 dark:border-white/10">
              <span>現在BANされているアカウント ({bannedAccounts.length}件)</span>
            </h3>

            {bannedAccounts.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-8 text-center">
                現在BANされているアカウントはありません。
              </p>
            ) : (
              <div className="divide-y divide-slate-900/10 dark:divide-white/10">
                {bannedAccounts.map((rec) => {
                  const isBusy = banProcessingKey === rec.key;
                  return (
                    <div
                      key={rec.key}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-500/15 text-rose-600 dark:text-rose-400">
                            BAN中
                          </span>
                          <span className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                            {rec.displayName || rec.email || rec.uid || rec.key}
                          </span>
                        </div>
                        <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 break-all">
                          {rec.email ? `Email: ${rec.email}` : ''}
                          {rec.email && rec.uid ? ' · ' : ''}
                          {rec.uid ? `UID: ${rec.uid}` : ''}
                        </p>
                        {rec.reason && (
                          <p className="text-xs text-rose-700 dark:text-rose-300 font-semibold">
                            理由: {rec.reason}
                          </p>
                        )}
                        <p className="text-[10px] text-slate-400 dark:text-slate-500 tabular-nums">
                          停止日時: {formatDateTime(rec.bannedAt)}
                        </p>
                      </div>

                      <div className="shrink-0">
                        <GlassButton
                          id={`admin-unban-record-${rec.key}`}
                          size="sm"
                          material="tinted"
                          disabled={isBusy}
                          onClick={() =>
                            void handleUnbanUser({
                              key: rec.key,
                              uid: rec.uid,
                              email: rec.email,
                              displayName: rec.displayName,
                            })
                          }
                          icon={isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldOff className="w-3.5 h-3.5" />}
                          iconPosition="start"
                          className="bg-emerald-600 dark:bg-emerald-500 text-white"
                        >
                          BAN解除
                        </GlassButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </GlassCard>
        </div>
      ) : activeSection === 'sharedBooks' ? (
        <div className="space-y-4">
          <GlassCard className="p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200">
              <Globe className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA]" />
              <span>ユーザーが公開している単語帳（{sharedBooks.length}件）</span>
            </div>
          </GlassCard>

          {sharedBooks.length === 0 ? (
            <GlassCard className="p-10 text-center space-y-2">
              <Globe className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                公開されている単語帳はまだありません。
              </p>
            </GlassCard>
          ) : (
            <div className="space-y-3">
              {sharedBooks.map((book) => {
                const isExpanded = Boolean(expandedSharedBookIds[book.id]);
                const isDeleting = deletingSharedBookId === book.id;
                return (
                  <GlassCard key={book.id} className="p-4 sm:p-5 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white break-words">
                          {book.title}
                        </h3>
                        {book.description && (
                          <p className="text-xs text-slate-600 dark:text-slate-300 break-words">
                            {book.description}
                          </p>
                        )}
                        <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                          作成: {book.authorName} · 収録 {book.wordCount}語 · 取り込み {book.importCount}回 · 更新 {formatDateTime(book.updatedAt)}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <GlassButton
                          size="sm"
                          material="clear"
                          onClick={() =>
                            setExpandedSharedBookIds((prev) => ({
                              ...prev,
                              [book.id]: !prev[book.id],
                            }))
                          }
                          icon={<Eye className="w-3.5 h-3.5" />}
                          iconPosition="start"
                        >
                          {isExpanded ? '閉じる' : '単語一覧'}
                        </GlassButton>
                        <GlassButton
                          id={`admin-delete-shared-book-${book.id}`}
                          size="sm"
                          material="clear"
                          disabled={isDeleting}
                          onClick={() => void handleDeleteSharedBook(book)}
                          icon={
                            isDeleting ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" />
                            )
                          }
                          iconPosition="start"
                          className="text-rose-600 dark:text-rose-400"
                        >
                          削除
                        </GlassButton>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="pt-2 border-t border-slate-900/10 dark:border-white/10 max-h-56 overflow-y-auto space-y-1.5">
                        {book.words.map((w, idx) => (
                          <div
                            key={`${book.id}-${w.word}-${idx}`}
                            className="px-3 py-1.5 rounded-xl bg-slate-900/[0.035] dark:bg-white/[0.06] flex items-center justify-between gap-2 text-xs"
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
                  </GlassCard>
                );
              })}
            </div>
          )}
        </div>
      ) : loading && !mergedOverview ? (
        <GlassCard className="p-10 flex items-center justify-center gap-2 text-xs font-bold text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          読み込み中...
        </GlassCard>
      ) : mergedOverview ? (
        <>
          {cloudUsersNotice && (
            <div className="px-3.5 py-2.5 rounded-2xl bg-amber-500/12 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-xs font-semibold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{cloudUsersNotice}</span>
            </div>
          )}

          {/* Global Summary */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5 tabular-nums">
            <GlassCard className="p-3.5 sm:p-4 rounded-[24px] min-w-0">
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-[#007AFF] shrink-0" />
                <span className="truncate">{cloudUsersLoaded ? '全期間登録ユーザー' : '同期済みユーザー'}</span>
              </p>
              <p className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white mt-1 break-words">
                {mergedOverview.summary.totalUsers}人
              </p>
              <p className="text-[11px] text-rose-600 dark:text-rose-400 font-semibold mt-1 break-words">
                うちBAN中: {mergedOverview.summary.bannedUsersCount ?? bannedAccounts.length}人
              </p>
            </GlassCard>

            <GlassCard className="p-3.5 sm:p-4 rounded-[24px] min-w-0">
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                全体累計正答率
              </p>
              <p className="text-xl sm:text-2xl font-black text-[#007AFF] dark:text-[#60A5FA] mt-1 break-words">
                {mergedOverview.summary.globalAccuracy}%
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 break-words">
                {mergedOverview.summary.totalCorrect.toLocaleString()} / {mergedOverview.summary.totalAnswers.toLocaleString()}問
              </p>
            </GlassCard>

            <GlassCard className="p-3.5 sm:p-4 rounded-[24px] min-w-0">
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                30秒最高スコア
              </p>
              <p className="text-xl sm:text-2xl font-black text-amber-600 dark:text-amber-400 mt-1 break-words">
                {mergedOverview.summary.topSprintScore}問
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 break-words">
                総挑戦 {mergedOverview.summary.totalSprintRuns}回
              </p>
            </GlassCard>

            <GlassCard className="p-3.5 sm:p-4 rounded-[24px] min-w-0">
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                合計習得語数 / XP
              </p>
              <p className="text-xl sm:text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-1 break-words">
                {mergedOverview.summary.totalMasteredWords.toLocaleString()}語
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 break-words">
                累計 {mergedOverview.summary.totalXP.toLocaleString()} XP
              </p>
            </GlassCard>
          </div>

          {/* Per-User Analytics List */}
          <GlassCard className="p-4 sm:p-6 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="admin-user-search-input"
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="名前・メールアドレス・UIDで検索..."
                  className="w-full pl-9 pr-3.5 py-2 rounded-full bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
                />
              </div>

              <GlassTabs<AdminSortKey>
                aria-label="ユーザー並び替え"
                value={sortKey}
                onValueChange={setSortKey}
                size="sm"
                className="w-full md:w-auto grid grid-cols-3 sm:grid-cols-6 md:inline-flex"
                itemClassName="min-w-0 px-1.5! sm:px-2.5! text-[11px] sm:text-xs"
                options={[
                  { value: 'updatedAt', label: '最終同期' },
                  { value: 'lastQuizAt', label: '最終挑戦' },
                  { value: 'accuracy', label: '正答率' },
                  { value: 'bestScore', label: '30秒' },
                  { value: 'answers', label: '解答数' },
                  { value: 'xp', label: 'XP' },
                ]}
              />
            </div>

            {filteredUsers.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-8 text-center">
                同期されているユーザーデータがまだありません。
              </p>
            ) : (
              <div className="divide-y divide-slate-900/10 dark:divide-white/10">
                {filteredUsers.map((u) => {
                  const isExpanded = expandedUid === u.uid;
                  const safePhoto = getSafePhotoUrl(u.photoURL);
                  return (
                    <div key={u.uid} className="py-3">
                      <button
                        type="button"
                        onClick={() => setExpandedUid(isExpanded ? null : u.uid)}
                        className="w-full text-left flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-900/[0.03] dark:hover:bg-white/[0.04] p-2.5 rounded-2xl transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {safePhoto ? (
                            <img
                              src={safePhoto}
                              alt={u.displayName}
                              className="w-9 h-9 rounded-full object-cover shrink-0 border border-slate-900/10 dark:border-white/15"
                              referrerPolicy="no-referrer"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-full bg-[#007AFF] text-white text-xs font-extrabold flex items-center justify-center shrink-0">
                              {u.displayName.charAt(0).toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <p className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                                {u.displayName}
                              </p>
                              {u.banned && (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-500/15 text-rose-600 dark:text-rose-400 shrink-0">
                                  BAN中
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {u.email || u.uid}
                            </p>
                            <p className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5">
                              <span>最終同期: {formatDateTime(u.updatedAt)}</span>
                              {(u.lastQuizAt || u.lastStudyDate) && (
                                <span>
                                  最終学習: {u.lastQuizAt ? formatDateTime(u.lastQuizAt) : u.lastStudyDate}
                                </span>
                              )}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center justify-between sm:justify-end gap-2 sm:gap-4 shrink-0 tabular-nums text-xs w-full sm:w-auto">
                          <div className="grid grid-cols-4 gap-2 sm:gap-4 text-left sm:text-right flex-1 sm:flex-none min-w-0">
                            <div className="min-w-0">
                              <span className="text-[10px] text-slate-400 block truncate">正答率</span>
                              <span className="font-black text-[#007AFF] dark:text-[#60A5FA]">
                                {u.cumulativeAccuracy}%
                              </span>
                            </div>
                            <div className="min-w-0">
                              <span className="text-[10px] text-slate-400 block truncate">解答数</span>
                              <span className="font-bold text-slate-800 dark:text-slate-200">
                                {u.correctAnswersCount}/{u.totalAnswersCount}
                              </span>
                            </div>
                            <div className="min-w-0">
                              <span className="text-[10px] text-slate-400 block truncate">習得</span>
                              <span className="font-bold text-emerald-600 dark:text-emerald-400">
                                {u.masteredCount}語
                              </span>
                            </div>
                            <div className="min-w-0">
                              <span className="text-[10px] text-slate-400 block truncate">30秒</span>
                              <span className="font-black text-amber-600 dark:text-amber-400">
                                {u.bestSprintScore}問
                              </span>
                            </div>
                          </div>
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                          )}
                        </div>
                      </button>

                      {isExpanded && renderUserDetail(u)}
                    </div>
                  );
                })}
              </div>
            )}
          </GlassCard>

          {/* Recent 30s Sprint Runs */}
          <GlassCard className="p-5 sm:p-6 space-y-4">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2 pb-3 border-b border-slate-900/10 dark:border-white/10">
              <Zap className="w-4 h-4 text-amber-500" />
              最近の30秒チャレンジ記録 ({mergedOverview.recentSprintRuns.length}件)
            </h3>
            {mergedOverview.recentSprintRuns.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">
                まだ30秒チャレンジの記録がありません。
              </p>
            ) : (
              <div className="max-h-72 overflow-y-auto divide-y divide-slate-900/10 dark:divide-white/10 text-xs tabular-nums">
                {mergedOverview.recentSprintRuns.map((run) => (
                  <div key={run.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 dark:text-white truncate">
                        {run.displayName}{' '}
                        <span className="font-normal text-slate-500 dark:text-slate-400">
                          ({run.email || run.uid})
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {run.quizType === QuizType.EN_TO_JP ? '英→日 (4択)' : '日→英 (入力)'} ·{' '}
                        {formatDateTime(run.createdAt)}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="font-black text-amber-600 dark:text-amber-400 text-sm">
                        {run.score}問
                      </span>
                      <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                        正答率 {run.accuracy}% ({run.score}/{run.answeredCount})
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </GlassCard>
        </>
      ) : null}

      {/* Account BAN Confirmation Dialog */}
      <GlassDialog
        alert
        open={Boolean(banTarget)}
        onOpenChange={(open) => {
          if (!open && !banProcessingKey) {
            setBanTarget(null);
            setBanReasonInput('');
          }
        }}
      >
        <GlassDialogContent>
          <GlassDialogIcon className="text-rose-500">
            <Ban />
          </GlassDialogIcon>
          <GlassDialogTitle>アカウントをBANしますか？</GlassDialogTitle>
          <GlassDialogDescription>
            {`「${banTarget?.displayName || banTarget?.email || banTarget?.uid || ''}」を停止します。BANされたアカウントはクラウド同期・ランキング・単語帳共有・指摘送信が利用できなくなります（あとから解除可能です）。`}
          </GlassDialogDescription>
          <form onSubmit={handleConfirmBanUser} className="space-y-3">
            <input
              id="admin-ban-reason-input"
              type="text"
              maxLength={300}
              value={banReasonInput}
              onChange={(e) => setBanReasonInput(e.target.value)}
              placeholder="停止理由（任意 · 例: スパム投稿 / 不適切な表示名）"
              className="w-full px-3.5 py-2 rounded-xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-rose-500"
            />
            <GlassDialogFooter>
              <GlassDialogClose disabled={Boolean(banProcessingKey)} type="button">
                キャンセル
              </GlassDialogClose>
              <GlassButton
                id="admin-confirm-ban-btn"
                type="submit"
                material="tinted"
                disabled={Boolean(banProcessingKey)}
                icon={banProcessingKey ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Ban className="w-3.5 h-3.5" />}
                iconPosition="start"
                className="bg-rose-600 dark:bg-rose-500 text-white"
              >
                {banProcessingKey ? '処理中...' : 'BANする'}
              </GlassButton>
            </GlassDialogFooter>
          </form>
        </GlassDialogContent>
      </GlassDialog>
    </div>
  );
};
