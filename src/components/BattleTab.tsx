/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Swords,
  Users,
  Copy,
  Check,
  X,
  Trophy,
  Volume2,
  VolumeX,
  CornerDownLeft,
  ChevronDown,
  LogOut,
  RefreshCw,
  Star,
  Clock,
  Crown,
  Zap,
} from 'lucide-react';
import { AppTranslation, UserStats } from '../types';
import { GlassCard } from './liquid-glass/glass-card';
import { GlassButton } from './liquid-glass/glass-button';
import { GlassTabs } from './liquid-glass/glass-tabs';
import { GlassInput } from './liquid-glass/glass-input';
import {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  GlassDropdownMenuItem,
  GlassDropdownMenuSeparator,
  GlassDropdownMenuTrigger,
} from './liquid-glass/glass-dropdown-menu';

interface BattleTabProps {
  stats: UserStats;
  audioSpeed: number;
  audioEnabled: boolean;
  setAudioEnabled: (enabled: boolean) => void;
  onToggleFavorite?: (wordId: number) => void;
  onBattleComplete?: (correctRounds: number, wonMatch: boolean, durationSec?: number) => void;
  isActive?: boolean;
  t: AppTranslation;
}

type BattleStage = 1 | 2 | 3 | 4 | 'all' | 'custom';
type BattleStageTab = '1' | '2' | '3' | '4' | 'all' | 'custom';
type BattleCount = 1 | 5 | 10 | 15 | 20;
type BattleCountTab = '1' | '5' | '10' | '15' | '20';
type BattleQuizType = 'jp_to_en' | 'en_to_jp';
type LobbyMode = 'create' | 'join';

interface BattleSettings {
  stage: BattleStage;
  customStart: number;
  customEnd: number;
  questionCount: number;
  quizType: BattleQuizType;
}

interface BattlePlayerState {
  id: string;
  name: string;
  score: number;
  totalReactionMs: number;
  isHost: boolean;
  lockedOut: boolean;
}

interface BattleRoomState {
  id: string;
  hostId: string;
  status: 'lobby' | 'playing' | 'round_result' | 'finished';
  settings: BattleSettings;
  currentRoundIndex: number;
  totalRounds: number;
  players: BattlePlayerState[];
}

interface BattlePrompt {
  id: number;
  chapter: number;
  partOfSpeech: string;
  word?: string;
  options?: string[];
  meaning?: string;
  letterCount?: number;
  firstLetter?: string;
}

interface BattleRoundRecord {
  roundIndex: number;
  wordId: number;
  word: string;
  meaning: string;
  partOfSpeech: string;
  example: string;
  exampleTranslation: string;
  winnerId: string | null;
  winnerName: string | null;
  reactionMs: number | null;
}

const ERROR_MESSAGES: Record<string, { ja: string; en: string }> = {
  ROOM_NOT_FOUND: {
    ja: '指定された部屋番号が見つかりません。番号を確認してください。',
    en: 'Room number not found. Please check the code.',
  },
  INVALID_ROOM_ID: {
    ja: '有効な部屋番号（数字）を入力してください。',
    en: 'Please enter a valid numeric room number.',
  },
  ROOM_FULL: {
    ja: 'この部屋は満員です（最大4人）。',
    en: 'This room is full (max 4 players).',
  },
  MATCH_IN_PROGRESS: {
    ja: 'この部屋はすでに対戦中です。',
    en: 'This match is already in progress.',
  },
  NEED_MORE_PLAYERS: {
    ja: '対戦を開始するには2人以上必要です。',
    en: 'At least 2 players are required to start.',
  },
  ROOM_EXPIRED: {
    ja: '一定時間操作がなかったため部屋が閉じられました。',
    en: 'The room closed due to inactivity.',
  },
  SERVER_FULL: {
    ja: '現在サーバーが混み合っています。少し待ってから再度お試しください。',
    en: 'Server is currently busy. Please try again shortly.',
  },
  CONNECTION_ERROR: {
    ja: 'サーバーとの接続に失敗しました。再試行してください。',
    en: 'Failed to connect to the battle server. Please retry.',
  },
};

