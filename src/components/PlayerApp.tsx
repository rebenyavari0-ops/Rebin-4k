import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Download,
  Gamepad2,
  Maximize2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { BRAND_ASSETS, type Category, type Channel } from '../types.ts';
import { ChannelLogo } from './ChannelLogo.tsx';
import { VideoPlayer } from './VideoPlayer.tsx';
import { SatelliteCategoryModal, type SatelliteCategoryItem } from './SatelliteCategoryModal.tsx';
import { SatelliteChannelDrawer } from './SatelliteChannelDrawer.tsx';

interface PlayerAppProps {
  categories: Category[];
  channels: Channel[];
  catalogLoading?: boolean;
  syncConnected: boolean;
  onWatchChannel: (channel: Channel) => void;
  onStopWatching: () => void;
  onRefreshChannels: () => Promise<void>;
}

const RECENT_KEY = 'rebin4k_recent';

function loadJsonStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function PlayerApp({
  categories,
  channels,
  catalogLoading = false,
  syncConnected,
  onWatchChannel,
  onStopWatching,
  onRefreshChannels,
}: PlayerAppProps) {
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeChannel, setActiveChannel] = useState<Channel | null>(null);
  const [showRemotePad, setShowRemotePad] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showInstallModal, setShowInstallModal] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [isVideoFullscreen, setIsVideoFullscreen] = useState(false);
  const [fullscreenSignal, setFullscreenSignal] = useState(0);
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [showFullscreenList, setShowFullscreenList] = useState(false);
  const [liveSignal, setLiveSignal] = useState<{ strength: number; quality: number }>({
    strength: 0,
    quality: 0,
  });

  const didAutoFullscreenRef = useRef(false);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [recentIds, setRecentIds] = useState<string[]>(() => loadJsonStorage<string[]>(RECENT_KEY, []));
  const [numInput, setNumInput] = useState('');
  const [numNotFound, setNumNotFound] = useState(false);
  const numInputRef = useRef('');
  const numTimerRef = useRef(0);
  const liveListRef = useRef<Channel[]>([]);
  const selectChannelRef = useRef<(ch: Channel) => void>(() => {});

  const isAndroidTv = useMemo(
    () => typeof navigator !== 'undefined' && navigator.userAgent.includes('Rebin4K-AndroidTV'),
    []
  );

  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<{
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: string }>;
  } | null>(null);

  const handleSignalUpdate = useCallback((strength: number, quality: number) => {
    setLiveSignal((prev) =>
      prev.strength === strength && prev.quality === quality ? prev : { strength, quality }
    );
  }, []);

  const handleFullscreenChange = useCallback((fs: boolean) => {
    setIsVideoFullscreen(fs);
    if (!fs) setShowFullscreenList(false);
  }, []);

  const openFullscreenChannelList = useCallback(() => {
    setShowFullscreenList(true);
  }, []);

  const noopFavorite = useCallback(() => {}, []);

  useEffect(() => {
    if (isAndroidTv) {
      document.documentElement.classList.add('tv-mode');
    }
    return () => {
      document.documentElement.classList.remove('tv-mode');
    };
  }, [isAndroidTv]);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(
        e as unknown as {
          prompt: () => Promise<void>;
          userChoice: Promise<{ outcome: string }>;
        }
      );
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  // Keep activeChannel synced if admin updates/deletes it in real time
  useEffect(() => {
    if (!activeChannel) return;
    const updated = channels.find((c) => c.id === activeChannel.id);
    if (updated) {
      setActiveChannel(updated);
    } else {
      setActiveChannel(null);
      onStopWatching();
    }
  }, [channels, activeChannel?.id, onStopWatching]);

  const selectChannel = useCallback(
    (channel: Channel) => {
      setActiveChannel(channel);
      onWatchChannel(channel);
      setRecentIds((prev) => {
        const next = [channel.id, ...prev.filter((id) => id !== channel.id)].slice(0, 18);
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
        return next;
      });
    },
    [onWatchChannel]
  );

  const categoryMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of categories) map.set(c.id, c.name_ku);
    return map;
  }, [categories]);

  const liveList = useMemo(() => channels, [channels]);

  const liveCategories = useMemo(
    () =>
      categories.filter(
        (c) => c.type === 'live' || channels.some((ch) => ch.category_id === c.id)
      ),
    [categories, channels]
  );

  liveListRef.current = liveList;
  selectChannelRef.current = selectChannel;

  // Classic Satellite Receiver Numeric Channel Zapping (press 1, 12, etc. on TV remote to jump straight to that channel)
  useEffect(() => {
    const clearNumTimer = () => {
      if (numTimerRef.current) {
        window.clearTimeout(numTimerRef.current);
        numTimerRef.current = 0;
      }
    };

    const resetDial = () => {
      clearNumTimer();
      numInputRef.current = '';
      setNumInput('');
    };

    const commitDial = () => {
      const raw = numInputRef.current;
      if (!raw) return;
      const targetNum = Number(raw);
      clearNumTimer();
      numInputRef.current = '';

      const list = liveListRef.current;
      const foundIdx = list.findIndex((c) => c.number === targetNum);
      if (foundIdx >= 0) {
        const targetChannel = list[foundIdx];
        setNumInput('');
        setNumNotFound(false);
        setSelectedCategoryId((cur) => {
          if (cur === 'all') return cur;
          return cur === targetChannel.category_id ? cur : 'all';
        });
        setFocusedIndex(foundIdx);
        setShowCategoryModal(false);
        setShowFullscreenList(false);
        selectChannelRef.current(targetChannel);
      } else {
        setNumNotFound(true);
        numTimerRef.current = window.setTimeout(() => {
          setNumInput('');
          setNumNotFound(false);
        }, 900);
      }
    };

    const extractDigit = (e: KeyboardEvent): string | null => {
      if (e.key >= '0' && e.key <= '9') return e.key;
      if (e.keyCode >= 48 && e.keyCode <= 57) return String(e.keyCode - 48);
      if (e.keyCode >= 96 && e.keyCode <= 105) return String(e.keyCode - 96);
      return null;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }

      const digit = extractDigit(e);
      if (digit !== null) {
        e.preventDefault();
        e.stopPropagation();
        setNumNotFound(false);
        const next = (numInputRef.current + digit).slice(-4);
        numInputRef.current = next;
        setNumInput(next);
        clearNumTimer();
        numTimerRef.current = window.setTimeout(commitDial, 950);
        return;
      }

      if (numInputRef.current.length > 0) {
        if (e.key === 'Enter' || e.key === 'Select') {
          e.preventDefault();
          e.stopPropagation();
          commitDial();
          return;
        }
        if (e.key === 'Escape' || e.key === 'Backspace') {
          e.preventDefault();
          e.stopPropagation();
          resetDial();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      clearNumTimer();
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  const recentChannels = useMemo(
    () =>
      recentIds
        .map((id) => liveList.find((c) => c.id === id))
        .filter((c): c is Channel => Boolean(c)),
    [recentIds, liveList]
  );

  // Boot straight into the last watched live channel (or channel #1) like a satellite receiver
  useEffect(() => {
    if (activeChannel || liveList.length === 0) return;
    const lastWatched = recentIds
      .map((id) => liveList.find((c) => c.id === id))
      .find((c): c is Channel => Boolean(c));
    const bootChannel = lastWatched || liveList[0];
    if (bootChannel) {
      const idx = liveList.findIndex((c) => c.id === bootChannel.id);
      if (idx >= 0) setFocusedIndex(idx);
      selectChannel(bootChannel);
    }
  }, [activeChannel, liveList, recentIds, selectChannel]);

  // On Android TV, automatically open directly into fullscreen live TV on boot like a real satellite box
  useEffect(() => {
    if (!isAndroidTv || !activeChannel || didAutoFullscreenRef.current) return;
    didAutoFullscreenRef.current = true;
    const timer = window.setTimeout(() => {
      setFullscreenSignal((s) => s + 1);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [isAndroidTv, activeChannel]);

  const categoryModalItems = useMemo<SatelliteCategoryItem[]>(() => {
    const base: SatelliteCategoryItem[] = [
      { id: 'all', label: 'هەموو کەناڵەکان', count: liveList.length },
      ...liveCategories.map((cat) => ({
        id: cat.id,
        label: cat.name_ku,
        count: liveList.filter((c) => c.category_id === cat.id).length,
      })),
    ];
    if (recentChannels.length > 0) {
      base.push({ id: 'recent', label: 'بینراوەکانی ئەم دواییە', count: recentChannels.length });
    }
    return base;
  }, [liveList, liveCategories, recentChannels.length]);

  const activeCategoryLabel = useMemo(() => {
    return (
      categoryModalItems.find((item) => item.id === selectedCategoryId)?.label ||
      'هەموو کەناڵەکان'
    );
  }, [categoryModalItems, selectedCategoryId]);

  const cycleCategory = useCallback(
    (delta: number) => {
      if (categoryModalItems.length <= 1) return;
      const idx = categoryModalItems.findIndex((i) => i.id === selectedCategoryId);
      const nextIdx =
        idx < 0
          ? 0
          : (idx + delta + categoryModalItems.length) % categoryModalItems.length;
      setSelectedCategoryId(categoryModalItems[nextIdx].id);
      setFocusedIndex(0);
    },
    [categoryModalItems, selectedCategoryId]
  );

  const filteredChannels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return liveList.filter((ch) => {
      if (selectedCategoryId !== 'all') {
        if (selectedCategoryId === 'recent') {
          if (!recentIds.includes(ch.id)) return false;
        } else if (ch.category_id !== selectedCategoryId) {
          return false;
        }
      }

      if (q) {
        const catName = categoryMap.get(ch.category_id) || '';
        return (
          ch.name.toLowerCase().includes(q) ||
          catName.toLowerCase().includes(q) ||
          String(ch.number).includes(q)
        );
      }

      return true;
    });
  }, [liveList, selectedCategoryId, searchQuery, categoryMap, recentIds]);

  const stepChannel = useCallback(
    (delta: number) => {
      const pool = filteredChannels.length > 0 ? filteredChannels : liveList;
      if (pool.length === 0) return;
      const idx = activeChannel ? pool.findIndex((c) => c.id === activeChannel.id) : -1;
      const nextIndex = idx < 0 ? 0 : (idx + delta + pool.length) % pool.length;
      setFocusedIndex(nextIndex);
      selectChannel(pool[nextIndex]);
    },
    [filteredChannels, liveList, activeChannel, selectChannel]
  );

  const handlePrevChannel = useCallback(() => stepChannel(-1), [stepChannel]);
  const handleNextChannel = useCallback(() => stepChannel(1), [stepChannel]);

  // Android TV Remote Control Handler & D-Pad Focus Management (Live Satellite Mode)
  useEffect(() => {
    const handleFocusIn = (e: FocusEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el || el.closest('[data-no-autoscroll="true"]')) return;
      if (el.classList.contains('tv-focusable')) {
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    };

    const moveInContainer = (selector: string, current: HTMLElement, delta: number) => {
      const container = current.closest(selector);
      if (!container) return false;
      const items = Array.from(container.querySelectorAll<HTMLElement>('.tv-focusable')).filter(
        (el) => el.offsetParent !== null
      );
      const idx = items.indexOf(current);
      if (idx < 0) return false;
      const next = items[Math.max(0, Math.min(items.length - 1, idx + delta))];
      if (next && next !== current) {
        next.focus();
        next.scrollIntoView({ block: 'nearest' });
      }
      return true;
    };

    const focusFirstIn = (selector: string) => {
      const el = document.querySelector<HTMLElement>(`${selector} .tv-focusable`);
      if (el && el.offsetParent !== null) {
        el.focus();
        el.scrollIntoView({ block: 'nearest' });
        return true;
      }
      return false;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }

      if (e.key === 'PageUp' || e.key === '+') {
        e.preventDefault();
        stepChannel(1);
        return;
      }
      if (e.key === 'PageDown' || e.key === '-') {
        e.preventDefault();
        stepChannel(-1);
        return;
      }

      if (isVideoFullscreen) return;

      if (target) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const delta = e.key === 'ArrowDown' ? 1 : -1;
          if (moveInContainer('[data-tv-zone="channels"]', target, delta)) {
            e.preventDefault();
            return;
          }
        }
        if (e.key === 'ArrowRight') {
          if (target.closest('[data-tv-zone="channels"]')) {
            if (focusFirstIn('[data-tv-zone="player"]')) {
              e.preventDefault();
              return;
            }
          }
        }
        if (e.key === 'ArrowLeft') {
          if (target.closest('[data-tv-zone="player"]')) {
            if (focusFirstIn('[data-tv-zone="channels"]')) {
              e.preventDefault();
              return;
            }
          }
        }
      }
    };

    const win = window as unknown as {
      __rebinStepChannel?: (delta: number) => void;
      __rebinHandleBack?: () => boolean;
      __rebinExitFullscreen?: () => boolean;
    };

    win.__rebinStepChannel = (delta: number) => stepChannel(delta);
    win.__rebinHandleBack = () => {
      if (showCategoryModal) {
        setShowCategoryModal(false);
        return true;
      }
      if (showFullscreenList) {
        setShowFullscreenList(false);
        return true;
      }
      if (win.__rebinExitFullscreen?.()) return true;
      if (showInstallModal) {
        setShowInstallModal(false);
        return true;
      }
      if (showRemotePad) {
        setShowRemotePad(false);
        return true;
      }
      if (searchQuery.trim()) {
        setSearchQuery('');
        return true;
      }
      return false;
    };

    document.addEventListener('focusin', handleFocusIn);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('focusin', handleFocusIn);
      window.removeEventListener('keydown', handleKeyDown);
      delete win.__rebinStepChannel;
      delete win.__rebinHandleBack;
    };
  }, [isVideoFullscreen, showCategoryModal, showFullscreenList, showInstallModal, showRemotePad, searchQuery, stepChannel]);

  const activeIdxInList = activeChannel
    ? filteredChannels.findIndex((c) => c.id === activeChannel.id) + 1
    : 0;

  return (
    <div
      className={`bg-[#09090B] text-[#F5F2EB] flex flex-col ${
        isAndroidTv ? 'h-[100dvh] overflow-hidden' : 'min-h-screen'
      }`}
    >
      {/* Minimal Satellite Receiver Top Bar */}
      <header className="sticky top-0 z-30 bg-[#09090B] border-b border-white/10 pt-[env(safe-area-inset-top)] shrink-0">
        <div
          className={`max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-3 sm:gap-6 ${
            isAndroidTv ? 'h-12' : 'h-14 sm:h-16'
          }`}
        >
          {/* Brand Wordmark */}
          <div className="flex items-center gap-2 sm:gap-2.5 whitespace-nowrap shrink-0">
            <img
              src={BRAND_ASSETS.logo}
              alt="Rebin 4K"
              className={`aspect-video rounded-lg object-cover border border-white/15 ${
                isAndroidTv ? 'h-7' : 'h-8 sm:h-9'
              }`}
            />
            <span
              className={`font-display font-bold tracking-tight text-[#F5D061] ${
                isAndroidTv ? 'text-base' : 'text-lg sm:text-xl'
              }`}
            >
              Rebin 4K
            </span>
          </div>

          {/* Search + Refresh on TV */}
          {isAndroidTv ? (
            <div className="flex items-center gap-2.5 flex-1 max-w-md mr-auto">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-[#A1A1AA] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="گەڕان بۆ کەناڵ..."
                  className="w-full rounded-xl bg-[#14151A] border border-white/10 pr-8 pl-8 py-1.5 text-xs text-[#F5F2EB] placeholder:text-[#71717A] focus:border-[#D4AF37] focus:outline-none tv-focusable"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute left-2 top-1/2 -translate-y-1/2 text-[#A1A1AA] hover:text-white"
                    aria-label="سڕینەوەی گەڕان"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setRefreshing(true);
                  void onRefreshChannels().finally(() => {
                    window.setTimeout(() => setRefreshing(false), 500);
                  });
                }}
                className="h-8 w-8 rounded-xl bg-[#14151A] border border-white/15 hover:border-[#D4AF37] flex items-center justify-center shrink-0 tv-focusable"
                aria-label="نوێکردنەوە"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-[#D4AF37] ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              <span className="hidden sm:inline text-xs text-[#A1A1AA] tabular-nums">
                {syncConnected ? 'پەخشی ڕاستەوخۆ چالاکە' : 'خەریکی پەیوەندیکردن...'}
                <span aria-hidden="true"> · </span>
                {liveList.length} کەناڵ
              </span>
              <button
                type="button"
                onClick={() => setShowInstallModal(true)}
                className="px-3.5 sm:px-4 py-2 rounded-xl bg-[#D4AF37] text-[#09090B] font-semibold text-xs sm:text-sm hover:bg-[#F5D061] transition-colors flex items-center gap-1.5 sm:gap-2 whitespace-nowrap shrink-0 tv-focusable"
              >
                <Download className="w-4 h-4" />
                <span>داگرتنی ئەپ</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Search & Remote Toolbar (Mobile / Desktop Web only) */}
      {!isAndroidTv && (
        <div className="border-b border-white/5 bg-[#0D0E12]">
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search className="w-4 h-4 text-[#A1A1AA] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="گەڕان بۆ کەناڵ..."
                className="w-full rounded-xl bg-[#14151A] border border-white/10 pr-10 pl-9 py-2 text-base sm:text-sm text-[#F5F2EB] placeholder:text-[#71717A] focus:border-[#D4AF37] focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#A1A1AA] hover:text-white"
                  aria-label="سڕینەوەی گەڕان"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setRefreshing(true);
                  void onRefreshChannels().finally(() => {
                    window.setTimeout(() => setRefreshing(false), 500);
                  });
                }}
                className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#14151A] border border-white/15 hover:border-[#D4AF37] text-xs font-medium text-[#F5F2EB] transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 tv-focusable"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-[#D4AF37] ${refreshing ? 'animate-spin' : ''}`} />
                <span>نوێکردنەوە</span>
              </button>

              <button
                type="button"
                onClick={() => setShowRemotePad((r) => !r)}
                className={`hidden sm:flex min-h-[38px] px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors items-center gap-1.5 whitespace-nowrap shrink-0 tv-focusable ${
                  showRemotePad
                    ? 'bg-[#D4AF37]/15 border-[#D4AF37] text-[#F5D061]'
                    : 'bg-[#14151A] border-white/15 text-[#F5F2EB] hover:border-[#D4AF37]'
                }`}
              >
                <Gamepad2 className="w-4 h-4 text-[#D4AF37]" />
                <span>ڕیمۆتی تیڤی</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Live TV Satellite Workspace (Direct Entry — Zero Home/Movies/Series) */}
      <main
        className={`flex-1 max-w-[1440px] w-full mx-auto ${
          isAndroidTv
            ? 'min-h-0 px-3 py-2.5 flex flex-col overflow-hidden'
            : 'px-4 sm:px-6 lg:px-8 py-4 sm:py-6 pb-8'
        }`}
      >
        <section
          dir="ltr"
          className={
            isAndroidTv
              ? 'grid grid-cols-12 gap-3 flex-1 min-h-0 items-stretch overflow-hidden'
              : 'grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-5 items-start'
          }
        >
          {/* Satellite Receiver Channel List Card (unmounted while fullscreen so TV GPU/RAM stays completely free) */}
          {!isVideoFullscreen && (
          <div
            data-tv-zone="channels"
            dir="ltr"
            className={`rounded-[28px] border border-white/30 bg-gradient-to-br from-[#A14B85] via-[#385792] to-[#0A7CB0] overflow-hidden flex flex-col ${
              isAndroidTv
                ? 'col-span-5 h-full min-h-0'
                : 'lg:col-span-5 lg:max-h-[calc(100vh-10rem)]'
            }`}
          >
            {/* Header: Arrows flanking Active Category Name */}
            <div className="px-4 pt-3.5 pb-2.5 flex items-center justify-between gap-2 shrink-0">
              <button
                type="button"
                onClick={() => cycleCategory(-1)}
                aria-label="بەشی پێشوو"
                className="w-8 h-8 rounded-full hover:bg-white/15 text-white flex items-center justify-center shrink-0 tv-focusable"
              >
                <span aria-hidden="true" className="text-base leading-none">◀</span>
              </button>
              <button
                type="button"
                onClick={() => setShowCategoryModal(true)}
                className="min-w-0 flex-1 text-center text-lg font-extrabold text-white truncate hover:text-[#FACC15] tv-focusable rounded-lg py-0.5"
              >
                {activeCategoryLabel}
              </button>
              <button
                type="button"
                onClick={() => cycleCategory(1)}
                aria-label="بەشی دواتر"
                className="w-8 h-8 rounded-full hover:bg-white/15 text-white flex items-center justify-center shrink-0 tv-focusable"
              >
                <span aria-hidden="true" className="text-base leading-none">▶</span>
              </button>
            </div>

            {/* 4 Colored Remote-Dot Pill Bar (exact IMG_5985 match) */}
            <div className="px-3 pb-2.5 grid grid-cols-4 gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowCategoryModal(true)}
                className="px-1.5 py-1.5 rounded-full border border-white/25 bg-white/10 hover:bg-white/20 text-white text-[11px] font-bold flex items-center justify-center gap-1 whitespace-nowrap tv-focusable"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#EF4444] shrink-0" aria-hidden="true" />
                <span>بەشەکان</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedCategoryId('all');
                  setFocusedIndex(0);
                }}
                className={`px-1.5 py-1.5 rounded-full border text-white text-[11px] font-bold flex items-center justify-center gap-1 whitespace-nowrap tv-focusable ${
                  selectedCategoryId === 'all'
                    ? 'border-white/55 bg-white/22'
                    : 'border-white/25 bg-white/10 hover:bg-white/20'
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0" aria-hidden="true" />
                <span>هەموو</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedCategoryId('recent');
                  setFocusedIndex(0);
                }}
                className={`px-1.5 py-1.5 rounded-full border text-white text-[11px] font-bold flex items-center justify-center gap-1 whitespace-nowrap tv-focusable ${
                  selectedCategoryId === 'recent'
                    ? 'border-white/55 bg-white/22'
                    : 'border-white/25 bg-white/10 hover:bg-white/20'
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#FACC15] shrink-0" aria-hidden="true" />
                <span>دوایین</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setRefreshing(true);
                  void onRefreshChannels().finally(() => setRefreshing(false));
                }}
                className="px-1.5 py-1.5 rounded-full border border-white/25 bg-white/10 hover:bg-white/20 text-white text-[11px] font-bold flex items-center justify-center gap-1 whitespace-nowrap tv-focusable"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#38BDF8] shrink-0" aria-hidden="true" />
                <span>{refreshing ? '...' : 'نوێکردنەوە'}</span>
              </button>
            </div>

            {/* Capsule Channel Rows */}
            <div className="flex-1 min-h-0 overflow-y-auto px-3 py-1.5 space-y-2 no-scrollbar">
              {filteredChannels.length === 0 ? (
                <div className="py-12 px-4 text-center text-sm text-white/85">
                  {catalogLoading
                    ? 'خەریکی بارکردنی کەناڵەکانە...'
                    : 'هیچ کەناڵێک لەم بەشەدا نییە.'}
                </div>
              ) : (
                filteredChannels.map((ch, idx) => {
                  const isActive = activeChannel?.id === ch.id;
                  const isFocused = focusedIndex === idx;
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => {
                        setFocusedIndex(idx);
                        if (isActive) {
                          setFullscreenSignal((s) => s + 1);
                        } else {
                          selectChannel(ch);
                        }
                      }}
                      className={`w-full min-h-[50px] sm:min-h-[52px] rounded-full px-3.5 py-1.5 flex items-center gap-3 text-left tv-focusable ${
                        isActive
                          ? 'border-2 border-white bg-white/20'
                          : isFocused
                            ? 'border border-white/50 bg-white/12'
                            : 'border border-white/20 bg-white/[0.06] hover:bg-white/12'
                      }`}
                    >
                      <span className="w-11 text-[14px] font-mono-nums font-medium text-white/95 shrink-0 tracking-wide">
                        {String(ch.number).padStart(4, '0')}
                      </span>
                      <ChannelLogo src={ch.logo_url} name={ch.name} size="sm" />
                      <span
                        className={`min-w-0 flex-1 text-[15px] font-bold truncate ${
                          isActive ? 'text-[#FACC15]' : 'text-white'
                        }`}
                      >
                        {ch.name}
                      </span>
                      {isActive && (
                        <span
                          className="w-2.5 h-2.5 rounded-full bg-[#22C55E] shrink-0 mr-1"
                          aria-label="پەخشی چالاک"
                        />
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {/* Footer: Category | idx/total + Live S/Q bars */}
            <div className="px-4 pt-2.5 pb-3.5 shrink-0 space-y-1.5">
              <div className="text-[13px] font-semibold text-white/95 truncate">
                {activeCategoryLabel}{' '}
                <span className="font-mono-nums text-white/85">
                  | {activeIdxInList > 0 ? activeIdxInList : 0}/{filteredChannels.length}
                </span>
              </div>
              <div className="flex items-center gap-2.5 text-xs font-mono-nums">
                <span className="w-3 font-extrabold text-white">S</span>
                <div className="flex-1 h-2 rounded-full bg-white/20 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#FACC15]"
                    style={{ width: `${liveSignal.strength}%` }}
                  />
                </div>
                <span className="w-9 text-right font-bold text-white/95">
                  {liveSignal.strength}%
                </span>
              </div>
              <div className="flex items-center gap-2.5 text-xs font-mono-nums">
                <span className="w-3 font-extrabold text-white">Q</span>
                <div className="flex-1 h-2 rounded-full bg-white/20 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#22C55E]"
                    style={{ width: `${liveSignal.quality}%` }}
                  />
                </div>
                <span className="w-9 text-right font-bold text-white/95">
                  {liveSignal.quality}%
                </span>
              </div>
            </div>
          </div>
          )}

          {/* Sticky Live Video Stage (wider 7-col stage on TV & Desktop) */}
          <div
            data-tv-zone="player"
            className={
              isVideoFullscreen
                ? 'fixed inset-0 z-[120] p-0 m-0 bg-black'
                : isAndroidTv
                  ? 'col-span-7 h-full min-h-0 flex flex-col gap-2.5'
                  : 'lg:col-span-7 order-first lg:order-none space-y-2.5 lg:space-y-4 sticky top-[calc(env(safe-area-inset-top)+3.5rem)] lg:top-[calc(env(safe-area-inset-top)+5rem)] z-20 lg:z-10 bg-[#09090B] -mx-4 px-4 pt-2 pb-3 lg:mx-0 lg:px-0 lg:py-0 lg:bg-transparent border-b border-white/10 lg:border-b-0'
            }
          >
            <VideoPlayer
              channel={activeChannel}
              isFavorite={false}
              onToggleFavorite={noopFavorite}
              onPrevChannel={handlePrevChannel}
              onNextChannel={handleNextChannel}
              onFullscreenChange={handleFullscreenChange}
              onSignalUpdate={handleSignalUpdate}
              onOpenChannelList={openFullscreenChannelList}
              isChannelListOpen={showFullscreenList || showCategoryModal}
              fullscreenSignal={fullscreenSignal}
            />

            {activeChannel && !isVideoFullscreen && (
              <div
                dir="rtl"
                className="rounded-xl lg:rounded-2xl bg-[#14151A] border border-white/10 px-3.5 py-2.5 lg:p-4 space-y-1.5 shrink-0"
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0 flex items-center gap-2.5">
                    <h2 className="text-sm lg:text-lg font-bold text-[#F5F2EB] truncate">
                      {activeChannel.name}
                    </h2>
                    <span className="text-xs font-mono-nums text-[#FACC15] shrink-0">
                      {activeChannel.quality}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setFullscreenSignal((s) => s + 1)}
                    className={`${
                      isAndroidTv ? 'inline-flex' : 'inline-flex'
                    } items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-xs hover:bg-[#F5D061] transition-colors whitespace-nowrap shrink-0 tv-focusable`}
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                    <span>پڕشاشە</span>
                  </button>
                </div>
                {activeChannel.description && (
                  <p className="hidden lg:block text-sm text-[#A1A1AA] leading-relaxed">
                    {activeChannel.description}
                  </p>
                )}
                <p className={`${isAndroidTv ? 'block' : 'hidden lg:block'} text-[11px] text-[#71717A]`}>
                  لەسەر پڕشاشە: دەست بنێ بە OK بۆ کردنەوەی لیستی کەناڵەکان یان تیرەکانی سەرەوە و خوارەوە بۆ گۆڕین.
                </p>
              </div>
            )}
          </div>
        </section>
      </main>

      {/* On-Screen TV Remote D-Pad Helper */}
      {showRemotePad && (
        <div className="fixed bottom-6 left-4 sm:left-6 z-40 rounded-2xl bg-[#14151A]/95 border border-[#D4AF37]/40 p-4 shadow-2xl w-56 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#F5D061]">ڕیمۆتی ئەندرۆید تیڤی</span>
            <button
              type="button"
              onClick={() => setShowRemotePad(false)}
              className="text-[#A1A1AA] hover:text-white"
              aria-label="داخستن"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2 place-items-center">
            <div />
            <button
              type="button"
              onClick={() => stepChannel(-1)}
              className="w-12 h-12 rounded-xl bg-[#09090B] border border-white/15 hover:border-[#D4AF37] flex items-center justify-center"
              aria-label="کەناڵی پێشوو"
            >
              <ArrowUp className="w-5 h-5" />
            </button>
            <div />
            <button
              type="button"
              onClick={() => cycleCategory(-1)}
              className="w-12 h-12 rounded-xl bg-[#09090B] border border-white/15 hover:border-[#D4AF37] flex items-center justify-center"
              aria-label="بەشی پێشوو"
            >
              <ArrowRight className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setFullscreenSignal((s) => s + 1);
                setShowFullscreenList(true);
              }}
              className="w-12 h-12 rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-xs flex items-center justify-center"
            >
              OK
            </button>
            <button
              type="button"
              onClick={() => cycleCategory(1)}
              className="w-12 h-12 rounded-xl bg-[#09090B] border border-white/15 hover:border-[#D4AF37] flex items-center justify-center"
              aria-label="بەشی دواتر"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div />
            <button
              type="button"
              onClick={() => stepChannel(1)}
              className="w-12 h-12 rounded-xl bg-[#09090B] border border-white/15 hover:border-[#D4AF37] flex items-center justify-center"
              aria-label="کەناڵی دواتر"
            >
              <ArrowDown className="w-5 h-5" />
            </button>
            <div />
          </div>
          <p className="text-[11px] text-[#A1A1AA] text-center">
            کلیلەکانی کیبۆرد و ڕیمۆتی تیڤی (تیرەکان و OK) ڕاستەوخۆ کاردەکەن.
          </p>
        </div>
      )}

      {showInstallModal && (
        <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-[#14151A] border border-[#D4AF37]/35 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-[#F5D061]">کردنەوەی خێرا و هاوبەشکردنی وێبسایت</h2>
              <button
                type="button"
                onClick={() => setShowInstallModal(false)}
                className="text-[#A1A1AA] hover:text-white"
                aria-label="داخستن"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3 text-sm text-[#D4D4D8] leading-relaxed">
              <p>
                <strong className="text-[#F5F2EB]">ئایفۆن (Safari):</strong> دوگمەی Share لە خوارەوە دابگرە و{' '}
                <span className="text-[#F5D061]">Add to Home Screen</span> هەڵبژێرە تا وەک ئایکۆنێک لەسەر شاشەکەت بێت.
              </p>
              <p>
                <strong className="text-[#F5F2EB]">ئەندرۆید و تیڤی (Chrome):</strong> دوگمەی سێ خاڵەکەی سەرەوەی
                وێبگەڕ دابگرە و <span className="text-[#F5D061]">Add to Home screen</span> هەڵبژێرە.
              </p>
            </div>
            <div className="space-y-2.5 pt-1">
              <a
                href="/Rebin-4K-TV.apk"
                download="Rebin-4K-TV.apk"
                className="w-full min-h-[44px] rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-sm hover:bg-[#F5D061] transition-colors flex items-center justify-center gap-2"
              >
                <Download className="w-4 h-4" />
                <span>داگرتنی APK بۆ Android TV و مۆبایل</span>
              </a>
              {deferredInstallPrompt && (
                <button
                  type="button"
                  onClick={() => {
                    void deferredInstallPrompt.prompt().then(() => {
                      setDeferredInstallPrompt(null);
                      setShowInstallModal(false);
                    });
                  }}
                  className="w-full min-h-[44px] rounded-xl bg-white/10 hover:bg-white/15 text-[#F5F2EB] font-semibold text-sm transition-colors"
                >
                  زیادکردنی خێرا بۆ شاشە
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(window.location.origin).then(() => {
                    setLinkCopied(true);
                    window.setTimeout(() => setLinkCopied(false), 2500);
                  });
                }}
                className="w-full min-h-[44px] rounded-xl bg-white/10 hover:bg-white/15 text-[#F5F2EB] font-semibold text-sm transition-colors"
              >
                {linkCopied ? 'بەستەری وێبسایت کۆپیکرا ✓' : 'کۆپیکردنی بەستەری وێبسایت بۆ هاوڕێکانت'}
              </button>
              <button
                type="button"
                onClick={() => setShowInstallModal(false)}
                className="w-full min-h-[42px] rounded-xl bg-[#09090B] border border-white/10 text-[#A1A1AA] text-sm hover:text-white transition-colors"
              >
                داخستن
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Floating Satellite Channel List Drawer (OK button on TV / tap button on mobile) */}
      <SatelliteChannelDrawer
        open={showFullscreenList && isVideoFullscreen}
        channels={filteredChannels.length > 0 ? filteredChannels : liveList}
        activeChannel={activeChannel}
        categoryId={selectedCategoryId}
        categoryLabel={activeCategoryLabel}
        signalStrength={liveSignal.strength}
        signalQuality={liveSignal.quality}
        onSelectChannel={(ch) => {
          const pool = filteredChannels.length > 0 ? filteredChannels : liveList;
          const idx = pool.findIndex((c) => c.id === ch.id);
          if (idx >= 0) setFocusedIndex(idx);
          selectChannel(ch);
        }}
        onSelectCategory={(id) => {
          setSelectedCategoryId(id);
          setFocusedIndex(0);
        }}
        onPrevCategory={() => cycleCategory(-1)}
        onNextCategory={() => cycleCategory(1)}
        onOpenCategories={() => setShowCategoryModal(true)}
        onClose={() => setShowFullscreenList(false)}
      />

      {/* Classic Satellite Numeric Channel Zap OSD (Top-Right) */}
      {numInput && (() => {
        const numVal = Number(numInput);
        const preview = liveList.find((c) => c.number === numVal);
        return (
          <div
            dir="ltr"
            className="fixed top-4 right-4 sm:top-6 sm:right-6 z-[140] pointer-events-none rounded-2xl border-2 border-[#FACC15] bg-[#09205E]/95 px-4 py-2.5 flex items-center gap-3 shadow-2xl min-w-[140px]"
          >
            <span className="px-2.5 py-1 rounded-lg bg-[#FACC15] text-[#081226] text-2xl sm:text-3xl font-mono-nums font-extrabold leading-none">
              {numInput}
            </span>
            <div className="min-w-0 max-w-[200px]">
              {numNotFound ? (
                <div className="text-xs sm:text-sm font-bold text-[#FCA5A5] truncate" dir="rtl">
                  کەناڵ نەدۆزرایەوە
                </div>
              ) : preview ? (
                <div className="text-sm sm:text-base font-bold text-white truncate">
                  {preview.name}
                </div>
              ) : (
                <div className="text-xs font-medium text-white/75" dir="rtl">
                  ...
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Satellite Receiver Category Picker Modal (matches IMG_5986) */}
      <SatelliteCategoryModal
        open={showCategoryModal}
        items={categoryModalItems}
        selectedId={selectedCategoryId}
        onSelect={(id) => {
          setSelectedCategoryId(id);
          setFocusedIndex(0);
        }}
        onClose={() => setShowCategoryModal(false)}
      />
    </div>
  );
}
