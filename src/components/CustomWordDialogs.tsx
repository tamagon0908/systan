/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { AlertCircle, Check, Languages, Loader2, Pencil, Trash2, X } from 'lucide-react';
import type { Word } from '../types';
import { translateSingleWord } from '../lib/translator';
import { GlassButton } from './liquid-glass/glass-button';
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from './liquid-glass/glass-dialog';

const POS_CHOICES = ['名詞', '動詞', '形容詞', '副詞', 'その他'] as const;
const POS_CHOICE_SET = new Set<string>(POS_CHOICES);

interface EditCustomWordDialogProps {
  word: Word | null;
  onOpenChange: (open: boolean) => void;
  onSave: (wordId: number, updates: Omit<Word, 'id' | 'chapter'>) => Word | null;
  onSaved?: (updated: Word) => void;
}

export const EditCustomWordDialog: React.FC<EditCustomWordDialogProps> = ({
  word,
  onOpenChange,
  onSave,
  onSaved,
}) => {
  const [englishInput, setEnglishInput] = useState('');
  const [japaneseInput, setJapaneseInput] = useState('');
  const [posInput, setPosInput] = useState<string>('名詞');
  const [exampleInput, setExampleInput] = useState('');
  const [exampleTranslationInput, setExampleTranslationInput] = useState('');
  const [error, setError] = useState('');
  const [translatingDir, setTranslatingDir] = useState<'en_to_ja' | 'ja_to_en' | null>(null);

  useEffect(() => {
    if (!word) return;
    setEnglishInput(word.word);
    setJapaneseInput(word.meaning);
    setPosInput(POS_CHOICE_SET.has(word.partOfSpeech) ? word.partOfSpeech : 'その他');
    setExampleInput(word.example || '');
    setExampleTranslationInput(word.exampleTranslation || '');
    setError('');
    setTranslatingDir(null);
  }, [word]);

  const handleTranslate = async (direction: 'en_to_ja' | 'ja_to_en') => {
    const query = direction === 'en_to_ja' ? englishInput.trim() : japaneseInput.trim();
    if (!query || translatingDir) return;
    setTranslatingDir(direction);
    setError('');
    try {
      const result = await translateSingleWord(query, direction);
      if (result.translatedText) {
        if (direction === 'en_to_ja') {
          setJapaneseInput(result.translatedText);
        } else {
          setEnglishInput(result.translatedText);
        }
        if (result.partOfSpeech && POS_CHOICE_SET.has(result.partOfSpeech)) {
          setPosInput(result.partOfSpeech);
        }
        if (result.example && !exampleInput.trim()) {
          setExampleInput(result.example);
          if (result.exampleTranslation) {
            setExampleTranslationInput(result.exampleTranslation);
          }
        }
      } else {
        setError('翻訳結果を取得できませんでした。手動で入力してください。');
      }
    } catch {
      setError('翻訳中にエラーが発生しました。');
    } finally {
      setTranslatingDir(null);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!word) return;
    const cleanWord = englishInput.trim();
    const cleanMeaning = japaneseInput.trim();
    if (!cleanWord || !cleanMeaning) {
      setError('英単語と日本語の意味の両方を入力してください。');
      return;
    }

    const updated = onSave(word.id, {
      word: cleanWord,
      meaning: cleanMeaning,
      partOfSpeech: posInput,
      example: exampleInput.trim(),
      exampleTranslation: exampleTranslationInput.trim(),
    });

    if (!updated) {
      setError('単語の更新に失敗しました。');
      return;
    }

    onSaved?.(updated);
    onOpenChange(false);
  };

  return (
    <GlassDialog
      open={!!word}
      onOpenChange={(open) => {
        if (!open) {
          setError('');
        }
        onOpenChange(open);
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
                英単語・日本語の意味・品詞・例文を変更できます（学習履歴はリセットされません）。
              </GlassDialogDescription>
            </div>
          </div>

          <GlassDialogClose
            variant="quiet"
            className="h-9 w-9 p-0! shrink-0"
            aria-label="閉じる"
          >
            <X className="w-4 h-4" />
          </GlassDialogClose>
        </div>

        <form
          onSubmit={handleSubmit}
          className="space-y-3.5 min-h-0 overflow-y-auto pr-0.5 pt-1"
        >
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="shared-edit-word-english-input"
                className="text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                英単語 (必須)
              </label>
              <button
                type="button"
                disabled={!englishInput.trim() || translatingDir !== null}
                onClick={() => void handleTranslate('en_to_ja')}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-[#007AFF] dark:text-[#60A5FA] hover:underline disabled:opacity-40 cursor-pointer"
              >
                {translatingDir === 'en_to_ja' ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Languages className="w-3 h-3" />
                )}
                英→和 翻訳
              </button>
            </div>
            <input
              id="shared-edit-word-english-input"
              type="text"
              maxLength={120}
              value={englishInput}
              onChange={(e) => setEnglishInput(e.target.value)}
              placeholder="例: resilient"
              className="w-full px-3.5 py-2.5 rounded-2xl bg-slate-900/[0.04] dark:bg-white/[0.08] border border-slate-900/10 dark:border-white/15 text-sm font-semibold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="shared-edit-word-japanese-input"
                className="text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                日本語の意味 (必須)
              </label>
              <button
                type="button"
                disabled={!japaneseInput.trim() || translatingDir !== null}
                onClick={() => void handleTranslate('ja_to_en')}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-[#007AFF] dark:text-[#60A5FA] hover:underline disabled:opacity-40 cursor-pointer"
              >
                {translatingDir === 'ja_to_en' ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Languages className="w-3 h-3" />
                )}
                和→英 翻訳
              </button>
            </div>
            <input
              id="shared-edit-word-japanese-input"
              type="text"
              maxLength={200}
              value={japaneseInput}
              onChange={(e) => setJapaneseInput(e.target.value)}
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
                const selected = posInput === pos;
                return (
                  <button
                    key={pos}
                    type="button"
                    onClick={() => setPosInput(pos)}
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
              type="text"
              maxLength={300}
              value={exampleInput}
              onChange={(e) => setExampleInput(e.target.value)}
              placeholder="英語の例文 (任意)"
              className="w-full px-3 py-2 rounded-xl bg-white/80 dark:bg-white/[0.07] border border-slate-900/10 dark:border-white/15 text-xs font-medium text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
            />
            <input
              type="text"
              maxLength={300}
              value={exampleTranslationInput}
              onChange={(e) => setExampleTranslationInput(e.target.value)}
              placeholder="例文の日本語訳 (任意)"
              className="w-full px-3 py-2 rounded-xl bg-white/80 dark:bg-white/[0.07] border border-slate-900/10 dark:border-white/15 text-xs font-medium text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[#3291FF]"
            />
          </div>

          {error && (
            <p className="text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center gap-1.5 px-1">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{error}</span>
            </p>
          )}

          <GlassDialogFooter className="mx-0!">
            <GlassDialogClose type="button" className="px-4 text-sm">
              キャンセル
            </GlassDialogClose>
            <GlassButton
              type="submit"
              material="tinted"
              disabled={!englishInput.trim() || !japaneseInput.trim()}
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
  );
};

interface DeleteCustomWordDialogProps {
  word: Word | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (word: Word) => void;
}

export const DeleteCustomWordDialog: React.FC<DeleteCustomWordDialogProps> = ({
  word,
  onOpenChange,
  onConfirm,
}) => {
  return (
    <GlassDialog alert open={!!word} onOpenChange={onOpenChange}>
      <GlassDialogContent>
        <GlassDialogIcon className="text-rose-600 dark:text-rose-400">
          <Trash2 />
        </GlassDialogIcon>
        <GlassDialogTitle>追加した単語を削除しますか？</GlassDialogTitle>
        <GlassDialogDescription>
          {word ? `「${word.word}（${word.meaning}）」を単語帳から削除します。` : ''}
        </GlassDialogDescription>
        <GlassDialogFooter>
          <GlassDialogClose>キャンセル</GlassDialogClose>
          <GlassDialogClose
            variant="destructive"
            onClick={() => {
              if (word) onConfirm(word);
            }}
          >
            削除する
          </GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  );
};
