/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Calendar, Clock, Sparkles } from 'lucide-react';
import { AppLanguage } from '../types';
import { GlassCard } from './liquid-glass/glass-card';
import { GlassTabs } from './liquid-glass/glass-tabs';

type RangeKey = '7' | '14' | '30';
type MetricMode = 'both' | 'xp' | 'time';

interface DailyActivityPoint {
  dateStr: string;
  shortLabel: string;
  fullDateLabel: string;
  xp: number;
  studySeconds: number;
  studyMinutes: number;
}

interface DailyActivityChartProps {
  xpHistory?: { [dateStr: string]: number };
  studyTimeHistory?: { [dateStr: string]: number };
  language: AppLanguage;
}

function useIsDarkMode(): boolean {
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const update = () => setIsDark(root.classList.contains('dark'));
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  return isDark;
}

function formatStudySeconds(totalSec: number, isJa: boolean): string {
  const safe = Math.max(0, Math.round(totalSec));
  if (safe === 0) return isJa ? '0分' : '0m';
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return isJa ? `${hours}時間${mins}分` : `${hours}h ${mins}m`;
  }
  if (mins > 0) {
    if (secs > 0 && mins < 10) {
      return isJa ? `${mins}分${secs}秒` : `${mins}m ${secs}s`;
    }
    return isJa ? `${mins}分` : `${mins}m`;
  }
  return isJa ? `${secs}秒` : `${secs}s`;
}

function formatCompactMinutesTick(mins: number, isJa: boolean): string {
  if (mins === 0) return '0';
  if (mins < 1) return `${Math.round(mins * 60)}s`;
  const rounded = mins >= 10 ? Math.round(mins) : Number(mins.toFixed(1));
  return isJa ? `${rounded}m` : `${rounded}m`;
}

function formatXpTick(val: number): string {
  if (val >= 1000) {
    return `${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}k`;
  }
  return String(Math.round(val));
}

interface CustomTooltipPayloadItem {
  payload?: DailyActivityPoint;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: CustomTooltipPayloadItem[];
  isJa: boolean;
  metricMode: MetricMode;
}

