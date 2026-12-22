import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { Channel } from '../types.ts';
import { ChannelLogo } from './ChannelLogo.tsx';

interface SatelliteChannelDrawerProps {
  open: boolean;
  channels: Channel[];
  activeChannel: Channel | null;
  categoryLabel: string;
  categoryMap: Map<string, string>;
  signalStrength: number;
  signalQuality: number;
  onSelectChannel: (channel: Channel) => void;
  onPrevCategory: () => void;
  onNextCategory: () => void;
  onOpenCategories: () => void;
  onClose: () => void;
}

export function SatelliteChannelDrawer({
  open,
  channels,
  activeChannel,
  categoryLabel,
  categoryMap,
  signalStrength,
  signalQuality,
  onSelectChannel,
  onPrevCategory,
  onNextCategory,
  onOpenCategories,
  onClose,
}: SatelliteChannelDrawerProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const activeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const timer = window.setTimeout(() => {
      if (activeBtnRef.current) {
        activeBtnRef.current.focus();
        activeBtnRef.current.scrollIntoView({ block: 'center' });
      } else {
        const first = listRef.current?.querySelector<HTMLButtonElement>('button[data-ch-row="true"]');
        first?.focus();
      }
    }, 40);

    const handleKeyDown = (e: KeyboardEvent) => {
      // If Category modal is open above this drawer, let Category modal handle keys
      if (document.querySelector('[role="dialog"][aria-label="بەشەکان"]')) return;

      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        onPrevCategory();
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        onNextCategory();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const container = listRef.current;
        if (!container) return;
        const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button[data-ch-row="true"]'));
        if (buttons.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        const curIdx = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const nextIdx =
          curIdx < 0
            ? 0
            : (curIdx + delta + buttons.length) % buttons.length;
        buttons[nextIdx]?.focus();
        buttons[nextIdx]?.scrollIntoView({ block: 'nearest' });
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, onClose, onPrevCategory, onNextCategory]);

  if (!open) return null;

  const activeIdx = activeChannel
    ? channels.findIndex((c) => c.id === activeChannel.id) + 1
    : 0;

  return (
    <div
      className="fixed inset-0 z-[125] bg-black/35 flex items-center justify-end p-2.5 sm:p-5"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="لیستی کەناڵەکان"
    >
      <div
        dir="ltr"
        onClick={(e) => e.stopPropagation()}
        className="w-[min(360px,90vw)] h-[min(88dvh,640px)] rounded-3xl border border-white/30 bg-gradient-to-b from-[#6F3878]/95 via-[#263C74]/95 to-[#0D568C]/95 shadow-2xl overflow-hidden flex flex-col"
      >
        {/* Header: Arrows + Category + Close */}
        <div className="px-3 pt-3 pb-2 flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={onPrevCategory}
            aria-label="بەشی پێشوو"
            className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-colors shrink-0 tv-focusable"
          >
            <span aria-hidden="true" className="text-xs">◀</span>
          </button>
          <button
            type="button"
            onClick={onOpenCategories}
            className="min-w-0 flex-1 text-center text-base font-extrabold text-white truncate hover:text-[#FACC15] transition-colors tv-focusable rounded-lg py-0.5"
          >
            {categoryLabel}
          </button>
          <button
            type="button"
            onClick={onNextCategory}
            aria-label="بەشی دواتر"
            className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-colors shrink-0 tv-focusable"
          >
            <span aria-hidden="true" className="text-xs">▶</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="داخستن"
            className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-colors shrink-0 tv-focusable"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Quick Category Action Row */}
        <div className="px-3 pb-2 flex items-center justify-between gap-2 border-b border-white/15 shrink-0">
          <button
            type="button"
            onClick={onOpenCategories}
            className="px-3 py-1 rounded-full border border-white/25 bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1.5 transition-colors tv-focusable"
          >
            <span className="w-2 h-2 rounded-full bg-[#EF4444] shrink-0" aria-hidden="true" />
            <span>بەشەکان</span>
          </button>
          <span className="text-[11px] text-white/75 font-medium" dir="rtl">
            OK بۆ گۆڕین · Back بۆ داخستن
          </span>
        </div>

        {/* Scrollable Channel Capsule Rows */}
        <div
          ref={listRef}
          className="flex-1 min-h-0 overflow-y-auto px-2.5 py-2 space-y-1.5 no-scrollbar"
        >
          {channels.length === 0 ? (
            <div className="py-12 px-4 text-center text-sm text-white/80">
              هیچ کەناڵێک لەم بەشەدا نییە.
            </div>
          ) : (
            channels.map((ch) => {
              const isActive = activeChannel?.id === ch.id;
              return (
                <button
                  key={ch.id}
                  ref={isActive ? activeBtnRef : null}
                  data-ch-row="true"
                  type="button"
                  onClick={() => {
                    onSelectChannel(ch);
                    onClose();
                  }}
                  className={`w-full min-h-[48px] rounded-2xl px-3 py-1.5 flex items-center gap-2.5 text-left transition-all tv-focusable ${
                    isActive
                      ? 'border-2 border-white bg-white/25 shadow-lg'
                      : 'border border-white/15 bg-white/10 hover:bg-white/20'
                  }`}
                >
                  <span className="w-10 text-xs font-mono-nums font-bold text-white/90 shrink-0">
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
                    <div className="text-[10px] text-white/70 truncate">
                      {ch.quality} · {categoryMap.get(ch.category_id) || 'کوردی'}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer with Index + Live S/Q Signal Bars */}
        <div className="px-3.5 py-2.5 border-t border-white/15 bg-black/20 shrink-0 space-y-1.5">
          <div className="text-xs font-semibold text-white/90 truncate">
            {categoryLabel}{' '}
            <span className="font-mono-nums text-white/75">
              | {activeIdx > 0 ? activeIdx : 0}/{channels.length}
            </span>
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-[11px] font-mono-nums">
              <span className="w-3 font-extrabold text-white">S</span>
              <div className="flex-1 h-2 rounded-full bg-white/15 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#FACC15] transition-all duration-300"
                  style={{ width: `${signalStrength}%` }}
                />
              </div>
              <span className="w-8 text-right font-bold text-white/95">{signalStrength}%</span>
            </div>
            <div className="flex items-center gap-2 text-[11px] font-mono-nums">
              <span className="w-3 font-extrabold text-white">Q</span>
              <div className="flex-1 h-2 rounded-full bg-white/15 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#22C55E] transition-all duration-300"
                  style={{ width: `${signalQuality}%` }}
                />
              </div>
              <span className="w-8 text-right font-bold text-white/95">{signalQuality}%</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
