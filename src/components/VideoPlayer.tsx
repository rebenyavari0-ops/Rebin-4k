import { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  ChevronDown,
  ChevronUp,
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
import { ChannelLogo } from './ChannelLogo.tsx';

interface VideoPlayerProps {
  channel: Channel | null;
  isFavorite?: boolean;
  onToggleFavorite?: (channelId: string) => void;
  onPrevChannel?: () => void;
  onNextChannel?: () => void;
  onFullscreenChange?: (isFullscreen: boolean) => void;
  fullscreenSignal?: number;
  compact?: boolean;
}

function toXtreamHlsUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

    // Convert ?output=ts / ?output=mpegts / ?type=ts query params to HLS
    const outputParam = parsed.searchParams.get('output')?.toLowerCase();
    const typeParam = parsed.searchParams.get('type')?.toLowerCase();
    if (outputParam === 'ts' || outputParam === 'mpegts' || typeParam === 'ts') {
      if (outputParam) parsed.searchParams.set('output', 'm3u8');
      if (typeParam) parsed.searchParams.set('type', 'm3u8_plus');
      return parsed.href;
    }

    const p = parsed.pathname;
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

export function VideoPlayer({
  channel,
  isFavorite,
  onToggleFavorite,
  onPrevChannel,
  onNextChannel,
  onFullscreenChange,
  fullscreenSignal = 0,
  compact = false,
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const volumeRef = useRef(0.85);
  const userMutedRef = useRef(false);
  const userPausedRef = useRef(false);
  const autoMutedRef = useRef(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [autoMuted, setAutoMuted] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [cssFullscreen, setCssFullscreen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const isAndroidTvWebView =
    typeof navigator !== 'undefined' && navigator.userAgent.includes('Rebin4K-AndroidTV');
  const isIosDevice =
    typeof navigator !== 'undefined' &&
    (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

  // Remember the fastest working playback mode per channel during the session so switching back is instant
  const channelModeCacheRef = useRef<
    Map<string, 'native-direct' | 'native-proxy' | 'hls-direct' | 'hls-proxy'>
  >(new Map());

  const [channelFlags, setChannelFlags] = useState<{
    id: string;
    useProxy: boolean;
    bypassProxy: boolean;
    forceNative: boolean;
    forceHls: boolean;
    disableXtreamHls: boolean;
    triedProxy: boolean;
    triedNativeDirect: boolean;
    triedNativeProxy: boolean;
  }>({
    id: '',
    useProxy: false,
    bypassProxy: false,
    forceNative: false,
    forceHls: false,
    disableXtreamHls: false,
    triedProxy: false,
    triedNativeDirect: false,
    triedNativeProxy: false,
  });
  const [reloadSeed, setReloadSeed] = useState(0);
  const [showOsd, setShowOsd] = useState(false);

  const activeChannelId = channel?.id || '';
  const cachedMode = activeChannelId ? channelModeCacheRef.current.get(activeChannelId) : undefined;

  const defaultFlags = {
    id: activeChannelId,
    useProxy: cachedMode === 'native-proxy' || cachedMode === 'hls-proxy',
    bypassProxy: cachedMode === 'native-direct' || (!cachedMode && isAndroidTvWebView),
    forceNative:
      cachedMode === 'native-direct' ||
      cachedMode === 'native-proxy' ||
      (!cachedMode && (isAndroidTvWebView || isIosDevice)),
    forceHls: cachedMode === 'hls-direct' || cachedMode === 'hls-proxy',
    disableXtreamHls: false,
    triedProxy: cachedMode === 'hls-proxy',
    triedNativeDirect: cachedMode === 'native-direct',
    triedNativeProxy: cachedMode === 'native-proxy',
  };
  const currentFlags = channelFlags.id === activeChannelId ? channelFlags : defaultFlags;
  const {
    useProxy,
    bypassProxy,
    forceNative,
    forceHls,
    disableXtreamHls,
    triedProxy,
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

  const originalStreamUrl = channel?.stream_url?.trim() || '';
  const xtreamHlsCandidate = useMemo(() => toXtreamHlsUrl(originalStreamUrl), [originalStreamUrl]);
  const rawStreamUrl = !disableXtreamHls && xtreamHlsCandidate ? xtreamHlsCandidate : originalStreamUrl;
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
      return `/api/stream-proxy?url=${encodeURIComponent(rawStreamUrl)}`;
    }
    return rawStreamUrl;
  }, [rawStreamUrl, effectiveProxy]);

  useEffect(() => {
    setErrorMsg(null);
    userPausedRef.current = false;
    // Try playing each newly selected channel with sound unless user manually muted
    if (!userMutedRef.current) {
      setIsMuted(false);
      setAutoMuted(false);
    }
    if (channel) {
      setShowOsd(true);
      const t = window.setTimeout(() => setShowOsd(false), 3200);
      return () => window.clearTimeout(t);
    }
  }, [channel?.id]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !channel || !resolvedUrl) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    if (isImageLink) {
      setIsLoading(false);
      setIsPlaying(false);
      setErrorMsg('ئەم لینکەی دانراوە وێنەیە (لۆگۆ) نەک لینکی پەخشی ڤیدیۆ. تکایە لینکی .m3u8 لە پانێڵی ئەدمین دابنێ.');
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);

    const attemptPlay = () => {
      video.volume = volumeRef.current;
      video.muted = userMutedRef.current;
      void video
        .play()
        .then(() => {
          setIsPlaying(true);
          setAutoMuted(false);
          setIsMuted(userMutedRef.current);
        })
        .catch(() => {
          // Temporary muted autoplay only if browser strictly blocks sound;
          // never mark userMutedRef so subsequent taps/channels restore sound automatically.
          if (!userMutedRef.current) {
            video.muted = true;
            setAutoMuted(true);
            void video
              .play()
              .then(() => setIsPlaying(true))
              .catch(() => {
                setIsPlaying(false);
              });
          } else {
            setIsPlaying(false);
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
      rawStreamUrl.toLowerCase().includes('type=m3u8');

    const canNativeHls =
      isAndroidTvWebView || isIosDevice || video.canPlayType('application/vnd.apple.mpegurl') !== '';

    const shouldUseHlsJs =
      (forceHls || (!forceNative && !(isAndroidTvWebView || isIosDevice))) &&
      !isDirectVideoExt &&
      (hasM3u8Indicator || channel.stream_type === 'live') &&
      Hls.isSupported();

    const recordWorkingMode = () => {
      if (!activeChannelId) return;
      const mode = shouldUseHlsJs
        ? effectiveProxy
          ? 'hls-proxy'
          : 'hls-direct'
        : effectiveProxy
          ? 'native-proxy'
          : 'native-direct';
      channelModeCacheRef.current.set(activeChannelId, mode);
    };

    const buildErrorMessage = (statusCode?: number): string => {
      if (effectiveProxy && statusCode === 404) {
        return 'پرۆکسی پەخش لەسەر سێرڤەر هێشتا چالاک نەکراوە. تکایە لە AI Studio دوگمەی GitHub Sync دابگرە تا لینکەکانی HTTP و کەناڵە داخراوەکان کاربکەن.';
      }
      if (statusCode === 429) {
        return 'سێرڤەری ئەم کەناڵە قەرەباڵغە یان سنووری هێڵی پڕ بووە (کۆدی 429). کەمێکی تر هەوڵبدەرەوە.';
      }
      if (statusCode === 403 || statusCode === 401) {
        return 'سێرڤەری ئەم کەناڵە ڕێگە بە پەخش لە وێبگەڕ نادات (کۆدی ' + statusCode + ').';
      }
      if (statusCode && statusCode >= 400) {
        return 'ئەم کەناڵە لە سەرچاوەکەوە لەکارکەوتووە یان لینکەکە بەسەرچووە (کۆدی ' + statusCode + ').';
      }
      return 'کێشە لە پەخشی ئەم کەناڵەدا هەیە. دەتوانیت هەوڵبدەیتەوە یان دۆخی پرۆکسی تاقی بکەیتەوە.';
    };

    const canPlayNativeHls = canNativeHls;

    const tryNativeFallback = (): boolean => {
      // On Android TV WebView, try direct native <video src="..."> first so Android's
      // hardware MediaCodec decodes HEVC/H.265/1080p50 directly from the TV's own IP.
      if (isAndroidTvWebView && !triedNativeDirect) {
        updateChannelFlags(() => ({
          forceNative: true,
          forceHls: false,
          bypassProxy: true,
          useProxy: false,
          triedNativeDirect: true,
        }));
        return true;
      }
      if (!isAndroidTvWebView && canPlayNativeHls && !needsMixedContentProxy && !triedNativeDirect) {
        updateChannelFlags(() => ({
          forceNative: true,
          forceHls: false,
          useProxy: false,
          triedNativeDirect: true,
        }));
        return true;
      }
      if (canPlayNativeHls && !triedNativeProxy) {
        updateChannelFlags(() => ({
          forceNative: true,
          forceHls: false,
          bypassProxy: false,
          useProxy: true,
          triedNativeProxy: true,
        }));
        return true;
      }
      return false;
    };

    const tryHlsFallback = (): boolean => {
      if (!Hls.isSupported() || isDirectVideoExt) return false;
      // On TV / iPhone, if native direct fails (e.g. UA blocked or CORS/format quirk),
      // jump straight to hls.js via fast proxy (which uses Chrome/VLC UA + playlist cache).
      if (!triedProxy) {
        updateChannelFlags(() => ({
          forceNative: false,
          forceHls: true,
          bypassProxy: false,
          useProxy: true,
          triedProxy: true,
        }));
        return true;
      }
      return false;
    };

    if (shouldUseHlsJs) {
      let mediaRecoveryAttempts = 0;
      let networkRetryAttempts = 0;

      // Fast startup + crisp adaptive HD/4K upgrade.
      // Disable Web Worker inside Android TV WebView to prevent worker crashes/freezes on low-RAM TVs.
      const hls = new Hls({
        enableWorker: !isAndroidTvWebView,
        enableSoftwareAES: true,
        lowLatencyMode: false,
        startLevel: -1,
        startFragPrefetch: true,
        capLevelToPlayerSize: false,
        abrEwmaDefaultEstimate: isAndroidTvWebView ? 6000000 : 4000000,
        abrBandWidthFactor: 0.95,
        abrBandWidthUpFactor: 0.9,
        maxBufferLength: isAndroidTvWebView ? 10 : 12,
        maxMaxBufferLength: isAndroidTvWebView ? 20 : 24,
        maxBufferSize: isAndroidTvWebView ? 24 * 1000 * 1000 : 60 * 1000 * 1000,
        backBufferLength: isAndroidTvWebView ? 10 : 15,
        manifestLoadingTimeOut: 4500,
        manifestLoadingMaxRetry: 1,
        manifestLoadingRetryDelay: 250,
        levelLoadingTimeOut: 4500,
        levelLoadingMaxRetry: 0,
        levelLoadingRetryDelay: 250,
        fragLoadingTimeOut: 7000,
        fragLoadingMaxRetry: 2,
        fragLoadingRetryDelay: 300,
      });
      hlsRef.current = hls;
      hls.loadSource(resolvedUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        if (data.levels && data.levels.length > 1) {
          let bestIdx = 0;
          let bestScore = -1;
          data.levels.forEach((lvl, idx) => {
            const pixels = (lvl.width || 0) * (lvl.height || 0);
            const score = pixels > 0 ? pixels * 1000000 + (lvl.bitrate || 0) : lvl.bitrate || 0;
            if (score > bestScore) {
              bestScore = score;
              bestIdx = idx;
            }
          });
          const best = data.levels[bestIdx];
          const isUltraHeavy = (best?.height || 0) > 1080 || (best?.bitrate || 0) > 6500000;
          // Start immediately on crisp HD/1080p when reasonably sized;
          // for ultra-heavy 4K streams, open fast and upgrade straight to 4K on the next chunk.
          if (!isUltraHeavy) {
            hls.startLevel = bestIdx;
          }
          hls.nextLevel = bestIdx;
        }
        setIsLoading(false);
        recordWorkingMode();
        attemptPlay();
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;

        const statusCode = data.response?.code;

        // Incompatible codec (e.g., HEVC / hvc1 / hev1 on Android TV WebView MSE):
        // jump straight to native hardware <video> decoder instead of looping MSE recovery.
        if (data.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR) {
          if (tryNativeFallback()) return;
          setIsLoading(false);
          setErrorMsg('فۆرمات یان کۆدێکی دەنگ/وێنەی ئەم کەناڵە لەم تیڤییەدا پشتگیری ناکرێت.');
          return;
        }

        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (!effectiveProxy && !triedProxy) {
            updateChannelFlags(() => ({ useProxy: true, bypassProxy: false, triedProxy: true }));
            return;
          }
          if (!disableXtreamHls && xtreamHlsCandidate && statusCode === 404) {
            updateChannelFlags(() => ({ disableXtreamHls: true }));
            return;
          }
          if (
            statusCode !== 404 &&
            statusCode !== 400 &&
            statusCode !== 401 &&
            statusCode !== 403 &&
            statusCode !== 429 &&
            networkRetryAttempts < 1
          ) {
            networkRetryAttempts += 1;
            hls.startLoad();
            return;
          }
          // On Android TV WebView, if the cloud proxy failed (e.g. datacenter IP blocked / 403 / 429 / 502),
          // fall back to direct native <video> straight from the TV's own Wi-Fi/ISP IP.
          if (tryNativeFallback()) return;
          setIsLoading(false);
          setErrorMsg(buildErrorMessage(statusCode));
          return;
        }

        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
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
          // Always allow native hardware <video> fallback even for .m3u8 URLs
          if (tryNativeFallback()) return;
          setIsLoading(false);
          setErrorMsg('فۆرمات یان کۆدێکی دەنگ/وێنەی ئەم کەناڵە لەم وێبگەڕەدا پشتگیری ناکرێت.');
          return;
        }

        // Manifest parsing error or unsupported stream -> try original URL or native hardware decoder
        if (!disableXtreamHls && xtreamHlsCandidate && statusCode !== 404) {
          updateChannelFlags(() => ({ disableXtreamHls: true }));
          return;
        }
        if (tryNativeFallback()) return;

        setIsLoading(false);
        setErrorMsg(buildErrorMessage(statusCode));
      });

      return () => {
        hls.destroy();
        hlsRef.current = null;
      };
    }

    // Native HLS (iOS Safari / Android TV WebView hardware MediaCodec) or direct MP4/WebM/OGG/MOV
    video.src = resolvedUrl;
    video.load();

    let settled = false;
    let fallbackTriggered = false;

    const clearWatchdog = () => {
      if (watchdogTimer) {
        window.clearTimeout(watchdogTimer);
        watchdogTimer = 0;
      }
    };

    const advanceNativeFallback = () => {
      if (fallbackTriggered) return;
      fallbackTriggered = true;
      clearWatchdog();

      // 1. If direct native failed on TV/iOS (e.g. UA blocked or server prefers HLS proxy),
      //    try hls.js via fast proxy immediately (handles Chrome/VLC UA + playlist caching).
      if (!effectiveProxy && tryHlsFallback()) return;
      // 2. Try switching between direct native and proxied native at most once each
      if (!effectiveProxy && !triedNativeProxy && canPlayNativeHls) {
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
      if (effectiveProxy && isAndroidTvWebView && !triedNativeDirect) {
        updateChannelFlags(() => ({
          forceNative: true,
          forceHls: false,
          bypassProxy: true,
          useProxy: false,
          triedNativeDirect: true,
        }));
        return;
      }
      if (!disableXtreamHls && xtreamHlsCandidate) {
        updateChannelFlags(() => ({
          disableXtreamHls: true,
          forceNative: isAndroidTvWebView || isIosDevice,
          forceHls: false,
          bypassProxy: isAndroidTvWebView,
          useProxy: false,
          triedNativeDirect: false,
          triedNativeProxy: false,
          triedProxy: false,
        }));
        return;
      }
      setIsLoading(false);
      setErrorMsg(
        needsMixedContentProxy
          ? 'ئەم کەناڵەی HTTP لە سەرچاوەکەوە لەکارکەوتووە یان پێویستی بە پرۆکسی سێرڤەرە.'
          : 'ئەم فۆرماتە یان بەستەرە لەم ئامێرەدا کارناکات.'
      );
    };

    // Fast 4.5s startup watchdog so silent hangs on Android TV / iOS fall back instead of spinning forever
    let watchdogTimer = window.setTimeout(() => {
      if (!settled && video.readyState < 2) {
        advanceNativeFallback();
      }
    }, 4500);

    const handleReady = () => {
      settled = true;
      clearWatchdog();
      setIsLoading(false);
      recordWorkingMode();
      attemptPlay();
    };
    const handlePlaying = () => {
      settled = true;
      clearWatchdog();
      setIsLoading(false);
      setIsPlaying(true);
      recordWorkingMode();
    };
    const handleError = () => {
      advanceNativeFallback();
    };

    video.addEventListener('loadedmetadata', handleReady);
    video.addEventListener('loadeddata', handleReady);
    video.addEventListener('canplay', handleReady);
    video.addEventListener('playing', handlePlaying);
    video.addEventListener('error', handleError);
    return () => {
      clearWatchdog();
      video.removeEventListener('loadedmetadata', handleReady);
      video.removeEventListener('loadeddata', handleReady);
      video.removeEventListener('canplay', handleReady);
      video.removeEventListener('playing', handlePlaying);
      video.removeEventListener('error', handleError);
      video.removeAttribute('src');
      video.load();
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
    disableXtreamHls,
    triedProxy,
    triedNativeDirect,
    triedNativeProxy,
    isAndroidTvWebView,
    isIosDevice,
    xtreamHlsCandidate,
    isImageLink,
    reloadSeed,
  ]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const resumeAfterFullscreenExit = () => {
      if (userPausedRef.current) return;
      video.muted = userMutedRef.current;
      setIsMuted(userMutedRef.current);
      if (!userMutedRef.current) setAutoMuted(false);

      const tryResume = () => {
        if (!videoRef.current || userPausedRef.current) return;
        if (videoRef.current.paused) {
          void videoRef.current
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
    video.addEventListener('webkitbeginfullscreen', onWebkitBeginFs);
    video.addEventListener('webkitendfullscreen', onWebkitEndFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      video.removeEventListener('webkitbeginfullscreen', onWebkitBeginFs);
      video.removeEventListener('webkitendfullscreen', onWebkitEndFs);
    };
  }, [channel?.id]);

  // Automatically restore audio on the first user interaction if browser auto-muted initially
  useEffect(() => {
    const restoreAudioOnGesture = () => {
      if (userMutedRef.current || !autoMutedRef.current) return;
      const video = videoRef.current;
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
    const video = videoRef.current;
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
    const video = videoRef.current;
    if (!video) return;
    const currentlyMuted = userMutedRef.current || video.muted;
    const nextMuted = !currentlyMuted;
    userMutedRef.current = nextMuted;
    video.muted = nextMuted;
    setIsMuted(nextMuted);
    setAutoMuted(false);
  };

  const handleVolumeChange = (nextVal: number) => {
    const video = videoRef.current;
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

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        setCssFullscreen(false);
        setIsFullscreen(false);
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
  }, [cssFullscreen, onFullscreenChange, onPrevChannel, onNextChannel]);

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
    const video = videoRef.current;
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

  return (
    <div
      ref={containerRef}
      className={`overflow-hidden bg-black group ${
        cssFullscreen
          ? 'fixed inset-0 z-[120] w-screen h-[100dvh] rounded-none border-0'
          : 'relative w-full aspect-video rounded-2xl border border-[#D4AF37]/25 shadow-2xl'
      }`}
    >
      <video
        ref={videoRef}
        playsInline
        preload="auto"
        onClick={togglePlay}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        className="w-full h-full object-contain bg-black cursor-pointer"
      />

      {/* OSD Channel Banner on Switch */}
      <div
        className={`pointer-events-none absolute top-4 right-4 left-4 flex items-center justify-between transition-opacity duration-300 ${
          cssFullscreen
            ? 'pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]'
            : ''
        } ${
          showOsd || cssFullscreen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
        }`}
      >
        <div className="flex items-center gap-3 bg-black/75 backdrop-blur-md border border-[#D4AF37]/30 rounded-xl px-4 py-2.5">
          <ChannelLogo src={channel.logo_url} name={channel.name} size="sm" />
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-[#D4AF37] font-mono-nums">
              <span>#{String(channel.number).padStart(2, '0')}</span>
              <span aria-hidden="true">·</span>
              <span>{channel.quality}</span>
              {channel.stream_url.startsWith('http://') && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>HTTP</span>
                </>
              )}
            </div>
            <h3 className="text-sm sm:text-base font-bold text-[#F5F2EB] truncate max-w-[220px] sm:max-w-xs">
              {channel.name}
            </h3>
          </div>
        </div>
      </div>

      {/* Loading Indicator */}
      {isLoading && !errorMsg && (
        <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center gap-3 pointer-events-none">
          <div className="w-10 h-10 rounded-full border-2 border-[#D4AF37]/25 border-t-[#D4AF37] animate-spin" />
          <span className="text-sm text-[#F5F2EB]">بارکردنی پەخش...</span>
        </div>
      )}

      {/* Center Play Overlay if Paused / Autoplay Blocked */}
      {!isLoading && !errorMsg && !isPlaying && (
        <button
          type="button"
          onClick={togglePlay}
          className="absolute inset-0 bg-black/45 flex flex-col items-center justify-center gap-3 group/play"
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
            const v = videoRef.current;
            if (v) {
              userMutedRef.current = false;
              v.muted = false;
              setIsMuted(false);
              setAutoMuted(false);
            }
          }}
          className={`absolute px-3.5 py-2 rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-xs flex items-center gap-2 shadow-xl hover:bg-[#F5D061] transition-colors ${
            cssFullscreen
              ? 'bottom-[calc(4.5rem+env(safe-area-inset-bottom))] left-[calc(1rem+env(safe-area-inset-left))]'
              : 'bottom-16 left-4'
          }`}
        >
          <VolumeX className="w-4 h-4" />
          <span>کردنەوەی دەنگ</span>
        </button>
      )}

      {/* Error State */}
      {errorMsg && (
        <div className="absolute inset-0 bg-black/85 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center gap-4">
          <p className="text-sm sm:text-base text-[#FCA5A5] max-w-md">{errorMsg}</p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                if (activeChannelId) channelModeCacheRef.current.delete(activeChannelId);
                updateChannelFlags(() => ({
                  useProxy: false,
                  bypassProxy: isAndroidTvWebView,
                  forceNative: isAndroidTvWebView || isIosDevice,
                  forceHls: false,
                  disableXtreamHls: false,
                  triedProxy: false,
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
                  if (activeChannelId) channelModeCacheRef.current.delete(activeChannelId);
                  if (effectiveProxy) {
                    updateChannelFlags(() => ({
                      forceNative: isAndroidTvWebView || isIosDevice,
                      forceHls: !(isAndroidTvWebView || isIosDevice),
                      bypassProxy: isAndroidTvWebView,
                      useProxy: false,
                      triedNativeDirect: true,
                      triedNativeProxy: true,
                      triedProxy: true,
                    }));
                  } else {
                    updateChannelFlags(() => ({
                      forceNative: false,
                      forceHls: true,
                      bypassProxy: false,
                      useProxy: true,
                      triedProxy: true,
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

      {/* Bottom Luxury Scrim Controls */}
      <div
        className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/65 to-transparent pt-10 flex items-center justify-between gap-3 transition-opacity duration-200 ${
          cssFullscreen
            ? 'pb-[calc(0.75rem+env(safe-area-inset-bottom))] pl-[calc(1rem+env(safe-area-inset-left))] pr-[calc(1rem+env(safe-area-inset-right))]'
            : 'pb-3 px-4'
        }`}
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            className="min-h-[40px] min-w-[40px] rounded-xl bg-[#D4AF37] text-[#09090B] flex items-center justify-center hover:bg-[#F5D061] transition-colors tv-focusable"
            aria-label={isPlaying ? 'وەستان' : 'پەخشکردن'}
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
          </button>

          {onPrevChannel && (
            <button
              type="button"
              onClick={onPrevChannel}
              className="min-h-[40px] min-w-[40px] rounded-xl bg-white/10 text-[#F5F2EB] flex items-center justify-center hover:bg-white/20 transition-colors tv-focusable"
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
              className="min-h-[40px] min-w-[40px] rounded-xl bg-white/10 text-[#F5F2EB] flex items-center justify-center hover:bg-white/20 transition-colors tv-focusable"
              aria-label="کەناڵی دواتر"
              title="کەناڵی دواتر"
            >
              <ChevronDown className="w-4 h-4" />
            </button>
          )}

          <div className="hidden sm:flex items-center gap-2 mr-2">
            <button
              type="button"
              onClick={toggleMute}
              className="min-h-[40px] min-w-[40px] rounded-xl bg-white/10 text-[#F5F2EB] flex items-center justify-center hover:bg-white/20 transition-colors tv-focusable"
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
                className="w-20 accent-[#D4AF37] cursor-pointer"
                aria-label="ئاستی دەنگ"
              />
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={needsMixedContentProxy && !isAndroidTvWebView}
            onClick={() => {
              setErrorMsg(null);
              if (activeChannelId) channelModeCacheRef.current.delete(activeChannelId);
              if (effectiveProxy) {
                if (isAndroidTvWebView) {
                  updateChannelFlags(() => ({
                    forceNative: true,
                    forceHls: false,
                    bypassProxy: true,
                    useProxy: false,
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
                  triedNativeDirect: true,
                  triedNativeProxy: true,
                }));
              }
            }}
            className={`hidden md:flex items-center gap-1.5 px-3 min-h-[38px] rounded-xl text-xs font-medium border transition-colors whitespace-nowrap shrink-0 tv-focusable ${
              effectiveProxy
                ? 'bg-[#D4AF37]/20 border-[#D4AF37]/50 text-[#F5D061]'
                : 'bg-white/10 border-white/10 text-[#E4E4E7] hover:bg-white/20'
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
            className="hidden sm:flex min-h-[40px] min-w-[40px] rounded-xl bg-white/10 text-[#F5F2EB] items-center justify-center hover:bg-white/20 transition-colors tv-focusable"
            aria-label="وێنە لەناو وێنە"
            title="وێنە لەناو وێنە"
          >
            <PictureInPicture2 className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            className="min-h-[40px] min-w-[40px] rounded-xl bg-white/10 text-[#F5F2EB] flex items-center justify-center hover:bg-white/20 transition-colors tv-focusable"
            aria-label={isFullscreen ? 'دەرچوون لە پڕشاشە' : 'پڕشاشە'}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}
