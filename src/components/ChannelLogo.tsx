import { useState } from 'react';
import { Tv } from 'lucide-react';

interface ChannelLogoProps {
  src?: string;
  name: string;
  size?: 'sm' | 'md' | 'lg' | 'poster';
  className?: string;
}

export function ChannelLogo({ src, name, size = 'md', className = '' }: ChannelLogoProps) {
  const [failed, setFailed] = useState(false);

  const sizeClasses: Record<NonNullable<ChannelLogoProps['size']>, string> = {
    sm: 'w-10 h-10 rounded-lg',
    md: 'w-12 h-12 rounded-xl',
    lg: 'w-16 h-16 rounded-2xl',
    poster: 'w-full aspect-[3/4] rounded-xl',
  };

  const trimmed = (src || '').trim();
  const hasImage = trimmed.length > 0 && !failed;

  if (!hasImage) {
    return (
      <div
        className={`${sizeClasses[size]} shrink-0 bg-gradient-to-br from-[#1C1917] via-[#14151A] to-[#09090B] border border-[#D4AF37]/25 flex flex-col items-center justify-center text-[#D4AF37] select-none ${className}`}
        aria-label={name}
      >
        <Tv className={size === 'poster' ? 'w-10 h-10 mb-2 opacity-80' : 'w-5 h-5 opacity-85'} />
        {size === 'poster' && (
          <span className="px-3 text-center text-xs font-medium text-[#F5F2EB]/80 line-clamp-2">
            {name}
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      className={`${sizeClasses[size]} shrink-0 overflow-hidden bg-[#14151A] border border-white/10 ${className}`}
    >
      <img
        src={trimmed}
        alt={name}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="w-full h-full object-cover"
      />
    </div>
  );
}
