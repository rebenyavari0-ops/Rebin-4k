import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Clapperboard,
  Clock,
  Download,
  Film,
  Gamepad2,
  Home,
  Maximize2,
  Radio,
  RefreshCw,
  Search,
  Star,
  Tv,
  X,
} from 'lucide-react';
import {
  BRAND_ASSETS,
  type Category,
  type Channel,
  type PlayerSection,
} from '../types.ts';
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

const FAVORITES_KEY = 'rebin4k_favorites';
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
  const [section, setSection] = useState<PlayerSection>('home');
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
  const isAndroidTv = useMemo(
    () => typeof navigator !== 'undefined' && navigator.userAgent.includes('Rebin4K-AndroidTV'),
    []
  );
  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<{
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: string }>;
  } | null>(null);
  const [focusedIndex, setFocusedIndex] = useState(0);

  useEffect(() => {
    if (isAndroidTv) {
      document.documentElement.classList.add('tv-mode');
    }
    return () => {
      document.documentElement.classList.remove('tv-mode');
    };
  }, [isAndroidTv]);

  const [favorites, setFavorites] = useState<string[]>(() => loadJsonStorage<string[]>(FAVORITES_KEY, []));
  const [recentIds, setRecentIds] = useState<string[]>(() => loadJsonStorage<string[]>(RECENT_KEY, []));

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

  const toggleFavorite = useCallback((channelId: string) => {
    setFavorites((prev) => {
      const next = prev.includes(channelId)
        ? prev.filter((id) => id !== channelId)
        : [...prev, channelId];
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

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

  // Select first live channel automatically when entering Live TV if nothing active
  useEffect(() => {
    if (section === 'live' && !activeChannel) {
      const firstLive = channels.find((c) => c.stream_type === 'live');
      if (firstLive) {
        selectChannel(firstLive);
      }
    }
  }, [section, channels, activeChannel, selectChannel]);

  // Move TV remote focus to the best entry control once when switching sections on Android TV
  useEffect(() => {
    if (!isAndroidTv) return;
    const timer = window.setTimeout(() => {
      if (section === 'live') {
        document.querySelector<HTMLElement>('[data-tv-zone="channels"] .tv-focusable')?.focus();
      } else if (section === 'home' && !searchQuery.trim()) {
        document.querySelector<HTMLElement>('[data-tv-zone="home-cards"] .tv-focusable')?.focus();
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [section, isAndroidTv, searchQuery]);

  const categoryMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of categories) map.set(c.id, c.name_ku);
    return map;
  }, [categories]);

  const liveCategories = useMemo(
    () => categories.filter((c) => c.type === 'live'),
    [categories]
  );

  const liveList = useMemo(
    () => channels.filter((c) => c.stream_type === 'live'),
    [channels]
  );
  const movieList = useMemo(
    () => channels.filter((c) => c.stream_type === 'movie'),
    [channels]
  );
  const seriesList = useMemo(
    () => channels.filter((c) => c.stream_type === 'series'),
    [channels]
  );
  const recentChannels = useMemo(
    () =>
      recentIds
        .map((id) => channels.find((c) => c.id === id))
        .filter((c): c is Channel => Boolean(c)),
    [recentIds, channels]
  );

  const categoryModalItems = useMemo<SatelliteCategoryItem[]>(() => {
    const base: SatelliteCategoryItem[] = [
      { id: 'all', label: 'هەموو کەناڵەکان', count: liveList.length },
      ...liveCategories.map((cat) => ({
        id: cat.id,
        label: cat.name_ku,
        count: liveList.filter((c) => c.category_id === cat.id).length,
      })),
    ];
    if (favorites.length > 0) {
      base.push({ id: 'favorites', label: 'پەسەندکراوەکان', count: favorites.length });
    }
    if (recentChannels.length > 0) {
      base.push({ id: 'recent', label: 'بینراوەکانی ئەم دواییە', count: recentChannels.length });
    }
    return base;
  }, [liveList, liveCategories, favorites.length, recentChannels.length]);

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
    return channels.filter((ch) => {
      if (section === 'live' && ch.stream_type !== 'live') return false;
      if (section === 'movies' && ch.stream_type !== 'movie') return false;
      if (section === 'series' && ch.stream_type !== 'series') return false;
      if (section === 'favorites' && !favorites.includes(ch.id)) return false;

      if (section === 'live' && selectedCategoryId !== 'all') {
        if (selectedCategoryId === 'favorites') {
          if (!favorites.includes(ch.id)) return false;
        } else if (selectedCategoryId === 'recent') {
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
    }).sort((a, b) => a.number - b.number || a.name.localeCompare(b.name));
  }, [channels, section, selectedCategoryId, searchQuery, favorites, recentIds, categoryMap]);

  const stepChannel = useCallback(
    (delta: number) => {
      const source = filteredChannels.length > 0 ? filteredChannels : liveList;
      const pool = [...source].sort((a, b) => a.number - b.number || a.name.localeCompare(b.name));
      if (pool.length === 0) return;
      const idx = activeChannel ? pool.findIndex((c) => c.id === activeChannel.id) : -1;
      const nextIndex = idx < 0 ? 0 : (idx + delta + pool.length) % pool.length;
      setFocusedIndex(nextIndex);
      selectChannel(pool[nextIndex]);
    },
    [filteredChannels, liveList, activeChannel, selectChannel]
  );

  // Android TV Remote Control Handler & Real D-Pad Focus Management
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

      // Smart D-Pad movement across Home cards, Bottom dock, Categories, Channels & Player (RTL-aware)
      if (target) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          // RTL: ArrowLeft goes forward in DOM order (right -> left), ArrowRight goes backward
          const domDelta = e.key === 'ArrowLeft' ? 1 : -1;
          if (moveInContainer('[data-tv-zone="home-cards"]', target, domDelta)) {
            e.preventDefault();
            return;
          }
          if (moveInContainer('[data-tv-zone="bottom-nav"]', target, domDelta)) {
            e.preventDefault();
            return;
          }
        }
        if (e.key === 'ArrowDown' && target.closest('[data-tv-zone="home-cards"]')) {
          if (focusFirstIn('[data-tv-zone="bottom-nav"]')) {
            e.preventDefault();
            return;
          }
        }
        if (e.key === 'ArrowUp' && target.closest('[data-tv-zone="bottom-nav"]')) {
          if (section === 'home' && focusFirstIn('[data-tv-zone="home-cards"]')) {
            e.preventDefault();
            return;
          }
          if (section === 'live' && focusFirstIn('[data-tv-zone="channels"]')) {
            e.preventDefault();
            return;
          }
        }
      }

      if (section === 'live' && target) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const delta = e.key === 'ArrowDown' ? 1 : -1;
          if (moveInContainer('[data-tv-zone="channels"]', target, delta)) {
            e.preventDefault();
            return;
          }
          if (moveInContainer('[data-tv-zone="categories"]', target, delta)) {
            e.preventDefault();
            return;
          }
        }
        if (e.key === 'ArrowLeft') {
          // RTL: Left moves from Categories -> Channels -> Video Player
          if (target.closest('[data-tv-zone="categories"]')) {
            if (focusFirstIn('[data-tv-zone="channels"]')) {
              e.preventDefault();
              return;
            }
          } else if (target.closest('[data-tv-zone="channels"]')) {
            if (focusFirstIn('[data-tv-zone="player"]')) {
              e.preventDefault();
              return;
            }
          }
        }
        if (e.key === 'ArrowRight') {
          // RTL: Right moves from Video Player -> Channels -> Categories
          if (target.closest('[data-tv-zone="player"]')) {
            if (focusFirstIn('[data-tv-zone="channels"]')) {
              e.preventDefault();
              return;
            }
          } else if (target.closest('[data-tv-zone="channels"]')) {
            if (focusFirstIn('[data-tv-zone="categories"]')) {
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
      if (section !== 'home') {
        setSection('home');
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
  }, [section, isVideoFullscreen, showCategoryModal, showFullscreenList, showInstallModal, showRemotePad, searchQuery, stepChannel]);

  const navItems: Array<{ id: PlayerSection; label: string }> = [
    { id: 'home', label: 'سەرەکی' },
    { id: 'live', label: 'پەخشی ڕاستەوخۆ' },
    { id: 'movies', label: 'فیلم' },
    { id: 'series', label: 'زنجیرە' },
    { id: 'favorites', label: 'پەسەندکراوەکان' },
  ];

  const getPosterForChannel = (ch: Channel) => {
    if (ch.logo_url) return ch.logo_url;
    if (ch.stream_type === 'movie') return BRAND_ASSETS.posterAction;
    if (ch.stream_type === 'series') return BRAND_ASSETS.heroCinema;
    return BRAND_ASSETS.posterSports;
  };

  return (
    <div
      className={`bg-[#09090B] text-[#F5F2EB] flex flex-col ${
        isAndroidTv ? 'h-[100dvh] overflow-hidden' : 'min-h-screen'
      }`}
    >
      {/* Top Bar Contract: Sleek single bar on Android TV, 3 Clean Zones on Web/Mobile */}
      <header className="sticky top-0 z-30 bg-[#09090B] border-b border-white/10 pt-[env(safe-area-inset-top)] shrink-0">
        <div
          className={`max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-3 sm:gap-8 ${
            isAndroidTv ? 'h-12' : 'h-16'
          }`}
        >
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => setSection('home')}
            className="flex items-center gap-2 sm:gap-2.5 whitespace-nowrap shrink-0 tv-focusable rounded-lg py-1"
          >
            <img
              src={BRAND_ASSETS.logo}
              alt="Rebin 4K"
              className={`aspect-video rounded-lg object-cover border border-white/15 ${
                isAndroidTv ? 'h-7' : 'h-9 sm:h-10'
              }`}
            />
            <span
              className={`font-display font-bold tracking-tight text-[#F5D061] ${
                isAndroidTv ? 'text-base' : 'text-lg sm:text-xl'
              }`}
            >
              Rebin 4K
            </span>
          </button>

          {/* Compact Search + Refresh inside header on Android TV (saves vertical height on 16:9 TV) */}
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
            <>
              {/* Zone 2: Primary TV Navigation Links (Desktop Web) */}
              <nav className="hidden lg:flex items-center gap-6 text-sm font-medium">
                {navItems.map((item) => {
                  const active = section === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSection(item.id)}
                      className={`py-2 border-b-2 transition-colors whitespace-nowrap shrink-0 tv-focusable ${
                        active
                          ? 'border-[#D4AF37] text-[#F5D061]'
                          : 'border-transparent text-[#A1A1AA] hover:text-[#F5F2EB]'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </nav>

              {/* Zone 3: 1 Primary Action (Share Website / Add to Home Screen) */}
              <div className="flex items-center shrink-0">
                <button
                  type="button"
                  onClick={() => setShowInstallModal(true)}
                  className="px-4 py-2 rounded-xl bg-[#D4AF37] text-[#09090B] font-semibold text-xs sm:text-sm hover:bg-[#F5D061] transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 tv-focusable"
                >
                  <Download className="w-4 h-4" />
                  <span>داگرتنی ئەپ</span>
                </button>
              </div>
            </>
          )}
        </div>
      </header>

      {/* Workspace Search & TV Remote Toolbar (Web & Mobile only — TV uses compact header bar) */}
      {!isAndroidTv && (
        <div className="border-b border-white/5 bg-[#0D0E12]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search className="w-4 h-4 text-[#A1A1AA] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="گەڕان بۆ کەناڵ، فیلم یان زنجیرە..."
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

          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <span className="hidden sm:inline text-xs text-[#A1A1AA] tabular-nums">
              {syncConnected ? 'هاوکاتکردنی ڕاستەوخۆ چالاکە' : 'خەریکی پەیوەندیکردن...'}
              <span aria-hidden="true"> · </span>
              {channels.length} ناونیشان
            </span>

            <button
              type="button"
              onClick={() => {
                setRefreshing(true);
                void onRefreshChannels().finally(() => {
                  window.setTimeout(() => setRefreshing(false), 500);
                });
              }}
              className="min-h-[40px] px-3 py-2 rounded-xl bg-[#14151A] border border-white/15 hover:border-[#D4AF37] text-xs font-medium text-[#F5F2EB] transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 tv-focusable"
              title="نوێکردنەوەی لیستی کەناڵەکان"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#D4AF37] ${refreshing ? 'animate-spin' : ''}`} />
              <span>نوێکردنەوە</span>
            </button>

            <button
              type="button"
              onClick={() => setShowRemotePad((r) => !r)}
              className={`min-h-[40px] px-3.5 py-2 rounded-xl border text-xs font-medium transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 tv-focusable ${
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

      {/* Main TV & Mobile Viewport */}
      <main
        className={`flex-1 max-w-[1440px] w-full mx-auto ${
          isAndroidTv
            ? 'min-h-0 px-4 py-3 flex flex-col gap-3 overflow-hidden'
            : 'px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-10 space-y-8'
        }`}
      >
        {/* TV LAUNCHER HOME VIEW: Sleek Black & Gold 3-Portal Experience */}
        {section === 'home' && !searchQuery.trim() && isAndroidTv && (
          <div className="flex-1 min-h-0 flex flex-col gap-3">
            {/* Full-Bleed Panoramic Kurdistan Hero Banner (exact photo style, crisp text, zero clipping) */}
            <section className="relative flex-1 min-h-[140px] rounded-2xl overflow-hidden border border-[#D4AF37]/30 bg-[#14151A]">
              <img
                src={BRAND_ASSETS.heroCinema}
                alt="Rebin 4K"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-l from-[#09090B]/92 via-[#09090B]/55 to-transparent" />
              <div className="absolute inset-0 px-6 py-4 flex flex-col justify-center gap-2 max-w-xl">
                <span className="text-[11px] font-semibold text-[#F5D061]">
                  Rebin 4K · پەخشی ڕاستەوخۆی کوردی و جیهانی
                </span>
                <h1 className="text-2xl sm:text-3xl font-bold leading-snug text-[#F5F2EB]">
                  هەموو کەناڵ و فیلم و زنجیرەکان بە کوالێتی <span className="text-[#D4AF37]">4K</span>
                </h1>
                <div className="flex items-center gap-4 text-xs text-[#E4E4E7] pt-1 font-mono-nums">
                  <span>
                    <strong className="text-[#F5D061]">{liveList.length}</strong> پەخشی ڕاستەوخۆ
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span>
                    <strong className="text-[#F5D061]">{movieList.length}</strong> فیلم
                  </span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span>
                    <strong className="text-[#F5D061]">{seriesList.length}</strong> زنجیرە
                  </span>
                </div>
              </div>
            </section>

            {/* 3 Side-by-Side Gold Portal Cards fitted cleanly above the Bottom Dock */}
            <section data-tv-zone="home-cards" className="grid grid-cols-3 gap-3.5 h-[168px] shrink-0">
              <button
                type="button"
                onClick={() => setSection('live')}
                className="group relative h-full rounded-2xl overflow-hidden border border-[#D4AF37]/35 bg-[#14151A] text-right transition-transform tv-focusable"
              >
                <img
                  src={BRAND_ASSETS.posterSports}
                  alt="پەخشی ڕاستەوخۆ"
                  className="w-full h-full object-cover opacity-60"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/55 to-black/15" />
                <div className="absolute inset-0 p-4 flex flex-col justify-between">
                  <div className="w-10 h-10 rounded-xl bg-[#D4AF37] text-[#09090B] flex items-center justify-center shadow-lg">
                    <Radio className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-[11px] font-mono-nums text-[#F5D061]">
                      {liveList.length} کەناڵ
                    </div>
                    <h2 className="text-lg font-bold text-[#F5F2EB] leading-tight">پەخشی ڕاستەوخۆ</h2>
                    <p className="text-[11px] text-[#D4D4D8] truncate mt-0.5">
                      کەناڵە کوردی و وەرزشی و جیهانییەکان
                    </p>
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setSection('movies')}
                className="group relative h-full rounded-2xl overflow-hidden border border-[#D4AF37]/35 bg-[#14151A] text-right transition-transform tv-focusable"
              >
                <img
                  src={BRAND_ASSETS.posterAction}
                  alt="فیلمەکان"
                  className="w-full h-full object-cover opacity-60"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/55 to-black/15" />
                <div className="absolute inset-0 p-4 flex flex-col justify-between">
                  <div className="w-10 h-10 rounded-xl bg-[#D4AF37] text-[#09090B] flex items-center justify-center shadow-lg">
                    <Film className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-[11px] font-mono-nums text-[#F5D061]">
                      {movieList.length} فیلم
                    </div>
                    <h2 className="text-lg font-bold text-[#F5F2EB] leading-tight">فیلمەکان</h2>
                    <p className="text-[11px] text-[#D4D4D8] truncate mt-0.5">
                      نوێترین فیلمە سینەماییەکان
                    </p>
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setSection('series')}
                className="group relative h-full rounded-2xl overflow-hidden border border-[#D4AF37]/35 bg-[#14151A] text-right transition-transform tv-focusable"
              >
                <img
                  src={BRAND_ASSETS.posterDrama}
                  alt="زنجیرەکان"
                  className="w-full h-full object-cover opacity-60"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/55 to-black/15" />
                <div className="absolute inset-0 p-4 flex flex-col justify-between">
                  <div className="w-10 h-10 rounded-xl bg-[#D4AF37] text-[#09090B] flex items-center justify-center shadow-lg">
                    <Clapperboard className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-[11px] font-mono-nums text-[#F5D061]">
                      {seriesList.length} زنجیرە
                    </div>
                    <h2 className="text-lg font-bold text-[#F5F2EB] leading-tight">زنجیرەکان</h2>
                    <p className="text-[11px] text-[#D4D4D8] truncate mt-0.5">
                      زنجیرە و درامە هەڵبژێردراوەکان
                    </p>
                  </div>
                </div>
              </button>
            </section>
          </div>
        )}

        {/* MOBILE & DESKTOP WEB HOME VIEW (unchanged) */}
        {section === 'home' && !searchQuery.trim() && !isAndroidTv && (
          <>
            {/* Compact Luxury TV Welcome Banner */}
            <section className="relative rounded-2xl overflow-hidden border border-[#D4AF37]/30 bg-[#14151A]">
              <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
                <div className="lg:col-span-7 p-6 sm:p-10 flex flex-col justify-between gap-6 z-10">
                  <div className="space-y-3">
                    <p className="text-xs font-medium text-[#D4AF37]">
                      Rebin 4K · وێبسایتی پەخشی 4K بۆ مۆبایل، تیڤی و کۆمپیوتەر
                    </p>
                    <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold leading-tight text-[#F5F2EB] max-w-2xl [text-wrap:balance]">
                      هەموو کەناڵ و فیلم و زنجیرەکان بە کوالێتی <span className="text-[#D4AF37]">4K</span>
                    </h1>
                    <p className="text-sm sm:text-base text-[#A1A1AA] max-w-xl leading-relaxed">
                      ڕاستەوخۆ لە براوزەر سەیر بکە بێ پێویستی بە دابەزاندن. لە خوارەوە یەکێک لە بەشە سەرەکییەکان هەڵبژێرە.
                    </p>
                  </div>

                  <div className="pt-4 border-t border-white/10 grid grid-cols-3 gap-4 max-w-lg">
                    <div>
                      <div className="text-2xl font-bold font-mono-nums text-[#F5D061]">
                        {liveList.length}
                      </div>
                      <div className="text-xs text-[#A1A1AA] mt-0.5">پەخشی ڕاستەوخۆ</div>
                    </div>
                    <div>
                      <div className="text-2xl font-bold font-mono-nums text-[#F5D061]">
                        {movieList.length}
                      </div>
                      <div className="text-xs text-[#A1A1AA] mt-0.5">فیلمەکان</div>
                    </div>
                    <div>
                      <div className="text-2xl font-bold font-mono-nums text-[#F5D061]">
                        {seriesList.length}
                      </div>
                      <div className="text-xs text-[#A1A1AA] mt-0.5">زنجیرەکان</div>
                    </div>
                  </div>
                </div>

                <div className="lg:col-span-5 relative min-h-[200px] lg:min-h-[300px]">
                  <img
                    src={BRAND_ASSETS.heroCinema}
                    alt="Rebin 4K"
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t lg:bg-gradient-to-l from-[#14151A] via-[#14151A]/45 to-transparent" />
                </div>
              </div>
            </section>

            {/* 3 Primary TV Portal Cards (Live TV, Movies, Series) */}
            <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {/* Portal 1: Live TV */}
              <button
                type="button"
                onClick={() => setSection('live')}
                className="group relative h-56 sm:h-64 rounded-2xl overflow-hidden border border-[#D4AF37]/30 hover:border-[#D4AF37] bg-[#14151A] text-right transition-all duration-200 tv-focusable"
              >
                <img
                  src={BRAND_ASSETS.posterSports}
                  alt="پەخشی ڕاستەوخۆ"
                  className="w-full h-full object-cover opacity-55 group-hover:scale-105 transition-transform duration-300"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/60 to-black/20" />
                <div className="absolute inset-0 p-6 flex flex-col justify-between">
                  <div className="w-12 h-12 rounded-2xl bg-[#D4AF37] text-[#09090B] flex items-center justify-center shadow-lg">
                    <Radio className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="text-xs font-mono-nums text-[#D4AF37]">
                      {liveList.length} کەناڵ
                    </div>
                    <h2 className="text-2xl font-bold text-[#F5F2EB] mt-1">پەخشی ڕاستەوخۆ</h2>
                    <p className="text-xs text-[#D4D4D8] mt-1">
                      سەیرکردنی کەناڵە کوردی و وەرزشی و جیهانییەکان
                    </p>
                  </div>
                </div>
              </button>

              {/* Portal 2: Movies */}
              <button
                type="button"
                onClick={() => setSection('movies')}
                className="group relative h-56 sm:h-64 rounded-2xl overflow-hidden border border-[#D4AF37]/30 hover:border-[#D4AF37] bg-[#14151A] text-right transition-all duration-200 tv-focusable"
              >
                <img
                  src={BRAND_ASSETS.posterAction}
                  alt="فیلمەکان"
                  className="w-full h-full object-cover opacity-55 group-hover:scale-105 transition-transform duration-300"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/60 to-black/20" />
                <div className="absolute inset-0 p-6 flex flex-col justify-between">
                  <div className="w-12 h-12 rounded-2xl bg-[#D4AF37] text-[#09090B] flex items-center justify-center shadow-lg">
                    <Film className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="text-xs font-mono-nums text-[#D4AF37]">
                      {movieList.length} فیلم
                    </div>
                    <h2 className="text-2xl font-bold text-[#F5F2EB] mt-1">فیلمەکان</h2>
                    <p className="text-xs text-[#D4D4D8] mt-1">
                      نوێترین فیلمە سینەماییەکان بە کوالێتی 4K
                    </p>
                  </div>
                </div>
              </button>

              {/* Portal 3: Series */}
              <button
                type="button"
                onClick={() => setSection('series')}
                className="group relative h-56 sm:h-64 rounded-2xl overflow-hidden border border-[#D4AF37]/30 hover:border-[#D4AF37] bg-[#14151A] text-right transition-all duration-200 tv-focusable"
              >
                <img
                  src={BRAND_ASSETS.posterDrama}
                  alt="زنجیرەکان"
                  className="w-full h-full object-cover opacity-55 group-hover:scale-105 transition-transform duration-300"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/60 to-black/20" />
                <div className="absolute inset-0 p-6 flex flex-col justify-between">
                  <div className="w-12 h-12 rounded-2xl bg-[#D4AF37] text-[#09090B] flex items-center justify-center shadow-lg">
                    <Clapperboard className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="text-xs font-mono-nums text-[#D4AF37]">
                      {seriesList.length} زنجیرە
                    </div>
                    <h2 className="text-2xl font-bold text-[#F5F2EB] mt-1">زنجیرەکان</h2>
                    <p className="text-xs text-[#D4D4D8] mt-1">
                      زنجیرە و درامە هەڵبژێردراوەکان بە بێ وەستان
                    </p>
                  </div>
                </div>
              </button>
            </section>

            {/* Quick Live Channels Row if Admin has added any */}
            {liveList.length > 0 && (
              <section className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-bold text-[#F5F2EB]">کەناڵە ڕاستەوخۆکان</h2>
                  <button
                    type="button"
                    onClick={() => setSection('live')}
                    className="text-xs font-medium text-[#D4AF37] hover:underline"
                  >
                    کردنەوەی هەموو کەناڵەکان
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {liveList.slice(0, 8).map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => {
                        setSection('live');
                        selectChannel(ch);
                      }}
                      className="text-right p-4 rounded-2xl bg-[#14151A] border border-white/10 hover:border-[#D4AF37] transition-colors flex items-center gap-3.5 tv-focusable"
                    >
                      <ChannelLogo src={ch.logo_url} name={ch.name} size="md" />
                      <div className="min-w-0 flex-1">
                        <h3 className="text-sm font-semibold text-[#F5F2EB] truncate">{ch.name}</h3>
                        <div className="text-xs text-[#A1A1AA] mt-1 flex items-center gap-1.5 font-mono-nums">
                          <span>#{String(ch.number).padStart(2, '0')}</span>
                          <span aria-hidden="true">·</span>
                          <span>{ch.quality}</span>
                          <span aria-hidden="true">·</span>
                          <span>{categoryMap.get(ch.category_id) || 'کوردی'}</span>
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Recently Watched Shelf */}
            {recentChannels.length > 0 && (
              <section className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-bold text-[#F5F2EB]">بینراوەکانی ئەم دواییە</h2>
                  <span className="text-xs text-[#A1A1AA] tabular-nums">{recentChannels.length}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {recentChannels.slice(0, 4).map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => {
                        setSection(ch.stream_type === 'live' ? 'live' : ch.stream_type === 'movie' ? 'movies' : 'series');
                        selectChannel(ch);
                      }}
                      className="text-right p-4 rounded-2xl bg-[#14151A] border border-white/10 hover:border-[#D4AF37]/60 transition-colors flex items-center gap-3.5 tv-focusable"
                    >
                      <ChannelLogo src={ch.logo_url} name={ch.name} size="md" />
                      <div className="min-w-0 flex-1">
                        <h3 className="text-sm font-semibold text-[#F5F2EB] truncate">{ch.name}</h3>
                        <div className="text-xs text-[#A1A1AA] mt-1 flex items-center gap-1.5">
                          <span>{ch.quality}</span>
                          <span aria-hidden="true">·</span>
                          <span>{categoryMap.get(ch.category_id) || 'کوردی'}</span>
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {/* LIVE TV SATELLITE RECEIVER WORKSPACE (matches IMG_5985 & IMG_5986 on TV and mobile) */}
        {(section === 'live' || (searchQuery.trim() && section === 'home')) && (
          <section
            className={
              isAndroidTv
                ? 'grid grid-cols-12 gap-3 flex-1 min-h-0 items-stretch overflow-hidden'
                : 'grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-5 items-start'
            }
          >
            {/* Satellite Receiver Floating Channel List Card */}
            <div
              data-tv-zone="channels"
              dir="ltr"
              className={`rounded-3xl border border-white/25 bg-gradient-to-b from-[#6F3878] via-[#263C74] to-[#0D568C] shadow-2xl overflow-hidden flex flex-col ${
                isAndroidTv
                  ? 'col-span-5 h-full min-h-0'
                  : 'lg:col-span-5 lg:max-h-[calc(100vh-10.5rem)]'
              }`}
            >
              {/* Header: Arrows flanking Active Category Name */}
              <div className="px-3 sm:px-4 pt-3 pb-2 flex items-center justify-between gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => cycleCategory(-1)}
                  aria-label="بەشی پێشوو"
                  className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors shrink-0 tv-focusable"
                >
                  <span aria-hidden="true" className="text-xs">◀</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowCategoryModal(true)}
                  className="min-w-0 flex-1 text-center text-base sm:text-lg font-extrabold text-white truncate hover:text-[#FACC15] transition-colors tv-focusable rounded-lg py-0.5"
                >
                  {activeCategoryLabel}
                </button>
                <button
                  type="button"
                  onClick={() => cycleCategory(1)}
                  aria-label="بەشی دواتر"
                  className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors shrink-0 tv-focusable"
                >
                  <span aria-hidden="true" className="text-xs">▶</span>
                </button>
              </div>

              {/* Satellite Colored Remote Action Row */}
              <div className="px-2.5 sm:px-3.5 pb-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0 border-b border-white/15">
                <button
                  type="button"
                  onClick={() => setShowCategoryModal(true)}
                  className="flex-1 min-w-fit px-2.5 py-1.5 rounded-full border border-white/25 bg-white/12 hover:bg-white/20 text-white text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap tv-focusable"
                >
                  <span className="w-2 h-2 rounded-full bg-[#EF4444] shrink-0" aria-hidden="true" />
                  <span>بەشەکان</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedCategoryId((prev) => (prev === 'all' ? 'all' : 'all'))
                  }
                  className={`px-2.5 py-1.5 rounded-full border text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap tv-focusable ${
                    selectedCategoryId === 'all'
                      ? 'border-[#FACC15] bg-[#FACC15]/20 text-[#FDE047]'
                      : 'border-white/20 bg-white/8 hover:bg-white/18 text-white/90'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full bg-[#22C55E] shrink-0" aria-hidden="true" />
                  <span>هەموو</span>
                </button>
                {recentChannels.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedCategoryId('recent')}
                    className={`px-2.5 py-1.5 rounded-full border text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap tv-focusable ${
                      selectedCategoryId === 'recent'
                        ? 'border-[#FACC15] bg-[#FACC15]/20 text-[#FDE047]'
                        : 'border-white/20 bg-white/8 hover:bg-white/18 text-white/90'
                    }`}
                  >
                    <span className="w-2 h-2 rounded-full bg-[#FACC15] shrink-0" aria-hidden="true" />
                    <span>دوایین</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setRefreshing(true);
                    void onRefreshChannels().finally(() => setRefreshing(false));
                  }}
                  className="px-2.5 py-1.5 rounded-full border border-white/20 bg-white/8 hover:bg-white/18 text-white/90 text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap tv-focusable"
                >
                  <span className="w-2 h-2 rounded-full bg-[#38BDF8] shrink-0" aria-hidden="true" />
                  <span>{refreshing ? '...' : 'نوێکردنەوە'}</span>
                </button>
              </div>

              {/* Scrollable 0001 Capsule Channel Rows */}
              <div className="flex-1 min-h-0 overflow-y-auto px-2.5 sm:px-3 py-2.5 space-y-1.5 no-scrollbar">
                {filteredChannels.length === 0 ? (
                  <div className="py-12 px-4 text-center text-sm text-white/80">
                    {catalogLoading
                      ? 'خەریکی بارکردنی کەناڵەکانە...'
                      : 'هێشتا هیچ کەناڵێک لەم بەشەدا زیاد نەکراوە.'}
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
                        className={`w-full min-h-[50px] sm:min-h-[54px] rounded-2xl px-3 py-1.5 flex items-center gap-2.5 text-left transition-all tv-focusable ${
                          isActive
                            ? 'border-2 border-white bg-white/20 shadow-lg'
                            : isFocused
                              ? 'border border-white/55 bg-white/15'
                              : 'border border-white/15 bg-white/8 hover:bg-white/15'
                        }`}
                      >
                        <span className="w-11 text-xs sm:text-sm font-mono-nums font-bold text-white/90 shrink-0">
                          {String(ch.number).padStart(4, '0')}
                        </span>
                        <ChannelLogo src={ch.logo_url} name={ch.name} size="sm" />
                        <div className="min-w-0 flex-1">
                          <div
                            className={`text-sm font-bold truncate ${
                              isActive ? 'text-[#FACC15]' : 'text-white'
                            }`}
                          >
                            {ch.name}
                          </div>
                          <div className="text-[11px] text-white/70 flex items-center gap-1.5">
                            <span>{ch.quality}</span>
                            <span aria-hidden="true">·</span>
                            <span className="truncate">
                              {categoryMap.get(ch.category_id) || 'کوردی'}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* Satellite Receiver Footer: Category | idx/total + Live S/Q bars */}
              <div className="px-3 sm:px-4 py-2.5 border-t border-white/15 bg-black/15 shrink-0 space-y-1.5">
                <div className="flex items-center justify-between text-xs font-semibold text-white/90">
                  <span className="truncate">
                    {activeCategoryLabel}{' '}
                    <span className="font-mono-nums text-white/75">
                      |{' '}
                      {activeChannel
                        ? Math.max(
                            1,
                            filteredChannels.findIndex((c) => c.id === activeChannel.id) + 1
                          )
                        : 0}
                      /{filteredChannels.length}
                    </span>
                  </span>
                </div>
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-[11px] font-mono-nums">
                    <span className="w-3 font-extrabold text-white">S</span>
                    <div className="flex-1 h-2 rounded-full bg-white/15 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#FACC15] transition-all duration-300"
                        style={{ width: `${liveSignal.strength}%` }}
                      />
                    </div>
                    <span className="w-8 text-right font-bold text-white/95">
                      {liveSignal.strength}%
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-mono-nums">
                    <span className="w-3 font-extrabold text-white">Q</span>
                    <div className="flex-1 h-2 rounded-full bg-white/15 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#22C55E] transition-all duration-300"
                        style={{ width: `${liveSignal.quality}%` }}
                      />
                    </div>
                    <span className="w-8 text-right font-bold text-white/95">
                      {liveSignal.quality}%
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Sticky Live Video Stage (wider 7-col stage on TV & Desktop!) */}
            <div
              data-tv-zone="player"
              className={
                isVideoFullscreen
                  ? 'fixed inset-0 z-[120] p-0 m-0 bg-black'
                  : isAndroidTv
                    ? 'col-span-7 h-full min-h-0 flex flex-col gap-2.5'
                    : 'lg:col-span-7 order-first lg:order-none space-y-2.5 lg:space-y-4 sticky top-[calc(env(safe-area-inset-top)+4rem)] lg:top-[calc(env(safe-area-inset-top)+5.25rem)] z-20 lg:z-10 bg-[#09090B] -mx-4 px-4 pt-2 pb-3 lg:mx-0 lg:px-0 lg:py-0 lg:bg-transparent border-b border-white/10 lg:border-b-0'
              }
            >
              <VideoPlayer
                channel={activeChannel}
                isFavorite={activeChannel ? favorites.includes(activeChannel.id) : false}
                onToggleFavorite={toggleFavorite}
                onPrevChannel={() => stepChannel(-1)}
                onNextChannel={() => stepChannel(1)}
                onFullscreenChange={handleFullscreenChange}
                onSignalUpdate={handleSignalUpdate}
                onOpenChannelList={openFullscreenChannelList}
                isChannelListOpen={showFullscreenList || showCategoryModal}
                fullscreenSignal={fullscreenSignal}
              />

              {activeChannel && !isVideoFullscreen && (
                <div className="rounded-xl lg:rounded-2xl bg-[#14151A] border border-white/10 px-3.5 py-2.5 lg:p-4 space-y-1.5 shrink-0">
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
                        isAndroidTv ? 'inline-flex' : 'hidden lg:inline-flex'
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
                    بۆ پڕشاشە: دووبارە OK لەسەر هەمان کەناڵ یان دوگمەی پڕشاشە دابگرە.
                  </p>
                </div>
              )}
            </div>
          </section>
        )}

        {/* MOVIES / SERIES / FAVORITES GRID */}
        {(section === 'movies' || section === 'series' || section === 'favorites') && (
          <section
            className={`space-y-6 ${
              isAndroidTv ? 'flex-1 min-h-0 overflow-y-auto pl-1 pb-2' : ''
            }`}
          >
            {activeChannel && (
              <div
                className={`grid gap-6 items-start ${
                  isAndroidTv ? 'grid-cols-12' : 'grid-cols-1 lg:grid-cols-12'
                }`}
              >
                <div
                  className={
                    isVideoFullscreen
                      ? 'fixed inset-0 z-[120] p-0 m-0 bg-black'
                      : isAndroidTv
                      ? 'col-span-8'
                      : 'lg:col-span-8 sticky top-[calc(env(safe-area-inset-top)+4rem)] lg:top-[calc(env(safe-area-inset-top)+5.25rem)] z-20 lg:z-10 bg-[#09090B] -mx-4 px-4 pt-2 pb-3 lg:mx-0 lg:px-0 lg:py-0 lg:bg-transparent border-b border-white/10 lg:border-b-0'
                  }
                >
                  <VideoPlayer
                    channel={activeChannel}
                    isFavorite={favorites.includes(activeChannel.id)}
                    onToggleFavorite={toggleFavorite}
                    onPrevChannel={() => stepChannel(-1)}
                    onNextChannel={() => stepChannel(1)}
                    onFullscreenChange={handleFullscreenChange}
                    onSignalUpdate={handleSignalUpdate}
                    onOpenChannelList={openFullscreenChannelList}
                    isChannelListOpen={showFullscreenList || showCategoryModal}
                    fullscreenSignal={fullscreenSignal}
                  />
                </div>
                <div
                  className={`${
                    isAndroidTv ? 'col-span-4 p-4' : 'lg:col-span-4 p-6'
                  } rounded-2xl bg-[#14151A] border border-white/10 space-y-3`}
                >
                  <div className="text-xs text-[#D4AF37] font-mono-nums">
                    {activeChannel.quality} · {categoryMap.get(activeChannel.category_id) || 'فیلم و زنجیرە'}
                  </div>
                  <h2 className="text-2xl font-bold text-[#F5F2EB]">{activeChannel.name}</h2>
                  {activeChannel.description && (
                    <p className="text-sm text-[#A1A1AA] leading-relaxed">{activeChannel.description}</p>
                  )}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between">
              <h2 className="text-xl font-bold text-[#F5F2EB]">
                {section === 'movies'
                  ? 'فیلمەکان'
                  : section === 'series'
                  ? 'زنجیرەکان'
                  : 'پەسەندکراوەکان'}
              </h2>
              <span className="text-xs text-[#A1A1AA] font-mono-nums">
                {filteredChannels.length} ناونیشان
              </span>
            </div>

            {filteredChannels.length === 0 ? (
              <div className="rounded-2xl bg-[#14151A] border border-white/10 p-12 text-center space-y-2">
                <p className="text-base font-semibold text-[#F5F2EB]">
                  {section === 'favorites'
                    ? 'هێشتا هیچ کەناڵ یان فیلمێکت نەخستووەتە لیستی پەسەندکراوەکان.'
                    : 'هێشتا هیچ ناوەڕۆکێک لەم بەشەدا زیاد نەکراوە.'}
                </p>
                <p className="text-sm text-[#A1A1AA]">
                  کاتێک لە پانێڵی بەڕێوەبەرەوە زیاد بکرێت، ڕاستەوخۆ لێرە دەردەکەوێت.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {filteredChannels.map((item) => {
                  const isFav = favorites.includes(item.id);
                  return (
                    <div
                      key={item.id}
                      className="rounded-2xl bg-[#14151A] border border-white/10 hover:border-[#D4AF37] overflow-hidden transition-colors flex flex-col"
                    >
                      <button
                        type="button"
                        onClick={() => selectChannel(item)}
                        className="relative aspect-[3/4] bg-black overflow-hidden text-right tv-focusable"
                      >
                        <img
                          src={getPosterForChannel(item)}
                          alt={item.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-transparent" />
                        <div className="absolute bottom-3 right-3 left-3">
                          <div className="text-[11px] text-[#D4AF37] font-mono-nums">{item.quality}</div>
                          <h3 className="text-sm font-bold text-[#F5F2EB] truncate mt-0.5">{item.name}</h3>
                        </div>
                      </button>
                      <div className="px-3 py-2 flex items-center justify-between text-xs text-[#A1A1AA]">
                        <span className="truncate">{categoryMap.get(item.category_id) || 'کوردی'}</span>
                        <button
                          type="button"
                          onClick={() => toggleFavorite(item.id)}
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-white/5"
                          aria-label="پەسەندکردن"
                        >
                          <Star
                            className={`w-4 h-4 ${
                              isFav ? 'fill-[#D4AF37] text-[#D4AF37]' : 'text-[#71717A]'
                            }`}
                          />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </main>

      {/* Bottom Navigation Dock (Exact mobile design — sits cleanly in flex flow on Android TV so it NEVER overlaps cards!) */}
      <nav
        data-tv-zone="bottom-nav"
        className={`${
          isAndroidTv
            ? 'relative shrink-0 bg-[#09090B] border-t border-white/10'
            : 'lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-[#09090B]/95 backdrop-blur-md border-t border-white/10 pb-[env(safe-area-inset-bottom)]'
        }`}
      >
        <div className={`grid grid-cols-5 items-center ${isAndroidTv ? 'h-14 max-w-3xl mx-auto' : 'h-14'}`}>
          {[
            { id: 'home' as const, label: 'سەرەکی', icon: Home },
            { id: 'live' as const, label: 'ڕاستەوخۆ', icon: Radio },
            { id: 'movies' as const, label: 'فیلم', icon: Film },
            { id: 'series' as const, label: 'زنجیرە', icon: Tv },
            { id: 'favorites' as const, label: 'پەسەند', icon: Star },
          ].map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`h-full flex flex-col items-center justify-center gap-0.5 font-medium transition-colors rounded-xl tv-focusable ${
                  isAndroidTv ? 'text-xs' : 'text-[10px]'
                } ${active ? 'text-[#D4AF37]' : 'text-[#A1A1AA]'}`}
              >
                <Icon className={isAndroidTv ? 'w-5 h-5' : 'w-4 h-4'} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* On-Screen TV Remote D-Pad Helper */}
      {showRemotePad && (
        <div className="fixed bottom-20 lg:bottom-6 left-4 sm:left-6 z-40 rounded-2xl bg-[#14151A]/95 backdrop-blur-md border border-[#D4AF37]/40 p-4 shadow-2xl w-56 space-y-3">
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
              onClick={() => {
                setSection('live');
                stepChannel(-1);
              }}
              className="w-12 h-12 rounded-xl bg-[#09090B] border border-white/15 hover:border-[#D4AF37] flex items-center justify-center"
              aria-label="کەناڵی پێشوو"
            >
              <ArrowUp className="w-5 h-5" />
            </button>
            <div />
            <button
              type="button"
              onClick={() => setSection('home')}
              className="w-12 h-12 rounded-xl bg-[#09090B] border border-white/15 hover:border-[#D4AF37] flex items-center justify-center"
              aria-label="سەرەکی"
            >
              <ArrowRight className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => {
                const target = filteredChannels[focusedIndex] || liveList[0];
                if (target) {
                  setSection('live');
                  selectChannel(target);
                }
              }}
              className="w-12 h-12 rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-xs flex items-center justify-center"
            >
              OK
            </button>
            <button
              type="button"
              onClick={() => setSection('live')}
              className="w-12 h-12 rounded-xl bg-[#09090B] border border-white/15 hover:border-[#D4AF37] flex items-center justify-center"
              aria-label="کەناڵەکان"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div />
            <button
              type="button"
              onClick={() => {
                setSection('live');
                stepChannel(1);
              }}
              className="w-12 h-12 rounded-xl bg-[#09090B] border border-white/15 hover:border-[#D4AF37] flex items-center justify-center"
              aria-label="کەناڵی دواتر"
            >
              <ArrowDown className="w-5 h-5" />
            </button>
            <div />
          </div>
          <p className="text-[11px] text-[#A1A1AA] text-center">
            کلیلەکانی کیبۆرد و ڕیمۆتی تیڤی (تیرەکان و Enter) ڕاستەوخۆ کاردەکەن.
          </p>
        </div>
      )}

      {showInstallModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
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
