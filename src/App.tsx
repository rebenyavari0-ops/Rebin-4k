import { useCallback, useEffect, useRef, useState } from 'react';
import { AdminPanel } from './components/AdminPanel.tsx';
import { PlayerApp } from './components/PlayerApp.tsx';
import {
  fetchPublicCatalogOnce,
  subscribePublicCategories,
  subscribePublicChannels,
} from './services/firestoreCatalog.ts';
import type { Category, Channel } from './types.ts';

function detectDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web';
  const ua = navigator.userAgent;
  if (/Android TV|BRAVIA|AFT|MiTV|Tizen|Web0S|SMART-TV/i.test(ua)) return 'Android TV';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iPhone / iOS';
  if (/Android/i.test(ua)) return 'Android Mobile';
  return 'Computer / Web';
}

function isAdminRoute(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.pathname === '/admin' ||
    window.location.pathname.startsWith('/admin/') ||
    window.location.hash === '#admin'
  );
}

export default function App() {
  const [view, setView] = useState<'player' | 'admin'>(() =>
    isAdminRoute() ? 'admin' : 'player'
  );
  const [categories, setCategories] = useState<Category[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [syncConnected, setSyncConnected] = useState(false);

  const playerWsRef = useRef<WebSocket | null>(null);
  const deviceLabelRef = useRef<string>(detectDeviceLabel());

  useEffect(() => {
    const syncRoute = () => {
      setView(isAdminRoute() ? 'admin' : 'player');
    };
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('hashchange', syncRoute);
    };
  }, []);

  useEffect(() => {
    document.title =
      view === 'admin'
        ? 'پانێڵی تایبەتی بەڕێوەبەر — Rebin 4K'
        : 'Rebin 4K — ڕێبین 4 کەی';
  }, [view]);

  const backToPlayer = useCallback(() => {
    window.history.pushState({}, '', '/');
    setView('player');
  }, []);

  const refreshFirestoreCatalog = useCallback(async () => {
    try {
      const data = await fetchPublicCatalogOnce();
      setCategories(data.categories);
      setChannels(data.channels);
      setSyncConnected(true);
    } catch {
      // handled by ErrorBoundary / retry
    }
  }, []);

  // Subscribe to real-time Firestore catalog + WebSocket live viewer tracking
  useEffect(() => {
    if (view !== 'player') return;

    let cancelled = false;

    const unsubCategories = subscribePublicCategories(
      (cats) => {
        if (!cancelled) {
          setCategories(cats);
          setSyncConnected(true);
        }
      },
      () => {
        if (!cancelled) setSyncConnected(false);
      }
    );

    const unsubChannels = subscribePublicChannels(
      (chs) => {
        if (!cancelled) {
          setChannels(chs);
          setCatalogLoading(false);
          setSyncConnected(true);
        }
      },
      () => {
        if (!cancelled) {
          setCatalogLoading(false);
          setSyncConnected(false);
        }
      }
    );

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws?role=player&device=${encodeURIComponent(
      deviceLabelRef.current
    )}`;

    let reconnectTimer: number | null = null;
    let wsOpened = false;
    let failedAttempts = 0;

    const connectWs = () => {
      if (cancelled) return;
      if (!wsOpened && failedAttempts >= 2) return;
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const ws = new WebSocket(wsUrl);
      playerWsRef.current = ws;

      ws.onopen = () => {
        wsOpened = true;
        failedAttempts = 0;
      };

      ws.onclose = () => {
        if (cancelled) return;
        if (!wsOpened) {
          failedAttempts += 1;
          if (failedAttempts >= 2) return;
        }
        reconnectTimer = window.setTimeout(connectWs, 3500);
      };
    };

    const handleWakeOrOnline = () => {
      if (cancelled) return;
      if (!wsOpened && failedAttempts >= 2) return;
      if (document.visibilityState === 'visible') {
        const currentWs = playerWsRef.current;
        if (!currentWs || (currentWs.readyState !== WebSocket.OPEN && currentWs.readyState !== WebSocket.CONNECTING)) {
          connectWs();
        }
      }
    };

    connectWs();
    document.addEventListener('visibilitychange', handleWakeOrOnline);
    window.addEventListener('online', handleWakeOrOnline);

    return () => {
      cancelled = true;
      unsubCategories();
      unsubChannels();
      document.removeEventListener('visibilitychange', handleWakeOrOnline);
      window.removeEventListener('online', handleWakeOrOnline);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      playerWsRef.current?.close();
      playerWsRef.current = null;
    };
  }, [view]);

  const handleWatchChannel = useCallback((channel: Channel) => {
    const ws = playerWsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'viewer:watch',
          channelId: channel.id,
          channelName: channel.name,
          deviceType: deviceLabelRef.current,
        })
      );
    }
  }, []);

  const handleStopWatching = useCallback(() => {
    const ws = playerWsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'viewer:idle',
          deviceType: deviceLabelRef.current,
        })
      );
    }
  }, []);

  if (view === 'admin') {
    return <AdminPanel onBackToPlayer={backToPlayer} />;
  }

  return (
    <PlayerApp
      categories={categories}
      channels={channels}
      catalogLoading={catalogLoading}
      syncConnected={syncConnected}
      onWatchChannel={handleWatchChannel}
      onStopWatching={handleStopWatching}
      onRefreshChannels={refreshFirestoreCatalog}
    />
  );
}
