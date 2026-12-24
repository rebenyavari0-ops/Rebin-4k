import { memo, useState } from 'react';
import { Tv } from 'lucide-react';
import type { Channel } from '../types.ts';

interface ChannelCardProps {
  channel: Channel;
  isFocused?: boolean;
  isActive?: boolean;
  compact?: boolean;
  onSelect: (channel: Channel) => void;
  onFocusCard?: () => void;
  buttonRef?: (el: HTMLButtonElement | null) => void;
}

export const ChannelCard = memo(function ChannelCard({
  channel,
  isFocused = false,
  isActive = false,
  compact = false,
  onSelect,
  onFocusCard,
  buttonRef,
}: ChannelCardProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const logoSrc = (channel.logo_url || '').trim();
  const showLogo = logoSrc.length > 0 && !imgFailed;

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={() => onSelect(channel)}
      onMouseEnter={onFocusCard}
      onFocus={onFocusCard}
      className={`group text-center flex flex-col items-center gap-2 outline-none snap-start shrink-0 transition-transform duration-150 ${
        compact ? 'w-full' : 'w-[132px] sm:w-[156px] lg:w-[172px]'
      } ${isFocused ? 'scale-[1.04] z-10' : 'hover:scale-[1.02]'}`}
    >
      <div
        className={`relative w-full aspect-[16/10] rounded-2xl overflow-hidden flex items-center justify-center p-2.5 transition-colors duration-150 ${
          isFocused
            ? 'bg-[#8699D1] border-[3px] border-white shadow-[0_10px_28px_rgba(0,0,0,0.42)]'
            : isActive
              ? 'bg-[#7A8EC7] border-2 border-[#FFE169]/85 shadow-lg'
              : 'bg-[#6F82BA]/85 border border-white/25 hover:bg-[#7D91C9]'
        }`}
      >
        {showLogo ? (
          <img
            src={logoSrc}
            alt={channel.name}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-contain drop-shadow-sm"
          />
        ) : (
          <div className="flex flex-col items-center justify-center gap-1 text-white/85">
            <Tv className="w-7 h-7" />
            <span className="text-[11px] font-bold truncate max-w-[110px]">{channel.name}</span>
          </div>
        )}
      </div>
      <span
        className={`w-full px-1 text-xs sm:text-[13px] font-semibold truncate transition-colors ${
          isFocused ? 'text-white font-bold' : isActive ? 'text-[#FFE169]' : 'text-white/90'
        }`}
      >
        {channel.name}
      </span>
    </button>
  );
});
