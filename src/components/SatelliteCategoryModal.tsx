import { useEffect, useRef } from 'react';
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

export function SatelliteCategoryModal({
  open,
  items,
  selectedId,
  onSelect,
  onClose,
}: SatelliteCategoryModalProps) {
  const activeBtnRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const timer = window.setTimeout(() => {
      activeBtnRef.current?.focus();
      activeBtnRef.current?.scrollIntoView({ block: 'nearest' });
    }, 30);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const container = listRef.current;
        if (!container) return;
        const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button[data-cat-row="true"]'));
        if (buttons.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        const activeIdx = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const nextIdx =
          activeIdx < 0
            ? 0
            : (activeIdx + delta + buttons.length) % buttons.length;
        buttons[nextIdx]?.focus();
        buttons[nextIdx]?.scrollIntoView({ block: 'nearest' });
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[135] bg-black/70 flex items-center justify-center p-3 sm:p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="بەشەکان"
    >
      <div
        dir="ltr"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl max-h-[88dvh] flex flex-col rounded-3xl border border-white/35 bg-gradient-to-b from-[#09205E] via-[#0B397E] to-[#0A4E8E] shadow-2xl overflow-hidden"
      >
        {/* Header matching satellite receiver style */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-white/20 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#EF4444] shrink-0" aria-hidden="true" />
            <h2 className="text-lg sm:text-xl font-extrabold text-white tracking-wide">
              Category
            </h2>
            <span className="text-sm font-bold text-white/75" dir="rtl">
              · بەشەکان
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="text-sm font-mono-nums font-bold text-white/90">
              {items.length}
            </span>
            <span className="px-2.5 py-0.5 rounded-lg border border-[#FACC15] text-[#FACC15] text-xs font-bold">
              تیڤی
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="داخستن"
              className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors tv-focusable"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Numbered Category Capsule List */}
        <div
          ref={listRef}
          className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 py-3 space-y-2 no-scrollbar"
        >
          {items.map((item, idx) => {
            const isSelected = item.id === selectedId;
            return (
              <button
                key={item.id}
                ref={isSelected ? activeBtnRef : null}
                data-cat-row="true"
                type="button"
                onClick={() => {
                  onSelect(item.id);
                  onClose();
                }}
                className={`w-full min-h-[48px] sm:min-h-[52px] px-3.5 sm:px-4 py-2 rounded-full flex items-center justify-between gap-3 transition-all text-left tv-focusable ${
                  isSelected
                    ? 'border-2 border-white bg-white/20 shadow-lg'
                    : 'border border-white/20 bg-white/5 hover:bg-white/15'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-7 text-xs sm:text-sm font-mono-nums font-semibold text-white/80 shrink-0">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  {isSelected && (
                    <span className="text-[#FACC15] text-xs shrink-0" aria-hidden="true">
                      ▶
                    </span>
                  )}
                  <span
                    className={`truncate text-sm sm:text-base font-bold ${
                      isSelected ? 'text-[#FACC15]' : 'text-white'
                    }`}
                  >
                    {item.label}
                  </span>
                </div>

                <span
                  className={`shrink-0 min-w-[44px] text-center px-2.5 py-0.5 rounded-full border text-xs font-mono-nums font-bold ${
                    isSelected
                      ? 'border-white/70 bg-white/20 text-white'
                      : 'border-white/30 bg-white/10 text-white/90'
                  }`}
                >
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
