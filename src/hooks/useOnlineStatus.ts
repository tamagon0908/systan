/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [justReconnected, setJustReconnected] = useState<boolean>(false);
  const [showOfflineBanner, setShowOfflineBanner] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const wasOfflineRef = useRef<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const timerRef = useRef<number | null>(null);
  const offlineBannerTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const startOfflineBannerTimer = () => {
      setShowOfflineBanner(true);
      if (offlineBannerTimerRef.current) {
        window.clearTimeout(offlineBannerTimerRef.current);
      }
      offlineBannerTimerRef.current = window.setTimeout(() => {
        setShowOfflineBanner(false);
        offlineBannerTimerRef.current = null;
      }, 3000);
    };

    if (wasOfflineRef.current) {
      startOfflineBannerTimer();
    }

    const handleOnline = () => {
      setIsOnline(true);
      setShowOfflineBanner(false);
      if (offlineBannerTimerRef.current) {
        window.clearTimeout(offlineBannerTimerRef.current);
        offlineBannerTimerRef.current = null;
      }
      if (wasOfflineRef.current) {
        wasOfflineRef.current = false;
        setJustReconnected(true);
        if (timerRef.current) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => {
          setJustReconnected(false);
          timerRef.current = null;
        }, 3000);
      }
    };

    const handleOffline = () => {
      wasOfflineRef.current = true;
      setIsOnline(false);
      setJustReconnected(false);
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      startOfflineBannerTimer();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      if (offlineBannerTimerRef.current) window.clearTimeout(offlineBannerTimerRef.current);
    };
  }, []);

  return { isOnline, justReconnected, showOfflineBanner };
}
