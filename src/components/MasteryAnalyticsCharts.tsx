/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3, PieChart as PieChartIcon } from 'lucide-react';
import { AppLanguage, UserStats, Word } from '../types';
import { GlassCard } from './liquid-glass/glass-card';
import { GlassTabs } from './liquid-glass/glass-tabs';

type StageChartMode = 'ratio' | 'count';

interface MasteryBucketCounts {
  perfect: number;
  mastered: number;
  review: number;
  unstudied: number;
  total: number;
}

interface StageChartRow extends MasteryBucketCounts {
  key: string;
  label: string;
  subtitle: string;
  perfectPct: number;
  masteredPct: number;
  reviewPct: number;
  unstudiedPct: number;
  knownTotal: number;
  knownRatio: number;
}

interface DonutDatum {
  key: 'perfect' | 'mastered' | 'review' | 'unstudied';
  label: string;
  value: number;
  ratio: number;
  color: string;
}

interface MasteryAnalyticsChartsProps {
  words: Word[];
  wordProgress: UserStats['wordProgress'];
  language: AppLanguage;
}

const MASTERY_COLORS = {
  perfect: '#10b981', // emerald-500
  mastered: '#007AFF', // accent blue
  review: '#f43f5e', // rose-500
  unstudiedLight: '#cbd5e1', // slate-300
  unstudiedDark: '#475569', // slate-600
} as const;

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

function classifyWord(
  entry: UserStats['wordProgress'][number] | undefined
): 'perfect' | 'mastered' | 'review' | 'unstudied' {
  if (!entry) return 'unstudied';
  const total = (entry.correctCount || 0) + (entry.incorrectCount || 0);
  if (total === 0) return 'unstudied';
  if (entry.correctCount >= 3 && entry.incorrectCount === 0) return 'perfect';
  if (entry.correctCount > entry.incorrectCount) return 'mastered';
  return 'review';
}

interface DonutTooltipPayloadItem {
  payload?: DonutDatum;
}

const DonutTooltip: React.FC<{
  active?: boolean;
  payload?: DonutTooltipPayloadItem[];
  isJa: boolean;
}> = ({ active, payload, isJa }) => {
  if (!active || !payload || payload.length === 0 || !payload[0].payload) return null;
  const item = payload[0].payload;
  return (
    <div className="rounded-xl border border-slate-900/12 dark:border-white/15 bg-white/95 dark:bg-slate-900/95 px-3 py-2 shadow-lg backdrop-blur-md text-xs tabular-nums">
      <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white mb-0.5">
        <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
        <span>{item.label}</span>
      </div>
      <div className="text-slate-600 dark:text-slate-300 font-semibold">
        {item.value.toLocaleString()} {isJa ? '語' : 'words'} ({item.ratio}%)
      </div>
    </div>
  );
};

interface StageTooltipPayloadItem {
  payload?: StageChartRow;
}

