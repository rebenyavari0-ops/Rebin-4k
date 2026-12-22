import { memo, useEffect, useRef, useState } from 'react';
import type { Channel } from '../types.ts';

interface SatelliteChannelDrawerProps {
  open: boolean;
  channels: Channel[];
  activeChannel: Channel | null;
  categoryId: string;
  categoryLabel: string;
  signalStrength: number;
  signalQuality: number;
  onSelectChannel: (channel: Channel) => void;
  onSelectCategory: (categoryId: string) => void;
  onPrevCategory: () => void;
  onNextCategory: () => void;
  onOpenCategories: () => void;
  onClose: () => void;
}

const ROW_HEIGHT = 58;
const OVERSCAN = 4;

interface ChannelRowProps {
  channel: Channel;
  index: number;
  isActive: boolean;
  isCursor: boolean;
  onTap: (channel: Channel) => void;
  onHover: (index: number) => void;
}

const DrawerChannelRow = memo(function DrawerChannelRow({
  channel,
  index,
  isActive,
  isCursor,
  onTap,
  onHover,
}: ChannelRowProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const logoSrc = (channel.logo_url || '').trim();
  const showLogo = logoSrc.length > 0 && !imgFailed;

  return (
    <div
      style={{
        position: 'absolute',
        top: index * ROW_HEIGHT,
        left: 0,
        right: 0,
        height: ROW_HEIGHT,
        padding: '4px 14px',
      }}
    >
      <button
        type="button"
        tabIndex={-1}
        data-no-autoscroll="true"
        onMouseEnter={() => onHover(index)}
        onClick={() => onTap(channel)}
        className={`w-full h-full rounded-full px-3.5 flex items-center gap-3 text-left outline-none select-none ${
          isCursor
            ? 'border-2 border-white bg-white/20'
            : isActive
              ? 'border border-white/45 bg-white/12'
              : 'border border-white/20 bg-white/[0.06] hover:bg-white/12'
        }`}
      >
        {/* 4-digit White Satellite Number */}
        <span className="w-11 text-[15px] font-mono-nums font-medium text-white/95 shrink-0 tracking-wide">
          {String(channel.number).padStart(4, '0')}
        </span>

        {/* Soft Rounded-Square Channel Logo Container (matches reference card) */}
        <div className="w-9 h-9 rounded-lg shrink-0 overflow-hidden bg-white/15 border border-white/10 flex items-center justify-center">
          {showLogo ? (
            <img
              src={logoSrc}
              alt=""
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <span className="text-[10px] font-bold text-white/80">TV</span>
          )}
        </div>

        {/* Clean Single-Line Channel Name (Gold on focused row, matching 0005) */}
        <span
          className={`min-w-0 flex-1 text-[16px] font-bold truncate ${
            isCursor ? 'text-[#FACC15]' : isActive ? 'text-[#FDE047]' : 'text-white'
          }`}
        >
          {channel.name}
        </span>

        {/* Tiny Live Indicator Dot when currently playing */}
        {isActive && (
          <span
            className="w-2.5 h-2.5 rounded-full bg-[#22C55E] shrink-0 mr-1"
            aria-label="پەخشی چالاک"
          />
        )}
      </button>
    </div>
  );
});

