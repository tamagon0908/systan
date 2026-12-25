/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { PencilLine, Swords, BookOpen, BarChart3, Settings } from 'lucide-react';
import { AppTab, AppTranslation } from '../types';
import { GlassCard } from './liquid-glass/glass-card';
import { GlassTabs } from './liquid-glass/glass-tabs';

interface BottomNavProps {
  currentTab: AppTab;
  setCurrentTab: (tab: AppTab) => void;
  t: AppTranslation;
}

export const BottomNav: React.FC<BottomNavProps> = ({ currentTab, setCurrentTab, t }) => {
  const shortQuizLabel = t.quiz === '単語テスト' ? 'テスト' : t.quiz;
  const shortWordbookLabel = t.wordbook === 'Wordbook' ? 'Words' : t.wordbook;
  const shortStatsLabel = t.stats === '学習統計' ? '統計' : t.stats;
  const shortSettingsLabel = t.settings === '環境設定' ? '設定' : t.settings;

  return (
    <nav
      aria-label="Primary navigation"
      className="fixed bottom-2.5 sm:bottom-4 left-1/2 -translate-x-1/2 z-40 w-[min(calc(100vw-0.75rem),34rem)]"
    >
      <GlassCard blur={8} tint={0.75} className="w-full rounded-full p-1">
        <GlassTabs<AppTab>
          aria-label="Navigation"
          value={currentTab}
          onValueChange={setCurrentTab}
          size="lg"
          className="w-full grid grid-cols-[repeat(5,minmax(0,1fr))] !gap-0.5 sm:!gap-1"
          itemClassName="min-w-0 w-full flex-col sm:flex-row !h-12 sm:!h-10 !py-1 !px-1 sm:!px-2.5 text-[10px] sm:text-[13px] leading-tight !gap-0.5 sm:!gap-1.5 [&_svg]:!size-3.5 sm:[&_svg]:!size-4"
          options={[
            {
              value: AppTab.QUIZ,
              label: shortQuizLabel,
              icon: <PencilLine className="shrink-0" />,
            },
            {
              value: AppTab.BATTLE,
              label: t.battle,
              icon: <Swords className="shrink-0" />,
            },
            {
              value: AppTab.WORDBOOK,
              label: shortWordbookLabel,
              icon: <BookOpen className="shrink-0" />,
            },
            {
              value: AppTab.STATS,
              label: shortStatsLabel,
              icon: <BarChart3 className="shrink-0" />,
            },
            {
              value: AppTab.SETTINGS,
              label: shortSettingsLabel,
              icon: <Settings className="shrink-0" />,
            },
          ]}
        />
      </GlassCard>
    </nav>
  );
};