const StageTooltip: React.FC<{
  active?: boolean;
  payload?: StageTooltipPayloadItem[];
  isJa: boolean;
  unstudiedColor: string;
}> = ({ active, payload, isJa, unstudiedColor }) => {
  if (!active || !payload || payload.length === 0 || !payload[0].payload) return null;
  const row = payload[0].payload;
  const items = [
    { label: isJa ? '完全習得' : 'Perfect', count: row.perfect, pct: row.perfectPct, color: MASTERY_COLORS.perfect },
    { label: isJa ? '覚えた' : 'Mastered', count: row.mastered, pct: row.masteredPct, color: MASTERY_COLORS.mastered },
    { label: isJa ? '要復習' : 'Review', count: row.review, pct: row.reviewPct, color: MASTERY_COLORS.review },
    { label: isJa ? '未学習' : 'Unstudied', count: row.unstudied, pct: row.unstudiedPct, color: unstudiedColor },
  ];
  return (
    <div className="rounded-xl border border-slate-900/12 dark:border-white/15 bg-white/95 dark:bg-slate-900/95 px-3 py-2.5 shadow-lg backdrop-blur-md text-xs tabular-nums min-w-[168px]">
      <div className="font-bold text-slate-900 dark:text-white">{row.label}</div>
      <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mb-2">
        {row.subtitle} · {isJa ? `計 ${row.total.toLocaleString()}語` : `${row.total.toLocaleString()} words`}
      </div>
      <div className="space-y-1">
        {items.map((entry) => (
          <div key={entry.label} className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: entry.color }} />
              {entry.label}
            </span>
            <span className="font-bold text-slate-900 dark:text-white">
              {entry.count.toLocaleString()} ({entry.pct}%)
            </span>
          </div>
        ))}
      </div>
      <div className="mt-2 pt-1.5 border-t border-slate-900/10 dark:border-white/10 flex items-center justify-between font-bold text-emerald-600 dark:text-emerald-400">
        <span>{isJa ? '習得率（計）' : 'Known Rate'}</span>
        <span>
          {row.knownTotal.toLocaleString()}/{row.total.toLocaleString()} ({row.knownRatio}%)
        </span>
      </div>
    </div>
  );
};

