import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  FolderOpen,
  List,
  RefreshCw,
  Search,
  Tv,
  X,
} from 'lucide-react';
import { BRAND_ASSETS, type Category, type Channel } from '../types.ts';
import { ChannelCard } from './ChannelCard.tsx';
import { KurdistanBanner } from './KurdistanBanner.tsx';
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

function formatClock(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

interface ShelfGroup {
  id: string;
  label: string;
  channels: Channel[];
}

export function PlayerApp({
  categories,
  channels,
  catalogLoading = false,
  onWatchChannel,
  onStopWatching,
  onRefreshChannels,
}: PlayerAppProps) {
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [activeChannel, setActiveChannel] = useState<Channel | null>(null);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showInstallModal, setShowInstallModal] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [isVideoFullscreen, setIsVideoFullscreen] = useState(false);
  const [fullscreenSignal, setFullscreenSignal] = useState(0);
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [showFullscreenList, setShowFullscreenList] = useState(false);
  const [clockText, setClockText] = useState<string>(() => formatClock());
  const [liveSignal, setLiveSignal] = useState<{ strength: number; quality: number }>({
    strength: 0,
    quality: 0,
  });

  const [focusRow, setFocusRow] = useState(0);
  const [focusCol, setFocusCol] = useState(0);
  const [recentIds, setRecentIds] = useState<string[]>(() => loadJsonStorage<string[]>(RECENT_KEY, []));
  const [numInput, setNumInput] = useState('');
  const [numNotFound, setNumNotFound] = useState(false);
  const numInputRef = useRef('');
  const numTimerRef = useRef(0);
  const liveListRef = useRef<Channel[]>([]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const cardRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const selectChannelRef = useRef<(ch: Channel, openDrawer?: boolean) => void>(() => {});
  const isFullscreenRef = useRef(false);
  isFullscreenRef.current = isVideoFullscreen;

  const isAndroidTv = useMemo(
    () => typeof navigator !== 'undefined' && navigator.userAgent.includes('Rebin4K-AndroidTV'),
    []
  );

  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<{
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: string }>;
  } | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setClockText(formatClock());
    }, 30000);
    return () => window.clearInterval(timer);
  }, []);

  const handleSignalUpdate = useCallback((strength: number, quality: number) => {
    setLiveSignal((prev) =>
      prev.strength === strength && prev.quality === quality ? prev : { strength, quality }
    );
  }, []);

  const handleFullscreenChange = useCallback(
    (fs: boolean) => {
      setIsVideoFullscreen(fs);
      if (!fs) {
        setShowFullscreenList(false);
        onStopWatching();
      }
    },
    [onStopWatching]
  );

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

  useEffect(() => {
    if (showSearch) {
      window.setTimeout(() => {
        searchInputRef.current?.focus();
      }, 40);
    }
  }, [showSearch]);

  // Keep activeChannel synced if admin updates/deletes it in real time
  useEffect(() => {
    if (!activeChannel) return;
    const updated = channels.find((c) => c.id === activeChannel.id);
    if (updated) {
      setActiveChannel(updated);
    } else {
      setActiveChannel(null);
      setIsVideoFullscreen(false);
      onStopWatching();
    }
  }, [channels, activeChannel?.id, onStopWatching]);

  const selectChannel = useCallback(
    (channel: Channel, openDrawerAfter = false) => {
      setActiveChannel(channel);
      setIsVideoFullscreen(true);
      setFullscreenSignal((s) => s + 1);
      setShowFullscreenList(openDrawerAfter);
      setShowCategoryModal(false);
      onWatchChannel(channel);
      setRecentIds((prev) => {
        const next = [channel.id, ...prev.filter((id) => id !== channel.id)].slice(0, 18);
        try {
          localStorage.setItem(RECENT_KEY, JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
        return next;
      });
    },
    [onWatchChannel]
  );

  const switchChannelInPlayer = useCallback(
    (channel: Channel) => {
      setActiveChannel(channel);
      onWatchChannel(channel);
      setRecentIds((prev) => {
        const next = [channel.id, ...prev.filter((id) => id !== channel.id)].slice(0, 18);
        try {
          localStorage.setItem(RECENT_KEY, JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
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

  const recentChannels = useMemo(
    () =>
      recentIds
        .map((id) => liveList.find((c) => c.id === id))
        .filter((c): c is Channel => Boolean(c)),
    [recentIds, liveList]
  );

  // Build real Firestore category shelves for the Home Hub
  const categoryShelves = useMemo<ShelfGroup[]>(() => {
    const grouped = new Map<string, Channel[]>();
    const knownIds = new Set(liveCategories.map((c) => c.id));
    const orphans: Channel[] = [];

    for (const ch of liveList) {
      if (knownIds.has(ch.category_id)) {
        const arr = grouped.get(ch.category_id);
        if (arr) arr.push(ch);
        else grouped.set(ch.category_id, [ch]);
      } else {
        orphans.push(ch);
      }
    }

    const allShelves: ShelfGroup[] = [];
    for (const cat of liveCategories) {
      const items = grouped.get(cat.id);
      if (items && items.length > 0) {
        allShelves.push({ id: cat.id, label: cat.name_ku, channels: items });
      }
    }
    if (orphans.length > 0) {
      allShelves.push({ id: 'other', label: 'کەناڵەکانی تر', channels: orphans });
    }

    if (selectedCategoryId === 'recent' && recentChannels.length > 0) {
      return [{ id: 'recent', label: 'بینراوەکانی ئەم دواییە', channels: recentChannels }];
    }
    if (selectedCategoryId !== 'all') {
      const picked = allShelves.filter((s) => s.id === selectedCategoryId);
      if (picked.length > 0) return picked;
    }
    return allShelves;
  }, [liveCategories, liveList, recentChannels, selectedCategoryId]);

  liveListRef.current = liveList;
  selectChannelRef.current = selectChannel;

  // Highlight last-watched channel as initial Hero spotlight on boot (no forced video auto-open)
  useEffect(() => {
    if (activeChannel || liveList.length === 0) return;
    const lastWatched = recentIds
      .map((id) => liveList.find((c) => c.id === id))
      .find((c): c is Channel => Boolean(c));
    const initial = lastWatched || liveList[0];
    if (initial) {
      setActiveChannel(initial);
    }
  }, [activeChannel, liveList, recentIds]);

  // Clamp focus indices when shelves change
  useEffect(() => {
    if (categoryShelves.length === 0) return;
    const nextRow = Math.min(focusRow, categoryShelves.length - 1);
    const maxCol = Math.max(0, categoryShelves[nextRow].channels.length - 1);
    const nextCol = Math.min(focusCol, maxCol);
    if (nextRow !== focusRow) setFocusRow(nextRow);
    if (nextCol !== focusCol) setFocusCol(nextCol);
  }, [categoryShelves, focusRow, focusCol]);

  const focusedShelfChannel =
    categoryShelves[focusRow]?.channels[focusCol] || null;

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const isSearching = trimmedQuery.length > 0;

  const searchResults = useMemo(() => {
    if (!isSearching) return [];
    return liveList.filter((ch) => {
      const catName = categoryMap.get(ch.category_id) || '';
      return (
        ch.name.toLowerCase().includes(trimmedQuery) ||
        catName.toLowerCase().includes(trimmedQuery) ||
        String(ch.number).includes(trimmedQuery)
      );
    });
  }, [liveList, categoryMap, trimmedQuery, isSearching]);

  const heroChannel =
    (isSearching ? searchResults[0] : focusedShelfChannel) ||
    activeChannel ||
    liveList[0] ||
    null;

  useEffect(() => {
    setHeroImgFailed(false);
  }, [heroChannel?.id]);

  const heroCategoryName = heroChannel
    ? categoryMap.get(heroChannel.category_id) || 'پەخشی ڕاستەوخۆ'
    : 'پەخشی ڕاستەوخۆ';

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
      setFocusRow(0);
      setFocusCol(0);
    },
    [categoryModalItems, selectedCategoryId]
  );

  const drawerChannels = useMemo(() => {
    if (selectedCategoryId === 'recent') return recentChannels.length > 0 ? recentChannels : liveList;
    if (selectedCategoryId !== 'all') {
      const filtered = liveList.filter((ch) => ch.category_id === selectedCategoryId);
      return filtered.length > 0 ? filtered : liveList;
    }
    return liveList;
  }, [liveList, selectedCategoryId, recentChannels]);

  const stepChannel = useCallback(
    (delta: number) => {
      const pool = drawerChannels.length > 0 ? drawerChannels : liveList;
      if (pool.length === 0) return;
      const idx = activeChannel ? pool.findIndex((c) => c.id === activeChannel.id) : -1;
      const nextIndex = idx < 0 ? 0 : (idx + delta + pool.length) % pool.length;
      switchChannelInPlayer(pool[nextIndex]);
    },
    [drawerChannels, liveList, activeChannel, switchChannelInPlayer]
  );

  const handlePrevChannel = useCallback(() => stepChannel(-1), [stepChannel]);
  const handleNextChannel = useCallback(() => stepChannel(1), [stepChannel]);

  // Classic Satellite Receiver Numeric Channel Zapping (press 1, 12, etc. anywhere on TV remote)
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
        setShowCategoryModal(false);
        setShowFullscreenList(false);
        selectChannelRef.current(targetChannel, false);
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

  // Scroll focused shelf card into view immediately on TV D-Pad navigation
  const scrollToShelfCard = useCallback((row: number, col: number) => {
    const el = cardRefs.current.get(`${row}-${col}`);
    if (el) {
      el.scrollIntoView({ behavior: 'auto', inline: 'center', block: 'nearest' });
    }
  }, []);

  // Home Hub TV D-Pad & Android TV Back/Channel Key Bridge
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        if (e.key === 'Escape') {
          setShowSearch(false);
          setSearchQuery('');
        }
        return;
      }

      if (showCategoryModal || showFullscreenList || showInstallModal) return;

      if (e.key === 'PageUp' || e.key === '+') {
        if (isVideoFullscreen) {
          e.preventDefault();
          stepChannel(1);
        }
        return;
      }
      if (e.key === 'PageDown' || e.key === '-') {
        if (isVideoFullscreen) {
          e.preventDefault();
          stepChannel(-1);
        }
        return;
      }

      if (isVideoFullscreen || isSearching) return;
      if (categoryShelves.length === 0) return;

      // In RTL layout: ArrowLeft moves forward along the horizontal shelf (right -> left)
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const maxCol = Math.max(0, (categoryShelves[focusRow]?.channels.length || 1) - 1);
        const nextCol = Math.min(maxCol, focusCol + 1);
        if (nextCol !== focusCol) {
          setFocusCol(nextCol);
          scrollToShelfCard(focusRow, nextCol);
        }
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const nextCol = Math.max(0, focusCol - 1);
        if (nextCol !== focusCol) {
          setFocusCol(nextCol);
          scrollToShelfCard(focusRow, nextCol);
        }
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextRow = Math.min(categoryShelves.length - 1, focusRow + 1);
        if (nextRow !== focusRow) {
          const maxCol = Math.max(0, (categoryShelves[nextRow]?.channels.length || 1) - 1);
          const nextCol = Math.min(focusCol, maxCol);
          setFocusRow(nextRow);
          setFocusCol(nextCol);
          scrollToShelfCard(nextRow, nextCol);
        }
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        const nextRow = Math.max(0, focusRow - 1);
        if (nextRow !== focusRow) {
          const maxCol = Math.max(0, (categoryShelves[nextRow]?.channels.length || 1) - 1);
          const nextCol = Math.min(focusCol, maxCol);
          setFocusRow(nextRow);
          setFocusCol(nextCol);
          scrollToShelfCard(nextRow, nextCol);
        }
        return;
      }
      if (e.key === 'Enter' || e.key === 'Select') {
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl && activeEl.closest('header')) return;
        const chosen = categoryShelves[focusRow]?.channels[focusCol];
        if (chosen) {
          e.preventDefault();
          selectChannel(chosen, false);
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
      if (isFullscreenRef.current) {
        if (win.__rebinExitFullscreen?.()) return true;
        setIsVideoFullscreen(false);
        onStopWatching();
        return true;
      }
      if (showInstallModal) {
        setShowInstallModal(false);
        return true;
      }
      if (showSearch || searchQuery.trim()) {
        setShowSearch(false);
        setSearchQuery('');
        return true;
      }
      if (selectedCategoryId !== 'all') {
        setSelectedCategoryId('all');
        setFocusRow(0);
        setFocusCol(0);
        return true;
      }
      return false;
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      delete win.__rebinStepChannel;
      delete win.__rebinHandleBack;
    };
  }, [
    isVideoFullscreen,
    isSearching,
    showCategoryModal,
    showFullscreenList,
    showInstallModal,
    showSearch,
    searchQuery,
    selectedCategoryId,
    categoryShelves,
    focusRow,
    focusCol,
    stepChannel,
    selectChannel,
    scrollToShelfCard,
    onStopWatching,
  ]);

  const handleOpenSatelliteListMode = () => {
    const startCh = heroChannel || liveList[0];
    if (startCh) {
      selectChannel(startCh, true);
    }
  };

  return (
    <div
      dir="rtl"
      className={`text-white flex flex-col ${
        isAndroidTv ? 'h-[100dvh] overflow-hidden' : 'min-h-screen'
      }`}
      style={{
        background:
          'linear-gradient(155deg, #273369 0%, #3E55A0 34%, #465794 68%, #202952 100%)',
      }}
    >
      {/* Home Hub (unmounted completely during fullscreen live TV so 100% of TV RAM & GPU go to video) */}
      {!isVideoFullscreen && (
        <>
          {/* Clean RTL Top Bar matching IMG_6003 */}
          <header className="sticky top-0 z-30 pt-[env(safe-area-inset-top)] shrink-0 bg-[#273369]/92 border-b border-white/10">
            <div
              className={`max-w-[1440px] mx-auto px-2.5 sm:px-6 lg:px-8 flex items-center justify-between gap-2 sm:gap-6 ${
                isAndroidTv ? 'h-12' : 'h-14'
              }`}
            >
              {/* Brand Logo + Wordmark (RTL start / right side, kept LTR so 'Rebin 4K' never reverses) */}
              <button
                type="button"
                dir="ltr"
                onClick={() => {
                  setSelectedCategoryId('all');
                  setSearchQuery('');
                  setShowSearch(false);
                  setFocusRow(0);
                  setFocusCol(0);
                }}
                className="flex items-center gap-1.5 sm:gap-2 whitespace-nowrap shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-white/80 rounded-lg px-0.5"
              >
                <img
                  src={BRAND_ASSETS.logo}
                  alt="Rebin 4K"
                  decoding="async"
                  className={`aspect-video rounded-md sm:rounded-lg object-cover border border-white/25 shrink-0 ${
                    isAndroidTv ? 'h-7' : 'h-6 sm:h-8'
                  }`}
                />
                <span className="flex items-center gap-1">
                  <span className="font-display italic font-extrabold text-[13px] sm:text-2xl tracking-tight text-[#5CE1FF] drop-shadow-sm">
                    Rebin
                  </span>
                  <span className="font-display italic font-extrabold text-xs sm:text-xl text-white">
                    4K
                  </span>
                </span>
              </button>

              {/* Real Working Navigation Tabs */}
              <nav
                className="flex items-center gap-2.5 sm:gap-6 min-w-0 shrink-0"
                aria-label="گەڕان"
              >
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCategoryId('all');
                    setSearchQuery('');
                    setShowSearch(false);
                    setFocusRow(0);
                    setFocusCol(0);
                  }}
                  className={`relative py-2 px-0.5 sm:px-1 flex items-center gap-1.5 text-xs sm:text-sm font-bold whitespace-nowrap shrink-0 transition-colors outline-none focus-visible:text-[#5CE1FF] ${
                    selectedCategoryId === 'all' && !showSearch
                      ? 'text-white'
                      : 'text-white/75 hover:text-white'
                  }`}
                >
                  <Tv className="hidden sm:block w-4 h-4 shrink-0" />
                  <span>تیڤی</span>
                  {selectedCategoryId === 'all' && !showSearch && (
                    <span className="absolute bottom-0 inset-x-0 h-[2.5px] rounded-full bg-[#5CE1FF]" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleOpenSatelliteListMode}
                  className="relative py-2 px-0.5 sm:px-1 flex items-center gap-1.5 text-xs sm:text-sm font-bold text-white/80 hover:text-white whitespace-nowrap shrink-0 transition-colors outline-none focus-visible:text-[#5CE1FF]"
                >
                  <List className="hidden sm:block w-4 h-4 shrink-0" />
                  <span>کەناڵەکان</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowCategoryModal(true)}
                  className={`relative py-2 px-0.5 sm:px-1 flex items-center gap-1.5 text-xs sm:text-sm font-bold whitespace-nowrap shrink-0 transition-colors outline-none focus-visible:text-[#5CE1FF] ${
                    selectedCategoryId !== 'all'
                      ? 'text-white'
                      : 'text-white/80 hover:text-white'
                  }`}
                >
                  <FolderOpen className="hidden sm:block w-4 h-4 shrink-0" />
                  <span>بەشەکان</span>
                  {selectedCategoryId !== 'all' && (
                    <span className="absolute bottom-0 inset-x-0 h-[2.5px] rounded-full bg-[#5CE1FF]" />
                  )}
                </button>
              </nav>

              {/* Utility Icons + Live Clock (RTL end / left side) */}
              <div className="flex items-center gap-0.5 sm:gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowSearch((s) => !s)}
                  className="min-h-[34px] min-w-[34px] sm:min-h-[38px] sm:min-w-[38px] rounded-full hover:bg-white/15 flex items-center justify-center text-white/90 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-white/80"
                  aria-label="گەڕان"
                >
                  <Search className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setRefreshing(true);
                    void onRefreshChannels().finally(() => {
                      window.setTimeout(() => setRefreshing(false), 500);
                    });
                  }}
                  className="min-h-[34px] min-w-[34px] sm:min-h-[38px] sm:min-w-[38px] rounded-full hover:bg-white/15 flex items-center justify-center text-white/90 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-white/80"
                  aria-label="نوێکردنەوە"
                >
                  <RefreshCw className={`w-4 h-4 sm:w-[18px] sm:h-[18px] ${refreshing ? 'animate-spin' : ''}`} />
                </button>

                {!isAndroidTv && (
                  <button
                    type="button"
                    onClick={() => setShowInstallModal(true)}
                    className="hidden sm:flex min-h-[36px] px-3 rounded-full bg-[#5CE1FF] text-[#10204A] font-bold text-xs items-center gap-1.5 hover:bg-[#82E8FF] transition-colors whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>داگرتنی ئەپ</span>
                  </button>
                )}

                <span className="hidden sm:inline text-xs sm:text-sm font-mono-nums font-bold text-white/95 pr-1.5 border-r border-white/20">
                  {clockText}
                </span>
              </div>
            </div>

            {/* Expandable Clean Search Bar */}
            {showSearch && (
              <div className="max-w-[1440px] mx-auto px-3.5 sm:px-6 lg:px-8 pb-2.5">
                <div className="relative max-w-md">
                  <Search className="w-4 h-4 text-white/70 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="گەڕان بۆ ناوی کەناڵ یان ژمارە..."
                    className="w-full rounded-xl bg-white/15 border border-white/25 pr-10 pl-10 py-2 text-sm text-white placeholder:text-white/65 focus:border-white focus:outline-none"
                  />
                  {(searchQuery || showSearch) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setShowSearch(false);
                      }}
                      className="absolute left-2.5 top-1/2 -translate-y-1/2 text-white/80 hover:text-white p-1"
                      aria-label="داخستنی گەڕان"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            )}
          </header>

          {/* Main Scrollable Showcase & Category Shelves */}
          <main
            className={`flex-1 max-w-[1440px] w-full mx-auto px-3.5 sm:px-6 lg:px-8 py-3.5 sm:py-5 space-y-5 sm:space-y-6 ${
              isAndroidTv ? 'min-h-0 overflow-y-auto no-scrollbar pb-6' : 'pb-10'
            }`}
          >
            {/* Hero Spotlight Split Row (exact visual composition of IMG_6003) */}
            {!isSearching && (
              <section className="grid grid-cols-1 md:grid-cols-12 gap-4 lg:gap-6 items-stretch">
                {/* Right Column (RTL Start): Featured / Focused Channel Spotlight */}
                <div className="md:col-span-6 lg:col-span-7 flex">
                  {heroChannel ? (
                    <button
                      type="button"
                      onClick={() => selectChannel(heroChannel, false)}
                      className="w-full flex items-center gap-4 sm:gap-6 text-right rounded-2xl p-2 sm:p-3 hover:bg-white/[0.06] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-white/80 group"
                    >
                      {/* Big Crisp Featured Logo Card */}
                      <div className="w-[144px] sm:w-[208px] lg:w-[248px] aspect-[16/10] shrink-0 rounded-2xl bg-[#7D90C9]/90 border border-white/30 shadow-xl flex items-center justify-center p-3 sm:p-4 overflow-hidden group-hover:bg-[#8B9ED6] transition-colors">
                        {heroChannel.logo_url?.trim() && !heroImgFailed ? (
                          <img
                            src={heroChannel.logo_url.trim()}
                            alt={heroChannel.name}
                            decoding="async"
                            referrerPolicy="no-referrer"
                            onError={() => setHeroImgFailed(true)}
                            className="w-full h-full object-contain drop-shadow-md"
                          />
                        ) : (
                          <Tv className="w-12 h-12 text-white/90" />
                        )}
                      </div>

                      {/* Quiet Live Kicker + Big Kurdish Channel Title */}
                      <div className="min-w-0 flex-1 space-y-1.5 sm:space-y-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs sm:text-sm text-white/90 font-medium">
                          <span
                            className="w-2 h-2 rounded-full bg-[#F97316] shrink-0"
                            aria-hidden="true"
                          />
                          <span className="font-bold text-white">ڕاستەوخۆ</span>
                          <span aria-hidden="true" className="text-white/55">
                            ·
                          </span>
                          <span className="truncate text-white/85">{heroCategoryName}</span>
                        </div>
                        <h1 className="text-2xl sm:text-3xl lg:text-[40px] font-extrabold text-white leading-tight truncate text-balance">
                          {heroChannel.name}
                        </h1>
                        <p className="text-xs sm:text-sm text-[#A5E8FF] font-semibold">
                          بۆ پەخشکردنی پڕشاشە لێرە دابگرە
                        </p>
                      </div>
                    </button>
                  ) : (
                    <div className="w-full min-h-[140px] rounded-2xl bg-white/10 border border-white/15 flex items-center justify-center p-6 text-sm text-white/85">
                      {catalogLoading
                        ? 'خەریکی بارکردنی کەناڵەکانە...'
                        : 'هیچ کەناڵێک نییە'}
                    </div>
                  )}
                </div>

                {/* Left Column (RTL End): Kurdistan Flag Banner */}
                <div className="md:col-span-6 lg:col-span-5">
                  <KurdistanBanner />
                </div>
              </section>
            )}

            {/* Active Category Filter Notice */}
            {!isSearching && selectedCategoryId !== 'all' && (
              <div className="flex items-center justify-between gap-3 px-1">
                <span className="text-sm font-bold text-[#FFE169]">
                  بەشی دیاریکراو: {activeCategoryLabel}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCategoryId('all');
                    setFocusRow(0);
                    setFocusCol(0);
                  }}
                  className="text-xs font-bold text-[#5CE1FF] hover:text-white underline underline-offset-4 whitespace-nowrap shrink-0"
                >
                  پیشاندانی هەموو بەشەکان
                </button>
              </div>
            )}

            {/* Search Results Grid */}
            {isSearching ? (
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2 px-1">
                  <div className="flex items-baseline gap-2.5">
                    <h2 className="text-lg font-extrabold text-white">ئەنجامی گەڕان</h2>
                    <span className="text-sm font-mono-nums font-bold text-white/75">
                      {searchResults.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setShowSearch(false);
                    }}
                    className="text-xs font-bold text-[#5CE1FF] hover:text-white"
                  >
                    سڕینەوەی گەڕان
                  </button>
                </div>

                {searchResults.length === 0 ? (
                  <div className="py-16 text-center text-sm text-white/80 rounded-2xl bg-white/5 border border-white/10">
                    هیچ کەناڵێک بە ناوی «{searchQuery}» نەدۆزرایەوە.
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3.5 sm:gap-4">
                    {searchResults.map((ch) => (
                      <ChannelCard
                        key={ch.id}
                        channel={ch}
                        compact
                        isActive={activeChannel?.id === ch.id}
                        onSelect={(picked) => selectChannel(picked, false)}
                      />
                    ))}
                  </div>
                )}
              </section>
            ) : categoryShelves.length === 0 ? (
              <div className="py-16 text-center text-sm text-white/80 rounded-2xl bg-white/5 border border-white/10">
                {catalogLoading
                  ? 'خەریکی بارکردنی کەناڵەکانە...'
                  : 'هیچ کەناڵێک لەم بەشەدا نییە.'}
              </div>
            ) : (
              /* Horizontal Category Shelves (exact IMG_6003 rhythm) */
              <div className="space-y-5 sm:space-y-6">
                {categoryShelves.map((shelf, rowIdx) => (
                  <section key={shelf.id} className="space-y-2">
                    <div className="flex items-baseline gap-2.5 px-1">
                      <h2 className="text-base sm:text-xl font-extrabold text-white tracking-wide">
                        {shelf.label}
                      </h2>
                      <span className="text-sm font-mono-nums font-bold text-white/75">
                        {shelf.channels.length}
                      </span>
                    </div>

                    <div className="flex items-start gap-3 sm:gap-4 overflow-x-auto no-scrollbar snap-x snap-mandatory py-2 px-1">
                      {shelf.channels.map((ch, colIdx) => {
                        const isFocused = rowIdx === focusRow && colIdx === focusCol;
                        const isActive = activeChannel?.id === ch.id;
                        return (
                          <ChannelCard
                            key={ch.id}
                            channel={ch}
                            isFocused={isFocused}
                            isActive={isActive}
                            onSelect={(picked) => {
                              setFocusRow(rowIdx);
                              setFocusCol(colIdx);
                              selectChannel(picked, false);
                            }}
                            onFocusCard={() => {
                              setFocusRow(rowIdx);
                              setFocusCol(colIdx);
                            }}
                            buttonRef={(el) => {
                              const k = `${rowIdx}-${colIdx}`;
                              if (el) cardRefs.current.set(k, el);
                              else cardRefs.current.delete(k);
                            }}
                          />
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </main>
        </>
      )}

      {/* Fullscreen Live TV Player (mounts ONLY when watching fullscreen so TV stays super fast & light) */}
      {isVideoFullscreen && activeChannel && (
        <div className="fixed inset-0 z-[120] p-0 m-0 bg-black">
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
            startFullscreen
          />
        </div>
      )}

      {/* Install / APK Modal (Mobile / Desktop Web only) */}
      {showInstallModal && (
        <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-[#1C254B] border border-white/25 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-[#FFE169]">کردنەوەی خێرا و هاوبەشکردنی وێبسایت</h2>
              <button
                type="button"
                onClick={() => setShowInstallModal(false)}
                className="text-white/75 hover:text-white"
                aria-label="داخستن"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3 text-sm text-white/90 leading-relaxed">
              <p>
                <strong className="text-white">ئایفۆن (Safari):</strong> دوگمەی Share لە خوارەوە دابگرە و{' '}
                <span className="text-[#5CE1FF]">Add to Home Screen</span> هەڵبژێرە تا وەک ئایکۆنێک لەسەر شاشەکەت بێت.
              </p>
              <p>
                <strong className="text-white">ئەندرۆید و تیڤی (Chrome):</strong> دوگمەی سێ خاڵەکەی سەرەوەی
                وێبگەڕ دابگرە و <span className="text-[#5CE1FF]">Add to Home screen</span> هەڵبژێرە.
              </p>
            </div>
            <div className="space-y-2.5 pt-1">
              <a
                href="/Rebin-4K-TV.apk"
                download="Rebin-4K-TV.apk"
                className="w-full min-h-[44px] rounded-xl bg-[#5CE1FF] text-[#10204A] font-bold text-sm hover:bg-[#82E8FF] transition-colors flex items-center justify-center gap-2"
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
                  className="w-full min-h-[44px] rounded-xl bg-white/10 hover:bg-white/15 text-white font-semibold text-sm transition-colors"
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
                className="w-full min-h-[44px] rounded-xl bg-white/10 hover:bg-white/15 text-white font-semibold text-sm transition-colors"
              >
                {linkCopied ? 'بەستەری وێبسایت کۆپیکرا ✓' : 'کۆپیکردنی بەستەری وێبسایت بۆ هاوڕێکانت'}
              </button>
              <button
                type="button"
                onClick={() => setShowInstallModal(false)}
                className="w-full min-h-[42px] rounded-xl bg-black/25 border border-white/15 text-white/80 text-sm hover:text-white transition-colors"
              >
                داخستن
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Floating Satellite Channel List Drawer (kept intact — press OK on TV / button on mobile) */}
      <SatelliteChannelDrawer
        open={showFullscreenList && isVideoFullscreen}
        channels={drawerChannels}
        activeChannel={activeChannel}
        categoryId={selectedCategoryId}
        categoryLabel={activeCategoryLabel}
        signalStrength={liveSignal.strength}
        signalQuality={liveSignal.quality}
        onSelectChannel={(ch) => {
          switchChannelInPlayer(ch);
        }}
        onSelectCategory={(id) => {
          setSelectedCategoryId(id);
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

      {/* Satellite Receiver Category Picker Modal */}
      <SatelliteCategoryModal
        open={showCategoryModal}
        items={categoryModalItems}
        selectedId={selectedCategoryId}
        onSelect={(id) => {
          setSelectedCategoryId(id);
          setFocusRow(0);
          setFocusCol(0);
        }}
        onClose={() => setShowCategoryModal(false)}
      />
    </div>
  );
}
