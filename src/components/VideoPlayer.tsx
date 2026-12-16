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
  Star,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { Channel } from '../types.ts';
import { ChannelLogo } from './ChannelLogo.tsx';

interface VideoPlayerProps {
  channel: Channel | null;
  isFavorite: boolean;
  onToggleFavorite: (channelId: string) => void;
  onPrevChannel?: () => void;
  onNextChannel?: () => void;
  compact?: boolean;
}

export function VideoPlayer({
  channel,
  isFavorite,
  onToggleFavorite,
  onPrevChannel,
  onNextChannel,
  compact = false,
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [autoMuted, setAutoMuted] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [useProxy, setUseProxy] = useState(false);
  const [reloadSeed, setReloadSeed] = useState(0);
  const [showOsd, setShowOsd] = useState(false);

  const resolvedUrl = useMemo(() => {
    if (!channel?.stream_url) return '';
    const raw = channel.stream_url.trim();
    const needsMixedContentProxy =
      typeof window !== 'undefined' &&
      window.location.protocol === 'https:' &&
      raw.startsWith('http://');
    if (useProxy || needsMixedContentProxy) {
      return `/api/stream-proxy?url=${encodeURIComponent(raw)}`;
    }
    return raw;
  }, [channel?.stream_url, useProxy]);

  useEffect(() => {
    setUseProxy(false);
    setErrorMsg(null);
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

    setIsLoading(true);
    setErrorMsg(null);

    const attemptPlay = () => {
      video.volume = volume;
      video.muted = isMuted;
      void video
        .play()
        .then(() => {
          setIsPlaying(true);
          setAutoMuted(false);
        })
        .catch(() => {
          // Fallback to muted autoplay if browser blocks sound autoplay
          video.muted = true;
          setIsMuted(true);
          setAutoMuted(true);
          void video
            .play()
            .then(() => setIsPlaying(true))
            .catch(() => {
              setIsPlaying(false);
            });
        });
    };

    const isHlsSource =
      resolvedUrl.toLowerCase().includes('.m3u8') ||
      channel.stream_url.toLowerCase().includes('.m3u8') ||
      channel.stream_type === 'live';

    if (isHlsSource && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
        backBufferLength: 30,
      });
      hlsRef.current = hls;
      hls.loadSource(resolvedUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setIsLoading(false);
        attemptPlay();
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          if (!useProxy && data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            setUseProxy(true);
            return;
          }
          setIsLoading(false);
          setErrorMsg('کێشە لە پەخشی ئەم کەناڵەدا هەیە. دەتوانیت هەوڵبدەیتەوە یان پرۆکسی چالاک بکەیت.');
        }
      });

      return () => {
        hls.destroy();
        hlsRef.current = null;
      };
    }

    // Native HLS (Safari/iOS) or direct MP4/WebM
    video.src = resolvedUrl;

    const handleCanPlay = () => {
      setIsLoading(false);
      attemptPlay();
    };
    const handleError = () => {
      if (!useProxy) {
        setUseProxy(true);
        return;
      }
      setIsLoading(false);
      setErrorMsg('ئەم فۆرماتە یان بەستەرە لە وێبگەڕدا کارناکات.');
    };

    video.addEventListener('canplay', handleCanPlay);
    video.addEventListener('error', handleError);
    return () => {
      video.removeEventListener('canplay', handleCanPlay);
      video.removeEventListener('error', handleError);
      video.removeAttribute('src');
      video.load();
    };
  }, [channel?.id, resolvedUrl, reloadSeed]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play().then(() => setIsPlaying(true)).catch(() => {});
    } else {
      video.pause();
      setIsPlaying(false);
    }
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    const nextMuted = !isMuted;
    video.muted = nextMuted;
    setIsMuted(nextMuted);
  };

  const handleVolumeChange = (nextVal: number) => {
    const video = videoRef.current;
    setVolume(nextVal);
    if (video) {
      video.volume = nextVal;
      if (nextVal > 0 && isMuted) {
        video.muted = false;
        setIsMuted(false);
      }
    }
  };

  const toggleFullscreen = () => {
    const el = containerRef.current;
    const video = videoRef.current as
      | (HTMLVideoElement & {
          webkitEnterFullscreen?: () => void;
          webkitExitFullscreen?: () => void;
        })
      | null;
    if (!el) return;
    if (!document.fullscreenElement) {
      if (el.requestFullscreen) {
        void el.requestFullscreen().catch(() => {
          video?.webkitEnterFullscreen?.();
        });
      } else {
        video?.webkitEnterFullscreen?.();
      }
    } else {
      void document.exitFullscreen?.().catch(() => {});
    }
  };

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
      className="relative w-full aspect-video rounded-2xl overflow-hidden bg-black border border-[#D4AF37]/25 shadow-2xl group"
    >
      <video
        ref={videoRef}
        playsInline
        onClick={togglePlay}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        className="w-full h-full object-contain bg-black cursor-pointer"
      />

      {/* OSD Channel Banner on Switch */}
      <div
        className={`pointer-events-none absolute top-4 right-4 left-4 flex items-center justify-between transition-opacity duration-300 ${
          showOsd ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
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

        <button
          type="button"
          onClick={() => onToggleFavorite(channel.id)}
          className="pointer-events-auto min-h-[44px] min-w-[44px] rounded-xl bg-black/75 backdrop-blur-md border border-white/15 flex items-center justify-center text-[#F5F2EB] hover:border-[#D4AF37] transition-colors tv-focusable"
          aria-label={isFavorite ? 'لابردن لە پەسەندکراوەکان' : 'زیادکردن بۆ پەسەندکراوەکان'}
        >
          <Star className={`w-5 h-5 ${isFavorite ? 'fill-[#D4AF37] text-[#D4AF37]' : 'text-[#A1A1AA]'}`} />
        </button>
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
      {!isLoading && !errorMsg && isPlaying && autoMuted && isMuted && (
        <button
          type="button"
          onClick={() => {
            const v = videoRef.current;
            if (v) {
              v.muted = false;
              setIsMuted(false);
              setAutoMuted(false);
            }
          }}
          className="absolute bottom-16 left-4 px-3.5 py-2 rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-xs flex items-center gap-2 shadow-xl hover:bg-[#F5D061] transition-colors"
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
                setReloadSeed((s) => s + 1);
              }}
              className="px-4 py-2.5 rounded-xl bg-[#D4AF37] text-[#09090B] font-semibold text-sm flex items-center gap-2 hover:bg-[#F5D061] transition-colors tv-focusable"
            >
              <RefreshCw className="w-4 h-4" />
              <span>هەوڵدانەوە</span>
            </button>
            <button
              type="button"
              onClick={() => setUseProxy((p) => !p)}
              className="px-4 py-2.5 rounded-xl bg-[#18181B] border border-white/15 text-[#F5F2EB] text-sm flex items-center gap-2 hover:border-[#D4AF37] transition-colors tv-focusable"
            >
              <ShieldCheck className="w-4 h-4 text-[#D4AF37]" />
              <span>{useProxy ? 'پەخشی ڕاستەوخۆ' : 'بەکارهێنانی پرۆکسی سێرڤەر'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Bottom Luxury Scrim Controls */}
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/65 to-transparent pt-10 pb-3 px-4 flex items-center justify-between gap-3 transition-opacity duration-200">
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
            onClick={() => setUseProxy((p) => !p)}
            className={`hidden md:flex items-center gap-1.5 px-3 min-h-[38px] rounded-xl text-xs font-medium border transition-colors whitespace-nowrap shrink-0 tv-focusable ${
              useProxy
                ? 'bg-[#D4AF37]/20 border-[#D4AF37]/50 text-[#F5D061]'
                : 'bg-white/10 border-white/10 text-[#E4E4E7] hover:bg-white/20'
            }`}
            title="گۆڕینی دۆخی پەخشی HTTP/HTTPS"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{useProxy ? 'پرۆکسی چالاکە' : 'پەخشی خێرا'}</span>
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
