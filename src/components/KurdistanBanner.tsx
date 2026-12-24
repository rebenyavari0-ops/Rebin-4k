export function KurdistanBanner() {
  return (
    <div
      dir="rtl"
      className="relative w-full h-full min-h-[140px] sm:min-h-[172px] rounded-2xl overflow-hidden border border-white/25 shadow-xl select-none"
      style={{
        background:
          'linear-gradient(135deg, #2758A8 0%, #4C87CA 42%, #F5BC62 78%, #E5984E 100%)',
      }}
      aria-label="ئاڵای کوردستان"
    >
      {/* Crisp lightweight sunrise & mountain ridge vector scene (zero network requests) */}
      <svg
        viewBox="0 0 640 240"
        preserveAspectRatio="xMidYMax slice"
        className="absolute inset-0 w-full h-full pointer-events-none"
        aria-hidden="true"
      >
        <defs>
          <radialGradient id="sunGlow" cx="56%" cy="62%" r="48%">
            <stop offset="0%" stopColor="#FFF6C4" stopOpacity="0.95" />
            <stop offset="45%" stopColor="#FFD26A" stopOpacity="0.5" />
            <stop offset="100%" stopColor="#FF9E44" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="mtnBack" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#5D6F9D" />
            <stop offset="100%" stopColor="#3B4974" />
          </linearGradient>
          <linearGradient id="mtnFront" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#7C5E5A" />
            <stop offset="55%" stopColor="#4E4E6E" />
            <stop offset="100%" stopColor="#283154" />
          </linearGradient>
          <linearGradient id="flagShade" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#000000" stopOpacity="0.12" />
            <stop offset="30%" stopColor="#FFFFFF" stopOpacity="0.14" />
            <stop offset="60%" stopColor="#000000" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.1" />
          </linearGradient>
          <linearGradient id="poleGold" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#9C6B14" />
            <stop offset="50%" stopColor="#FFE17D" />
            <stop offset="100%" stopColor="#8F5E0D" />
          </linearGradient>
        </defs>

        {/* Warm sunrise aura */}
        <circle cx="360" cy="148" r="170" fill="url(#sunGlow)" />

        {/* Distant mountain peaks */}
        <path
          d="M0 190 L85 152 L165 174 L250 138 L345 168 L440 124 L535 154 L640 112 L640 240 L0 240 Z"
          fill="url(#mtnBack)"
          opacity="0.72"
        />
        {/* Closer sunlit Zagros ridges */}
        <path
          d="M0 212 L110 176 L205 198 L305 158 L415 186 L515 142 L610 170 L640 158 L640 240 L0 240 Z"
          fill="url(#mtnFront)"
        />
        {/* Subtle snow/gold rim highlights on right ridge */}
        <path
          d="M515 142 L480 162 L526 168 L548 152 Z"
          fill="#FFE4A3"
          opacity="0.4"
        />

        {/* Flagpole */}
        <rect x="44" y="42" width="6" height="198" rx="3" fill="url(#poleGold)" />
        <circle cx="47" cy="38" r="6" fill="#FFD966" stroke="#9C6B14" strokeWidth="1.5" />

        {/* Waving Kurdistan Flag */}
        <g transform="translate(50, 46)">
          <path
            d="M0 6 C55 -8, 120 18, 198 4 L198 46 C120 60, 55 34, 0 48 Z"
            fill="#E31E24"
          />
          <path
            d="M0 48 C55 34, 120 60, 198 46 L198 88 C120 102, 55 76, 0 90 Z"
            fill="#FFFFFF"
          />
          <path
            d="M0 90 C55 76, 120 102, 198 88 L198 130 C120 144, 55 118, 0 132 Z"
            fill="#1D8A3E"
          />
          <g transform="translate(99, 69)">
            {Array.from({ length: 21 }).map((_, idx) => (
              <polygon
                key={idx}
                points="0,-29 3.4,-13 -3.4,-13"
                fill="#FEBD11"
                transform={`rotate(${(idx * 360) / 21})`}
              />
            ))}
            <circle cx="0" cy="0" r="14.5" fill="#FEBD11" />
          </g>
          <path
            d="M0 6 C55 -8, 120 18, 198 4 L198 130 C120 144, 55 118, 0 132 Z"
            fill="url(#flagShade)"
          />
        </g>
      </svg>

      {/* Subtle right-side contrast scrim */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            'linear-gradient(270deg, rgba(24, 56, 118, 0.72) 0%, rgba(36, 76, 146, 0.42) 48%, rgba(36, 76, 146, 0) 76%)',
        }}
      />

      {/* Text Copy (RTL right side) */}
      <div className="relative z-10 h-full flex flex-col justify-center items-start p-5 sm:p-6 pr-6 sm:pr-7 max-w-[68%]">
        <div className="w-16 h-[2px] bg-[#FFE48A]/80 mb-2.5 rounded-full" />
        <p className="text-sm sm:text-lg font-bold text-white/95 drop-shadow-md leading-snug">
          هەمیشە بەرز بێت
        </p>
        <h2 className="text-xl sm:text-[26px] lg:text-3xl font-extrabold text-[#FFE169] drop-shadow-lg leading-tight mt-0.5 tracking-wide">
          ئاڵای کوردستان
        </h2>
      </div>
    </div>
  );
}
