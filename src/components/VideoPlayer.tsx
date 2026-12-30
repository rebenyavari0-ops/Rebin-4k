import { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import {
  ChevronDown,
  ChevronUp,
  List,
  Maximize2,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  ShieldCheck,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { Channel } from '../types.ts';
import { SatelliteInfoBar, type LiveStreamMeta } from './SatelliteInfoBar.tsx';

const EMPTY_STREAM_META: LiveStreamMeta = {
  width: 0,
  height: 0,
  videoCodec: '',
  audioCodec: '',
  frameRate: 0,
  isHdr: false,
  signalStrength: 0,
  signalQuality: 0,
};

interface VideoPlayerProps {
  channel: Channel | null;
  isFavorite?: boolean;
  onToggleFavorite?: (channelId: string) => void;
  onPrevChannel?: () => void;
  onNextChannel?: () => void;
  onFullscreenChange?: (isFullscreen: boolean) => void;
  onSignalUpdate?: (strength: number, quality: number) => void;
  onOpenChannelList?: () => void;
  isChannelListOpen?: boolean;
  fullscreenSignal?: number;
  startFullscreen?: boolean;
  compact?: boolean;
}

function toXtreamHlsUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

    // Normalize accidental duplicate slashes in pathname (e.g. //user//pass//id or //play/live.php)
    const normalizedPath = parsed.pathname.replace(/\/{2,}/g, '/');
    parsed.pathname = normalizedPath;

    // Convert ?output=ts / ?output=mpegts / ?type=ts / ?extension=ts / ?ext=ts query params to HLS
    const outputParam = parsed.searchParams.get('output')?.toLowerCase();
    const typeParam = parsed.searchParams.get('type')?.toLowerCase();
    const extensionParam = parsed.searchParams.get('extension')?.toLowerCase();
    const extParam = parsed.searchParams.get('ext')?.toLowerCase();
    if (
      outputParam === 'ts' ||
      outputParam === 'mpegts' ||
      typeParam === 'ts' ||
      extensionParam === 'ts' ||
      extParam === 'ts'
    ) {
      if (outputParam === 'ts' || outputParam === 'mpegts') parsed.searchParams.set('output', 'm3u8');
      if (typeParam === 'ts') parsed.searchParams.set('type', 'm3u8_plus');
      if (extensionParam === 'ts') parsed.searchParams.set('extension', 'm3u8');
      if (extParam === 'ts') parsed.searchParams.set('ext', 'm3u8');
      return parsed.href;
    }

    const p = normalizedPath;
    if (p.toLowerCase().endsWith('.m3u8')) return null;

    const liveMatch = p.match(/^\/live\/([^/]+)\/([^/]+)\/(\d+)(?:\.ts)?$/i);
    if (liveMatch) {
      const [, user, pass, id] = liveMatch;
      parsed.pathname = `/live/${user}/${pass}/${id}.m3u8`;
      return parsed.href;
    }

    const rootMatch = p.match(/^\/([^/]+)\/([^/]+)\/(\d+)(?:\.ts)?$/i);
    if (rootMatch) {
      const [, first, pass, id] = rootMatch;
      const lowerFirst = first.toLowerCase();
      if (lowerFirst !== 'movie' && lowerFirst !== 'series' && lowerFirst !== 'timeshift' && lowerFirst !== 'live') {
        parsed.pathname = `/live/${first}/${pass}/${id}.m3u8`;
        return parsed.href;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function isLikelyImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    if (/\.(jpe?g|png|webp|gif|svg|bmp|ico)$/.test(path)) return true;
    if (host.includes('yt3.googleusercontent.com') || host.includes('lh3.googleusercontent.com')) return true;
    return false;
  } catch {
    return false;
  }
}

type PlaybackModeCacheEntry =
  | 'native-direct'
  | 'native-proxy'
  | 'hls-direct'
  | 'hls-proxy'
  | 'mpegts-direct'
  | 'mpegts-proxy';

const MODE_CACHE_STORAGE_KEY = 'rebin4k_mode_cache_v11';
const MODE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MODE_CACHE_MAX_ENTRIES = 160;

function isHevcCodecString(codecText: string): boolean {
  return /(?:^|[^a-z0-9])(hvc1|hev1|hevc|h\.?265|x265|dvh1|dvhe)(?:$|[^a-z0-9])/i.test(codecText);
}

function getCodecCompatibilityTier(codecText: string, width = 0, height = 0): number {
  const lower = (codecText || '').toLowerCase();
  const hasHardVideoCodec =
    /(?:^|[^a-z0-9])(hev1|hevc|h\.?265|x265|dvh1|dvhe|av01|vp09|vp9)(?:$|[^a-z0-9])/i.test(lower);
  const hasHvc1 = /(?:^|[^a-z0-9])hvc1(?:$|[^a-z0-9])/i.test(lower);
  const hasH264 = /(?:^|[^a-z0-9])(avc1|avc3|h\.?264|x264)(?:$|[^a-z0-9])/i.test(lower);
  const isUntaggedUhd =
    width >= 3840 ||
    height >= 2160 ||
    /(?:^|[^a-z0-9])(4k|uhd|2160p?)(?:$|[^a-z0-9])/i.test(lower);
  const hasExplicitRes = width > 0 || height > 0;
  const isFhdOrHigher = width >= 1920 || height >= 1080;
  const isHdOrHigher = width >= 1280 || height >= 720;

  if (hasExplicitRes && !isHdOrHigher) return 0;
  if (!hasHardVideoCodec && hasH264 && isFhdOrHigher) return 6;
  if (!hasHardVideoCodec && !hasHvc1 && !isUntaggedUhd && isFhdOrHigher) return 5;
  if (!hasHardVideoCodec && (hasHvc1 || isUntaggedUhd) && (isFhdOrHigher || isUntaggedUhd)) return 4;
  if (!hasHardVideoCodec && hasH264) return 3;
  if (!hasHardVideoCodec && isHdOrHigher) return 2;
  return 1;
}

function hasDecodedVideoFrame(video: HTMLVideoElement): boolean {
  if (video.videoWidth > 0 && video.videoHeight > 0) return true;
  try {
    const q = video.getVideoPlaybackQuality?.();
    if (q && q.totalVideoFrames > 0) {
      // If every frame is being dropped, no picture is reaching the screen (audio-only failure)
      return q.droppedVideoFrames < q.totalVideoFrames;
    }
  } catch {
    // ignore unsupported API
  }
  return false;
}

function browserMseSupportsHevc(codecHint?: string): boolean {
  if (typeof MediaSource === 'undefined' || typeof MediaSource.isTypeSupported !== 'function') {
    return false;
  }
  const candidates = [
    codecHint ? `video/mp4; codecs="${codecHint}"` : '',
    'video/mp4; codecs="hvc1.1.6.L123.B0"',
    'video/mp4; codecs="hvc1.1.6.L93.B0"',
    'video/mp4; codecs="hev1.1.6.L93.B0"',
  ].filter(Boolean);
  return candidates.some((mime) => {
    try {
      return MediaSource.isTypeSupported(mime);
    } catch {
      return false;
    }
  });
}

type ModeCacheRecord = { mode: PlaybackModeCacheEntry; raw?: boolean; ts: number };
type HostCacheRecord = { useProxy: boolean; proxyBlocked?: boolean; ts: number };

const HOST_CACHE_STORAGE_KEY = 'rebin4k_host_cache_v3';
const HOST_CACHE_MAX_ENTRIES = 120;

function getStreamHostKey(rawUrl: string): string {
  try {
    if (!rawUrl || rawUrl.toLowerCase().includes('/api/stream-proxy')) return '';
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.host.toLowerCase();
  } catch {
    return '';
  }
}

function readPersistedHostCache(): Map<string, HostCacheRecord> {
  const map = new Map<string, HostCacheRecord>();
  if (typeof window === 'undefined') return map;
  try {
    const raw = window.localStorage.getItem(HOST_CACHE_STORAGE_KEY);
    if (!raw) return map;
    const parsed = JSON.parse(raw) as Record<string, { useProxy?: boolean; proxyBlocked?: boolean; ts?: number }>;
    const now = Date.now();
    for (const [key, val] of Object.entries(parsed)) {
      if (val && typeof val.useProxy === 'boolean' && typeof val.ts === 'number' && now - val.ts < MODE_CACHE_TTL_MS) {
        map.set(key, {
          useProxy: val.useProxy,
          proxyBlocked: val.proxyBlocked ? true : undefined,
          ts: val.ts,
        });
      }
    }
  } catch {
    // ignore storage errors
  }
  return map;
}

function writePersistedHostCache(map: Map<string, HostCacheRecord>): void {
  if (typeof window === 'undefined') return;
  try {
    const entries = Array.from(map.entries())
      .sort((a, b) => b[1].ts - a[1].ts)
      .slice(0, HOST_CACHE_MAX_ENTRIES);
    const obj: Record<string, HostCacheRecord> = {};
    for (const [k, v] of entries) {
      obj[k] = v;
    }
    window.localStorage.setItem(HOST_CACHE_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // ignore storage errors
  }
}

function readPersistedModeCache(): Map<string, ModeCacheRecord> {
  const map = new Map<string, ModeCacheRecord>();
  if (typeof window === 'undefined') return map;
  try {
    const raw = window.localStorage.getItem(MODE_CACHE_STORAGE_KEY);
    if (!raw) return map;
    const parsed = JSON.parse(raw) as Record<string, { mode?: PlaybackModeCacheEntry; raw?: boolean; ts?: number }>;
    const now = Date.now();
    for (const [key, val] of Object.entries(parsed)) {
      if (val && typeof val.mode === 'string' && typeof val.ts === 'number' && now - val.ts < MODE_CACHE_TTL_MS) {
        map.set(key, { mode: val.mode, raw: Boolean(val.raw), ts: val.ts });
      }
    }
  } catch {
    // ignore storage errors
  }
  return map;
}

function writePersistedModeCache(map: Map<string, ModeCacheRecord>): void {
  if (typeof window === 'undefined') return;
  try {
    const entries = Array.from(map.entries())
      .sort((a, b) => b[1].ts - a[1].ts)
      .slice(0, MODE_CACHE_MAX_ENTRIES);
    const obj: Record<string, ModeCacheRecord> = {};
    for (const [k, v] of entries) {
      obj[k] = v;
    }
    window.localStorage.setItem(MODE_CACHE_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // ignore storage errors
  }
}

function isLikelyMpegTsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname.replace(/\/{2,}/g, '/').toLowerCase();
    if (
      path.endsWith('.m3u8') ||
      path.endsWith('.m3u') ||
      path.includes('/movie/') ||
      path.includes('/series/') ||
      /\.(mp4|webm|ogg|ogv|mov|m4v)$/.test(path)
    ) {
      return false;
    }
    if (path.endsWith('.ts') || path.includes('/play/')) return true;
    const output = (parsed.searchParams.get('output') || '').toLowerCase();
    const ext = (parsed.searchParams.get('extension') || parsed.searchParams.get('ext') || '').toLowerCase();
    if (output === 'ts' || output === 'mpegts' || ext === 'ts') return true;
    // Xtream raw live stream URLs (/live/user/pass/123 or /user/pass/123)
    if (/^\/live\/[^/]+\/[^/]+\/\d+$/i.test(path)) return true;
    const rootMatch = path.match(/^\/([^/]+)\/([^/]+)\/(\d+)$/i);
    if (rootMatch) {
      const first = rootMatch[1].toLowerCase();
      if (first !== 'movie' && first !== 'series' && first !== 'timeshift' && first !== 'live' && first !== 'api') {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function VideoPlayer({
  channel,
  isFavorite,
  onToggleFavorite,
  onPrevChannel,
  onNextChannel,
  onFullscreenChange,
  onSignalUpdate,
  onOpenChannelList,
  isChannelListOpen = false,
  fullscreenSignal = 0,
  startFullscreen = false,
  compact = false,
}: VideoPlayerProps) {
  const videoRefs = useRef<[HTMLVideoElement | null, HTMLVideoElement | null]>([null, null]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const slotHlsRefs = useRef<[Hls | null, Hls | null]>([null, null]);
  const slotMpegtsRefs = useRef<[mpegts.Player | null, mpegts.Player | null]>([null, null]);
  const activeSlotRef = useRef<0 | 1>(0);
  const renderedChannelIdRef = useRef<string>('');
  const latestChannelIdRef = useRef<string>('');
  const hasRenderedFrameRef = useRef(false);
  const pendingReleaseTimerRef = useRef<number>(0);
  const pendingReleaseSlotRef = useRef<0 | 1 | null>(null);
  const unmountingRef = useRef(false);
  const volumeRef = useRef(0.85);
  const userMutedRef = useRef(false);
  const userPausedRef = useRef(false);
  const autoMutedRef = useRef(false);
  const enteredFullscreenAtRef = useRef(0);

  const [activeSlot, setActiveSlot] = useState<0 | 1>(0);
  const [hasVisibleFrame, setHasVisibleFrame] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [autoMuted, setAutoMuted] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const [isFullscreen, setIsFullscreen] = useState(startFullscreen);
  const [cssFullscreen, setCssFullscreen] = useState(startFullscreen);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const getActiveVideo = () => videoRefs.current[activeSlotRef.current];
  const getActiveHls = () => slotHlsRefs.current[activeSlotRef.current];

  const clearPendingRelease = () => {
    if (pendingReleaseTimerRef.current) {
      window.clearTimeout(pendingReleaseTimerRef.current);
      pendingReleaseTimerRef.current = 0;
    }
    pendingReleaseSlotRef.current = null;
  };

  const pauseAndSilenceSlot = (slot: 0 | 1) => {
    const v = videoRefs.current[slot];
    if (v) {
      v.muted = true;
      v.pause();
    }
    try {
      slotHlsRefs.current[slot]?.stopLoad();
    } catch {
      // ignore stopLoad errors
    }
    try {
      slotMpegtsRefs.current[slot]?.pause();
    } catch {
      // ignore pause errors
    }
  };

  const releaseSlot = (slot: 0 | 1) => {
    if (pendingReleaseSlotRef.current === slot) {
      clearPendingRelease();
    }
    const hls = slotHlsRefs.current[slot];
    if (hls) {
      try {
        hls.destroy();
      } catch {
        // ignore destroy errors
      }
      slotHlsRefs.current[slot] = null;
    }
    const player = slotMpegtsRefs.current[slot];
    if (player) {
      try {
        player.pause();
        player.unload();
        player.detachMediaElement();
        player.destroy();
      } catch {
        // ignore destroy errors
      }
      slotMpegtsRefs.current[slot] = null;
    }
    const v = videoRefs.current[slot];
    if (v) {
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
      } catch {
        // ignore reset errors
      }
    }
  };

  const releaseInactiveSlot = (keepSlot: 0 | 1) => {
    const otherSlot: 0 | 1 = keepSlot === 0 ? 1 : 0;
    releaseSlot(otherSlot);
    if (activeSlotRef.current === otherSlot) {
      activeSlotRef.current = keepSlot;
      setActiveSlot(keepSlot);
      hasRenderedFrameRef.current = false;
      renderedChannelIdRef.current = '';
      setHasVisibleFrame(false);
    }
  };

  const scheduleReleaseSlot = (slot: 0 | 1) => {
    clearPendingRelease();
    pendingReleaseSlotRef.current = slot;
    pendingReleaseTimerRef.current = window.setTimeout(() => {
      pendingReleaseTimerRef.current = 0;
      pendingReleaseSlotRef.current = null;
      if (activeSlotRef.current !== slot) {
        releaseSlot(slot);
      }
    }, 80);
  };

  useEffect(() => {
    unmountingRef.current = false;
    return () => {
      unmountingRef.current = true;
      clearPendingRelease();
      releaseSlot(0);
      releaseSlot(1);
    };
  }, []);
  const isAndroidTvWebView =
    typeof navigator !== 'undefined' && navigator.userAgent.includes('Rebin4K-AndroidTV');
  const isIosDevice =
    typeof navigator !== 'undefined' &&
    (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

  // Remember the fastest working playback mode per channel and transport hints per server host
  // so existing AND newly added Sport channels from the same provider skip wasted retries.
  const channelModeCacheRef = useRef<Map<string, ModeCacheRecord> | null>(null);
  if (channelModeCacheRef.current === null) {
    channelModeCacheRef.current = readPersistedModeCache();
  }
  const hostModeCacheRef = useRef<Map<string, HostCacheRecord> | null>(null);
  if (hostModeCacheRef.current === null) {
    hostModeCacheRef.current = readPersistedHostCache();
  }

  const isMobileDevice =
    typeof navigator !== 'undefined' &&
    !isAndroidTvWebView &&
    (isIosDevice || /Android|Mobile|iPhone|iPad|iPod/i.test(navigator.userAgent));
  const deviceLabel = isAndroidTvWebView
    ? 'لەم تیڤییەدا'
    : isMobileDevice
      ? 'لەم مۆبایلەدا'
      : 'لەم وێبگەڕەدا';
  const hevcErrorMessage = `ئەم کەناڵە تەنها بە فۆرماتی HEVC/H.265 پەخش دەکرێت و وێنەکەی ${deviceLabel} پشتگیری ناکرێت. تکایە لینکێکی H.264 یان جۆرێکی تری هەمان کەناڵ دابنێ.`;
  const unsupportedCodecMessage = `فۆرمات یان کۆدێکی دەنگ/وێنەی ئەم کەناڵە ${deviceLabel} پشتگیری ناکرێت.`;

  const [channelFlags, setChannelFlags] = useState<{
    id: string;
    useProxy: boolean;
    bypassProxy: boolean;
    forceNative: boolean;
    forceHls: boolean;
    forceMpegTs: boolean;
    hevcNativeHandOff: boolean;
    disableXtreamHls: boolean;
    allowAllVariants: boolean;
    triedProxy: boolean;
    triedHlsDirect: boolean;
    triedHlsProxy: boolean;
    triedMpegTsDirect: boolean;
    triedMpegTsProxy: boolean;
    triedNativeDirect: boolean;
    triedNativeProxy: boolean;
  }>({
    id: '',
    useProxy: false,
    bypassProxy: false,
    forceNative: false,
    forceHls: false,
    forceMpegTs: false,
    hevcNativeHandOff: false,
    disableXtreamHls: false,
    allowAllVariants: false,
    triedProxy: false,
    triedHlsDirect: false,
    triedHlsProxy: false,
    triedMpegTsDirect: false,
    triedMpegTsProxy: false,
    triedNativeDirect: false,
    triedNativeProxy: false,
  });
  const [reloadSeed, setReloadSeed] = useState(0);
  const [showOsd, setShowOsd] = useState(false);
  const [streamMeta, setStreamMeta] = useState<LiveStreamMeta>(EMPTY_STREAM_META);
  const osdTimerRef = useRef<number>(0);
  const lastReportedSignalRef = useRef<{ s: number; q: number }>({ s: -1, q: -1 });

  const revealOsd = (durationMs = 3200) => {
    setShowOsd(true);
    if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => {
      setShowOsd(false);
    }, durationMs);
  };

  const activeChannelId = channel?.id || '';
  latestChannelIdRef.current = activeChannelId;
  const originalStreamUrl = channel?.stream_url?.trim() || '';
  const modeCacheKey = activeChannelId && originalStreamUrl ? `${activeChannelId}|${originalStreamUrl}` : '';
  const hostCacheKey = getStreamHostKey(originalStreamUrl);
  const cachedEntry = modeCacheKey ? channelModeCacheRef.current?.get(modeCacheKey) : undefined;
  const cachedHost = !cachedEntry && hostCacheKey ? hostModeCacheRef.current?.get(hostCacheKey) : undefined;
  const cachedMode = cachedEntry?.mode;
  const cachedRaw = Boolean(cachedEntry?.raw);
  const hostPrefersProxy = Boolean(cachedHost?.useProxy);
  const hostPrefersDirect = cachedHost ? !cachedHost.useProxy : false;
  const hostProxyBlockedOnTv = isAndroidTvWebView && Boolean(cachedHost?.proxyBlocked);

  const preferDirectOnTv =
    isAndroidTvWebView &&
    !cachedMode &&
    (!hostPrefersProxy || hostProxyBlockedOnTv) &&
    Boolean(originalStreamUrl) &&
    !originalStreamUrl.toLowerCase().includes('/api/stream-proxy');

  const isRawOnlyMpegTsOnTv =
    isAndroidTvWebView &&
    !cachedMode &&
    Boolean(originalStreamUrl) &&
    (cachedRaw || !toXtreamHlsUrl(originalStreamUrl)) &&
    isLikelyMpegTsUrl(originalStreamUrl);

  const defaultFlags = {
    id: activeChannelId,
    useProxy:
      cachedMode === 'native-proxy' ||
      cachedMode === 'hls-proxy' ||
      cachedMode === 'mpegts-proxy' ||
      (!cachedMode && hostPrefersProxy && !hostProxyBlockedOnTv),
    bypassProxy:
      preferDirectOnTv ||
      (hostPrefersDirect && isAndroidTvWebView) ||
      cachedMode === 'native-direct' ||
      cachedMode === 'mpegts-direct' ||
      cachedMode === 'hls-direct',
    // On Android TV WebView, start with locked hls.js directly (NO blurry native ABR, NO Vercel hop).
    // If this provider previously blocked Vercel cloud proxy and worked via native-direct, start there
    // directly so channels open in ~1s instead of wasting 10-15s failing CORS + proxy first.
    forceNative:
      cachedMode === 'native-direct' ||
      cachedMode === 'native-proxy' ||
      (!cachedMode && (isIosDevice || (hostProxyBlockedOnTv && !isRawOnlyMpegTsOnTv))),
    forceHls:
      cachedMode === 'hls-direct' ||
      cachedMode === 'hls-proxy' ||
      (!cachedMode && isAndroidTvWebView && !isRawOnlyMpegTsOnTv && !hostProxyBlockedOnTv),
    forceMpegTs:
      cachedMode === 'mpegts-direct' ||
      cachedMode === 'mpegts-proxy' ||
      isRawOnlyMpegTsOnTv,
    hevcNativeHandOff: false,
    disableXtreamHls: cachedRaw,
    allowAllVariants: false,
    triedProxy:
      cachedMode === 'hls-proxy' ||
      cachedMode === 'mpegts-proxy' ||
      (!cachedMode && hostPrefersProxy),
    triedHlsDirect: cachedMode === 'hls-direct' || hostProxyBlockedOnTv,
    triedHlsProxy: cachedMode === 'hls-proxy' || hostProxyBlockedOnTv,
    triedMpegTsDirect: cachedMode === 'mpegts-direct',
    triedMpegTsProxy: cachedMode === 'mpegts-proxy',
    triedNativeDirect: cachedMode === 'native-direct',
    triedNativeProxy: cachedMode === 'native-proxy' || hostProxyBlockedOnTv,
  };
  const currentFlags = channelFlags.id === activeChannelId ? channelFlags : defaultFlags;
  const {
    useProxy,
    bypassProxy,
    forceNative,
    forceHls,
    forceMpegTs,
    hevcNativeHandOff,
    disableXtreamHls,
    allowAllVariants,
    triedProxy,
    triedHlsDirect,
    triedHlsProxy,
    triedMpegTsDirect,
    triedMpegTsProxy,
    triedNativeDirect,
    triedNativeProxy,
  } = currentFlags;

  const updateChannelFlags = (
    updater: (cur: typeof defaultFlags) => Partial<typeof defaultFlags>
  ) => {
    setChannelFlags((prev) => {
      const cur = prev.id === activeChannelId ? prev : { ...defaultFlags };
      return { ...cur, ...updater(cur) };
    });
  };

  const setUseProxy = (next: boolean | ((prev: boolean) => boolean)) => {
    updateChannelFlags((cur) => {
      const val = typeof next === 'function' ? next(cur.useProxy) : next;
      return { useProxy: val, bypassProxy: val ? false : cur.bypassProxy };
    });
  };
  const setForceNative = (next: boolean) => {
    updateChannelFlags(() => ({ forceNative: next }));
  };

  volumeRef.current = volume;
  autoMutedRef.current = autoMuted;

  const xtreamHlsCandidate = useMemo(() => toXtreamHlsUrl(originalStreamUrl), [originalStreamUrl]);
  const canUseMpegTsEngine =
    typeof mpegts !== 'undefined' &&
    typeof mpegts.isSupported === 'function' &&
    mpegts.isSupported();
  const preferRawMpegTs =
    canUseMpegTsEngine &&
    !isIosDevice &&
    !forceHls &&
    !forceNative &&
    (forceMpegTs || (isLikelyMpegTsUrl(originalStreamUrl) && (disableXtreamHls || !xtreamHlsCandidate)));
  const rawStreamUrl =
    !preferRawMpegTs && !disableXtreamHls && xtreamHlsCandidate
      ? xtreamHlsCandidate
      : originalStreamUrl;
  const isImageLink = useMemo(() => isLikelyImageUrl(originalStreamUrl), [originalStreamUrl]);

  const needsMixedContentProxy = useMemo(() => {
    if (!rawStreamUrl || typeof window === 'undefined') return false;
    return (
      window.location.protocol === 'https:' &&
      rawStreamUrl.toLowerCase().startsWith('http://')
    );
  }, [rawStreamUrl]);

  const effectiveProxy =
    bypassProxy && isAndroidTvWebView ? false : useProxy || needsMixedContentProxy;

  const resolvedUrl = useMemo(() => {
    if (!rawStreamUrl) return '';
    if (effectiveProxy) {
      return `/api/stream-proxy?url=${encodeURIComponent(rawStreamUrl)}${allowAllVariants ? '&all=1' : ''}`;
    }
    return rawStreamUrl;
  }, [rawStreamUrl, effectiveProxy, allowAllVariants]);

  useEffect(() => {
    setErrorMsg(null);
    setAutoplayBlocked(false);
    setStreamMeta(EMPTY_STREAM_META);
    lastReportedSignalRef.current = { s: -1, q: -1 };
    userPausedRef.current = false;
    // Try playing each newly selected channel with sound unless user manually muted
    if (!userMutedRef.current) {
      setIsMuted(false);
      setAutoMuted(false);
    }
    if (channel) {
      revealOsd(3200);
    }
    return () => {
      if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
    };
  }, [channel?.id]);

  // Periodically sample real live resolution, codecs, FPS, HDR, and buffer/bandwidth S/Q meters
  useEffect(() => {
    if (!channel) return;

    const sampleMeta = () => {
      const video = getActiveVideo();
      const hls = getActiveHls();
      if (!video) return;

      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;
      let videoCodec = '';
      let audioCodec = '';
      let frameRate = 0;
      let isHdr = false;
      let bandwidthBps = 0;

      if (hls && hls.levels && hls.levels.length > 0) {
        const levelIdx =
          hls.currentLevel >= 0
            ? hls.currentLevel
            : hls.loadLevel >= 0
              ? hls.loadLevel
              : 0;
        const lvl = hls.levels[levelIdx];
        if (lvl) {
          videoCodec = lvl.videoCodec || lvl.codecSet || '';
          audioCodec = lvl.audioCodec || '';
          frameRate = lvl.frameRate || 0;
          const videoRange = (lvl.attrs?.['VIDEO-RANGE'] || '').toUpperCase();
          isHdr = videoRange === 'PQ' || videoRange === 'HLG';
        }
        bandwidthBps = hls.bandwidthEstimate || 0;
      }

      if (!bandwidthBps && typeof navigator !== 'undefined') {
        const conn = (navigator as unknown as { connection?: { downlink?: number } }).connection;
        if (conn?.downlink && conn.downlink > 0) {
          bandwidthBps = conn.downlink * 1_000_000;
        }
      }

      // Compute honest Strength (S) from real bandwidth estimate (0-100%, 8 Mbps ≈ 95%)
      let signalStrength = 0;
      if (!video.paused && video.readyState >= 2) {
        if (bandwidthBps > 0) {
          signalStrength = Math.min(99, Math.max(25, Math.round((bandwidthBps / 8_000_000) * 100)));
        } else {
          signalStrength = 75;
        }
      }

      // Compute honest Quality (Q) from real buffered cushion & dropped frames
      let signalQuality = 0;
      if (!video.paused && video.readyState >= 2) {
        let bufferedAhead = 0;
        try {
          if (video.buffered && video.buffered.length > 0) {
            const ct = video.currentTime;
            for (let i = 0; i < video.buffered.length; i += 1) {
              if (video.buffered.start(i) <= ct + 0.5 && video.buffered.end(i) >= ct) {
                bufferedAhead = Math.max(bufferedAhead, video.buffered.end(i) - ct);
              }
            }
          }
        } catch {
          bufferedAhead = 0;
        }
        let dropRatio = 0;
        try {
          const q = video.getVideoPlaybackQuality?.();
          if (q && q.totalVideoFrames > 10) {
            dropRatio = q.droppedVideoFrames / q.totalVideoFrames;
          }
        } catch {
          dropRatio = 0;
        }
        const bufferScore = Math.min(1, bufferedAhead / 6);
        signalQuality = Math.min(
          99,
          Math.max(30, Math.round((0.55 + bufferScore * 0.44 - dropRatio * 0.6) * 100))
        );
      }

      const roundedStrength = signalStrength > 0 ? Math.min(99, Math.round(signalStrength / 5) * 5) : 0;
      const roundedQuality = signalQuality > 0 ? Math.min(99, Math.round(signalQuality / 5) * 5) : 0;

      setStreamMeta((prev) => {
        const nextWidth = width || prev.width;
        const nextHeight = height || prev.height;
        const nextVideoCodec = videoCodec || prev.videoCodec;
        const nextAudioCodec = audioCodec || prev.audioCodec;
        const nextFrameRate = frameRate || prev.frameRate;
        const nextIsHdr = isHdr || prev.isHdr;
        if (
          prev.width === nextWidth &&
          prev.height === nextHeight &&
          prev.videoCodec === nextVideoCodec &&
          prev.audioCodec === nextAudioCodec &&
          prev.frameRate === nextFrameRate &&
          prev.isHdr === nextIsHdr &&
          prev.signalStrength === roundedStrength &&
          prev.signalQuality === roundedQuality
        ) {
          return prev;
        }
        return {
          width: nextWidth,
          height: nextHeight,
          videoCodec: nextVideoCodec,
          audioCodec: nextAudioCodec,
          frameRate: nextFrameRate,
          isHdr: nextIsHdr,
          signalStrength: roundedStrength,
          signalQuality: roundedQuality,
        };
      });

      const lastSig = lastReportedSignalRef.current;
      if (
        lastSig.s === -1 ||
        Math.abs(lastSig.s - roundedStrength) >= 5 ||
        Math.abs(lastSig.q - roundedQuality) >= 5 ||
        (roundedStrength === 0 && lastSig.s !== 0) ||
        (roundedQuality === 0 && lastSig.q !== 0)
      ) {
        lastReportedSignalRef.current = { s: roundedStrength, q: roundedQuality };
        onSignalUpdate?.(roundedStrength, roundedQuality);
      }
    };

    sampleMeta();
    const timer = window.setInterval(sampleMeta, isAndroidTvWebView ? 3500 : 2500);
    return () => window.clearInterval(timer);
  }, [channel?.id, onSignalUpdate, isAndroidTvWebView]);

  useEffect(() => {
    if (!channel) {
      clearPendingRelease();
      releaseSlot(0);
      releaseSlot(1);
      hasRenderedFrameRef.current = false;
      renderedChannelIdRef.current = '';
      setHasVisibleFrame(false);
      setIsLoading(false);
      setIsPlaying(false);
      return;
    }
    if (!resolvedUrl) return;

    // Always use a single hardware <video> decoder slot on all devices to prevent Android TV
    // dual-decoder exhaustion, GPU composition lag, and Low-Memory-Killer crashes.
    const prevVisibleSlot = activeSlotRef.current;
    const keepPrevVisible = false;
    const targetSlot: 0 | 1 = 0;
    const video = videoRefs.current[targetSlot];
    if (!video) return;

    let effectActive = true;
    let swappedToTarget = false;

    if (keepPrevVisible) {
      // Silence & pause the old channel immediately and stop its network downloads
      // while leaving its decoded last frame visible on screen.
      if (pendingReleaseSlotRef.current === targetSlot) {
        clearPendingRelease();
      }
      pauseAndSilenceSlot(prevVisibleSlot);
      releaseSlot(targetSlot);
    } else {
      clearPendingRelease();
      releaseSlot(targetSlot);
      const otherSlot: 0 | 1 = targetSlot === 0 ? 1 : 0;
      if (slotHlsRefs.current[otherSlot] || slotMpegtsRefs.current[otherSlot]) {
        releaseSlot(otherSlot);
      }
    }

    if (isImageLink) {
      releaseInactiveSlot(targetSlot);
      hasRenderedFrameRef.current = false;
      renderedChannelIdRef.current = '';
      setHasVisibleFrame(false);
      setIsLoading(false);
      setIsPlaying(false);
      setErrorMsg('ئەم لینکەی دانراوە وێنەیە (لۆگۆ) نەک لینکی پەخشی ڤیدیۆ. تکایە لینکی .m3u8 یان .ts لە پانێڵی ئەدمین دابنێ.');
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);
    setAutoplayBlocked(false);

    const commitSlotSwap = () => {
      if (!effectActive) return;
      if (swappedToTarget && activeSlotRef.current === targetSlot) {
        setIsLoading(false);
        return;
      }
      swappedToTarget = true;
      const oldSlot: 0 | 1 = targetSlot === 0 ? 1 : 0;
      video.volume = volumeRef.current;
      video.muted = userMutedRef.current || autoMutedRef.current;
      const didChangeSlot = activeSlotRef.current !== targetSlot;
      activeSlotRef.current = targetSlot;
      renderedChannelIdRef.current = channel.id;
      hasRenderedFrameRef.current = true;
      setActiveSlot(targetSlot);
      setHasVisibleFrame(true);
      setIsLoading(false);
      setAutoplayBlocked(false);
      if (!video.paused) {
        setIsPlaying(true);
      }
      if (didChangeSlot) {
        // Release the old channel's hardware decoder right after the browser paints the new slot
        scheduleReleaseSlot(oldSlot);
      }
    };

    const failWithError = (msg: string) => {
      if (!effectActive) return;
      releaseInactiveSlot(targetSlot);
      setIsLoading(false);
      setIsPlaying(false);
      setErrorMsg(msg);
    };

    const attemptPlay = () => {
      if (!effectActive) return;
      video.volume = volumeRef.current;
      video.muted = userMutedRef.current;
      void video
        .play()
        .then(() => {
          if (!effectActive) return;
          setAutoMuted(false);
          setIsMuted(userMutedRef.current);
          setAutoplayBlocked(false);
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            commitSlotSwap();
          } else if (!keepPrevVisible) {
            setIsPlaying(true);
          }
        })
        .catch((err: unknown) => {
          if (!effectActive) return;
          const errName = (err as { name?: string } | null)?.name;
          // Ignore harmless AbortError / NotSupportedError emitted before media is ready
          if (errName && errName !== 'NotAllowedError') return;
          // Temporary muted autoplay only if browser strictly blocks sound;
          // never mark userMutedRef so subsequent taps/channels restore sound automatically.
          if (!userMutedRef.current) {
            video.muted = true;
            setAutoMuted(true);
            void video
              .play()
              .then(() => {
                if (!effectActive) return;
                setAutoplayBlocked(false);
                if (video.videoWidth > 0 && video.videoHeight > 0) {
                  commitSlotSwap();
                } else if (!keepPrevVisible) {
                  setIsPlaying(true);
                }
              })
              .catch((err2: unknown) => {
                if (!effectActive) return;
                const err2Name = (err2 as { name?: string } | null)?.name;
                if (err2Name && err2Name !== 'NotAllowedError') return;
                if (video.videoWidth > 0 && video.videoHeight > 0) {
                  commitSlotSwap();
                } else if (!keepPrevVisible) {
                  setIsPlaying(false);
                }
                setIsLoading(false);
                setAutoplayBlocked(true);
              });
          } else {
            if (video.videoWidth > 0 && video.videoHeight > 0) {
              commitSlotSwap();
            } else if (!keepPrevVisible) {
              setIsPlaying(false);
            }
            setIsLoading(false);
            setAutoplayBlocked(true);
          }
        });
    };

    let pathnameLower = '';
    try {
      pathnameLower = new URL(rawStreamUrl).pathname.toLowerCase();
    } catch {
      pathnameLower = rawStreamUrl.toLowerCase();
    }

    const isDirectVideoExt = /\.(mp4|webm|ogg|ogv|mov|m4v)$/.test(pathnameLower);
    const hasM3u8Indicator =
      pathnameLower.endsWith('.m3u8') ||
      pathnameLower.endsWith('.m3u') ||
      rawStreamUrl.toLowerCase().includes('m3u8') ||
      rawStreamUrl.toLowerCase().includes('output=hls') ||
      rawStreamUrl.toLowerCase().includes('type=m3u8') ||
      rawStreamUrl.toLowerCase().includes('extension=m3u8') ||
      rawStreamUrl.toLowerCase().includes('ext=m3u8');

    const likelyMpegTs = isLikelyMpegTsUrl(rawStreamUrl);
    const canUseMpegTs =
      typeof mpegts !== 'undefined' &&
      typeof mpegts.isSupported === 'function' &&
      mpegts.isSupported();

    const shouldUseMpegTs =
      canUseMpegTs &&
      !isDirectVideoExt &&
      !forceHls &&
      (forceMpegTs || (likelyMpegTs && !forceNative));

    const canNativeHls =
      isAndroidTvWebView || isIosDevice || video.canPlayType('application/vnd.apple.mpegurl') !== '';

    const shouldUseHlsJs =
      !shouldUseMpegTs &&
      (forceHls || (!forceNative && !isIosDevice)) &&
      !isDirectVideoExt &&
      (hasM3u8Indicator || channel.stream_type === 'live') &&
      Hls.isSupported();

    const recordWorkingMode = (actualMode?: PlaybackModeCacheEntry) => {
      if (!modeCacheKey || !channelModeCacheRef.current) return;
      // Never cache a mode that only plays audio with no picture (black screen)
      if (!video.videoWidth || !video.videoHeight) return;
      const mode: PlaybackModeCacheEntry =
        actualMode ??
        (shouldUseMpegTs
          ? effectiveProxy
            ? 'mpegts-proxy'
            : 'mpegts-direct'
          : shouldUseHlsJs
            ? effectiveProxy
              ? 'hls-proxy'
              : 'hls-direct'
            : effectiveProxy
              ? 'native-proxy'
              : 'native-direct');
      channelModeCacheRef.current.set(modeCacheKey, {
        mode,
        raw: disableXtreamHls || undefined,
        ts: Date.now(),
      });
      writePersistedModeCache(channelModeCacheRef.current);
      // Record server-level CORS/proxy preference (never raw format) so one
      // fallback channel cannot force every other healthy channel on the same server into raw MPEG-TS.
      // On Android TV, if the cloud proxy already failed for this channel and native-direct worked,
      // remember proxyBlocked so other channels from this provider open straight via TV Wi-Fi (~1s).
      if (hostCacheKey && hostModeCacheRef.current) {
        const usedProxy =
          mode === 'hls-proxy' || mode === 'mpegts-proxy' || mode === 'native-proxy';
        const prevHost = hostModeCacheRef.current.get(hostCacheKey);
        const proxyBlocked =
          usedProxy
            ? undefined
            : isAndroidTvWebView && mode === 'native-direct' && (triedHlsProxy || triedProxy)
              ? true
              : prevHost?.proxyBlocked;
        hostModeCacheRef.current.set(hostCacheKey, {
          useProxy: usedProxy,
          proxyBlocked,
          ts: Date.now(),
        });
        writePersistedHostCache(hostModeCacheRef.current);
      }
    };

    const buildErrorMessage = (statusCode?: number, proxyHeaderPresent?: boolean): string => {
      if (effectiveProxy && statusCode === 404) {
        if (proxyHeaderPresent === false) {
          return 'پرۆکسی پەخش لەسەر سێرڤەر هێشتا چالاک نەکراوە. تکایە لە AI Studio دوگمەی GitHub Sync دابگرە تا لینکەکانی HTTP و کەناڵە داخراوەکان کاربکەن.';
        }
        return 'پرۆکسی سێرڤەر چالاکە، بەڵام لینکی سەرچاوەی ئەم کەناڵە بەردەست نییە یان بەسەرچووە (کۆدی 404). تکایە لە پانێڵی بەڕێوەبەر لینکەکەی نوێ بکەرەوە.';
      }
      if (statusCode === 415) {
        return 'ئەم لینکە پەڕەی وێبە (HTML)، لینکی ڕاستەوخۆی پەخشی ڤیدیۆ نییە.';
      }
      if (statusCode === 429) {
        return 'سێرڤەری ئەم کەناڵە قەرەباڵغە یان سنووری هێڵی پڕ بووە (کۆدی 429). کەمێکی تر هەوڵبدەرەوە.';
      }
      if (statusCode === 403 || statusCode === 401) {
        return 'سێرڤەری ئەم کەناڵە ڕێگە بە پەخش نادات یان لینکەکە داخراوە/بەسەرچووە (کۆدی ' + statusCode + ').';
      }
      if (statusCode && statusCode >= 500) {
        return 'سێرڤەری ئەم کەناڵە لە ئێستادا لەکارکەوتووە یان وەڵام ناداتەوە (کۆدی ' + statusCode + ').';
      }
      if (statusCode && statusCode >= 400) {
        return 'ئەم کەناڵە لە سەرچاوەکەوە لەکارکەوتووە یان لینکەکە بەسەرچووە (کۆدی ' + statusCode + ').';
      }
      return 'کێشە لە پەخشی ئەم کەناڵەدا هەیە. دەتوانیت هەوڵبدەیتەوە یان دۆخی پرۆکسی تاقی بکەیتەوە.';
    };

    const canPlayNativeHls = canNativeHls;

    const tryMpegTsFallback = (): boolean => {
      if (!canUseMpegTs || isDirectVideoExt) return false;
      // On Android TV WebView, try direct HTTP/HTTPS MPEG-TS first so the TV streams straight without cloud proxy timeouts
      if (isAndroidTvWebView && !triedMpegTsDirect) {
        updateChannelFlags(() => ({
          forceMpegTs: true,
          forceHls: false,
          forceNative: false,
          bypassProxy: true,
          useProxy: false,
          triedMpegTsDirect: true,
        }));
        return true;
      }
      if (!needsMixedContentProxy && !triedMpegTsDirect) {
        updateChannelFlags(() => ({
          forceMpegTs: true,
          forceHls: false,
          forceNative: false,
          bypassProxy: false,
          useProxy: false,
          triedMpegTsDirect: true,
        }));
        return true;
      }
      if (!triedMpegTsProxy) {
        updateChannelFlags(() => ({
          forceMpegTs: true,
          forceHls: false,
          forceNative: false,
          bypassProxy: false,
          useProxy: true,
          triedProxy: true,
          triedMpegTsProxy: true,
        }));
        return true;
      }
      return false;
    };

    const tryNativeFallback = (isHevc = false, skipProxy = false): boolean => {
      // On Android TV WebView:
      // - If handing off for HEVC codec (proxy itself worked), try proxied native <video> first so
      //   lower-quality variants stay stripped and Android ABR cannot drop quality.
      // - If proxy already failed with a network/timeout error (skipProxy = true), jump straight to
      //   direct native <video> from the TV's own Wi-Fi/ISP IP instead of wasting another 5s on proxy.
      if (isAndroidTvWebView && canPlayNativeHls && !skipProxy && !triedNativeProxy) {
        updateChannelFlags(() => ({
          forceNative: true,
          forceHls: false,
          forceMpegTs: false,
          hevcNativeHandOff: isHevc,
          bypassProxy: false,
          useProxy: true,
          triedNativeProxy: true,
        }));
        return true;
      }
      if (isAndroidTvWebView && !triedNativeDirect) {
        updateChannelFlags(() => ({
          forceNative: true,
          forceHls: false,
          forceMpegTs: false,
          hevcNativeHandOff: isHevc,
          bypassProxy: true,
          useProxy: false,
          triedNativeDirect: true,
          triedNativeProxy: skipProxy ? true : triedNativeProxy,
        }));
        return true;
      }
      if (!isAndroidTvWebView && canPlayNativeHls && !needsMixedContentProxy && !triedNativeDirect) {
        updateChannelFlags(() => ({
          forceNative: true,
          forceHls: false,
          forceMpegTs: false,
          hevcNativeHandOff: isHevc,
          useProxy: false,
          triedNativeDirect: true,
        }));
        return true;
      }
      if (canPlayNativeHls && !skipProxy && !triedNativeProxy) {
        updateChannelFlags(() => ({
          forceNative: true,
          forceHls: false,
          forceMpegTs: false,
          hevcNativeHandOff: isHevc,
          bypassProxy: false,
          useProxy: true,
          triedNativeProxy: true,
        }));
        return true;
      }
      return false;
    };

    // Raw live MPEG-TS playback (e.g., ghost4k.online/play/..., .ts IPTV streams) via mpegts.js
    if (shouldUseMpegTs) {
      let settled = false;
      let fallbackTriggered = false;
      const playUrl =
        isAndroidTvWebView && !triedMpegTsDirect && !useProxy
          ? rawStreamUrl
          : resolvedUrl;
      const isMpegTsProxied = playUrl !== rawStreamUrl;

      const player = mpegts.createPlayer(
        {
          type: 'mpegts',
          isLive: true,
          url: playUrl,
          cors: true,
        },
        {
          enableWorker: false,
          enableStashBuffer: true,
          stashInitialSize: isAndroidTvWebView ? 48 * 1024 : 96 * 1024,
          lazyLoad: false,
          liveBufferLatencyChasing: false,
          autoCleanupSourceBuffer: true,
          autoCleanupMaxBackwardDuration: isAndroidTvWebView ? 8 : 20,
          autoCleanupMinBackwardDuration: isAndroidTvWebView ? 4 : 10,
        }
      );
      slotMpegtsRefs.current[targetSlot] = player;

      const advanceMpegTsFallback = () => {
        if (!effectActive || fallbackTriggered) return;
        fallbackTriggered = true;
        window.clearTimeout(watchdogTimer);
        if (isAndroidTvWebView && !triedMpegTsDirect && !useProxy) {
          updateChannelFlags(() => ({
            forceMpegTs: true,
            forceHls: false,
            forceNative: false,
            bypassProxy: false,
            useProxy: true,
            triedProxy: true,
            triedMpegTsDirect: true,
            triedMpegTsProxy: true,
          }));
          return;
        }
        if (effectiveProxy && isAndroidTvWebView && !triedMpegTsDirect) {
          updateChannelFlags(() => ({
            forceMpegTs: true,
            forceHls: false,
            forceNative: false,
            bypassProxy: true,
            useProxy: false,
            triedMpegTsDirect: true,
          }));
          return;
        }
        if (!effectiveProxy && !triedMpegTsProxy) {
          updateChannelFlags(() => ({
            forceMpegTs: true,
            forceHls: false,
            forceNative: false,
            bypassProxy: false,
            useProxy: true,
            triedProxy: true,
            triedMpegTsDirect: true,
            triedMpegTsProxy: true,
          }));
          return;
        }
        // If raw MPEG-TS failed and an Xtream .m3u8 variant exists, try HLS next
        if (xtreamHlsCandidate && !disableXtreamHls && Hls.isSupported()) {
          updateChannelFlags(() => ({
            forceMpegTs: false,
            forceHls: true,
            forceNative: false,
            disableXtreamHls: false,
            bypassProxy: false,
            useProxy: false,
            triedProxy: false,
            triedMpegTsDirect: true,
            triedMpegTsProxy: true,
          }));
          return;
        }
        if (tryNativeFallback()) return;
        failWithError(buildErrorMessage());
      };

      const watchdogTimer = window.setTimeout(() => {
        if (!effectActive) return;
        if (!settled && video.readyState < 2) {
          advanceMpegTsFallback();
        }
      }, 4200);

      const handleReady = () => {
        if (!effectActive) return;
        settled = true;
        window.clearTimeout(watchdogTimer);
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          recordWorkingMode(isMpegTsProxied ? 'mpegts-proxy' : 'mpegts-direct');
          commitSlotSwap();
        }
        attemptPlay();
      };
      const handlePlaying = () => {
        if (!effectActive) return;
        settled = true;
        window.clearTimeout(watchdogTimer);
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          recordWorkingMode(isMpegTsProxied ? 'mpegts-proxy' : 'mpegts-direct');
          commitSlotSwap();
        }
      };
      const handleResize = () => {
        if (!effectActive) return;
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          settled = true;
          window.clearTimeout(watchdogTimer);
          recordWorkingMode(isMpegTsProxied ? 'mpegts-proxy' : 'mpegts-direct');
          commitSlotSwap();
        }
      };

      // Detect audio-only / black screen (e.g. HEVC/H.265 video track inside MSE)
      let audioOnlyTicks = 0;
      let mpegtsHardTicks = 0;
      const videoCheckTimer = window.setInterval(() => {
        if (!effectActive) return;
        if (!video.paused && video.currentTime > 0.3) {
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            recordWorkingMode(isMpegTsProxied ? 'mpegts-proxy' : 'mpegts-direct');
            commitSlotSwap();
            window.clearInterval(videoCheckTimer);
          } else {
            mpegtsHardTicks += 1;
            if (hasDecodedVideoFrame(video)) {
              audioOnlyTicks = 0;
            } else {
              audioOnlyTicks += 1;
            }
            if (audioOnlyTicks >= 5 || mpegtsHardTicks >= 9) {
              window.clearInterval(videoCheckTimer);
              advanceMpegTsFallback();
            }
          }
        }
      }, 850);

      player.on(mpegts.Events.ERROR, (errorType) => {
        if (!effectActive) return;
        if (errorType === mpegts.ErrorTypes.MEDIA_ERROR) {
          // Ensure low-end TVs with a single hardware decoder release the old slot before retrying
          releaseInactiveSlot(targetSlot);
        }
        if (
          errorType === mpegts.ErrorTypes.NETWORK_ERROR ||
          errorType === mpegts.ErrorTypes.MEDIA_ERROR ||
          !settled
        ) {
          advanceMpegTsFallback();
        }
      });
      player.on(mpegts.Events.MEDIA_INFO, () => {
        if (!effectActive) return;
        handleReady();
      });

      video.addEventListener('loadeddata', handleReady);
      video.addEventListener('canplay', handleReady);
      video.addEventListener('playing', handlePlaying);
      video.addEventListener('resize', handleResize);

      try {
        player.attachMediaElement(video);
        player.load();
        attemptPlay();
      } catch {
        releaseInactiveSlot(targetSlot);
        advanceMpegTsFallback();
      }

      return () => {
        effectActive = false;
        window.clearTimeout(watchdogTimer);
        window.clearInterval(videoCheckTimer);
        video.removeEventListener('loadeddata', handleReady);
        video.removeEventListener('canplay', handleReady);
        video.removeEventListener('playing', handlePlaying);
        video.removeEventListener('resize', handleResize);
        const keepFrameAlive =
          !unmountingRef.current &&
          latestChannelIdRef.current !== channel.id &&
          activeSlotRef.current === targetSlot &&
          renderedChannelIdRef.current === channel.id;
        if (keepFrameAlive) {
          pauseAndSilenceSlot(targetSlot);
          return;
        }
        if (slotMpegtsRefs.current[targetSlot] === player) {
          releaseSlot(targetSlot);
        }
      };
    }

    if (shouldUseHlsJs) {
      let mediaRecoveryAttempts = 0;
      let networkRetryAttempts = 0;

      // Fixed crisp VLC-grade playback on TV & mobile:
      // autoStartLoad: false prevents hls.js from ever fetching a blurry SD/576p first fragment;
      // MANIFEST_PARSED pins strictly to the highest compatible resolution (4K / 1080p / 720p)
      // and ONLY then calls startLoad(-1). Web Worker offloads demuxing off the TV main thread.
      const hls = new Hls({
        autoStartLoad: false,
        enableWorker: typeof Worker !== 'undefined',
        enableSoftwareAES: true,
        lowLatencyMode: false,
        liveSyncDurationCount: 2,
        liveMaxLatencyDurationCount: 8,
        startLevel: -1,
        testBandwidth: false,
        startFragPrefetch: true,
        capLevelToPlayerSize: false,
        capLevelOnFPSDrop: false,
        abrEwmaDefaultEstimate: 100_000_000,
        abrEwmaDefaultEstimateMax: 100_000_000,
        abrBandWidthFactor: 0.99,
        abrBandWidthUpFactor: 0.99,
        abrEwmaFastLive: 3.0,
        abrEwmaSlowLive: 8.0,
        maxBufferLength: isAndroidTvWebView ? 8 : 16,
        maxMaxBufferLength: isAndroidTvWebView ? 18 : 32,
        maxBufferSize: isAndroidTvWebView ? 20 * 1000 * 1000 : 60 * 1000 * 1000,
        backBufferLength: isAndroidTvWebView ? 4 : 10,
        maxBufferHole: 0.5,
        manifestLoadingTimeOut: effectiveProxy ? 6500 : 1800,
        manifestLoadingMaxRetry: 0,
        manifestLoadingRetryDelay: 100,
        levelLoadingTimeOut: effectiveProxy ? 5000 : 2500,
        levelLoadingMaxRetry: 0,
        levelLoadingRetryDelay: 100,
        fragLoadingTimeOut: 6000,
        fragLoadingMaxRetry: 1,
        fragLoadingRetryDelay: 150,
      });
      slotHlsRefs.current[targetSlot] = hls;
      hls.loadSource(resolvedUrl);
      hls.attachMedia(video);

      let hlsStarted = false;
      const clearHlsStartupWatchdog = () => {
        if (hlsStartupWatchdog) {
          window.clearTimeout(hlsStartupWatchdog);
          hlsStartupWatchdog = 0;
        }
      };

      let hlsStartupWatchdog = window.setTimeout(() => {
        if (!effectActive || hlsStarted) return;
        if (video.readyState >= 2 || video.videoWidth > 0) return;
        // Never spin endlessly on a slow/stalled hls.js stream: advance immediately
        if (!effectiveProxy && !triedProxy) {
          updateChannelFlags(() => ({
            useProxy: true,
            bypassProxy: false,
            triedProxy: true,
            triedHlsDirect: true,
            triedHlsProxy: true,
          }));
          return;
        }
        if (tryNativeFallback(false, effectiveProxy)) return;
        if (!disableXtreamHls && xtreamHlsCandidate) {
          const keepProxyForMixed = !isAndroidTvWebView && needsMixedContentProxy;
          updateChannelFlags(() => ({
            disableXtreamHls: true,
            allowAllVariants: false,
            forceHls: false,
            forceMpegTs: canUseMpegTs && !isIosDevice,
            forceNative: isIosDevice,
            hevcNativeHandOff: false,
            bypassProxy: isAndroidTvWebView,
            useProxy: keepProxyForMixed,
            triedProxy: keepProxyForMixed,
            triedHlsDirect: true,
            triedHlsProxy: true,
            triedMpegTsDirect: false,
            triedMpegTsProxy: false,
            triedNativeDirect: keepProxyForMixed,
            triedNativeProxy: isAndroidTvWebView && effectiveProxy,
          }));
          return;
        }
        if (!isIosDevice && tryMpegTsFallback()) return;
        failWithError(buildErrorMessage());
      }, isIosDevice ? 8500 : 7500);

      const handleHlsFrameReady = () => {
        if (!effectActive) return;
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          hlsStarted = true;
          clearHlsStartupWatchdog();
          recordWorkingMode();
          commitSlotSwap();
        }
      };

      let playedOnFirstFrag = false;
      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        if (!effectActive || playedOnFirstFrag) return;
        playedOnFirstFrag = true;
        hlsStarted = true;
        clearHlsStartupWatchdog();
        attemptPlay();
      });

      video.addEventListener('loadedmetadata', handleHlsFrameReady);
      video.addEventListener('loadeddata', handleHlsFrameReady);
      video.addEventListener('canplay', handleHlsFrameReady);
      video.addEventListener('playing', handleHlsFrameReady);
      video.addEventListener('resize', handleHlsFrameReady);

      let lockedLevelIdx = -1;
      const triedFailedLevels = new Set<number>();

      const pickBestLevelIndex = (excludeSet: Set<number>): number => {
        if (!hls.levels || hls.levels.length === 0) return -1;
        let bestIdx = -1;
        let bestTier = -1;
        let bestScore = -1;
        hls.levels.forEach((lvl, idx) => {
          if (excludeSet.has(idx)) return;
          const codec = `${lvl.videoCodec || ''} ${lvl.codecSet || ''} ${lvl.attrs?.CODECS || ''} ${lvl.attrs?.NAME || ''}`.trim();
          const w = lvl.width || 0;
          const h = lvl.height || 0;
          const tier = getCodecCompatibilityTier(codec, w, h);
          const pixels = w > 0 && h > 0 ? w * h : h > 0 ? Math.round(h * h * 1.78) : 0;
          const score = pixels * 1_000_000 + (lvl.bitrate || 0);
          if (tier > bestTier || (tier === bestTier && score > bestScore)) {
            bestTier = tier;
            bestScore = score;
            bestIdx = idx;
          }
        });
        return bestIdx;
      };

      const switchToNextBestLevel = (): boolean => {
        if (!hls.levels || hls.levels.length <= 1 || lockedLevelIdx < 0) return false;
        triedFailedLevels.add(lockedLevelIdx);
        const nextBest = pickBestLevelIndex(triedFailedLevels);
        if (nextBest < 0) return false;
        const nextBitrate = hls.levels[nextBest]?.bitrate || 0;
        lockedLevelIdx = nextBest;
        hls.autoLevelCapping = -1;
        hls.currentLevel = nextBest;
        hls.loadLevel = nextBest;
        hls.nextLevel = nextBest;
        hls.config.minAutoBitrate = nextBitrate > 0 ? Math.max(0, nextBitrate - 1) : 0;
        hls.startLoad(-1);
        return true;
      };

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        if (!effectActive) return;
        hls.autoLevelCapping = -1;
        if (data.levels && data.levels.length > 0) {
          const levelsWithCodec = data.levels.map((lvl) => ({
            lvl,
            codec: `${lvl.videoCodec || ''} ${lvl.codecSet || ''} ${lvl.attrs?.CODECS || ''} ${lvl.attrs?.NAME || ''}`.trim(),
          }));
          const allHevc = levelsWithCodec.every((x) => x.codec && isHevcCodecString(x.codec));
          if (allHevc) {
            const firstVideoCodec = data.levels[0]?.videoCodec || '';
            // WebView/browser MSE often plays ONLY audio on HEVC/H.265 (e.g. fMP4 hvc1/hev1)
            // even when isTypeSupported claims support; hand off immediately to native hardware decoder!
            if (isAndroidTvWebView || !browserMseSupportsHevc(firstVideoCodec)) {
              if (tryNativeFallback(true)) return;
            }
          }
          if (data.levels.length > 1) {
            const bestIdx = pickBestLevelIndex(triedFailedLevels);
            const chosenIdx = bestIdx >= 0 ? bestIdx : data.levels.length - 1;
            const chosenBitrate = data.levels[chosenIdx]?.bitrate || 0;
            lockedLevelIdx = chosenIdx;
            // Pin strictly BEFORE startLoad so quality NEVER starts blurry or drops down mid-stream
            hls.startLevel = chosenIdx;
            hls.autoLevelCapping = -1;
            hls.currentLevel = chosenIdx;
            hls.loadLevel = chosenIdx;
            hls.nextLevel = chosenIdx;
            if (chosenBitrate > 0) {
              hls.config.minAutoBitrate = Math.max(0, chosenBitrate - 1);
            }
          }
        }
        hls.startLoad(-1);
        attemptPlay();
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        if (!effectActive) return;
        if (lockedLevelIdx >= 0 && data.level !== lockedLevelIdx && !triedFailedLevels.has(lockedLevelIdx)) {
          hls.currentLevel = lockedLevelIdx;
          hls.loadLevel = lockedLevelIdx;
          hls.nextLevel = lockedLevelIdx;
        }
      });

      // Detect audio-only / black screen while hls.js is playing (e.g. HEVC video dropped by MSE)
      let hlsAudioOnlyTicks = 0;
      let hlsHardTicks = 0;
      const hlsVideoCheckTimer = window.setInterval(() => {
        if (!effectActive) return;
        if (!video.paused && video.currentTime > 0.3) {
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            recordWorkingMode();
            commitSlotSwap();
            window.clearInterval(hlsVideoCheckTimer);
          } else {
            hlsHardTicks += 1;
            if (hasDecodedVideoFrame(video)) {
              hlsAudioOnlyTicks = 0;
            } else {
              hlsAudioOnlyTicks += 1;
            }
            if (hlsAudioOnlyTicks >= 5 || hlsHardTicks >= 9) {
              hlsAudioOnlyTicks = 0;
              hlsHardTicks = 0;
              // 1. Try any other untried level (especially H.264 variants) in the same playlist first
              if (switchToNextBestLevel()) {
                return;
              }
              // 2. If the proxy locked only the top variant (which may be untagged 4K/HEVC), unlock all variants
              if (effectiveProxy && !allowAllVariants) {
                window.clearInterval(hlsVideoCheckTimer);
                updateChannelFlags(() => ({ allowAllVariants: true }));
                return;
              }
              window.clearInterval(hlsVideoCheckTimer);
              // 3. If Xtream URL was auto-converted to .m3u8, try the original raw stream URL next
              if (!disableXtreamHls && xtreamHlsCandidate) {
                const keepProxyForMixed = !isAndroidTvWebView && needsMixedContentProxy;
                updateChannelFlags(() => ({
                  disableXtreamHls: true,
                  allowAllVariants: false,
                  forceHls: false,
                  forceMpegTs: canUseMpegTs && !isIosDevice,
                  forceNative: isIosDevice,
                  hevcNativeHandOff: false,
                  bypassProxy: isAndroidTvWebView,
                  useProxy: keepProxyForMixed,
                  triedProxy: keepProxyForMixed,
                  triedHlsDirect: true,
                  triedHlsProxy: true,
                  triedMpegTsDirect: false,
                  triedMpegTsProxy: false,
                  triedNativeDirect: keepProxyForMixed,
                  triedNativeProxy: false,
                }));
                return;
              }
              // 4. Hand off to native hardware decoder before ever reporting an HEVC error
              if (tryNativeFallback(true)) return;
              // 5. Last fallback on non-iOS: try mpegts.js
              if (!isIosDevice && tryMpegTsFallback()) return;
              failWithError(hevcErrorMessage);
            }
          }
        }
      }, 800);

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!effectActive || !data.fatal) return;

        const statusCode = data.response?.code;
        const getProxyHeaderPresent = (networkDetails: unknown): boolean | undefined => {
          if (!networkDetails || typeof networkDetails !== 'object') return undefined;
          const nd = networkDetails as {
            getResponseHeader?: (name: string) => string | null;
            headers?: { get?: (name: string) => string | null };
          };
          if (typeof nd.getResponseHeader === 'function') {
            try {
              return nd.getResponseHeader('x-rebin-proxy') === '1';
            } catch {
              return undefined;
            }
          }
          if (nd.headers && typeof nd.headers.get === 'function') {
            try {
              return nd.headers.get('x-rebin-proxy') === '1';
            } catch {
              return undefined;
            }
          }
          return undefined;
        };
        const proxyHeaderPresent = effectiveProxy ? getProxyHeaderPresent(data.networkDetails) : undefined;

        const isUsingConvertedXtreamHls = Boolean(!disableXtreamHls && xtreamHlsCandidate);
        const fallBackToRawOriginal = () => {
          const keepProxyForMixed = !isAndroidTvWebView && needsMixedContentProxy;
          updateChannelFlags(() => ({
            disableXtreamHls: true,
            allowAllVariants: false,
            forceHls: false,
            forceMpegTs: canUseMpegTs && !isIosDevice,
            forceNative: isIosDevice,
            hevcNativeHandOff: false,
            bypassProxy: isAndroidTvWebView,
            useProxy: keepProxyForMixed,
            triedProxy: keepProxyForMixed,
            triedHlsDirect: true,
            triedHlsProxy: true,
            triedMpegTsDirect: false,
            triedMpegTsProxy: false,
            triedNativeDirect: keepProxyForMixed,
            triedNativeProxy: isAndroidTvWebView && effectiveProxy,
          }));
        };

        // Incompatible codec (e.g., HEVC / hvc1 / hev1 on WebView or iOS ManagedMediaSource):
        // try any compatible H.264 variant, unlock proxy variants, or try raw URL before giving up.
        if (data.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR) {
          if (switchToNextBestLevel()) return;
          if (effectiveProxy && !allowAllVariants) {
            updateChannelFlags(() => ({ allowAllVariants: true }));
            return;
          }
          if (isUsingConvertedXtreamHls) {
            fallBackToRawOriginal();
            return;
          }
          if (tryNativeFallback(true)) return;
          if (!isIosDevice && tryMpegTsFallback()) return;
          failWithError(unsupportedCodecMessage);
          return;
        }

        // If a locked top-tier sub-playlist returned 404/5xx, try the next highest healthy tier
        if (data.details === Hls.ErrorDetails.LEVEL_LOAD_ERROR) {
          if (lockedLevelIdx >= 0 && hls.levels && hls.levels.length > 1) {
            if (switchToNextBestLevel()) return;
          }
          if (effectiveProxy && !allowAllVariants) {
            updateChannelFlags(() => ({ allowAllVariants: true }));
            return;
          }
        }

        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (statusCode === 415) {
            if (isUsingConvertedXtreamHls) {
              fallBackToRawOriginal();
              return;
            }
            failWithError(buildErrorMessage(415));
            return;
          }
          if (!effectiveProxy && !triedProxy) {
            updateChannelFlags(() => ({
              useProxy: true,
              bypassProxy: false,
              triedProxy: true,
              triedHlsDirect: true,
              triedHlsProxy: true,
            }));
            return;
          }
          // If the proxy already failed with a network error on Android TV (e.g. datacenter IP block /
          // 403 / 429 / 502 / 504 / timeout), jump straight to direct native <video> from the TV's own IP!
          if (effectiveProxy && isAndroidTvWebView && !triedNativeDirect && canPlayNativeHls) {
            if (tryNativeFallback(false, true)) return;
          }
          if (
            isUsingConvertedXtreamHls &&
            (statusCode === 400 ||
              statusCode === 401 ||
              statusCode === 403 ||
              statusCode === 404 ||
              statusCode === 405 ||
              (statusCode && statusCode >= 500))
          ) {
            fallBackToRawOriginal();
            return;
          }
          const isTimeoutOrServerFail =
            !statusCode ||
            statusCode === 0 ||
            statusCode === 404 ||
            statusCode === 400 ||
            statusCode === 401 ||
            statusCode === 403 ||
            statusCode === 429 ||
            statusCode === 502 ||
            statusCode === 504;
          if (!isTimeoutOrServerFail && networkRetryAttempts < 1) {
            networkRetryAttempts += 1;
            hls.startLoad();
            return;
          }
          if (isUsingConvertedXtreamHls) {
            fallBackToRawOriginal();
            return;
          }
          if (tryNativeFallback(false, effectiveProxy)) return;
          failWithError(buildErrorMessage(statusCode, proxyHeaderPresent));
          return;
        }

        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          // Ensure low-end TVs with a single hardware decoder release the old slot before retrying
          releaseInactiveSlot(targetSlot);
          if (mediaRecoveryAttempts === 0) {
            mediaRecoveryAttempts = 1;
            hls.recoverMediaError();
            return;
          }
          if (mediaRecoveryAttempts === 1) {
            mediaRecoveryAttempts = 2;
            hls.swapAudioCodec();
            hls.recoverMediaError();
            return;
          }
          if (switchToNextBestLevel()) return;
          if (effectiveProxy && !allowAllVariants) {
            updateChannelFlags(() => ({ allowAllVariants: true }));
            return;
          }
          if (isUsingConvertedXtreamHls) {
            fallBackToRawOriginal();
            return;
          }
          // Always allow native hardware <video> fallback even for .m3u8 URLs
          if (tryNativeFallback()) return;
          if (!isIosDevice && tryMpegTsFallback()) return;
          failWithError(unsupportedCodecMessage);
          return;
        }

        // Manifest parsing error (often a raw live video/mp2t stream!) -> switch back to original raw URL & try mpegts.js
        if (isUsingConvertedXtreamHls) {
          fallBackToRawOriginal();
          return;
        }
        if (
          data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR ||
          data.details === Hls.ErrorDetails.LEVEL_PARSING_ERROR
        ) {
          if (tryMpegTsFallback()) return;
        }
        if (tryMpegTsFallback()) return;
        if (tryNativeFallback()) return;

        failWithError(buildErrorMessage(statusCode, proxyHeaderPresent));
      });

      return () => {
        effectActive = false;
        clearHlsStartupWatchdog();
        window.clearInterval(hlsVideoCheckTimer);
        video.removeEventListener('loadedmetadata', handleHlsFrameReady);
        video.removeEventListener('loadeddata', handleHlsFrameReady);
        video.removeEventListener('canplay', handleHlsFrameReady);
        video.removeEventListener('playing', handleHlsFrameReady);
        video.removeEventListener('resize', handleHlsFrameReady);
        const keepFrameAlive =
          !unmountingRef.current &&
          latestChannelIdRef.current !== channel.id &&
          activeSlotRef.current === targetSlot &&
          renderedChannelIdRef.current === channel.id;
        if (keepFrameAlive) {
          pauseAndSilenceSlot(targetSlot);
          return;
        }
        if (slotHlsRefs.current[targetSlot] === hls) {
          releaseSlot(targetSlot);
        }
      };
    }

    // Native HLS (iOS Safari / Android TV WebView hardware MediaCodec) or direct MP4/WebM/OGG/MOV
    video.src = resolvedUrl;
    video.load();
    attemptPlay();

    let settled = false;
    let fallbackTriggered = false;

    const clearWatchdog = () => {
      if (watchdogTimer) {
        window.clearTimeout(watchdogTimer);
        watchdogTimer = 0;
      }
    };

    const advanceNativeFallback = (isAudioOnly = false) => {
      if (!effectActive || fallbackTriggered) return;
      fallbackTriggered = true;
      clearWatchdog();

      // Mark the native direction that just failed so tryNativeFallback NEVER retries it twice
      const nextTriedDirect = triedNativeDirect || !effectiveProxy;
      const nextTriedProxy = triedNativeProxy || effectiveProxy;

      // If proxy locked only the top variant and playback was audio-only, unlock all variants so H.264 backups load
      if (isAudioOnly && effectiveProxy && !allowAllVariants) {
        updateChannelFlags(() => ({
          allowAllVariants: true,
          forceNative: false,
          forceHls: Hls.isSupported() && !isDirectVideoExt,
          hevcNativeHandOff: false,
          triedHlsProxy: false,
        }));
        return;
      }

      // 1. Try hls.js once if we did NOT already hand off from hls.js due to HEVC
      //    (works for direct AND proxied HTTP streams, and on iOS 17.1+ ManagedMediaSource too!)
      if (!hevcNativeHandOff && Hls.isSupported() && !isDirectVideoExt) {
        if ((!needsMixedContentProxy || isAndroidTvWebView) && !triedHlsDirect) {
          updateChannelFlags(() => ({
            forceNative: false,
            forceHls: true,
            bypassProxy: isAndroidTvWebView,
            useProxy: false,
            triedHlsDirect: true,
            triedNativeDirect: nextTriedDirect,
            triedNativeProxy: nextTriedProxy,
          }));
          return;
        }
        if (!triedHlsProxy) {
          updateChannelFlags(() => ({
            forceNative: false,
            forceHls: true,
            bypassProxy: false,
            useProxy: true,
            triedProxy: true,
            triedHlsProxy: true,
            triedNativeDirect: nextTriedDirect,
            triedNativeProxy: nextTriedProxy,
          }));
          return;
        }
      }
      // 2. Try switching between direct native and proxied native at most once each
      if (!effectiveProxy && !nextTriedProxy && canPlayNativeHls) {
        updateChannelFlags(() => ({
          forceNative: true,
          forceHls: false,
          bypassProxy: false,
          useProxy: true,
          triedNativeDirect: true,
          triedNativeProxy: true,
        }));
        return;
      }
      if (effectiveProxy && isAndroidTvWebView && !nextTriedDirect) {
        updateChannelFlags(() => ({
          forceNative: true,
          forceHls: false,
          bypassProxy: true,
          useProxy: false,
          triedNativeDirect: true,
          triedNativeProxy: true,
        }));
        return;
      }
      // 3. If Xtream URL was auto-converted to .m3u8, fall back to the original raw URL once
      if (!disableXtreamHls && xtreamHlsCandidate) {
        const keepProxyForMixed = !isAndroidTvWebView && needsMixedContentProxy;
        updateChannelFlags(() => ({
          disableXtreamHls: true,
          allowAllVariants: false,
          forceNative: isIosDevice,
          forceHls: false,
          forceMpegTs: canUseMpegTs && !isIosDevice,
          hevcNativeHandOff: false,
          bypassProxy: isAndroidTvWebView,
          useProxy: keepProxyForMixed,
          triedHlsDirect: true,
          triedHlsProxy: true,
          triedMpegTsDirect: false,
          triedMpegTsProxy: false,
          triedNativeDirect: keepProxyForMixed,
          triedNativeProxy: isAndroidTvWebView && nextTriedProxy,
          triedProxy: keepProxyForMixed,
        }));
        return;
      }
      // 4. On non-iOS devices, allow raw mpegts.js fallback before giving up
      if (!isIosDevice && tryMpegTsFallback()) {
        return;
      }
      if (isAudioOnly) {
        failWithError(hevcErrorMessage);
        return;
      }
      failWithError(
        needsMixedContentProxy
          ? isAndroidTvWebView
            ? 'نەتوانرا پەیوەندی بەم کەناڵە HTTPـەوە ببەسترێت (ڕەنگە سەرچاوەکە وەڵام نەداتەوە یان سێرڤەری کەناڵەکە هێڵەکەی سنووردار کردبێت). دەتوانیت هەوڵبدەیتەوە یان پەخشی ڕاستەوخۆ تاقی بکەیتەوە.'
            : 'نەتوانرا پەیوەندی بەم کەناڵە HTTPـەوە ببەسترێت. سەرچاوەی کەناڵەکە وەڵام ناداتەوە یان ڕێگە بە سێرڤەری پرۆکسی نادات.'
          : `ئەم فۆرماتە یان بەستەرە ${deviceLabel} کارناکات.`
      );
    };

    // Startup watchdog: tight timeouts so dead/blocked streams fail fast and never hang
    let watchdogTimer = window.setTimeout(() => {
      if (!effectActive) return;
      if (!settled && video.readyState < 2) {
        advanceNativeFallback(false);
      }
    }, isAndroidTvWebView ? 4800 : isIosDevice ? 6500 : 4500);

    const handleReady = () => {
      if (!effectActive) return;
      settled = true;
      clearWatchdog();
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        recordWorkingMode();
        commitSlotSwap();
      }
      attemptPlay();
    };
    const handlePlaying = () => {
      if (!effectActive) return;
      settled = true;
      clearWatchdog();
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        recordWorkingMode();
        commitSlotSwap();
      }
    };
    const handleResize = () => {
      if (!effectActive) return;
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        recordWorkingMode();
        commitSlotSwap();
      }
    };
    const handleError = () => {
      if (!effectActive) return;
      advanceNativeFallback(false);
    };

    // Detect audio-only black screens quickly on TV (3.5s) while giving iOS slow-GOP streams ~5.6s
    let nativeAudioOnlyTicks = 0;
    let nativeHardTicks = 0;
    const nativeMaxTicks = isAndroidTvWebView ? 5 : 7;
    const nativeHardMaxTicks = nativeMaxTicks + 4;
    const nativeTickMs = isAndroidTvWebView ? 700 : 800;
    const nativeVideoCheckTimer = window.setInterval(() => {
      if (!effectActive) return;
      if (!video.paused && video.currentTime > 0.3) {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          recordWorkingMode();
          commitSlotSwap();
          window.clearInterval(nativeVideoCheckTimer);
        } else {
          nativeHardTicks += 1;
          if (hasDecodedVideoFrame(video)) {
            nativeAudioOnlyTicks = 0;
          } else {
            nativeAudioOnlyTicks += 1;
          }
          if (nativeAudioOnlyTicks >= nativeMaxTicks || nativeHardTicks >= nativeHardMaxTicks) {
            window.clearInterval(nativeVideoCheckTimer);
            advanceNativeFallback(true);
          }
        }
      }
    }, nativeTickMs);

    video.addEventListener('loadedmetadata', handleReady);
    video.addEventListener('loadeddata', handleReady);
    video.addEventListener('canplay', handleReady);
    video.addEventListener('playing', handlePlaying);
    video.addEventListener('resize', handleResize);
    video.addEventListener('error', handleError);
    return () => {
      effectActive = false;
      clearWatchdog();
      window.clearInterval(nativeVideoCheckTimer);
      video.removeEventListener('loadedmetadata', handleReady);
      video.removeEventListener('loadeddata', handleReady);
      video.removeEventListener('canplay', handleReady);
      video.removeEventListener('playing', handlePlaying);
      video.removeEventListener('resize', handleResize);
      video.removeEventListener('error', handleError);
      const keepFrameAlive =
        !unmountingRef.current &&
        latestChannelIdRef.current !== channel.id &&
        activeSlotRef.current === targetSlot &&
        renderedChannelIdRef.current === channel.id;
      if (keepFrameAlive) {
        pauseAndSilenceSlot(targetSlot);
        return;
      }
      releaseSlot(targetSlot);
    };
  }, [
    channel?.id,
    channel?.stream_type,
    rawStreamUrl,
    resolvedUrl,
    effectiveProxy,
    needsMixedContentProxy,
    forceNative,
    forceHls,
    forceMpegTs,
    hevcNativeHandOff,
    disableXtreamHls,
    allowAllVariants,
    triedProxy,
    triedHlsDirect,
    triedHlsProxy,
    triedMpegTsDirect,
    triedMpegTsProxy,
    triedNativeDirect,
    triedNativeProxy,
    isAndroidTvWebView,
    isIosDevice,
    xtreamHlsCandidate,
    isImageLink,
    reloadSeed,
  ]);

  useEffect(() => {
    const videos = videoRefs.current.filter((v): v is HTMLVideoElement => Boolean(v));
    if (videos.length === 0) return;

    const resumeAfterFullscreenExit = () => {
      const video = getActiveVideo();
      if (!video || userPausedRef.current) return;
      video.muted = userMutedRef.current;
      setIsMuted(userMutedRef.current);
      if (!userMutedRef.current) setAutoMuted(false);

      const tryResume = () => {
        const cur = getActiveVideo();
        if (!cur || userPausedRef.current) return;
        if (cur.paused) {
          void cur
            .play()
            .then(() => setIsPlaying(true))
            .catch(() => {});
        }
      };

      // iOS Safari often pauses the element slightly after webkitendfullscreen fires
      tryResume();
      window.setTimeout(tryResume, 150);
      window.setTimeout(tryResume, 450);
    };

    const onFsChange = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
      if (!active) {
        resumeAfterFullscreenExit();
      }
    };

    const onWebkitBeginFs = () => {
      setIsFullscreen(true);
    };

    const onWebkitEndFs = () => {
      setIsFullscreen(false);
      resumeAfterFullscreenExit();
    };

    document.addEventListener('fullscreenchange', onFsChange);
    videos.forEach((v) => {
      v.addEventListener('webkitbeginfullscreen', onWebkitBeginFs);
      v.addEventListener('webkitendfullscreen', onWebkitEndFs);
    });
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      videos.forEach((v) => {
        v.removeEventListener('webkitbeginfullscreen', onWebkitBeginFs);
        v.removeEventListener('webkitendfullscreen', onWebkitEndFs);
      });
    };
  }, [channel?.id, activeSlot]);

  // Automatically restore audio on the first user interaction if browser auto-muted initially
  useEffect(() => {
    const restoreAudioOnGesture = () => {
      if (userMutedRef.current || !autoMutedRef.current) return;
      const video = getActiveVideo();
      if (!video) return;
      video.muted = false;
      setIsMuted(false);
      setAutoMuted(false);
    };
    window.addEventListener('pointerdown', restoreAudioOnGesture, { passive: true });
    window.addEventListener('keydown', restoreAudioOnGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', restoreAudioOnGesture);
      window.removeEventListener('keydown', restoreAudioOnGesture);
    };
  }, []);

  const togglePlay = () => {
    const video = getActiveVideo();
    if (!video) return;
    // If browser auto-muted playback, tapping the video restores sound instead of pausing
    if (!video.paused && autoMutedRef.current && !userMutedRef.current) {
      video.muted = false;
      setIsMuted(false);
      setAutoMuted(false);
      return;
    }
    if (video.paused) {
      userPausedRef.current = false;
      setAutoplayBlocked(false);
      if (!userMutedRef.current) {
        video.muted = false;
        setIsMuted(false);
        setAutoMuted(false);
      }
      void video.play().then(() => setIsPlaying(true)).catch(() => {});
    } else {
      userPausedRef.current = true;
      video.pause();
      setIsPlaying(false);
    }
  };

  const toggleMute = () => {
    const video = getActiveVideo();
    if (!video) return;
    const currentlyMuted = userMutedRef.current || video.muted;
    const nextMuted = !currentlyMuted;
    userMutedRef.current = nextMuted;
    video.muted = nextMuted;
    setIsMuted(nextMuted);
    setAutoMuted(false);
  };

  const handleVolumeChange = (nextVal: number) => {
    const video = getActiveVideo();
    setVolume(nextVal);
    if (video) {
      video.volume = nextVal;
      if (nextVal > 0 && (userMutedRef.current || isMuted || autoMuted)) {
        userMutedRef.current = false;
        video.muted = false;
        setIsMuted(false);
        setAutoMuted(false);
      }
    }
  };

  // Lock body scroll and notify parent while custom fullscreen is active
  useEffect(() => {
    onFullscreenChange?.(cssFullscreen);
    const win = window as unknown as {
      __rebinExitFullscreen?: () => boolean;
      __rebinTogglePlay?: () => void;
    };
    win.__rebinExitFullscreen = () => {
      if (cssFullscreen) {
        setCssFullscreen(false);
        setIsFullscreen(false);
        return true;
      }
      if (document.fullscreenElement) {
        void document.exitFullscreen?.().catch(() => {});
        return true;
      }
      return false;
    };
    win.__rebinTogglePlay = () => {
      togglePlay();
    };

    if (!cssFullscreen) {
      return () => {
        delete win.__rebinExitFullscreen;
        delete win.__rebinTogglePlay;
      };
    }

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    enteredFullscreenAtRef.current = Date.now();
    (document.activeElement as HTMLElement | null)?.blur?.();

    const onKeyDown = (e: KeyboardEvent) => {
      // Let the floating channel list drawer or category modal handle all keys while open
      if (isChannelListOpen) return;

      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        setCssFullscreen(false);
        setIsFullscreen(false);
      } else if ((e.key === 'Enter' || e.key === 'Select') && onOpenChannelList) {
        if (Date.now() - enteredFullscreenAtRef.current < 450) return;
        const activeEl = document.activeElement as HTMLElement | null;
        // If user is just watching fullscreen (not pressing a specific toolbar button), OK opens the channel list!
        if (!activeEl || !activeEl.closest('[data-player-controls="true"]')) {
          e.preventDefault();
          onOpenChannelList();
        }
      } else if (e.key === 'ArrowUp' && onPrevChannel) {
        e.preventDefault();
        onPrevChannel();
      } else if (e.key === 'ArrowDown' && onNextChannel) {
        e.preventDefault();
        onNextChannel();
      } else if (e.key === ' ' || e.key === 'MediaPlayPause') {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
      delete win.__rebinExitFullscreen;
      delete win.__rebinTogglePlay;
    };
  }, [cssFullscreen, isChannelListOpen, onOpenChannelList, onFullscreenChange, onPrevChannel, onNextChannel]);

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;

    // Exit custom fullscreen cleanly without touching <video> playback state
    if (cssFullscreen) {
      setCssFullscreen(false);
      setIsFullscreen(false);
      return;
    }

    // Exit native fullscreen
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {});
      return;
    }

    // Use seamless CSS fullscreen on iPhone/iPad Safari AND inside Android TV WebView
    // so playback never pauses, blanks out, or drops the custom TV remote controls.
    if (!isAndroidTvWebView && document.fullscreenEnabled && typeof el.requestFullscreen === 'function') {
      void el.requestFullscreen().catch(() => {
        setCssFullscreen(true);
        setIsFullscreen(true);
      });
    } else {
      setCssFullscreen(true);
      setIsFullscreen(true);
    }
  };

  // Allow parent (e.g., pressing OK on the already-active channel on TV) to enter fullscreen
  const lastFullscreenSignalRef = useRef(fullscreenSignal);
  useEffect(() => {
    if (fullscreenSignal !== lastFullscreenSignalRef.current) {
      lastFullscreenSignalRef.current = fullscreenSignal;
      if (channel && !cssFullscreen && !document.fullscreenElement) {
        setCssFullscreen(true);
        setIsFullscreen(true);
      }
    }
  }, [fullscreenSignal, channel, cssFullscreen]);

  const togglePip = () => {
    const video = getActiveVideo();
    if (!video || !document.pictureInPictureEnabled) return;
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => {});
    } else {
      void video.requestPictureInPicture().catch(() => {});
    }
  };

  if (!channel) {
    return (
      <div className="w-full aspect-video rounded-2xl bg-[#14151A] border border-white/10 flex flex-col items-center justify-center p-8 text-center">
        <p className="text-lg font-semibold text-[#F5F2EB]">کەناڵێک هەڵبژێرە بۆ پەخشکردن</p>
        <p className="text-sm text-[#A1A1AA] mt-2">
          بە دەستی یان بە ڕیمۆت کۆنترۆڵ (تیرەکان و Enter) کەناڵێک لە لیستەکەدا دیاری بکە.
        </p>
      </div>
    );
  }

  const activeFullscreen = cssFullscreen || isFullscreen;
  const showSatelliteBar = Boolean(showOsd || errorMsg || (!isPlaying && userPausedRef.current));

  return (
    <div
      ref={containerRef}
      onPointerMove={() => {
        if (!isAndroidTvWebView && channel) revealOsd(3200);
      }}
      onTouchStart={() => {
        if (channel) revealOsd(3200);
      }}
      className={`overflow-hidden bg-black group ${
        cssFullscreen
          ? 'fixed inset-0 z-[120] w-screen h-[100dvh] rounded-none border-0'
          : 'relative w-full aspect-video rounded-2xl border border-[#D4AF37]/25 shadow-2xl'
      }`}
    >
      <video
        ref={(el) => {
          videoRefs.current[0] = el;
        }}
        playsInline
        preload="auto"
        onClick={() => {
          if (activeFullscreen && !showOsd && isPlaying) {
            revealOsd(3200);
            return;
          }
          revealOsd(3200);
          togglePlay();
        }}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        className="w-full h-full object-contain bg-black cursor-pointer"
      />

      {/* Loading Indicator: compact floating badge during channel zapping (never blacks out the previous picture) */}
      {isLoading && !errorMsg && hasVisibleFrame && (
        <div
          className={`absolute z-30 flex items-center gap-2.5 px-3.5 py-2 rounded-full bg-black/75 border border-[#D4AF37]/40 shadow-2xl pointer-events-none ${
            cssFullscreen
              ? 'top-[calc(1rem+env(safe-area-inset-top))] right-[calc(1rem+env(safe-area-inset-right))]'
              : 'top-3 right-3'
          }`}
        >
          <div className="w-4 h-4 rounded-full border-2 border-[#D4AF37]/30 border-t-[#D4AF37] animate-spin shrink-0" />
          <span className="text-xs font-semibold text-[#F5F2EB] truncate max-w-[180px]">
            {channel.name}
          </span>
        </div>
      )}

      {/* Initial Boot Loading Indicator (only before any frame has been rendered yet) */}
      {isLoading && !errorMsg && !hasVisibleFrame && (
        <div className="absolute inset-0 z-20 bg-black/75 flex flex-col items-center justify-center gap-3 pointer-events-none">
          <div className="w-10 h-10 rounded-full border-2 border-[#D4AF37]/25 border-t-[#D4AF37] animate-spin" />
          <span className="text-sm text-[#F5F2EB]">بارکردنی پەخش...</span>
        </div>
      )}

      {/* Center Play Overlay only when explicitly paused by user or genuinely blocked by browser autoplay */}
      {!isLoading && !errorMsg && !isPlaying && (userPausedRef.current || autoplayBlocked) && (
        <button
          type="button"
          onClick={togglePlay}
          className="absolute inset-0 z-20 bg-black/45 flex flex-col items-center justify-center gap-3 group/play"
          aria-label="دەستپێکردنی پەخش"
        >
          <span className="w-16 h-16 rounded-full bg-[#D4AF37] text-[#09090B] flex items-center justify-center shadow-2xl group-hover/play:scale-105 transition-transform">
            <Play className="w-7 h-7 fill-current" />
          </span>
          <span className="text-sm font-semibold text-[#F5F2EB]">بۆ پەخشکردن لێرە دابگرە</span>
        </button>
      )}

      {/* Unmute Prompt if Autoplay Required Muting */}
      {!isLoading && !errorMsg && isPlaying && autoMuted && !isMuted && (
        <button
          type="button"
          onClick={() => {
            const v = getActiveVideo();
            if (v) {
              userMutedRef.current = false;
              v.muted = false;
              setIsMuted(false);
              setAutoMuted(false);
            }
          }}
          className={`absolute z-30 px-3.5 py-2 rounded-xl bg-[#FACC15] text-[#09090B] font-bold text-xs flex items-center gap-2 shadow-xl hover:bg-[#FDE047] transition-colors ${
            cssFullscreen
              ? 'top-[calc(1rem+env(safe-area-inset-top))] left-[calc(1rem+env(safe-area-inset-left))]'
              : 'top-3 left-3'
          }`}
        >
          <VolumeX className="w-4 h-4" />
          <span>کردنەوەی دەنگ</span>
        </button>
      )}

      {/* Error State */}
      {errorMsg && (
        <div className="absolute inset-0 z-20 bg-black/90 flex flex-col items-center justify-center p-6 text-center gap-4">
          <p dir="rtl" className="text-sm sm:text-base text-[#FCA5A5] max-w-md leading-relaxed">
            {errorMsg}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                if (modeCacheKey && channelModeCacheRef.current) {
                  channelModeCacheRef.current.delete(modeCacheKey);
                  writePersistedModeCache(channelModeCacheRef.current);
                }
                updateChannelFlags(() => ({
                  useProxy: false,
                  bypassProxy: isAndroidTvWebView,
                  forceNative: isIosDevice,
                  forceHls: isAndroidTvWebView && !isRawOnlyMpegTsOnTv,
                  forceMpegTs: isRawOnlyMpegTsOnTv,
                  hevcNativeHandOff: false,
                  disableXtreamHls: false,
                  allowAllVariants: false,
                  triedProxy: false,
                  triedHlsDirect: false,
                  triedHlsProxy: false,
                  triedMpegTsDirect: false,
                  triedMpegTsProxy: false,
                  triedNativeDirect: false,
                  triedNativeProxy: false,
                }));
                setReloadSeed((s) => s + 1);
              }}
              className="px-4 py-2.5 rounded-xl bg-[#D4AF37] text-[#09090B] font-semibold text-sm flex items-center gap-2 hover:bg-[#F5D061] transition-colors tv-focusable"
            >
              <RefreshCw className="w-4 h-4" />
              <span>هەوڵدانەوە</span>
            </button>
            {(!needsMixedContentProxy || isAndroidTvWebView) && (
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  if (modeCacheKey && channelModeCacheRef.current) {
                    channelModeCacheRef.current.delete(modeCacheKey);
                    writePersistedModeCache(channelModeCacheRef.current);
                  }
                  if (effectiveProxy) {
                    updateChannelFlags(() => ({
                      forceNative: isIosDevice,
                      forceHls: !isIosDevice,
                      forceMpegTs: false,
                      bypassProxy: isAndroidTvWebView,
                      useProxy: false,
                      triedHlsDirect: true,
                      triedHlsProxy: true,
                      triedMpegTsDirect: true,
                      triedMpegTsProxy: true,
                      triedNativeDirect: true,
                      triedNativeProxy: true,
                      triedProxy: true,
                    }));
                  } else {
                    updateChannelFlags(() => ({
                      forceNative: false,
                      forceHls: true,
                      forceMpegTs: false,
                      bypassProxy: false,
                      useProxy: true,
                      triedProxy: true,
                      triedHlsDirect: true,
                      triedHlsProxy: true,
                      triedMpegTsDirect: true,
                      triedMpegTsProxy: true,
                      triedNativeDirect: true,
                      triedNativeProxy: true,
                    }));
                  }
                }}
                className="px-4 py-2.5 rounded-xl bg-[#18181B] border border-white/15 text-[#F5F2EB] text-sm flex items-center gap-2 hover:border-[#D4AF37] transition-colors tv-focusable"
              >
                <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
                <span>{effectiveProxy ? 'پەخشی ڕاستەوخۆ' : 'بەکارهێنانی پرۆکسی سێرڤەر'}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Bottom Satellite Receiver OSD + Slim Controls */}
      <div
        className={`absolute inset-x-0 bottom-0 z-30 flex flex-col gap-2 bg-gradient-to-t from-black/80 via-black/35 to-transparent pt-8 transition-opacity duration-300 ${
          cssFullscreen
            ? 'px-5 pb-4 sm:px-7 sm:pb-5'
            : 'pb-2 px-2 sm:pb-3 sm:px-3'
        } ${
          showSatelliteBar ? 'opacity-100 visible' : 'opacity-0 invisible pointer-events-none'
        }`}
      >
        {/* Slim Player Controls Row */}
        <div data-player-controls="true" className="flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={togglePlay}
              className="min-h-[36px] min-w-[36px] sm:min-h-[38px] sm:min-w-[38px] rounded-xl bg-[#FACC15] text-[#09090B] flex items-center justify-center hover:bg-[#FDE047] transition-colors shadow-lg tv-focusable"
              aria-label={isPlaying ? 'وەستان' : 'پەخشکردن'}
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            </button>

            {onOpenChannelList && activeFullscreen && (
              <button
                type="button"
                onClick={onOpenChannelList}
                className="min-h-[36px] sm:min-h-[38px] px-3 rounded-xl bg-[#123A7A]/95 border border-[#FACC15]/70 text-white text-xs font-bold flex items-center gap-1.5 hover:bg-[#0B468C] transition-colors shadow-lg whitespace-nowrap shrink-0 tv-focusable"
                aria-label="لیستی کەناڵەکان"
              >
                <List className="w-4 h-4 text-[#FACC15]" />
                <span>لیستی کەناڵەکان</span>
              </button>
            )}

            {onPrevChannel && (
              <button
                type="button"
                onClick={onPrevChannel}
                className="min-h-[36px] min-w-[36px] sm:min-h-[38px] sm:min-w-[38px] rounded-xl bg-black/65 border border-white/15 text-[#F5F2EB] flex items-center justify-center hover:bg-black/85 transition-colors tv-focusable"
                aria-label="کەناڵی پێشوو"
                title="کەناڵی پێشوو"
              >
                <ChevronUp className="w-4 h-4" />
              </button>
            )}

            {onNextChannel && (
              <button
                type="button"
                onClick={onNextChannel}
                className="min-h-[36px] min-w-[36px] sm:min-h-[38px] sm:min-w-[38px] rounded-xl bg-black/65 border border-white/15 text-[#F5F2EB] flex items-center justify-center hover:bg-black/85 transition-colors tv-focusable"
                aria-label="کەناڵی دواتر"
                title="کەناڵی دواتر"
              >
                <ChevronDown className="w-4 h-4" />
              </button>
            )}

            <div className="hidden sm:flex items-center gap-2 mr-1">
              <button
                type="button"
                onClick={toggleMute}
                className="min-h-[38px] min-w-[38px] rounded-xl bg-black/65 border border-white/15 text-[#F5F2EB] flex items-center justify-center hover:bg-black/85 transition-colors tv-focusable"
                aria-label={isMuted ? 'کردنەوەی دەنگ' : 'بێدەنگکردن'}
              >
                {isMuted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              {!compact && (
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={isMuted ? 0 : volume}
                  onChange={(e) => handleVolumeChange(Number(e.target.value))}
                  className="w-20 accent-[#FACC15] cursor-pointer"
                  aria-label="ئاستی دەنگ"
                />
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              disabled={needsMixedContentProxy && !isAndroidTvWebView}
              onClick={() => {
                setErrorMsg(null);
                if (modeCacheKey && channelModeCacheRef.current) {
                  channelModeCacheRef.current.delete(modeCacheKey);
                  writePersistedModeCache(channelModeCacheRef.current);
                }
                if (effectiveProxy) {
                  if (isAndroidTvWebView) {
                    updateChannelFlags(() => ({
                      forceNative: false,
                      forceHls: true,
                      bypassProxy: true,
                      useProxy: false,
                      triedHlsDirect: true,
                      triedHlsProxy: true,
                      triedNativeDirect: true,
                      triedNativeProxy: true,
                      triedProxy: true,
                    }));
                  } else {
                    updateChannelFlags(() => ({
                      forceNative: isIosDevice,
                      forceHls: !isIosDevice,
                      bypassProxy: false,
                      useProxy: false,
                      triedHlsDirect: true,
                      triedHlsProxy: true,
                      triedNativeDirect: true,
                      triedNativeProxy: true,
                      triedProxy: true,
                    }));
                  }
                } else {
                  updateChannelFlags(() => ({
                    forceNative: false,
                    forceHls: true,
                    bypassProxy: false,
                    useProxy: true,
                    triedProxy: true,
                    triedHlsDirect: true,
                    triedHlsProxy: true,
                    triedNativeDirect: true,
                    triedNativeProxy: true,
                  }));
                }
              }}
              className={`hidden md:flex items-center gap-1.5 px-3 min-h-[36px] rounded-xl text-xs font-medium border transition-colors whitespace-nowrap shrink-0 tv-focusable ${
                effectiveProxy
                  ? 'bg-[#FACC15]/20 border-[#FACC15]/50 text-[#FDE047]'
                  : 'bg-black/65 border-white/15 text-[#E4E4E7] hover:bg-black/85'
              } ${needsMixedContentProxy && !isAndroidTvWebView ? 'opacity-80 cursor-default' : ''}`}
              title={
                needsMixedContentProxy && !isAndroidTvWebView
                  ? 'لینکەکانی HTTP لەسەر HTTPS بە خۆکاری بە پرۆکسی کاردەکەن'
                  : 'گۆڕینی دۆخی پەخشی HTTP/HTTPS'
              }
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{effectiveProxy ? 'پرۆکسی چالاکە' : 'پەخشی خێرا'}</span>
            </button>

            <button
              type="button"
              onClick={togglePip}
              className="hidden sm:flex min-h-[38px] min-w-[38px] rounded-xl bg-black/65 border border-white/15 text-[#F5F2EB] items-center justify-center hover:bg-black/85 transition-colors tv-focusable"
              aria-label="وێنە لەناو وێنە"
              title="وێنە لەناو وێنە"
            >
              <PictureInPicture2 className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              className="min-h-[36px] min-w-[36px] sm:min-h-[38px] sm:min-w-[38px] rounded-xl bg-black/65 border border-white/15 text-[#F5F2EB] flex items-center justify-center hover:bg-black/85 transition-colors tv-focusable"
              aria-label={isFullscreen ? 'دەرچوون لە پڕشاشە' : 'پڕشاشە'}
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Classic Luxury Satellite Receiver Info Bar */}
        <SatelliteInfoBar
          channel={channel}
          meta={streamMeta}
          compact={!activeFullscreen}
        />
      </div>
    </div>
  );
}