export function SatelliteChannelDrawer({
  open,
  channels,
  activeChannel,
  categoryId,
  categoryLabel,
  signalStrength,
  signalQuality,
  onSelectChannel,
  onSelectCategory,
  onPrevCategory,
  onNextCategory,
  onOpenCategories,
  onClose,
}: SatelliteChannelDrawerProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [cursorIndex, setCursorIndex] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(420);

  // Refs keep keydown listener stable so live signal ticks never reset cursor or scroll
  const channelsRef = useRef(channels);
  const cursorRef = useRef(cursorIndex);
  const openedAtRef = useRef(0);
  const callbacksRef = useRef({
    onSelectChannel,
    onSelectCategory,
    onPrevCategory,
    onNextCategory,
    onOpenCategories,
    onClose,
  });

  channelsRef.current = channels;
  cursorRef.current = cursorIndex;
  callbacksRef.current = {
    onSelectChannel,
    onSelectCategory,
    onPrevCategory,
    onNextCategory,
    onOpenCategories,
    onClose,
  };

  const applyInstantScrollToIndex = (index: number, center: boolean) => {
    const el = listRef.current;
    if (!el) return;
    const vh = el.clientHeight || viewportHeight || 420;
    const maxScroll = Math.max(0, channelsRef.current.length * ROW_HEIGHT - vh);
    const itemTop = index * ROW_HEIGHT;
    const itemBottom = itemTop + ROW_HEIGHT;

    let nextTop = el.scrollTop;
    if (center) {
      nextTop = itemTop - vh / 2 + ROW_HEIGHT / 2;
    } else if (itemTop < el.scrollTop) {
      nextTop = itemTop;
    } else if (itemBottom > el.scrollTop + vh) {
      nextTop = itemBottom - vh;
    }

    const clamped = Math.max(0, Math.min(maxScroll, Math.round(nextTop)));
    if (el.scrollTop !== clamped) {
      el.scrollTop = clamped;
    }
    setScrollTop(clamped);
  };

  // Initialize cursor & scroll position strictly on open or category switch
  useEffect(() => {
    if (!open) return;

    openedAtRef.current = Date.now();
    (document.activeElement as HTMLElement | null)?.blur?.();

    const list = channelsRef.current;
    const activeIdx = activeChannel
      ? list.findIndex((c) => c.id === activeChannel.id)
      : -1;
    const initialIdx = activeIdx >= 0 ? activeIdx : 0;

    setCursorIndex(initialIdx);
    cursorRef.current = initialIdx;

    const rafId = window.requestAnimationFrame(() => {
      const el = listRef.current;
      if (el) {
        const vh = el.clientHeight || 420;
        setViewportHeight(vh);
        const maxScroll = Math.max(0, list.length * ROW_HEIGHT - vh);
        const target = Math.max(
          0,
          Math.min(maxScroll, Math.round(initialIdx * ROW_HEIGHT - vh / 2 + ROW_HEIGHT / 2))
        );
        el.scrollTop = target;
        setScrollTop(target);
      }
    });

    const handleResize = () => {
      if (listRef.current) {
        setViewportHeight(listRef.current.clientHeight || 420);
      }
    };
    window.addEventListener('resize', handleResize);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', handleResize);
    };
    // Depend strictly on open & categoryId so live updates never yank focus/scroll
  }, [open, categoryId]);

  // Zero-lag capture-phase remote control listener
  useEffect(() => {
    if (!open) return;

    const moveCursor = (nextIdx: number) => {
      const len = channelsRef.current.length;
      if (len === 0) return;
      const wrapped = ((nextIdx % len) + len) % len;
      cursorRef.current = wrapped;
      setCursorIndex(wrapped);
      applyInstantScrollToIndex(wrapped, false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"][aria-label="بەشەکان"]')) return;

      const key = e.key;
      if (key === 'Escape' || key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        callbacksRef.current.onClose();
        return;
      }

      if (key === 'ArrowDown' || key === 'Down') {
        e.preventDefault();
        e.stopPropagation();
        moveCursor(cursorRef.current + 1);
        return;
      }

      if (key === 'ArrowUp' || key === 'Up') {
        e.preventDefault();
        e.stopPropagation();
        moveCursor(cursorRef.current - 1);
        return;
      }

      if (key === 'PageDown' || key === 'ChannelDown') {
        e.preventDefault();
        e.stopPropagation();
        moveCursor(Math.min(channelsRef.current.length - 1, cursorRef.current + 6));
        return;
      }

      if (key === 'PageUp' || key === 'ChannelUp') {
        e.preventDefault();
        e.stopPropagation();
        moveCursor(Math.max(0, cursorRef.current - 6));
        return;
      }

      if (key === 'ArrowLeft' || key === 'Left') {
        e.preventDefault();
        e.stopPropagation();
        callbacksRef.current.onPrevCategory();
        return;
      }

      if (key === 'ArrowRight' || key === 'Right') {
        e.preventDefault();
        e.stopPropagation();
        callbacksRef.current.onNextCategory();
        return;
      }

      if (key === 'ColorF0Red' || key === 'r' || key === 'R') {
        e.preventDefault();
        e.stopPropagation();
        callbacksRef.current.onOpenCategories();
        return;
      }

      if (key === 'ColorF1Green') {
        e.preventDefault();
        e.stopPropagation();
        callbacksRef.current.onSelectCategory('all');
        return;
      }

      if (key === 'ColorF2Yellow') {
        e.preventDefault();
        e.stopPropagation();
        callbacksRef.current.onSelectCategory('recent');
        return;
      }

      if (key === 'Enter' || key === 'Select' || key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        if (Date.now() - openedAtRef.current < 160) return;
        const selected = channelsRef.current[cursorRef.current];
        if (selected) {
          callbacksRef.current.onSelectChannel(selected);
          callbacksRef.current.onClose();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open]);

  if (!open) return null;

  const total = channels.length;
  const safeCursor = total > 0 ? Math.min(cursorIndex, total - 1) : 0;
  const totalHeight = total * ROW_HEIGHT;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIndex = Math.min(
    total - 1,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN
  );

  const visibleItems: Array<{ channel: Channel; index: number }> = [];
  for (let i = startIndex; i <= endIndex; i++) {
    const ch = channels[i];
    if (ch) visibleItems.push({ channel: ch, index: i });
  }

  return (
    <div
      dir="ltr"
      data-no-autoscroll="true"
      className="fixed inset-0 z-[125] bg-black/25 flex items-center justify-start p-3 sm:p-5"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="لیستی کەناڵەکان"
    >
      <div
        dir="ltr"
        onClick={(e) => e.stopPropagation()}
        style={{
          background:
            'linear-gradient(155deg, rgba(161, 75, 133, 0.94) 0%, rgba(56, 87, 146, 0.94) 48%, rgba(10, 124, 176, 0.95) 100%)',
        }}
        className="w-[410px] max-w-[90vw] h-[92dvh] rounded-[28px] border border-white/35 bg-gradient-to-br from-[#A14B85] via-[#385792] to-[#0A7CB0] flex flex-col overflow-hidden"
      >
        {/* Header: Left Arrow | Centered Category Name | Right Arrow (exact reference match) */}
        <div className="px-5 pt-4 pb-3 flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            tabIndex={-1}
            onClick={onPrevCategory}
            aria-label="بەشی پێشوو"
            className="w-9 h-9 rounded-full flex items-center justify-center text-white/95 hover:bg-white/15 shrink-0"
          >
            <span aria-hidden="true" className="text-lg leading-none">◀</span>
          </button>

          <button
            type="button"
            tabIndex={-1}
            onClick={onOpenCategories}
            className="min-w-0 flex-1 text-center text-xl font-extrabold text-white truncate hover:text-[#FACC15]"
          >
            {categoryLabel}
          </button>

          <button
            type="button"
            tabIndex={-1}
            onClick={onNextCategory}
            aria-label="بەشی دواتر"
            className="w-9 h-9 rounded-full flex items-center justify-center text-white/95 hover:bg-white/15 shrink-0"
          >
            <span aria-hidden="true" className="text-lg leading-none">▶</span>
          </button>
        </div>

        {/* 4 Colored Remote-Dot Pill Bar (exact reference match) */}
        <div className="px-3.5 pb-3 grid grid-cols-4 gap-1.5 shrink-0">
          <button
            type="button"
            tabIndex={-1}
            onClick={onOpenCategories}
            className="px-1.5 py-1.5 rounded-full border border-white/25 bg-white/10 hover:bg-white/20 text-white text-[11px] font-bold flex items-center justify-center gap-1 whitespace-nowrap"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#EF4444] shrink-0" aria-hidden="true" />
            <span>بەشەکان</span>
          </button>

          <button
            type="button"
            tabIndex={-1}
            onClick={() => onSelectCategory('all')}
            className={`px-1.5 py-1.5 rounded-full border text-white text-[11px] font-bold flex items-center justify-center gap-1 whitespace-nowrap ${
              categoryId === 'all'
                ? 'border-white/55 bg-white/22'
                : 'border-white/25 bg-white/10 hover:bg-white/20'
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0" aria-hidden="true" />
            <span>هەموو</span>
          </button>

          <button
            type="button"
            tabIndex={-1}
            onClick={() => onSelectCategory('recent')}
            className={`px-1.5 py-1.5 rounded-full border text-white text-[11px] font-bold flex items-center justify-center gap-1 whitespace-nowrap ${
              categoryId === 'recent'
                ? 'border-white/55 bg-white/22'
                : 'border-white/25 bg-white/10 hover:bg-white/20'
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#FACC15] shrink-0" aria-hidden="true" />
            <span>دوایین</span>
          </button>

          <button
            type="button"
            tabIndex={-1}
            onClick={onClose}
            className="px-1.5 py-1.5 rounded-full border border-white/25 bg-white/10 hover:bg-white/20 text-white text-[11px] font-bold flex items-center justify-center gap-1 whitespace-nowrap"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#38BDF8] shrink-0" aria-hidden="true" />
            <span>داخستن</span>
          </button>
        </div>

        {/* Virtualized Zero-Lag Capsule Channel Rows */}
        <div
          ref={listRef}
          onScroll={(e) => {
            setScrollTop(e.currentTarget.scrollTop);
          }}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar relative"
          style={{ scrollBehavior: 'auto' }}
        >
          {total === 0 ? (
            <div className="py-16 px-4 text-center text-sm text-white/85">
              هیچ کەناڵێک لەم بەشەدا نییە.
            </div>
          ) : (
            <div className="relative w-full" style={{ height: totalHeight }}>
              {visibleItems.map(({ channel, index }) => (
                <DrawerChannelRow
                  key={channel.id}
                  channel={channel}
                  index={index}
                  isActive={activeChannel?.id === channel.id}
                  isCursor={index === safeCursor}
                  onHover={(i) => {
                    cursorRef.current = i;
                    setCursorIndex(i);
                  }}
                  onTap={(ch) => {
                    callbacksRef.current.onSelectChannel(ch);
                    callbacksRef.current.onClose();
                  }}
                />
              ))}
            </div>
          )}
        </div>

        {/* Footer: Category | Index + Live S/Q Bars (cleanly separated from scrolling rows) */}
        <div className="px-4 pt-2.5 pb-3.5 shrink-0 space-y-1.5 border-t border-white/15 bg-black/15">
          <div className="text-[14px] font-semibold text-white/95 truncate">
            {categoryLabel}{' '}
            <span className="font-mono-nums text-white/85">
              | {total > 0 ? safeCursor + 1 : 0}/{total}
            </span>
          </div>

          <div className="flex items-center gap-3 text-[13px] font-mono-nums">
            <span className="w-3.5 font-extrabold text-white">S</span>
            <div className="flex-1 h-2.5 rounded-full bg-white/20 overflow-hidden">
              <div
                className="h-full rounded-full bg-[#FACC15]"
                style={{ width: `${signalStrength}%` }}
              />
            </div>
            <span className="w-10 text-right font-bold text-white/95">{signalStrength}%</span>
          </div>

          <div className="flex items-center gap-3 text-[13px] font-mono-nums">
            <span className="w-3.5 font-extrabold text-white">Q</span>
            <div className="flex-1 h-2.5 rounded-full bg-white/20 overflow-hidden">
              <div
                className="h-full rounded-full bg-[#22C55E]"
                style={{ width: `${signalQuality}%` }}
              />
            </div>
            <span className="w-10 text-right font-bold text-white/95">{signalQuality}%</span>
          </div>
        </div>
      </div>
    </div>
  );
}