export const BattleTab: React.FC<BattleTabProps> = ({
  stats,
  audioSpeed,
  audioEnabled,
  setAudioEnabled,
  onToggleFavorite,
  onBattleComplete,
  isActive = true,
  t,
}) => {
  const isJa = t.battle === '対戦';

  const [nickname, setNickname] = useState<string>(() => {
    return localStorage.getItem('system_vocab_battle_name') || (isJa ? 'プレイヤー' : 'Player');
  });
  const [lobbyMode, setLobbyMode] = useState<LobbyMode>('create');
  const [joinCode, setJoinCode] = useState<string>('');

  const [stage, setStage] = useState<BattleStage>(1);
  const [customStartStr, setCustomStartStr] = useState<string>('1');
  const [customEndStr, setCustomEndStr] = useState<string>('100');
  const [questionCount, setQuestionCount] = useState<BattleCount>(5);
  const [quizType, setQuizType] = useState<BattleQuizType>('jp_to_en');

  const [connecting, setConnecting] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string>('');
  const [copiedCode, setCopiedCode] = useState<boolean>(false);

  const [myPlayerId, setMyPlayerId] = useState<string | null>(null);
  const [room, setRoom] = useState<BattleRoomState | null>(null);
  const [prompt, setPrompt] = useState<BattlePrompt | null>(null);
  const [roundResult, setRoundResult] = useState<{
    record: BattleRoundRecord;
    correctOptionIndex: number;
    isLastRound: boolean;
  } | null>(null);
  const [matchResult, setMatchResult] = useState<{
    reason: 'completed' | 'opponent_left';
    winnerIds: string[];
    history: BattleRoundRecord[];
  } | null>(null);

  const [typedAnswer, setTypedAnswer] = useState<string>('');
  const [wrongOptionIndex, setWrongOptionIndex] = useState<number | null>(null);
  const [wrongNotice, setWrongNotice] = useState<string>('');
  const [cooldownUntil, setCooldownUntil] = useState<number>(0);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(25);

  const wsRef = useRef<WebSocket | null>(null);
  const roundDeadlineRef = useRef<number>(0);
  const typingInputRef = useRef<HTMLInputElement>(null);
  const audioEnabledRef = useRef<boolean>(audioEnabled);
  const audioSpeedRef = useRef<number>(audioSpeed);
  const myPlayerIdRef = useRef<string | null>(myPlayerId);
  const onBattleCompleteRef = useRef(onBattleComplete);
  const matchStartedAtRef = useRef<number | null>(null);
  const tRef = useRef(t);
  const isJaRef = useRef(isJa);

  audioEnabledRef.current = audioEnabled;
  audioSpeedRef.current = audioSpeed;
  myPlayerIdRef.current = myPlayerId;
  onBattleCompleteRef.current = onBattleComplete;
  tRef.current = t;
  isJaRef.current = isJa;

  useEffect(() => {
    localStorage.setItem('system_vocab_battle_name', nickname);
  }, [nickname]);

  const speakWord = useCallback((text: string) => {
    if (!audioEnabledRef.current || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-US';
    utterance.rate = audioSpeedRef.current;
    window.speechSynthesis.speak(utterance);
  }, []);

  const closeSocket = useCallback(() => {
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      closeSocket();
    };
  }, [closeSocket]);

  // Countdown timer while a round is active
  useEffect(() => {
    if (!room || room.status !== 'playing') return;
    const tick = () => {
      const leftMs = Math.max(0, roundDeadlineRef.current - Date.now());
      setRemainingSeconds(Math.ceil(leftMs / 1000));
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [room?.status, room?.currentRoundIndex]);

  // Clear temporary cooldown indicator
  useEffect(() => {
    if (cooldownUntil <= Date.now()) return;
    const ms = cooldownUntil - Date.now();
    const timer = setTimeout(() => {
      setWrongNotice('');
    }, ms);
    return () => clearTimeout(timer);
  }, [cooldownUntil]);

  // Auto-focus typing input when a JP->EN round starts
  useEffect(() => {
    if (isActive && room?.status === 'playing' && room.settings.quizType === 'jp_to_en') {
      setTimeout(() => {
        typingInputRef.current?.focus();
      }, 60);
    }
  }, [isActive, room?.status, room?.currentRoundIndex, room?.settings.quizType]);

  const getNormalizedRange = () => {
    const rawS = parseInt(customStartStr, 10);
    const rawE = parseInt(customEndStr, 10);
    const s = Number.isFinite(rawS) ? Math.min(2027, Math.max(1, rawS)) : 1;
    const e = Number.isFinite(rawE) ? Math.min(2027, Math.max(1, rawE)) : 2027;
    return { start: Math.min(s, e), end: Math.max(s, e) };
  };

  const ensureSocketAndSend = (payload: unknown) => {
    setErrorText('');
    const existing = wsRef.current;
    if (existing && existing.readyState === WebSocket.OPEN) {
      existing.send(JSON.stringify(payload));
      return;
    }

    closeSocket();
    setConnecting(true);

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws/battle`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnecting(false);
      ws.send(JSON.stringify(payload));
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        switch (msg.type) {
          case 'room:joined': {
            setMyPlayerId(msg.playerId);
            setRoom(msg.room);
            setMatchResult(null);
            setRoundResult(null);
            setPrompt(null);
            setErrorText('');
            matchStartedAtRef.current = null;
            break;
          }
          case 'room:state': {
            setRoom(msg.room);
            if (msg.room?.status === 'lobby') {
              setMatchResult(null);
              setRoundResult(null);
              setPrompt(null);
              matchStartedAtRef.current = null;
            }
            break;
          }
          case 'room:left': {
            setRoom(null);
            setMyPlayerId(null);
            setPrompt(null);
            setRoundResult(null);
            setMatchResult(null);
            matchStartedAtRef.current = null;
            break;
          }
          case 'round:start': {
            if (matchStartedAtRef.current === null) {
              matchStartedAtRef.current = Date.now();
            }
            setRoom(msg.room);
            setPrompt(msg.prompt);
            setRoundResult(null);
            setMatchResult(null);
            setTypedAnswer('');
            setWrongOptionIndex(null);
            setWrongNotice('');
            setCooldownUntil(0);
            roundDeadlineRef.current = Date.now() + (Number(msg.timeLimitMs) || 25000);
            setRemainingSeconds(Math.ceil((Number(msg.timeLimitMs) || 25000) / 1000));
            if (msg.room?.settings?.quizType === 'en_to_jp' && msg.prompt?.word) {
              speakWord(msg.prompt.word);
            }
            break;
          }
          case 'answer:wrong': {
            if (msg.lockedOut) {
              if (typeof msg.selectedOptionIndex === 'number') {
                setWrongOptionIndex(msg.selectedOptionIndex);
              }
              setWrongNotice(tRef.current.battleWrongLocked);
            } else {
              const retryMs = Number(msg.retryInMs) || 900;
              setCooldownUntil(Date.now() + retryMs);
              setWrongNotice(tRef.current.battleWrongCooldown);
            }
            break;
          }
          case 'round:result': {
            setRoom(msg.room);
            setRoundResult({
              record: msg.record,
              correctOptionIndex: msg.correctOptionIndex,
              isLastRound: Boolean(msg.isLastRound),
            });
            setWrongNotice('');
            if (msg.record?.word) {
              speakWord(msg.record.word);
            }
            break;
          }
          case 'match:end': {
            setRoom(msg.room);
            setMatchResult({
              reason: msg.reason,
              winnerIds: msg.winnerIds || [],
              history: msg.history || [],
            });
            const pid = myPlayerIdRef.current;
            const me = (msg.room?.players || []).find((p: BattlePlayerState) => p.id === pid);
            const won = pid ? (msg.winnerIds || []).includes(pid) : false;
            const elapsedSec =
              matchStartedAtRef.current !== null
                ? Math.max(10, Math.min(3600, Math.round((Date.now() - matchStartedAtRef.current) / 1000)))
                : 30;
            matchStartedAtRef.current = null;
            if (me) {
              onBattleCompleteRef.current?.(me.score, won, elapsedSec);
            }
            break;
          }
          case 'room:error': {
            const code = String(msg.code || 'CONNECTION_ERROR');
            const entry = ERROR_MESSAGES[code] || ERROR_MESSAGES.CONNECTION_ERROR;
            setErrorText(isJaRef.current ? entry.ja : entry.en);
            if (code === 'ROOM_EXPIRED') {
              setRoom(null);
              setPrompt(null);
              setRoundResult(null);
              setMatchResult(null);
            }
            break;
          }
          default:
            break;
        }
      } catch {
        // ignore malformed packets
      }
    };

    ws.onerror = () => {
      setConnecting(false);
      setErrorText(isJa ? ERROR_MESSAGES.CONNECTION_ERROR.ja : ERROR_MESSAGES.CONNECTION_ERROR.en);
    };

    ws.onclose = () => {
      setConnecting(false);
      wsRef.current = null;
    };
  };

  const handleCreateRoom = () => {
    const { start, end } = getNormalizedRange();
    ensureSocketAndSend({
      type: 'room:create',
      nickname: nickname.trim() || (isJa ? 'プレイヤー1' : 'Player 1'),
      settings: {
        stage,
        customStart: start,
        customEnd: end,
        questionCount,
        quizType,
      },
    });
  };

  const handleJoinRoom = () => {
    const cleaned = joinCode.replace(/\D/g, '');
    if (!cleaned) {
      setErrorText(isJa ? ERROR_MESSAGES.INVALID_ROOM_ID.ja : ERROR_MESSAGES.INVALID_ROOM_ID.en);
      return;
    }
    ensureSocketAndSend({
      type: 'room:join',
      roomId: cleaned,
      nickname: nickname.trim() || (isJa ? 'プレイヤー' : 'Player'),
    });
  };

  const handleLeaveRoom = () => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'room:leave' }));
    }
    closeSocket();
    setRoom(null);
    setMyPlayerId(null);
    setPrompt(null);
    setRoundResult(null);
    setMatchResult(null);
    setErrorText('');
  };

  const handleSubmitChoice = (optionIdx: number) => {
    if (!room || room.status !== 'playing') return;
    const me = room.players.find((p) => p.id === myPlayerId);
    if (me?.lockedOut) return;
    ensureSocketAndSend({
      type: 'answer:submit',
      roundIndex: room.currentRoundIndex,
      answer: optionIdx,
    });
  };

  const handleSubmitTyping = () => {
    if (!room || room.status !== 'playing') return;
    if (!typedAnswer.trim()) return;
    if (Date.now() < cooldownUntil) return;
    ensureSocketAndSend({
      type: 'answer:submit',
      roundIndex: room.currentRoundIndex,
      answer: typedAnswer.trim(),
    });
  };

  const handleCopyRoomCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Clipboard fallback not critical
    }
  };

  const formatStageSummary = (s: BattleSettings): string => {
    if (s.stage === 'all') return isJa ? '全範囲 (1–2027)' : 'All (1–2027)';
    if (s.stage === 'custom') return `${t.customRange} (${s.customStart}–${s.customEnd})`;
    if (s.stage === 1) return 'Stage 1 (1–600)';
    if (s.stage === 2) return 'Stage 2 (601–1200)';
    if (s.stage === 3) return 'Stage 3 (1201–1700)';
    return 'Stage 4 (1701–2027)';
  };

  // --- 1. LOBBY SCREEN (CREATE / JOIN BY ROOM NUMBER) ---
  if (!room) {
    const normalizedRange = getNormalizedRange();
    const getStageLabel = (st: BattleStage): string => {
      if (st === 1) return 'Stage 1 (1–600)';
      if (st === 2) return 'Stage 2 (601–1200)';
      if (st === 3) return 'Stage 3 (1201–1700)';
      if (st === 4) return 'Stage 4 (1701–2027)';
      if (st === 'all') return `${t.allWords} (1–2027)`;
      return `${t.customRange} (${normalizedRange.start}–${normalizedRange.end})`;
    };

    return (
      <div className="max-w-5xl mx-auto px-3 sm:px-6 py-2 sm:py-3">
        <div className="space-y-3 sm:space-y-3.5">
          {/* Compact Title & Rule Summary */}
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 pb-2.5 border-b border-slate-900/10 dark:border-white/10">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <Swords className="w-4 h-4 sm:w-5 sm:h-5 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
              <span className="break-words">{t.battleTitle}</span>
            </h2>
            <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 font-medium">
              {t.battleSubtitle}
            </p>
          </div>

          {/* Player Name + Create/Join Mode on one row on desktop */}
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] items-end gap-2.5 sm:gap-3">
            <div className="space-y-1 min-w-0">
              <label htmlFor="battle-player-name" className="text-xs font-bold text-slate-700 dark:text-slate-200 block">
                {t.battlePlayerName}
              </label>
              <GlassInput
                id="battle-player-name"
                value={nickname}
                onValueChange={setNickname}
                maxLength={16}
                placeholder={isJa ? 'プレイヤー名を入力' : 'Enter your name'}
                clearLabel={isJa ? 'クリア' : 'Clear'}
                className="w-full"
              />
            </div>

            <GlassTabs<LobbyMode>
              aria-label="Battle lobby mode"
              value={lobbyMode}
              onValueChange={(v) => {
                setLobbyMode(v);
                setErrorText('');
              }}
              size="md"
              className="w-full sm:w-auto grid grid-cols-2 sm:inline-flex"
              itemClassName="min-w-0 px-3 text-xs sm:text-[13px] whitespace-nowrap"
              options={[
                { value: 'create', label: t.battleCreateRoom },
                { value: 'join', label: t.battleJoinRoom },
              ]}
            />
          </div>

          {errorText && (
            <div
              role="alert"
              className="px-3 py-2 rounded-xl bg-rose-500/12 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-bold"
            >
              {errorText}
            </div>
          )}

          {lobbyMode === 'join' ? (
            <div className="space-y-3 pt-1 max-w-md mx-auto">
              <div className="space-y-1.5">
                <label htmlFor="battle-room-code-input" className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white block">
                  {t.battleRoomCode}
                </label>
                <GlassInput
                  id="battle-room-code-input"
                  value={joinCode}
                  onValueChange={(val) => setJoinCode(val.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric"
                  maxLength={6}
                  placeholder={t.battleRoomCodePlaceholder}
                  clearLabel={isJa ? 'クリア' : 'Clear'}
                  className="w-full"
                  inputClassName="font-mono tracking-[0.25em] text-center text-lg font-extrabold tabular-nums"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleJoinRoom();
                    }
                  }}
                />
              </div>

              <GlassButton
                id="battle-join-room-btn"
                material="tinted"
                size="md"
                disabled={connecting || joinCode.trim().length === 0}
                onClick={handleJoinRoom}
                icon={<Users className="w-4 h-4" />}
                iconPosition="start"
                className="w-full min-h-11 bg-[#007AFF] dark:bg-[#0A84FF] text-white font-bold"
              >
                {connecting ? (isJa ? '接続中...' : 'Connecting...') : t.battleJoinBtn}
              </GlassButton>
            </div>
          ) : (
            <div className="space-y-3 pt-0.5">
              {/* Stage / Range */}
              <div className="space-y-1.5">
                <label className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white block">
                  1. {isJa ? '出題範囲' : 'Range'}
                </label>

                <div className="sm:hidden">
                  <GlassDropdownMenu>
                    <GlassDropdownMenuTrigger className="w-full justify-between px-3.5">
                      <span className="truncate">{getStageLabel(stage)}</span>
                      <ChevronDown className="w-4 h-4 opacity-70" />
                    </GlassDropdownMenuTrigger>
                    <GlassDropdownMenuContent align="start" className="w-[calc(100vw-4.5rem)] max-w-sm">
                      {([1, 2, 3, 4] as const).map((id) => (
                        <GlassDropdownMenuItem key={id} onSelect={() => setStage(id)} className="justify-between">
                          <span>Stage {id}</span>
                          {stage === id && <Check className="w-4 h-4 text-[#007AFF]" />}
                        </GlassDropdownMenuItem>
                      ))}
                      <GlassDropdownMenuSeparator />
                      <GlassDropdownMenuItem onSelect={() => setStage('all')} className="justify-between">
                        <span>{t.allWords}</span>
                        {stage === 'all' && <Check className="w-4 h-4 text-[#007AFF]" />}
                      </GlassDropdownMenuItem>
                      <GlassDropdownMenuItem onSelect={() => setStage('custom')} className="justify-between">
                        <span>{t.customRange}</span>
                        {stage === 'custom' && <Check className="w-4 h-4 text-[#007AFF]" />}
                      </GlassDropdownMenuItem>
                    </GlassDropdownMenuContent>
                  </GlassDropdownMenu>
                </div>

                <div className="hidden sm:block">
                  <GlassTabs<BattleStageTab>
                    aria-label="Battle stage"
                    value={String(stage) as BattleStageTab}
                    onValueChange={(val) => {
                      if (val === '1' || val === '2' || val === '3' || val === '4') {
                        setStage(Number(val) as 1 | 2 | 3 | 4);
                      } else {
                        setStage(val);
                      }
                    }}
                    size="sm"
                    className="w-full flex"
                    itemClassName="flex-1 min-w-0 px-2.5 text-xs sm:text-[13px] whitespace-nowrap"
                    options={[
                      { value: '1', label: 'Stage 1' },
                      { value: '2', label: 'Stage 2' },
                      { value: '3', label: 'Stage 3' },
                      { value: '4', label: 'Stage 4' },
                      { value: 'all', label: isJa ? '全範囲' : 'All' },
                      { value: 'custom', label: t.customRange },
                    ]}
                  />
                </div>

                {stage === 'custom' && (
                  <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-900/[0.04] dark:bg-white/[0.07] border border-slate-900/10 dark:border-white/15">
                    <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      No.
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={2027}
                      value={customStartStr}
                      onChange={(e) => setCustomStartStr(e.target.value)}
                      onBlur={() => setCustomStartStr(String(getNormalizedRange().start))}
                      className="w-full min-w-0 px-2.5 py-1 rounded-lg bg-white/80 dark:bg-white/10 border border-slate-900/10 dark:border-white/15 text-xs sm:text-sm font-bold text-slate-900 dark:text-white tabular-nums outline-none focus:ring-2 focus:ring-[#3291FF]"
                    />
                    <span className="text-xs font-bold text-slate-400">〜</span>
                    <input
                      type="number"
                      min={1}
                      max={2027}
                      value={customEndStr}
                      onChange={(e) => setCustomEndStr(e.target.value)}
                      onBlur={() => setCustomEndStr(String(getNormalizedRange().end))}
                      className="w-full min-w-0 px-2.5 py-1 rounded-lg bg-white/80 dark:bg-white/10 border border-slate-900/10 dark:border-white/15 text-xs sm:text-sm font-bold text-slate-900 dark:text-white tabular-nums outline-none focus:ring-2 focus:ring-[#3291FF]"
                    />
                  </div>
                )}
              </div>

              {/* Question Count + Quiz Direction side-by-side on desktop */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4 pt-2.5 border-t border-slate-900/10 dark:border-white/10">
                <div className="space-y-1.5">
                  <label className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white block">
                    2. {t.questionCount}
                  </label>

                  <div className="sm:hidden">
                    <GlassDropdownMenu>
                      <GlassDropdownMenuTrigger className="w-full justify-between px-3.5">
                        <span>{questionCount}{isJa ? '問' : ' Qs'}</span>
                        <ChevronDown className="w-4 h-4 opacity-70" />
                      </GlassDropdownMenuTrigger>
                      <GlassDropdownMenuContent align="start" className="w-[calc(100vw-4.5rem)] max-w-sm">
                        {([1, 5, 10, 15, 20] as const).map((cnt) => (
                          <GlassDropdownMenuItem
                            key={cnt}
                            onSelect={() => setQuestionCount(cnt)}
                            className="justify-between"
                          >
                            <span>{cnt}{isJa ? (cnt === 1 ? '問 (1本勝負)' : '問') : ' Questions'}</span>
                            {questionCount === cnt && <Check className="w-4 h-4 text-[#007AFF]" />}
                          </GlassDropdownMenuItem>
                        ))}
                      </GlassDropdownMenuContent>
                    </GlassDropdownMenu>
                  </div>

                  <div className="hidden sm:block">
                    <GlassTabs<BattleCountTab>
                      aria-label={t.questionCount}
                      value={String(questionCount) as BattleCountTab}
                      onValueChange={(v) => setQuestionCount(Number(v) as BattleCount)}
                      size="sm"
                      className="w-full grid grid-cols-5"
                      itemClassName="min-w-0 w-full px-1.5 text-xs tabular-nums whitespace-nowrap"
                      options={[
                        { value: '1', label: isJa ? '1問' : '1 Q' },
                        { value: '5', label: isJa ? '5問' : '5 Qs' },
                        { value: '10', label: isJa ? '10問' : '10 Qs' },
                        { value: '15', label: isJa ? '15問' : '15 Qs' },
                        { value: '20', label: isJa ? '20問' : '20 Qs' },
                      ]}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white block">
                    3. {t.quizTypeSelector}
                  </label>
                  <GlassTabs<BattleQuizType>
                    aria-label={t.quizTypeSelector}
                    value={quizType}
                    onValueChange={setQuizType}
                    size="sm"
                    className="w-full grid grid-cols-2"
                    itemClassName="min-w-0 !px-2 text-xs sm:text-[13px] whitespace-nowrap"
                    options={[
                      { value: 'jp_to_en', label: isJa ? '日 → 英 (入力)' : 'JP → EN (Type)' },
                      { value: 'en_to_jp', label: isJa ? '英 → 日 (4択)' : 'EN → JP (Choice)' },
                    ]}
                  />
                </div>
              </div>

              <div className="pt-1">
                <GlassButton
                  id="battle-create-room-btn"
                  material="tinted"
                  size="md"
                  disabled={connecting}
                  onClick={handleCreateRoom}
                  icon={<Swords className="w-4 h-4" />}
                  iconPosition="start"
                  className="w-full min-h-11 bg-[#007AFF] dark:bg-[#0A84FF] text-white font-bold"
                >
                  {connecting ? (isJa ? '作成中...' : 'Creating...') : t.battleCreateRoom}
                </GlassButton>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  const isHost = myPlayerId !== null && room.hostId === myPlayerId;
  const me = room.players.find((p) => p.id === myPlayerId) || null;

  // --- 2. WAITING LOBBY SCREEN ---
  if (room.status === 'lobby') {
    const canStart = room.players.length >= 2;

    return (
      <div className="max-w-3xl mx-auto px-3 sm:px-6 py-6 space-y-6">
        <div className="space-y-6">
          <div className="text-center space-y-2">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {t.battleRoomCode}
            </p>
            <div className="inline-flex items-center justify-center gap-3 px-3 sm:px-6 py-3 rounded-2xl bg-slate-900/[0.045] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 max-w-full">
              <span
                id="battle-room-code-display"
                className="font-mono text-2xl sm:text-5xl font-black tracking-[0.15em] sm:tracking-[0.22em] text-slate-900 dark:text-white tabular-nums"
              >
                {room.id}
              </span>
            </div>
            <div className="pt-1 flex justify-center">
              <GlassButton
                id="battle-copy-code-btn"
                size="sm"
                pull={false}
                onClick={() => handleCopyRoomCode(room.id)}
                icon={copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                iconPosition="start"
              >
                {copiedCode ? t.battleCodeCopied : t.battleCopyCode}
              </GlassButton>
            </div>
          </div>

          {/* Match Rules Summary */}
          <div className="grid grid-cols-3 gap-1.5 sm:gap-2 p-2.5 sm:p-3 rounded-2xl bg-slate-900/[0.03] dark:bg-white/[0.05] border border-slate-900/10 dark:border-white/10 text-center text-[11px] sm:text-xs">
            <div className="min-w-0 px-1">
              <span className="text-slate-500 dark:text-slate-400 block text-[10px] sm:text-[11px]">
                {isJa ? '範囲' : 'Range'}
              </span>
              <span className="font-bold text-slate-900 dark:text-white break-words block">
                {formatStageSummary(room.settings)}
              </span>
            </div>
            <div className="min-w-0 px-1 border-x border-slate-900/10 dark:border-white/10">
              <span className="text-slate-500 dark:text-slate-400 block text-[10px] sm:text-[11px]">
                {t.questionCount}
              </span>
              <span className="font-bold text-slate-900 dark:text-white tabular-nums break-words block">
                {room.settings.questionCount}{isJa ? '問' : ' Qs'}
              </span>
            </div>
            <div className="min-w-0 px-1">
              <span className="text-slate-500 dark:text-slate-400 block text-[10px] sm:text-[11px]">
                {t.quizTypeSelector}
              </span>
              <span className="font-bold text-slate-900 dark:text-white break-words block">
                {room.settings.quizType === 'jp_to_en' ? '日 → 英' : '英 → 日'}
              </span>
            </div>
          </div>

          {/* Players List */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs font-bold text-slate-600 dark:text-slate-300">
              <span className="flex items-center gap-1.5">
                <Users className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
                {t.battleWaitingPlayers} ({room.players.length}/4)
              </span>
              <span className="text-[#007AFF] dark:text-[#60A5FA]">{t.battleFirstCorrectWins}</span>
            </div>

            <div className="space-y-2">
              {room.players.map((p) => {
                const isMe = p.id === myPlayerId;
                return (
                  <div
                    key={p.id}
                    className={`flex items-center justify-between px-4 py-3 rounded-2xl border ${
                      isMe
                        ? 'bg-[#007AFF]/10 border-[#007AFF]/35 text-slate-900 dark:text-white'
                        : 'bg-slate-900/[0.03] dark:bg-white/[0.06] border-slate-900/10 dark:border-white/10 text-slate-800 dark:text-slate-100'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {p.isHost && <Crown className="w-4 h-4 text-amber-500 shrink-0" />}
                      <span className="font-bold text-sm truncate">{p.name}</span>
                    </div>
                    <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 shrink-0">
                      {[p.isHost ? t.battleHostLabel : null, isMe ? t.battleYouLabel : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>
                );
              })}
            </div>

            {!canStart && (
              <p className="text-center text-xs text-slate-500 dark:text-slate-400 pt-1">
                {t.battleWaitingHint}
              </p>
            )}
          </div>

          {errorText && (
            <div className="p-3 rounded-2xl bg-rose-500/12 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-bold text-center">
              {errorText}
            </div>
          )}

          <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-3 pt-1">
            <GlassButton
              id="battle-leave-lobby-btn"
              material="clear"
              onClick={handleLeaveRoom}
              icon={<LogOut className="w-3.5 h-3.5" />}
              iconPosition="start"
              className="w-full sm:w-auto sm:flex-1 !px-3 sm:!px-5 text-xs sm:text-sm"
            >
              {t.battleLeaveRoom}
            </GlassButton>

            {isHost ? (
              <GlassButton
                id="battle-start-match-btn"
                material="tinted"
                disabled={!canStart}
                onClick={() => ensureSocketAndSend({ type: 'room:start' })}
                icon={<Swords className="w-4 h-4" />}
                iconPosition="start"
                className="w-full sm:w-auto sm:flex-[2] !px-3 sm:!px-5 text-xs sm:text-sm bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                {canStart ? t.battleStartMatch : t.battleNeedOpponent}
              </GlassButton>
            ) : (
              <div className="w-full sm:w-auto sm:flex-[2] text-center text-xs font-bold text-slate-500 dark:text-slate-400 py-2.5 px-3 rounded-full bg-slate-900/[0.04] dark:bg-white/[0.06]">
                {isJa ? 'ホストの開始を待っています...' : 'Waiting for host to start...'}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // --- 3. MATCH SUMMARY SCREEN ---
  if (room.status === 'finished' && matchResult) {
    const sortedPlayers = [...room.players].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.totalReactionMs - b.totalReactionMs;
    });
    const isWinner = myPlayerId !== null && matchResult.winnerIds.includes(myPlayerId);
    const isDraw = matchResult.winnerIds.length === 0 || matchResult.winnerIds.length > 1;
    const headline = isDraw ? t.battleDraw : isWinner ? t.battleVictory : t.battleDefeat;

    return (
      <div className="max-w-2xl mx-auto px-3 sm:px-6 py-6">
        <div className="text-center space-y-6">
          <div
            className={`inline-flex items-center justify-center w-16 h-16 rounded-full mx-auto ${
              isWinner
                ? 'bg-amber-500/15 text-amber-500'
                : isDraw
                ? 'bg-[#007AFF]/15 text-[#007AFF]'
                : 'bg-slate-500/15 text-slate-500 dark:text-slate-300'
            }`}
          >
            <Trophy className="w-8 h-8" />
          </div>

          <div className="space-y-1">
            <h3 className="text-xl font-extrabold text-slate-900 dark:text-white">{headline}</h3>
            {matchResult.reason === 'opponent_left' && (
              <p className="text-xs font-semibold text-amber-600 dark:text-amber-400">
                {t.battleOpponentLeft}
              </p>
            )}
          </div>

          {/* Standings */}
          <div className="space-y-2 text-left">
            {sortedPlayers.map((p, idx) => {
              const isMe = p.id === myPlayerId;
              const won = matchResult.winnerIds.includes(p.id);
              return (
                <div
                  key={p.id}
                  className={`flex items-center justify-between px-4 py-3 rounded-2xl border tabular-nums ${
                    won
                      ? 'bg-amber-500/12 border-amber-500/35 text-slate-900 dark:text-white'
                      : 'bg-slate-900/[0.03] dark:bg-white/[0.06] border-slate-900/10 dark:border-white/10 text-slate-800 dark:text-slate-100'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="font-mono text-xs font-black w-5 text-slate-500 dark:text-slate-400">
                      #{idx + 1}
                    </span>
                    <span className="font-bold text-sm truncate">
                      {p.name} {isMe ? `(${t.battleYouLabel})` : ''}
                    </span>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="text-base font-black text-[#007AFF] dark:text-[#60A5FA]">
                      {p.score}
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400 ml-1">
                      {isJa ? '勝' : 'pt'}
                    </span>
                    {p.score > 0 && (
                      <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                        {(p.totalReactionMs / p.score / 1000).toFixed(2)}s avg
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Round History with Star Favorite Toggle */}
          {matchResult.history.length > 0 && (
            <div className="text-left space-y-2">
              <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
                {isJa ? '対戦問題履歴' : 'Round History'}
              </p>
              <div className="max-h-56 overflow-y-auto space-y-2 pr-1 divide-y divide-slate-900/10 dark:divide-white/10 text-xs">
                {matchResult.history.map((rec) => {
                  const isFav = stats.favoriteWordIds?.includes(rec.wordId);
                  const wonByMe = rec.winnerId === myPlayerId;
                  return (
                    <div key={rec.roundIndex} className="pt-2.5 flex items-center justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400 block tabular-nums">
                          R{rec.roundIndex + 1} · No. {rec.wordId}
                        </span>
                        <div className="flex items-baseline gap-2 flex-wrap min-w-0">
                          <span className="font-bold text-slate-900 dark:text-white break-words">{rec.word}</span>
                          <span className="text-slate-600 dark:text-slate-300 text-[11px] truncate max-w-full">
                            {rec.meaning}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 max-w-[46%]">
                        <button
                          type="button"
                          onClick={() => onToggleFavorite?.(rec.wordId)}
                          className={`p-1.5 rounded-lg transition-transform hover:scale-110 cursor-pointer shrink-0 ${
                            isFav
                              ? 'text-amber-500'
                              : 'text-slate-400 dark:text-slate-500 hover:text-amber-400'
                          }`}
                          title={isJa ? 'お気に入りに追加/削除' : 'Toggle favorite'}
                        >
                          <Star className={`w-4 h-4 ${isFav ? 'fill-amber-500' : ''}`} />
                        </button>
                        <span
                          className={`text-[11px] font-bold tabular-nums truncate ${
                            wonByMe
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : rec.winnerId
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-400'
                          }`}
                        >
                          {rec.winnerName
                            ? `${rec.winnerName} (${((rec.reactionMs || 0) / 1000).toFixed(2)}s)`
                            : isJa
                            ? '時間切れ'
                            : 'Draw'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Rematch / Exit Actions */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2.5 pt-2">
            {isHost && room.players.length >= 2 && (
              <GlassButton
                id="battle-rematch-btn"
                material="tinted"
                onClick={() => ensureSocketAndSend({ type: 'room:rematch' })}
                icon={<RefreshCw className="w-3.5 h-3.5" />}
                iconPosition="start"
                className="w-full sm:w-auto sm:flex-1 sm:min-w-[8rem] !px-3 sm:!px-5 text-xs sm:text-sm bg-[#007AFF] dark:bg-[#0A84FF] text-white"
              >
                {t.battleRematch}
              </GlassButton>
            )}
            {isHost && (
              <GlassButton
                id="battle-back-lobby-btn"
                material="clear"
                onClick={() => ensureSocketAndSend({ type: 'room:back_to_lobby' })}
                className="w-full sm:w-auto sm:flex-1 sm:min-w-[8rem] !px-3 sm:!px-5 text-xs sm:text-sm"
              >
                {t.battleBackToLobby}
              </GlassButton>
            )}
            <GlassButton
              id="battle-exit-btn"
              material="clear"
              onClick={handleLeaveRoom}
              className="w-full sm:w-auto sm:flex-1 sm:min-w-[7rem] !px-3 sm:!px-5 text-xs sm:text-sm"
            >
              {t.battleLeaveRoom}
            </GlassButton>
          </div>
        </div>
      </div>
    );
  }

  // --- 4. ACTIVE BATTLE / ROUND RESULT SCREEN ---
  const isResultPhase = room.status === 'round_result' && roundResult !== null;

  return (
    <div className="max-w-4xl mx-auto px-3 sm:px-6 py-2 space-y-2.5 sm:space-y-3">
      {/* Top Status Bar */}
      <GlassCard className="rounded-2xl sm:rounded-full px-3 sm:px-4 py-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 sm:gap-2.5 text-xs font-bold text-slate-700 dark:text-slate-200 tabular-nums min-w-0">
          <span className="inline-flex items-center gap-1 sm:gap-1.5 truncate">
            <Zap className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            R{room.currentRoundIndex + 1}/{room.totalRounds}
          </span>
          <span aria-hidden="true" className="opacity-35">·</span>
          <span className="inline-flex items-center gap-1 shrink-0">
            <Clock className="w-3.5 h-3.5 text-[#007AFF] dark:text-[#60A5FA]" />
            {isResultPhase ? 'NEXT' : `${remainingSeconds}s`}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <GlassButton
            size="sm"
            material={audioEnabled ? 'tinted' : 'clear'}
            pull={false}
            onClick={() => setAudioEnabled(!audioEnabled)}
            icon={audioEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            iconPosition="start"
            className={`!h-8 !px-2.5 sm:!px-3 text-xs ${audioEnabled ? 'bg-[#007AFF] dark:bg-[#0A84FF] text-white' : ''}`}
          >
            {audioEnabled ? t.audioOn : t.audioOff}
          </GlassButton>
        </div>
      </GlassCard>

      {/* Compact Live Scoreboard */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {room.players.map((p) => {
          const isMe = p.id === myPlayerId;
          const isRoundWinner = isResultPhase && roundResult.record.winnerId === p.id;
          return (
            <GlassCard
              key={p.id}
              className={`px-2.5 py-1.5 flex items-center justify-between gap-2 ${
                isRoundWinner
                  ? 'ring-2 ring-emerald-500'
                  : isMe
                  ? 'ring-1 ring-[#007AFF]/45'
                  : ''
              }`}
            >
              <div className="min-w-0">
                <p className="text-[11px] sm:text-xs font-bold text-slate-900 dark:text-white truncate">
                  {p.name}
                  {isMe ? ` (${t.battleYouLabel})` : ''}
                </p>
                {p.lockedOut && !isResultPhase && (
                  <p className="text-[10px] font-bold text-rose-500 leading-none">LOCKED</p>
                )}
              </div>
              <span className="text-base font-black text-[#007AFF] dark:text-[#60A5FA] tabular-nums shrink-0">
                {p.score}
              </span>
            </GlassCard>
          );
        })}
      </div>

      {/* Question Area */}
      {prompt && (
        <div className="py-1 sm:py-2 space-y-3 sm:space-y-4">
          <div className="text-center space-y-1.5 pb-2.5 sm:pb-3 border-b border-slate-900/10 dark:border-white/10">
            <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
              <span className="font-mono">No. {prompt.id}</span>
              <span aria-hidden="true">·</span>
              <span>{prompt.partOfSpeech}</span>
              <span aria-hidden="true">·</span>
              <span className="text-[#007AFF] dark:text-[#60A5FA] font-bold">{t.battleFirstCorrectWins}</span>
            </div>

            {room.settings.quizType === 'en_to_jp' ? (
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-0.5">
                <h3 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white break-words">
                  {prompt.word}
                </h3>
                <GlassButton
                  size="sm"
                  pull={false}
                  onClick={() => prompt.word && speakWord(prompt.word)}
                  icon={<Volume2 className="w-3.5 h-3.5" />}
                  iconPosition="start"
                  className="!h-8 !px-2.5 text-xs"
                >
                  {isJa ? '音声' : 'Listen'}
                </GlassButton>
              </div>
            ) : (
              <div className="pt-0.5">
                <h3 className="text-lg sm:text-2xl font-extrabold text-slate-900 dark:text-white leading-snug break-words">
                  {prompt.meaning}
                </h3>
              </div>
            )}
          </div>

          {/* Interaction Zone */}
          {room.settings.quizType === 'en_to_jp' && prompt.options ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {prompt.options.map((option, idx) => {
                const isCorrectOpt = isResultPhase && idx === roundResult.correctOptionIndex;
                const isMyWrong = wrongOptionIndex === idx;
                const disabled = isResultPhase || Boolean(me?.lockedOut);

                let style =
                  'border-slate-900/10 dark:border-white/15 bg-slate-900/[0.03] dark:bg-white/[0.06] text-slate-900 dark:text-white hover:bg-slate-900/[0.08] dark:hover:bg-white/[0.12]';
                if (isCorrectOpt) {
                  style = 'border-emerald-500 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 font-bold';
                } else if (isMyWrong) {
                  style = 'border-rose-500 bg-rose-500/15 text-rose-700 dark:text-rose-300';
                } else if (disabled) {
                  style = 'border-slate-900/5 dark:border-white/10 opacity-55';
                }

                return (
                  <button
                    key={idx}
                    type="button"
                    id={`battle-option-${idx}`}
                    disabled={disabled}
                    onClick={() => handleSubmitChoice(idx)}
                    className={`w-full py-2.5 sm:py-3 px-3.5 rounded-xl border text-left text-xs sm:text-sm font-semibold transition-all flex items-center justify-between gap-2 cursor-pointer disabled:cursor-not-allowed min-h-[2.75rem] ${style}`}
                  >
                    <span className="min-w-0 break-words">{option}</span>
                    {isCorrectOpt && <Check className="w-4 h-4 text-emerald-500 shrink-0" />}
                    {isMyWrong && !isCorrectOpt && <X className="w-4 h-4 text-rose-500 shrink-0" />}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="space-y-3">
              {!isResultPhase && prompt.letterCount && (
                <div
                  className="flex items-center flex-wrap gap-1 sm:gap-1.5 justify-center cursor-text select-none"
                  onClick={() => typingInputRef.current?.focus()}
                >
                  {Array.from({ length: prompt.letterCount }).map((_, idx) => {
                    const ch = typedAnswer[idx];
                    const isFilled = ch !== undefined;
                    const isHint = idx === 0 && !isFilled;
                    return (
                      <div
                        key={idx}
                        className={`w-7 h-9 sm:w-8 sm:h-10 flex items-center justify-center text-sm sm:text-base font-black rounded-lg border-2 transition-all ${
                          isFilled
                            ? 'bg-slate-900/10 dark:bg-white/15 border-[#007AFF] dark:border-[#60A5FA] text-slate-900 dark:text-white'
                            : isHint
                            ? 'bg-[#007AFF]/10 border-[#007AFF]/40 text-[#007AFF] dark:text-[#60A5FA] border-dashed'
                            : 'bg-slate-900/[0.04] dark:bg-white/[0.06] border-slate-900/15 dark:border-white/15 text-transparent'
                        }`}
                      >
                        {isFilled ? ch.toUpperCase() : isHint ? (prompt.firstLetter || '').toUpperCase() : ''}
                      </div>
                    );
                  })}
                </div>
              )}

              {!isResultPhase && (
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 max-w-md mx-auto">
                  <input
                    id="battle-typing-input"
                    ref={typingInputRef}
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
                      if (!prompt.letterCount || val.length <= prompt.letterCount) {
                        setTypedAnswer(val);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleSubmitTyping();
                      }
                    }}
                    placeholder={isJa ? 'スペルを入力して Enter' : 'Type word + Enter'}
                    className="flex-1 px-4 py-2 rounded-full bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-center text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 outline-none focus:ring-2 focus:ring-[#3291FF]"
                  />
                  <GlassButton
                    id="battle-typing-submit-btn"
                    material="tinted"
                    size="sm"
                    disabled={!typedAnswer.trim()}
                    onClick={handleSubmitTyping}
                    icon={<CornerDownLeft className="w-3.5 h-3.5" />}
                    iconPosition="start"
                    className="bg-[#007AFF] dark:bg-[#0A84FF] text-white"
                  >
                    {t.submit}
                  </GlassButton>
                </div>
              )}
            </div>
          )}

          {wrongNotice && !isResultPhase && (
            <div className="px-3 py-2 rounded-xl bg-rose-500/12 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-bold text-center">
              {wrongNotice}
            </div>
          )}

          {/* Compact Round Result Reveal */}
          {isResultPhase && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <div
                className={`p-3 rounded-xl text-center space-y-0.5 border ${
                  roundResult.record.winnerId === myPlayerId
                    ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
                    : roundResult.record.winnerId
                    ? 'bg-rose-500/12 border-rose-500/30 text-rose-800 dark:text-rose-200'
                    : 'bg-slate-900/[0.05] dark:bg-white/[0.08] border-slate-900/15 dark:border-white/15 text-slate-800 dark:text-slate-200'
                }`}
              >
                <h4 className="text-xs sm:text-sm font-extrabold flex flex-wrap items-center justify-center gap-1.5 break-words">
                  {roundResult.record.winnerId === myPlayerId ? (
                    <>
                      <Check className="w-4 h-4 shrink-0" />
                      {t.battleYouWinRound}
                    </>
                  ) : roundResult.record.winnerId ? (
                    <>
                      <Zap className="w-4 h-4 shrink-0" />
                      <span className="break-words">{roundResult.record.winnerName}: {t.battleOpponentWinRound}</span>
                    </>
                  ) : (
                    <span>{t.battleNoWinnerRound}</span>
                  )}
                  {roundResult.record.reactionMs !== null && (
                    <span className="text-[11px] font-mono tabular-nums opacity-80">
                      ({(roundResult.record.reactionMs / 1000).toFixed(2)}s)
                    </span>
                  )}
                </h4>
                <p className="text-xs sm:text-sm font-black break-words">
                  {roundResult.record.word} — {roundResult.record.meaning}
                </p>
              </div>

              <div className="p-3 rounded-xl bg-slate-900/[0.045] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-xs space-y-0.5 flex flex-col justify-center">
                <p className="font-semibold text-slate-900 dark:text-white leading-snug break-words">
                  {roundResult.record.example}
                </p>
                <p className="text-slate-600 dark:text-slate-300 leading-snug break-words">
                  {roundResult.record.exampleTranslation}
                </p>
              </div>
            </div>
          )}

          {/* Quit Button */}
          <div className="flex justify-start">
            <GlassButton material="clear" size="sm" onClick={handleLeaveRoom}>
              {t.battleLeaveRoom}
            </GlassButton>
          </div>
        </div>
      )}
    </div>
  );
};
