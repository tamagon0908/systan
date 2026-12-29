/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';

interface FullscreenDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

function getFullscreenElement(): Element | null {
  if (typeof document === 'undefined') return null;
  const doc = document as FullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

function getFullscreenSupported(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as FullscreenDocument;
  const root = document.documentElement as FullscreenElement;
  const hasRequest =
    typeof root.requestFullscreen === 'function' ||
    typeof root.webkitRequestFullscreen === 'function';
  if (!hasRequest) return false;
  if (typeof doc.fullscreenEnabled === 'boolean') return doc.fullscreenEnabled;
  if (typeof doc.webkitFullscreenEnabled === 'boolean') return doc.webkitFullscreenEnabled;
  return true;
}

function isIOSBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIPhoneOrIPad = /iPhone|iPad|iPod/i.test(ua);
  const isIPadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return isIPhoneOrIPad || isIPadOS;
}

export function useFullscreen(isJa: boolean) {
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => Boolean(getFullscreenElement()));
  const [isSupported, setIsSupported] = useState<boolean>(() => getFullscreenSupported());
  const [notice, setNotice] = useState<string>('');
  const noticeTimerRef = useRef<number | null>(null);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice('');
      noticeTimerRef.current = null;
    }, 4500);
  }, []);

  const clearNotice = useCallback(() => {
    setNotice('');
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const syncState = () => {
      const active = Boolean(getFullscreenElement());
      setIsFullscreen(active);
      setIsSupported(getFullscreenSupported());
      if (active) {
        clearNotice();
      }
    };

    syncState();
    document.addEventListener('fullscreenchange', syncState);
    document.addEventListener('webkitfullscreenchange', syncState);
    return () => {
      document.removeEventListener('fullscreenchange', syncState);
      document.removeEventListener('webkitfullscreenchange', syncState);
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, [clearNotice]);

  const toggleFullscreen = useCallback(async () => {
    if (typeof document === 'undefined') return;
    const doc = document as FullscreenDocument;
    const root = document.documentElement as FullscreenElement;

    try {
      if (getFullscreenElement()) {
        if (typeof doc.exitFullscreen === 'function') {
          await doc.exitFullscreen();
        } else if (typeof doc.webkitExitFullscreen === 'function') {
          await doc.webkitExitFullscreen();
        }
        return;
      }

      if (!getFullscreenSupported()) {
        if (isIOSBrowser()) {
          showNotice(
            isJa
              ? 'iPhone/iPadのブラウザは全画面APIに未対応です。共有メニューの「ホーム画面に追加」から開くと全画面で学習できます。'
              : 'iOS Safari does not support fullscreen mode. Use "Add to Home Screen" for fullscreen play.'
          );
        } else {
          showNotice(
            isJa
              ? 'この表示環境では全画面表示を利用できません。新しいタブで開くか、F11キーをお試しください。'
              : 'Fullscreen is unavailable in this view. Open in a new tab or press F11.'
          );
        }
        return;
      }

      if (typeof root.requestFullscreen === 'function') {
        await root.requestFullscreen();
      } else if (typeof root.webkitRequestFullscreen === 'function') {
        await root.webkitRequestFullscreen();
      }
    } catch {
      if (isIOSBrowser()) {
        showNotice(
          isJa
            ? 'iPhone/iPadでは「ホーム画面に追加」から開くと全画面で学習できます。'
            : 'On iPhone/iPad, use "Add to Home Screen" for fullscreen mode.'
        );
      } else {
        showNotice(
          isJa
            ? '全画面表示がブラウザにブロックされました。新しいタブで開くか、F11キーをお試しください。'
            : 'Fullscreen was blocked by the browser. Try opening in a new tab or pressing F11.'
        );
      }
    }
  }, [isJa, showNotice]);

  return {
    isFullscreen,
    isSupported,
    notice,
    clearNotice,
    toggleFullscreen,
  };
}
