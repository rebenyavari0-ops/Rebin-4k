import { useEffect, useState } from 'react';
import { Cloud, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Sun } from 'lucide-react';
import type { Channel } from '../types.ts';
import { ChannelLogo } from './ChannelLogo.tsx';

export interface LiveStreamMeta {
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string;
  frameRate: number;
  isHdr: boolean;
  signalStrength: number; // 0-100 derived from live stream bitrate / network bandwidth
  signalQuality: number; // 0-100 derived from real buffer health & playback stability
}

interface WeatherData {
  temp: number;
  min: number;
  max: number;
  code: number;
  fetchedAt: number;
}

const WEATHER_CACHE_KEY = 'rebin4k_slemani_weather_v1';
const WEATHER_TTL_MS = 15 * 60 * 1000;
const WEATHER_URL =
  'https://api.open-meteo.com/v1/forecast?latitude=35.5613&longitude=45.4304&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=Asia%2FBaghdad';

let memoryWeatherCache: WeatherData | null = null;
let inflightWeatherPromise: Promise<WeatherData | null> | null = null;

function readStoredWeather(): WeatherData | null {
  if (memoryWeatherCache && Date.now() - memoryWeatherCache.fetchedAt < WEATHER_TTL_MS) {
    return memoryWeatherCache;
  }
  try {
    const raw = localStorage.getItem(WEATHER_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WeatherData;
    if (parsed && typeof parsed.temp === 'number' && Date.now() - parsed.fetchedAt < WEATHER_TTL_MS) {
      memoryWeatherCache = parsed;
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function fetchSlemaniWeather(): Promise<WeatherData | null> {
  const cached = readStoredWeather();
  if (cached) return Promise.resolve(cached);
  if (inflightWeatherPromise) return inflightWeatherPromise;

  inflightWeatherPromise = fetch(WEATHER_URL)
    .then(async (res) => {
      if (!res.ok) return null;
      const json = (await res.json()) as {
        current?: { temperature_2m?: number; weather_code?: number };
        daily?: { temperature_2m_max?: number[]; temperature_2m_min?: number[] };
      };
      const temp = json.current?.temperature_2m;
      const code = json.current?.weather_code ?? 0;
      const max = json.daily?.temperature_2m_max?.[0];
      const min = json.daily?.temperature_2m_min?.[0];
      if (typeof temp !== 'number' || typeof max !== 'number' || typeof min !== 'number') {
        return null;
      }
      const data: WeatherData = {
        temp: Math.round(temp),
        min: Math.round(min),
        max: Math.round(max),
        code,
        fetchedAt: Date.now(),
      };
      memoryWeatherCache = data;
      try {
        localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify(data));
      } catch {
        // ignore storage quota errors
      }
      return data;
    })
    .catch(() => null)
    .finally(() => {
      inflightWeatherPromise = null;
    });

  return inflightWeatherPromise;
}

function getWeatherInfo(code: number): { label: string; kind: 'sun' | 'partly' | 'cloud' | 'fog' | 'rain' | 'snow' | 'storm' } {
  if (code === 0) return { label: 'خۆر', kind: 'sun' };
  if (code === 1 || code === 2) return { label: 'کەمێک هەور', kind: 'partly' };
  if (code === 3) return { label: 'هەور', kind: 'cloud' };
  if (code === 45 || code === 48) return { label: 'تەم', kind: 'fog' };
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return { label: 'باران', kind: 'rain' };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { label: 'بەفر', kind: 'snow' };
  if (code >= 95) return { label: 'هەورەبروسکە', kind: 'storm' };
  return { label: 'ئاسایی', kind: 'sun' };
}

function WeatherIcon({ kind, className }: { kind: ReturnType<typeof getWeatherInfo>['kind']; className: string }) {
  switch (kind) {
    case 'sun':
      return <Sun className={className} />;
    case 'partly':
      return <CloudSun className={className} />;
    case 'cloud':
      return <Cloud className={className} />;
    case 'fog':
      return <CloudFog className={className} />;
    case 'rain':
      return <CloudRain className={className} />;
    case 'snow':
      return <CloudSnow className={className} />;
    case 'storm':
      return <CloudLightning className={className} />;
  }
}

interface SatelliteInfoBarProps {
  channel: Channel;
  meta: LiveStreamMeta;
  compact?: boolean;
}

export function SatelliteInfoBar({ channel, meta, compact = false }: SatelliteInfoBarProps) {
  const [weather, setWeather] = useState<WeatherData | null>(() => readStoredWeather());

  useEffect(() => {
    let active = true;
    void fetchSlemaniWeather().then((data) => {
      if (active && data) setWeather(data);
    });
    const interval = window.setInterval(() => {
      void fetchSlemaniWeather().then((data) => {
        if (active && data) setWeather(data);
      });
    }, WEATHER_TTL_MS);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  const qUpper = (channel.quality || '').toUpperCase();
  const hasRealDims = meta.width > 0 || meta.height > 0;
  const is4k = hasRealDims ? meta.width >= 3200 || meta.height >= 1800 : qUpper.includes('4K') || qUpper.includes('2160');
  const isFhd = hasRealDims
    ? !is4k && (meta.width >= 1600 || meta.height >= 900)
    : !is4k && (qUpper.includes('FHD') || qUpper.includes('1080'));
  const isHd = hasRealDims
    ? !is4k && !isFhd && (meta.width >= 1000 || meta.height >= 600)
    : !is4k && !isFhd && (qUpper.includes('HD') || qUpper.includes('720'));
  const isSd = hasRealDims ? !is4k && !isFhd && !isHd : qUpper.includes('SD') || (!is4k && !isFhd && !isHd);

  const codecLower = meta.videoCodec.toLowerCase();
  const isH265 =
    codecLower.includes('hvc1') ||
    codecLower.includes('hev1') ||
    codecLower.includes('hevc') ||
    (!codecLower && qUpper.includes('H265'));
  const isH264 = codecLower.includes('avc1') || codecLower.includes('h264');

  const audioLower = meta.audioCodec.toLowerCase();
  const isDolby = audioLower.includes('ac-3') || audioLower.includes('ec-3') || audioLower.includes('mp4a.a5') || audioLower.includes('mp4a.a6');

  const fpsValue = meta.frameRate > 0 ? Math.round(meta.frameRate) : 0;
  const fpsLabel = fpsValue > 0 ? `${fpsValue} FPS` : '50 FPS';
  const fpsActive = fpsValue >= 45;

  const badgeBase = compact
    ? 'px-1.5 py-0.5 rounded border text-[9px] leading-none font-bold whitespace-nowrap shrink-0'
    : 'px-2 py-0.5 rounded-md border text-[10px] sm:text-xs leading-tight font-bold whitespace-nowrap shrink-0';
  const badgeActive = 'bg-[#FACC15] text-[#09090B] border-[#FDE047] shadow-sm';
  const badgeInactive = 'bg-white/10 text-white/65 border-white/20';

  const badges: { label: string; active: boolean }[] = [
    { label: 'SD', active: isSd },
    { label: 'HD', active: isHd },
    { label: 'FHD 1080p', active: isFhd },
    { label: 'H.264', active: isH264 },
    { label: 'H.265', active: isH265 },
    { label: 'HDR', active: meta.isHdr },
    { label: '4K', active: is4k },
    { label: fpsLabel, active: fpsActive },
    { label: 'Dolby', active: isDolby },
  ];

  const weatherInfo = weather ? getWeatherInfo(weather.code) : null;
  const strength = Math.max(0, Math.min(100, Math.round(meta.signalStrength)));
  const quality = Math.max(0, Math.min(100, Math.round(meta.signalQuality)));

  return (
    <div
      dir="ltr"
      className={`w-full overflow-hidden border border-white/20 bg-gradient-to-r from-[#242068] via-[#123A7A] to-[#0B468C] shadow-2xl ${
        compact ? 'rounded-xl px-2.5 py-2' : 'rounded-2xl px-3 py-2 sm:px-4 sm:py-2.5'
      }`}
    >
      <div className={`flex items-center ${compact ? 'gap-2' : 'gap-2.5 sm:gap-3.5'}`}>
        {/* Channel Number Box (Bright Satellite Gold) */}
        <div
          className={`shrink-0 flex items-center justify-center rounded-xl bg-[#FACC15] text-[#09090B] font-extrabold font-mono-nums shadow-md ${
            compact ? 'w-9 h-9 text-sm rounded-lg' : 'w-11 h-11 text-lg sm:w-14 sm:h-14 sm:text-2xl'
          }`}
        >
          {String(channel.number).padStart(2, '0')}
        </div>

        {/* Center Info Rows */}
        <div className="min-w-0 flex-1 flex flex-col gap-1">
          {/* Row 1: Channel Name + LIVE badge */}
          <div className="flex items-center gap-2 min-w-0">
            <h3
              className={`font-extrabold text-white tracking-wide truncate ${
                compact ? 'text-xs' : 'text-sm sm:text-xl'
              }`}
            >
              {channel.name}
            </h3>
            <span
              className={`shrink-0 rounded-md bg-[#EF4444] text-white font-extrabold uppercase tracking-wider leading-none ${
                compact ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-1 text-[10px] sm:text-xs'
              }`}
            >
              LIVE
            </span>
          </div>

          {/* Row 2: Satellite Technical Format Badges */}
          <div className="flex items-center gap-1 sm:gap-1.5 overflow-x-auto no-scrollbar">
            {badges.map((badge) => (
              <span
                key={badge.label}
                className={`${badgeBase} ${badge.active ? badgeActive : badgeInactive}`}
              >
                {badge.label}
              </span>
            ))}
          </div>

          {/* Row 3: Live Sulaymaniyah Weather */}
          {weather && weatherInfo && !compact && (
            <div
              dir="rtl"
              className="hidden sm:flex items-center gap-2 text-[11px] sm:text-xs text-white/90 font-medium pt-0.5"
            >
              <span>کەشوهەوای سلێمانی</span>
              <WeatherIcon kind={weatherInfo.kind} className="w-3.5 h-3.5 text-[#FACC15] shrink-0" />
              <span dir="ltr" className="font-mono-nums font-bold text-white">
                {weather.temp}°C
              </span>
              <span>{weatherInfo.label}</span>
              <span dir="ltr" className="font-mono-nums text-white/75">
                ({weather.min}° / {weather.max}°)
              </span>
            </div>
          )}
        </div>

        {/* Right Block: Channel Logo + S/Q Signal Bars */}
        <div className={`shrink-0 flex flex-col items-end ${compact ? 'gap-1' : 'gap-1.5'}`}>
          <div className="flex items-center gap-2">
            {!compact && (
              <div className="flex flex-col gap-1 min-w-[82px] sm:min-w-[104px]">
                {/* S (Strength) Bar */}
                <div className="flex items-center gap-1.5 text-[10px] sm:text-xs font-mono-nums">
                  <span className="font-extrabold text-[#FACC15] w-3">S</span>
                  <div className="flex-1 h-1.5 sm:h-2 rounded-full bg-white/15 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#FACC15] transition-all duration-300"
                      style={{ width: `${strength}%` }}
                    />
                  </div>
                  <span className="text-white/95 font-bold w-8 text-right">{strength}%</span>
                </div>
                {/* Q (Quality) Bar */}
                <div className="flex items-center gap-1.5 text-[10px] sm:text-xs font-mono-nums">
                  <span className="font-extrabold text-[#FB7185] w-3">Q</span>
                  <div className="flex-1 h-1.5 sm:h-2 rounded-full bg-white/15 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        quality >= 75
                          ? 'bg-[#FACC15]'
                          : quality >= 40
                            ? 'bg-[#FB923C]'
                            : 'bg-[#EF4444]'
                      }`}
                      style={{ width: `${quality}%` }}
                    />
                  </div>
                  <span className="text-white/95 font-bold w-8 text-right">{quality}%</span>
                </div>
              </div>
            )}
            <div className="rounded-xl overflow-hidden border border-white/25 bg-black/30 shadow-lg shrink-0">
              <ChannelLogo
                src={channel.logo_url}
                name={channel.name}
                size={compact ? 'sm' : 'md'}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