export const MasteryAnalyticsCharts: React.FC<MasteryAnalyticsChartsProps> = ({
  words,
  wordProgress,
  language,
}) => {
  const isJa = language === AppLanguage.JA;
  const isDark = useIsDarkMode();
  const [stageMode, setStageMode] = useState<StageChartMode>('ratio');

  const unstudiedColor = isDark ? MASTERY_COLORS.unstudiedDark : MASTERY_COLORS.unstudiedLight;
  const gridColor = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)';
  const tickColor = isDark ? '#94a3b8' : '#64748b';

  const { overall, stages, donutData } = useMemo(() => {
    const emptyBucket = (): MasteryBucketCounts => ({
      perfect: 0,
      mastered: 0,
      review: 0,
      unstudied: 0,
      total: 0,
    });

    const overallCounts = emptyBucket();
    const stageMeta: Array<{ key: string; label: string; subtitle: string; counts: MasteryBucketCounts }> = [
      { key: 'stage-1', label: 'Stage 1', subtitle: isJa ? '1〜600番' : '1–600', counts: emptyBucket() },
      { key: 'stage-2', label: 'Stage 2', subtitle: isJa ? '601〜1200番' : '601–1200', counts: emptyBucket() },
      { key: 'stage-3', label: 'Stage 3', subtitle: isJa ? '1201〜1700番' : '1201–1700', counts: emptyBucket() },
      { key: 'stage-4', label: 'Stage 4', subtitle: isJa ? '1701〜2027番' : '1701–2027', counts: emptyBucket() },
    ];
    const customBucket = emptyBucket();

    for (const w of words) {
      const bucket = classifyWord(wordProgress[w.id]);
      overallCounts[bucket] += 1;
      overallCounts.total += 1;

      const idx = w.chapter - 1;
      if (idx >= 0 && idx < 4) {
        stageMeta[idx].counts[bucket] += 1;
        stageMeta[idx].counts.total += 1;
      } else {
        customBucket[bucket] += 1;
        customBucket.total += 1;
      }
    }

    if (customBucket.total > 0) {
      stageMeta.push({
        key: 'stage-custom',
        label: isJa ? '追加語' : 'Custom',
        subtitle: isJa ? 'カスタム単語' : 'Custom words',
        counts: customBucket,
      });
    }

    const toPct = (count: number, total: number) =>
      total > 0 ? Math.round((count / total) * 100) : 0;

    const stageRows: StageChartRow[] = stageMeta.map(({ key, label, subtitle, counts }) => {
      const knownTotal = counts.perfect + counts.mastered;
      return {
        key,
        label,
        subtitle,
        ...counts,
        perfectPct: toPct(counts.perfect, counts.total),
        masteredPct: toPct(counts.mastered, counts.total),
        reviewPct: toPct(counts.review, counts.total),
        unstudiedPct: toPct(counts.unstudied, counts.total),
        knownTotal,
        knownRatio: toPct(knownTotal, counts.total),
      };
    });

    const donut: DonutDatum[] = [
      {
        key: 'perfect',
        label: isJa ? '完全習得' : 'Perfect',
        value: overallCounts.perfect,
        ratio: toPct(overallCounts.perfect, overallCounts.total),
        color: MASTERY_COLORS.perfect,
      },
      {
        key: 'mastered',
        label: isJa ? '覚えた' : 'Mastered',
        value: overallCounts.mastered,
        ratio: toPct(overallCounts.mastered, overallCounts.total),
        color: MASTERY_COLORS.mastered,
      },
      {
        key: 'review',
        label: isJa ? '要復習' : 'Review',
        value: overallCounts.review,
        ratio: toPct(overallCounts.review, overallCounts.total),
        color: MASTERY_COLORS.review,
      },
      {
        key: 'unstudied',
        label: isJa ? '未学習' : 'Unstudied',
        value: overallCounts.unstudied,
        ratio: toPct(overallCounts.unstudied, overallCounts.total),
        color: unstudiedColor,
      },
    ];

    return { overall: overallCounts, stages: stageRows, donutData: donut };
  }, [words, wordProgress, isJa, unstudiedColor]);

  const knownOverall = overall.perfect + overall.mastered;
  const knownOverallPct = overall.total > 0 ? Math.round((knownOverall / overall.total) * 100) : 0;
  const nonZeroDonut = donutData.filter((d) => d.value > 0);
  const displayDonut =
    nonZeroDonut.length > 0
      ? nonZeroDonut
      : [{ key: 'unstudied' as const, label: isJa ? '未学習' : 'Unstudied', value: 1, ratio: 100, color: unstudiedColor }];

  const legendItems = [
    { label: isJa ? '完全習得' : 'Perfect', color: MASTERY_COLORS.perfect },
    { label: isJa ? '覚えた' : 'Mastered', color: MASTERY_COLORS.mastered },
    { label: isJa ? '要復習' : 'Review', color: MASTERY_COLORS.review },
    { label: isJa ? '未学習' : 'Unstudied', color: unstudiedColor },
  ];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Overall Word Mastery Donut Chart */}
      <GlassCard className="lg:col-span-5 p-4 sm:p-6 flex flex-col justify-between gap-4 min-w-0">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-900/10 dark:border-white/10">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <PieChartIcon className="w-4 h-4 text-emerald-500 shrink-0" />
            {isJa ? '単語の習得状況' : 'Word Mastery Breakdown'}
          </h3>
          <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
            {isJa ? `計 ${overall.total.toLocaleString()}語` : `${overall.total.toLocaleString()} words`}
          </span>
        </div>

        <div className="relative h-[200px] sm:h-[220px] w-full min-w-0">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={displayDonut}
                dataKey="value"
                nameKey="label"
                cx="50%"
                cy="50%"
                innerRadius="62%"
                outerRadius="86%"
                paddingAngle={nonZeroDonut.length > 1 ? 2 : 0}
                strokeWidth={0}
                isAnimationActive
                animationDuration={500}
              >
                {displayDonut.map((entry) => (
                  <Cell key={entry.key} fill={entry.color} />
                ))}
              </Pie>
              <Tooltip content={<DonutTooltip isJa={isJa} />} />
            </PieChart>
          </ResponsiveContainer>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center tabular-nums">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              {isJa ? '習得率' : 'Mastered'}
            </span>
            <span className="text-3xl font-black text-slate-900 dark:text-white leading-tight">
              {knownOverallPct}%
            </span>
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              {knownOverall.toLocaleString()} / {overall.total.toLocaleString()}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 text-xs tabular-nums">
          {donutData.map((item) => (
            <div
              key={item.key}
              className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-900/[0.035] dark:bg-white/[0.05]"
            >
              <span className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200 truncate">
                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
                <span className="truncate">{item.label}</span>
              </span>
              <span className="font-bold text-slate-900 dark:text-white shrink-0">
                {item.value.toLocaleString()}
                <span className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 ml-0.5">
                  ({item.ratio}%)
                </span>
              </span>
            </div>
          ))}
        </div>
      </GlassCard>

      {/* Stage-by-Stage Stacked Bar Chart */}
      <GlassCard className="lg:col-span-7 p-4 sm:p-6 flex flex-col justify-between gap-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-900/10 dark:border-white/10">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[#007AFF] dark:text-[#60A5FA] shrink-0" />
            {isJa ? 'ステージ別の習得内訳' : 'Mastery by Stage'}
          </h3>
          <GlassTabs<StageChartMode>
            aria-label={isJa ? '表示切替' : 'Display mode'}
            value={stageMode}
            onValueChange={setStageMode}
            size="sm"
            options={[
              { value: 'ratio', label: isJa ? '割合 (%)' : 'Ratio (%)' },
              { value: 'count', label: isJa ? '単語数' : 'Count' },
            ]}
          />
        </div>

        <div className="h-[210px] sm:h-[230px] w-full min-w-0">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={stages}
              margin={{ top: 8, right: 8, left: -12, bottom: 0 }}
              barCategoryGap="24%"
            >
              <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fill: tickColor, fontSize: 11, fontWeight: 700 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tick={{ fill: tickColor, fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                domain={stageMode === 'ratio' ? [0, 100] : [0, 'auto']}
                tickFormatter={(val: number) => (stageMode === 'ratio' ? `${val}%` : `${val}`)}
              />
              <Tooltip
                cursor={{ fill: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.04)' }}
                content={<StageTooltip isJa={isJa} unstudiedColor={unstudiedColor} />}
              />
              <Bar
                dataKey={stageMode === 'ratio' ? 'perfectPct' : 'perfect'}
                stackId="mastery"
                fill={MASTERY_COLORS.perfect}
                name={isJa ? '完全習得' : 'Perfect'}
                isAnimationActive
                animationDuration={450}
              />
              <Bar
                dataKey={stageMode === 'ratio' ? 'masteredPct' : 'mastered'}
                stackId="mastery"
                fill={MASTERY_COLORS.mastered}
                name={isJa ? '覚えた' : 'Mastered'}
                isAnimationActive
                animationDuration={450}
              />
              <Bar
                dataKey={stageMode === 'ratio' ? 'reviewPct' : 'review'}
                stackId="mastery"
                fill={MASTERY_COLORS.review}
                name={isJa ? '要復習' : 'Review'}
                isAnimationActive
                animationDuration={450}
              />
              <Bar
                dataKey={stageMode === 'ratio' ? 'unstudiedPct' : 'unstudied'}
                stackId="mastery"
                fill={unstudiedColor}
                name={isJa ? '未学習' : 'Unstudied'}
                radius={[6, 6, 0, 0]}
                isAnimationActive
                animationDuration={450}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>

        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            {legendItems.map((item) => (
              <span key={item.label} className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
                {item.label}
              </span>
            ))}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] tabular-nums">
            {stages.slice(0, 4).map((stage) => (
              <div
                key={stage.key}
                className="px-2.5 py-2 rounded-xl bg-slate-900/[0.035] dark:bg-white/[0.05] space-y-0.5 min-w-0"
              >
                <div className="flex items-center justify-between gap-1 font-bold text-slate-800 dark:text-slate-100">
                  <span className="truncate">{stage.label}</span>
                  <span className="text-[#007AFF] dark:text-[#60A5FA] shrink-0">{stage.knownRatio}%</span>
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
                  {stage.knownTotal} / {stage.total} {isJa ? '語' : 'w'}
                </div>
              </div>
            ))}
          </div>
        </div>
      </GlassCard>
    </div>
  );
};
