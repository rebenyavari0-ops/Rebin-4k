import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

export interface SatelliteCategoryItem {
  id: string;
  label: string;
  count: number;
}

interface SatelliteCategoryModalProps {
  open: boolean;
  items: SatelliteCategoryItem[];
  selectedId: string;
  onSelect: (id: string) => void;
  onClose: () => void;
}

const CAT_ROW_HEIGHT = 54;

export function SatelliteCategoryModal({
  open,
  items,
  selectedId,
  onSelect,
  onClose,
}: SatelliteCategoryModalProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [cursorIndex, setCursorIndex] = useState(0);

  const itemsRef = useRef(items);
  const cursorRef = useRef(cursorIndex);
  const callbacksRef = useRef({ onSelect, onClose });
  const openedAtRef = useRef(0);

  itemsRef.current = items;
  cursorRef.current = cursorIndex;
  callbacksRef.current = { onSelect, onClose };

  const scrollCursorIntoView = (idx: number, center: boolean) => {
    const el = listRef.current;
    if (!el) return;
    const vh = el.clientHeight || 380;
    const maxScroll = Math.max(0, itemsRef.current.length * CAT_ROW_HEIGHT - vh);
    const top = idx * CAT_ROW_HEIGHT;
    const bottom = top + CAT_ROW_HEIGHT;
    let next = el.scrollTop;
    if (center) {
      next = top - vh / 2 + CAT_ROW_HEIGHT / 2;
    } else if (top < el.scrollTop) {
      next = top;
    } else if (bottom > el.scrollTop + vh) {
      next = bottom - vh;
    }
    el.scrollTop = Math.max(0, Math.min(maxScroll, Math.round(next)));
  };

  useEffect(() => {
    if (!open) return;

    openedAtRef.current = Date.now();
    (document.activeElement as HTMLElement | null)?.blur?.();

    const idx = itemsRef.current.findIndex((item) => item.id === selectedId);
    const initial = idx >= 0 ? idx : 0;
    setCursorIndex(initial);
    cursorRef.current = initial;

    const rafId = window.requestAnimationFrame(() => {
      scrollCursorIntoView(initial, true);
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key;
      if (key === 'Escape' || key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        callbacksRef.current.onClose();
        return;
      }
      if (key === 'ArrowDown' || key === 'Down' || key === 'ArrowUp' || key === 'Up') {
        const len = itemsRef.current.length;
        if (len === 0) return;
        e.preventDefault();
        e.stopPropagation();
        const delta = key === 'ArrowDown' || key === 'Down' ? 1 : -1;
        const nextIdx = (cursorRef.current + delta + len) % len;
        cursorRef.current = nextIdx;
        setCursorIndex(nextIdx);
        scrollCursorIntoView(nextIdx, false);
        return;
      }
      if (key === 'Enter' || key === 'Select' || key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        if (Date.now() - openedAtRef.current < 160) return;
        const chosen = itemsRef.current[cursorRef.current];
        if (chosen) {
          callbacksRef.current.onSelect(chosen.id);
          callbacksRef.current.onClose();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, selectedId]);

  if (!open) return null;

  return (
    <div
      dir="ltr"
      data-no-autoscroll="true"
      className="fixed inset-0 z-[135] bg-black/45 flex items-center justify-start p-2.5 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="بەشەکان"
    >
      <div
        dir="ltr"
        onClick={(e) => e.stopPropagation()}
        style={{
          background:
            'linear-gradient(165deg, #1B2F6B 0%, #0E1F4F 55%, #09163B 100%)',
        }}
        className="w-[320px] sm:w-[368px] max-w-[84vw] h-[92dvh] max-h-[680px] flex flex-col rounded-[24px] border border-white/25 bg-[#0E1F4F] overflow-hidden shadow-2xl"
      >
        {/* Crisp Header */}
        <div className="px-4 py-3 bg-[#172A61] border-b border-white/15 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-2.5 h-2.5 rounded-full bg-[#EF4444] shrink-0" aria-hidden="true" />
            <h2 className="text-base sm:text-lg font-extrabold text-white tracking-wide truncate">
              بەشەکان
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs font-mono-nums font-bold text-white/80">
              {items.length}
            </span>
            <span className="px-2 py-0.5 rounded-md border border-[#FACC15] text-[#FACC15] text-[11px] font-bold">
              تیڤی
            </span>
            <button
              type="button"
              tabIndex={-1}
              onClick={onClose}
              aria-label="داخستن"
              className="w-8 h-8 rounded-lg bg-white/10 active:bg-white/25 text-white flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Instant Scroll Category Rows (Zero GPU Blur / Zero Animation Lag) */}
        <div
          ref={listRef}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-2.5 no-scrollbar"
          style={{ scrollBehavior: 'auto' }}
        >
          {items.map((item, idx) => {
            const isSelected = item.id === selectedId;
            const isCursor = idx === cursorIndex;
            return (
              <div key={item.id} style={{ height: CAT_ROW_HEIGHT, paddingBottom: 6 }}>
                <button
                  type="button"
                  tabIndex={-1}
                  data-no-autoscroll="true"
                  onMouseEnter={() => {
                    cursorRef.current = idx;
                    setCursorIndex(idx);
                  }}
                  onClick={() => {
                    callbacksRef.current.onSelect(item.id);
                    callbacksRef.current.onClose();
                  }}
                  className={`w-full h-full px-3.5 rounded-xl flex items-center justify-between gap-3 text-left outline-none select-none ${
                    isCursor
                      ? 'bg-[#1D4ED8] border-2 border-[#FACC15] text-white'
                      : isSelected
                        ? 'bg-white/12 border border-[#FACC15]/55 text-white'
                        : 'bg-white/[0.04] border border-white/10 hover:bg-white/10 text-white'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className={`w-7 text-center text-xs font-mono-nums font-bold shrink-0 rounded py-0.5 ${
                        isCursor
                          ? 'bg-[#FACC15] text-[#081226]'
                          : isSelected
                            ? 'text-[#FACC15]'
                            : 'text-white/75'
                      }`}
                    >
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span
                      className={`truncate text-sm sm:text-[15px] font-bold ${
                        isCursor ? 'text-white' : isSelected ? 'text-[#FACC15]' : 'text-white'
                      }`}
                    >
                      {item.label}
                    </span>
                  </div>

                  <span
                    className={`shrink-0 min-w-[40px] text-center px-2 py-0.5 rounded-md text-xs font-mono-nums font-bold ${
                      isCursor
                        ? 'bg-black/30 text-[#FACC15]'
                        : 'bg-white/10 text-white/85'
                    }`}
                  >
                    {item.count}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