const ActivityTooltip: React.FC<CustomTooltipProps> = ({ active, payload, isJa, metricMode }) => {
  if (!active || !payload || payload.length === 0 || !payload[0].payload) return null;
  const point = payload[0].payload;
  return (
    <div className="rounded-xl border border-slate-900/12 dark:border-white/15 bg-white/95 dark:bg-slate-900/95 px-3 py-2.5 shadow-lg backdrop-blur-md text-xs">
      <div className="font-bold text-slate-900 dark:text-white mb-1.5 tabular-nums">
        {point.fullDateLabel}
      </div>
      <div className="space-y-1">
        {(metricMode === 'both' || metricMode === 'xp') && (
          <div className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <span className="w-2.5 h-2.5 rounded-full bg-[#007AFF] dark:bg-[#60A5FA]" />
              {isJa ? '獲得XP' : 'XP Earned'}
            </span>
            <span className="font-bold text-[#007AFF] dark:text-[#60A5FA] tabular-nums">
              +{point.xp.toLocaleString()} XP
            </span>
          </div>
        )}
        {(metricMode === 'both' || metricMode === 'time') && (
          <div className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <span className="w-2.5 h-2.5 rounded-[3px] bg-emerald-500 dark:bg-emerald-400" />
              {isJa ? '学習時間' : 'Study Time'}
            </span>
            <span className="font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
              {formatStudySeconds(point.studySeconds, isJa)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};

export const DailyActivityChart: React.FC<DailyActivityChartProps> = ({
  xpHistory,
  studyTimeHistory,
  language,
}) => {
  const isJa = language === AppLanguage.JA;
  const isDark = useIsDarkMode();
  const uid = useId().replace(/:/g, '');
  const [range, setRange] = useState<RangeKey>('7');
  const [metricMode, setMetricMode] = useState<MetricMode>('both');

  const rangeDays = Number(range);

  const { data, totalXP, totalSeconds, activeDays, avgXP, avgSeconds, maxXP, maxMinutes } =
    useMemo(() => {
      const today = new Date();
      const rows: DailyActivityPoint[] = [];
      let sumXP = 0;
      let sumSec = 0;
      let active = 0;
      let peakXP = 0;
      let peakMin = 0;

      const weekdaysJa = ['日', '月', '火', '水', '木', '金', '土'];
      const weekdaysEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

      for (let i = rangeDays - 1; i >= 0; i--) {
        const d = new Date(today);
        d.setDate(today.getDate() - i);
        const dateStr = d.toISOString().split('T')[0];
        const m = d.getMonth() + 1;
        const day = d.getDate();
        const wd = isJa ? weekdaysJa[d.getDay()] : weekdaysEn[d.getDay()];

        const xp = Math.max(0, Number(xpHistory?.[dateStr]) || 0);
        const studySeconds = Math.max(0, Number(studyTimeHistory?.[dateStr]) || 0);
        const studyMinutes = Number((studySeconds / 60).toFixed(2));

        sumXP += xp;
        sumSec += studySeconds;
        if (xp > 0 || studySeconds > 0) active += 1;
        if (xp > peakXP) peakXP = xp;
        if (studyMinutes > peakMin) peakMin = studyMinutes;

        const shortLabel =
          rangeDays === 7 ? (isJa ? `${m}/${day}(${wd})` : `${m}/${day}`) : `${m}/${day}`;
        const fullDateLabel = isJa ? `${m}月${day}日 (${wd})` : `${m}/${day} (${wd})`;

        rows.push({
          dateStr,
          shortLabel,
          fullDateLabel,
          xp,
          studySeconds,
          studyMinutes,
        });
      }

      return {
        data: rows,
        totalXP: sumXP,
        totalSeconds: sumSec,
        activeDays: active,
        avgXP: Math.round(sumXP / rangeDays),
        avgSeconds: Math.round(sumSec / rangeDays),
        maxXP: peakXP,
        maxMinutes: peakMin,
      };
    }, [xpHistory, studyTimeHistory, rangeDays, isJa]);

  const xpColor = isDark ? '#60A5FA' : '#007AFF';
  const timeColor = isDark ? '#34D399' : '#10B981';
  const gridColor = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)';
  const axisTickColor = isDark ? '#94A3B8' : '#64748B';
  const xpGradId = `xp-area-${uid}`;
  const timeGradId = `time-bar-${uid}`;

  const xInterval = rangeDays === 30 ? 4 : rangeDays === 14 ? 1 : 0;
  const hasAnyXP = totalXP > 0;
  const hasAnyTime = totalSeconds > 0;

  return (
    <GlassCard className="p-4 sm:p-6 space-y-4 overflow-hidden">
      {/* Header & Controls */}
      <div className="flex flex-col gap-3 pb-3 border-b border-slate-900/10 dark:border-white/10">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2 min-w-0">
            <Calendar className="w-4 h-4 shrink-0 text-[#007AFF] dark:text-[#60A5FA]" />
            <span className="truncate">
              {isJa ? '日ごとの学習時間・獲得XP' : 'Daily Study Time & XP'}
            </span>
          </h3>

          <GlassTabs<RangeKey>
            aria-label={isJa ? '表示期間' : 'Date range'}
            value={range}
            onValueChange={setRange}
            size="sm"
            className="w-full sm:w-auto grid grid-cols-3"
            itemClassName="min-w-0 px-2.5 whitespace-nowrap"
            options={[
              { value: '7', label: isJa ? '7日' : '7D' },
              { value: '14', label: isJa ? '14日' : '14D' },
              { value: '30', label: isJa ? '30日' : '30D' },
            ]}
          />
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <GlassTabs<MetricMode>
            aria-label={isJa ? '表示指標' : 'Metric view'}
            value={metricMode}
            onValueChange={setMetricMode}
            size="sm"
            className="w-full sm:w-auto grid grid-cols-3"
            itemClassName="min-w-0 px-2.5 whitespace-nowrap"
            options={[
              { value: 'both', label: isJa ? 'XP・時間' : 'Both' },
              { value: 'xp', label: isJa ? 'XPのみ' : 'XP' },
              { value: 'time', label: isJa ? '時間のみ' : 'Time' },
            ]}
          />

          <div className="flex items-center gap-4 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            {(metricMode === 'both' || metricMode === 'xp') && (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span className="w-3 h-0.5 rounded-full bg-[#007AFF] dark:bg-[#60A5FA]" />
                {isJa ? '獲得XP' : 'XP'}
              </span>
            )}
            {(metricMode === 'both' || metricMode === 'time') && (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span className="w-2.5 h-2.5 rounded-[3px] bg-emerald-500 dark:bg-emerald-400 opacity-85" />
                {isJa ? '学習時間 (分)' : 'Study Time (min)'}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Period Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4 pb-1">
        <div className="min-w-0 border-b sm:border-b-0 sm:border-r border-slate-900/10 dark:border-white/10 pb-2 sm:pb-0 sm:pr-3">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1">
            <Sparkles className="w-3 h-3 text-[#007AFF] dark:text-[#60A5FA]" />
            {isJa ? '期間合計XP' : 'Total XP'}
          </div>
          <div className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tabular-nums mt-0.5 truncate">
            {totalXP.toLocaleString()}
            <span className="text-[11px] font-semibold text-slate-400 ml-1">XP</span>
          </div>
        </div>

        <div className="min-w-0 border-b sm:border-b-0 sm:border-r border-slate-900/10 dark:border-white/10 pb-2 sm:pb-0 sm:pr-3">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1">
            <Clock className="w-3 h-3 text-emerald-500 dark:text-emerald-400" />
            {isJa ? '期間学習時間' : 'Study Time'}
          </div>
          <div className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tabular-nums mt-0.5 truncate">
            {formatStudySeconds(totalSeconds, isJa)}
          </div>
        </div>

        <div className="min-w-0 sm:border-r border-slate-900/10 dark:border-white/10 sm:pr-3">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            {isJa ? '1日平均' : 'Daily Avg'}
          </div>
          <div className="text-sm sm:text-[15px] font-bold text-slate-900 dark:text-white tabular-nums mt-1 truncate">
            {avgXP.toLocaleString()} XP
            <span className="text-slate-400 font-medium mx-1">/</span>
            <span className="text-emerald-600 dark:text-emerald-400">
              {formatStudySeconds(avgSeconds, isJa)}
            </span>
          </div>
        </div>

        <div className="min-w-0">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            {isJa ? '学習した日数' : 'Active Days'}
          </div>
          <div className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tabular-nums mt-0.5">
            {activeDays}
            <span className="text-xs font-semibold text-slate-400 ml-1">/ {rangeDays}{isJa ? '日' : 'd'}</span>
          </div>
        </div>
      </div>

      {/* Recharts Container */}
      <div className="w-full h-64 sm:h-72 min-w-0 rounded-2xl bg-slate-900/[0.025] dark:bg-white/[0.03] border border-slate-900/8 dark:border-white/10 px-1.5 sm:px-3 pt-4 pb-2">
        <ResponsiveContainer width="100%" height="100%">
          {metricMode === 'both' ? (
            <ComposedChart data={data} margin={{ top: 8, right: 6, left: -8, bottom: 2 }}>
              <defs>
                <linearGradient id={xpGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={xpColor} stopOpacity={isDark ? 0.36 : 0.28} />
                  <stop offset="100%" stopColor={xpColor} stopOpacity={0.02} />
                </linearGradient>
                <linearGradient id={timeGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={timeColor} stopOpacity={isDark ? 0.85 : 0.78} />
                  <stop offset="100%" stopColor={timeColor} stopOpacity={isDark ? 0.35 : 0.3} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={gridColor} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="shortLabel"
                tick={{ fill: axisTickColor, fontSize: 11 }}
                tickLine={false}
                axisLine={{ stroke: gridColor }}
                interval={xInterval}
                minTickGap={12}
              />
              <YAxis
                yAxisId="xp"
                orientation="left"
                tick={{ fill: axisTickColor, fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={formatXpTick}
                domain={[0, Math.max(50, Math.ceil((maxXP * 1.15) / 10) * 10)]}
                width={42}
              />
              <YAxis
                yAxisId="time"
                orientation="right"
                tick={{ fill: timeColor, fontSize: 10 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v) => formatCompactMinutesTick(Number(v), isJa)}
                domain={[0, Math.max(5, Math.ceil(maxMinutes * 1.25))]}
                width={38}
              />
              <Tooltip
                cursor={{ fill: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.04)' }}
                content={<ActivityTooltip isJa={isJa} metricMode="both" />}
              />
              <Bar
                yAxisId="time"
                dataKey="studyMinutes"
                fill={`url(#${timeGradId})`}
                radius={[5, 5, 0, 0]}
                maxBarSize={rangeDays === 7 ? 28 : rangeDays === 14 ? 18 : 10}
              />
              <Area
                yAxisId="xp"
                type="monotone"
                dataKey="xp"
                stroke={xpColor}
                strokeWidth={2.5}
                fill={`url(#${xpGradId})`}
                dot={
                  rangeDays <= 14
                    ? { r: 3.5, fill: xpColor, stroke: isDark ? '#0F172A' : '#FFFFFF', strokeWidth: 1.5 }
                    : false
                }
                activeDot={{
                  r: 5.5,
                  fill: xpColor,
                  stroke: isDark ? '#0F172A' : '#FFFFFF',
                  strokeWidth: 2,
                }}
              />
            </ComposedChart>
          ) : metricMode === 'xp' ? (
            <AreaChart data={data} margin={{ top: 8, right: 10, left: -8, bottom: 2 }}>
              <defs>
                <linearGradient id={xpGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={xpColor} stopOpacity={isDark ? 0.42 : 0.32} />
                  <stop offset="100%" stopColor={xpColor} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={gridColor} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="shortLabel"
                tick={{ fill: axisTickColor, fontSize: 11 }}
                tickLine={false}
                axisLine={{ stroke: gridColor }}
                interval={xInterval}
                minTickGap={12}
              />
              <YAxis
                tick={{ fill: axisTickColor, fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={formatXpTick}
                domain={[0, Math.max(50, Math.ceil((maxXP * 1.15) / 10) * 10)]}
                width={42}
              />
              <Tooltip
                cursor={{ stroke: xpColor, strokeWidth: 1, strokeDasharray: '3 3' }}
                content={<ActivityTooltip isJa={isJa} metricMode="xp" />}
              />
              <Area
                type="monotone"
                dataKey="xp"
                stroke={xpColor}
                strokeWidth={2.75}
                fill={`url(#${xpGradId})`}
                dot={
                  rangeDays <= 14
                    ? { r: 3.5, fill: xpColor, stroke: isDark ? '#0F172A' : '#FFFFFF', strokeWidth: 1.5 }
                    : false
                }
                activeDot={{
                  r: 5.5,
                  fill: xpColor,
                  stroke: isDark ? '#0F172A' : '#FFFFFF',
                  strokeWidth: 2,
                }}
              />
            </AreaChart>
          ) : (
            <BarChart data={data} margin={{ top: 8, right: 10, left: -8, bottom: 2 }}>
              <defs>
                <linearGradient id={timeGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={timeColor} stopOpacity={0.92} />
                  <stop offset="100%" stopColor={timeColor} stopOpacity={0.42} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={gridColor} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="shortLabel"
                tick={{ fill: axisTickColor, fontSize: 11 }}
                tickLine={false}
                axisLine={{ stroke: gridColor }}
                interval={xInterval}
                minTickGap={12}
              />
              <YAxis
                tick={{ fill: axisTickColor, fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v) => formatCompactMinutesTick(Number(v), isJa)}
                domain={[0, Math.max(5, Math.ceil(maxMinutes * 1.25))]}
                width={42}
              />
              <Tooltip
                cursor={{ fill: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.04)' }}
                content={<ActivityTooltip isJa={isJa} metricMode="time" />}
              />
              <Bar
                dataKey="studyMinutes"
                fill={`url(#${timeGradId})`}
                radius={[6, 6, 0, 0]}
                maxBarSize={rangeDays === 7 ? 32 : rangeDays === 14 ? 20 : 12}
              />
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>

      {/* Helpful caption for new / zero-data states */}
      {(!hasAnyXP || !hasAnyTime) && (
        <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
          {!hasAnyXP && !hasAnyTime
            ? isJa
              ? 'この期間の学習記録はまだありません。クイズ・30秒チャレンジ・対戦を完了すると、日ごとの獲得XPと学習時間がここに自動記録されます。'
              : 'No study activity recorded in this period yet. Complete quizzes, 30s sprints, or battles to populate daily XP and study time.'
            : isJa
              ? '学習時間はこれからのクイズ・30秒チャレンジ・対戦の完了ごとに自動で記録・反映されます。'
              : 'Daily study time accumulates automatically as you finish quizzes, 30s sprints, and battles.'}
        </p>
      )}
    </GlassCard>
  );
};
