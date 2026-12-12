import React from 'react';

export const USER_AVATAR_SRC = '/avatars/user.jpg';

export const USER_PROFILE = {
  name: '用户',
  role: '',
  avatar: USER_AVATAR_SRC,
} as const;

export const AVATAR_CHOICES = [
  { id: 'baiyou', label: '白游', src: '/avatars/baiyou.jpg' },
  { id: 'wuxian', label: '无限', src: '/avatars/wuxian.jpg' },
  { id: 'luye', label: '鹿野', src: '/avatars/luye.jpg' },
  { id: 'kali', label: '卡里', src: '/avatars/kali.jpg' },
  { id: 'laojun', label: '老君', src: '/avatars/laojun.jpg' },
  { id: 'nezha', label: '哪吒', src: '/avatars/nezha.jpg' },
  { id: 'xiaohei', label: '小黑', src: '/avatars/xiaohei.jpg' },
  { id: 'zeyu', label: '泽宇', src: '/avatars/zeyu.jpg' },
  { id: 'xuhuai', label: '虚淮', src: '/avatars/xuhuai.jpg?v=2' },
  { id: 'explorer', label: '探索者', src: 'chibi:explorer' },
];

function resolveChibiKey(src?: string): 'builder' | 'reviewer' | 'ops-reviewer' | 'explorer' | null {
  if (!src) return null;
  if (src.includes('builder')) return 'builder';
  if (src.includes('ops-reviewer')) return 'ops-reviewer';
  if (src.includes('reviewer')) return 'reviewer';
  if (src.includes('explorer')) return 'explorer';
  return null;
}

const THEME_BG_STYLE: React.CSSProperties = {
  background:
    'radial-gradient(circle at 32% 24%, color-mix(in srgb, var(--accent) 42%, var(--bg-panel)), color-mix(in srgb, var(--accent) 14%, var(--bg-canvas)) 72%, var(--bg-canvas) 100%)',
};

export function BrandLogo({ size = 28, className = '' }: { size?: number; className?: string }) {
  const radiusClass = size >= 40 ? 'rounded-xl' : 'rounded-lg';
  return (
    <div
      style={{
        width: size,
        height: size,
        borderColor: 'color-mix(in srgb, var(--accent) 40%, var(--border-subtle))',
        boxShadow: '0 0 14px color-mix(in srgb, var(--accent) 28%, transparent)',
      }}
      className={`relative shrink-0 overflow-hidden ${radiusClass} border bg-[#efa952] ${className}`}
      title="众生之门"
    >
      <img
        src="/logo-shanxin.gif?v=2"
        alt="众生之门 Logo"
        className="h-full w-full object-cover object-center select-none"
        draggable={false}
      />
    </div>
  );
}

export function AntigravityLogo({ size = 28 }: { size?: number }) {
  const gradId = React.useId();
  return (
    <div
      style={{
        width: size,
        height: size,
        ...THEME_BG_STYLE,
        borderColor: 'color-mix(in srgb, var(--accent) 40%, var(--border-subtle))',
        boxShadow: '0 0 10px color-mix(in srgb, var(--accent) 20%, transparent)',
      }}
      className="relative flex shrink-0 items-center justify-center rounded-lg border"
      title="Antigravity"
    >
      <svg viewBox="0 0 32 32" className="h-[72%] w-[72%]" fill="none" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id={gradId} x1="4" y1="28" x2="28" y2="4" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#38bdf8" />
            <stop offset="52%" stopColor="#818cf8" />
            <stop offset="100%" stopColor="#f472b6" />
          </linearGradient>
        </defs>
        <path
          d="M16 4.5L6.5 26.5H11.3L13.3 21.6H18.7L20.7 26.5H25.5L16 4.5ZM14.6 17.8L16 14.1L17.4 17.8H14.6Z"
          fill={`url(#${gradId})`}
        />
        <circle cx="16" cy="5.5" r="2.1" fill="#e0f2fe" />
      </svg>
    </div>
  );
}

export function CodexLogo({ size = 28 }: { size?: number }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        ...THEME_BG_STYLE,
        borderColor: 'color-mix(in srgb, var(--accent) 40%, var(--border-subtle))',
        boxShadow: '0 0 10px color-mix(in srgb, var(--accent) 20%, transparent)',
      }}
      className="relative flex shrink-0 items-center justify-center rounded-lg border"
      title="OpenAI Codex"
    >
      <svg viewBox="0 0 24 24" className="h-[68%] w-[68%]" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path
          d="M21.2 10.1a5.4 5.4 0 0 0-.46-4.44 5.5 5.5 0 0 0-5.92-2.64A5.4 5.4 0 0 0 10.75 1.2a5.5 5.5 0 0 0-5.24 3.8A5.4 5.4 0 0 0 1.9 7.62a5.5 5.5 0 0 0 .68 6.45 5.4 5.4 0 0 0 .46 4.44 5.5 5.5 0 0 0 5.92 2.64 5.4 5.4 0 0 0 4.07 1.82 5.5 5.5 0 0 0 5.25-3.8 5.4 5.4 0 0 0 3.6-2.62 5.5 5.5 0 0 0-.68-6.45Z"
          stroke="#10b981"
          strokeWidth="1.75"
          strokeLinejoin="round"
        />
        <circle cx="12" cy="12" r="2.7" stroke="#6ee7b7" strokeWidth="1.6" />
        <path
          d="M12 9.3V5.2M14.3 10.7L17.9 8.6M14.3 13.3L17.9 15.4M12 14.7V18.8M9.7 13.3L6.1 15.4M9.7 10.7L6.1 8.6"
          stroke="#10b981"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}

function ChibiSvg({ kind }: { kind: 'builder' | 'reviewer' | 'ops-reviewer' | 'explorer' }) {
  return (
    <div style={THEME_BG_STYLE} className="h-full w-full">
      <svg viewBox="0 0 120 120" className="h-full w-full" xmlns="http://www.w3.org/2000/svg">
        {/* Subtle Theme Ambient Glow */}
        <circle cx="94" cy="24" r="16" style={{ fill: 'var(--accent)' }} opacity="0.22" />

        {kind === 'builder' && (
          <>
            {/* Emerald Hoodie (Original Character Color) */}
            <path d="M22 120 C24 91 38 82 60 82 C82 82 96 91 98 120 Z" fill="#059669" />
            <path d="M44 85 Q60 98 76 85" fill="none" stroke="#a7f3d0" strokeWidth="3" strokeLinecap="round" />
            <circle cx="52" cy="100" r="2.2" fill="#d1fae5" />
            <circle cx="68" cy="100" r="2.2" fill="#d1fae5" />
            <rect x="53" y="75" width="14" height="12" rx="6" fill="#fdd5b8" />
            <circle cx="29" cy="59" r="7" fill="#fdd5b8" />
            <circle cx="91" cy="59" r="7" fill="#fdd5b8" />
            <circle cx="60" cy="56" r="30" fill="#ffe2cc" />
            <path
              d="M29 55 C28 30 43 20 60 20 C77 20 92 30 91 55 C88 42 80 35 72 34 C68 41 61 44 54 36 C46 43 36 44 29 55 Z"
              fill="#2a2433"
            />
            <path d="M56 20 Q62 12 69 21" fill="none" stroke="#2a2433" strokeWidth="4" strokeLinecap="round" />
            <ellipse cx="41" cy="64" rx="5.5" ry="3.2" fill="#ff8fa3" opacity="0.52" />
            <ellipse cx="79" cy="64" rx="5.5" ry="3.2" fill="#ff8fa3" opacity="0.52" />
            <ellipse cx="47" cy="56" rx="4.5" ry="5.5" fill="#1e1b24" />
            <ellipse cx="73" cy="56" rx="4.5" ry="5.5" fill="#1e1b24" />
            <circle cx="48.6" cy="54" r="1.8" fill="#ffffff" />
            <circle cx="74.6" cy="54" r="1.8" fill="#ffffff" />
            <circle cx="47" cy="56" r="9.5" fill="rgba(255,255,255,0.14)" stroke="#1f2937" strokeWidth="2.3" />
            <circle cx="73" cy="56" r="9.5" fill="rgba(255,255,255,0.14)" stroke="#1f2937" strokeWidth="2.3" />
            <line x1="56.5" y1="56" x2="63.5" y2="56" stroke="#1f2937" strokeWidth="2.3" />
            <path d="M54 67 Q60 73 66 67" fill="none" stroke="#9a4e42" strokeWidth="2.5" strokeLinecap="round" />
            <rect x="81" y="88" width="24" height="16" rx="5" fill="#111827" stroke="#6ee7b7" strokeWidth="1.6" />
            <text x="93" y="99.5" textAnchor="middle" fill="#6ee7b7" fontFamily="Consolas,monospace" fontSize="9" fontWeight="bold">
              &lt;/&gt;
            </text>
          </>
        )}

        {kind === 'reviewer' && (
          <>
            {/* Amber Detective Coat & Beret (Original Character Color) */}
            <path d="M22 120 C24 91 38 82 60 82 C82 82 96 91 98 120 Z" fill="#d97706" />
            <path d="M46 84 L60 98 L74 84" fill="#fef3c7" />
            <path d="M60 94 L56 112 L64 112 Z" fill="#dc2626" />
            <rect x="53" y="75" width="14" height="12" rx="6" fill="#fdd5b8" />
            <circle cx="29" cy="60" r="7" fill="#fdd5b8" />
            <circle cx="91" cy="60" r="7" fill="#fdd5b8" />
            <circle cx="60" cy="58" r="29" fill="#ffe3cc" />
            <path
              d="M30 56 C30 34 45 25 60 25 C75 25 90 34 90 56 C84 44 76 38 66 39 C60 44 50 43 44 39 C37 42 33 48 30 56 Z"
              fill="#5b3420"
            />
            <ellipse cx="62" cy="27" rx="31" ry="12" transform="rotate(-7 62 27)" fill="#f59e0b" stroke="#92400e" strokeWidth="1.8" />
            <circle cx="63" cy="14" r="3.5" fill="#92400e" />
            <ellipse cx="42" cy="66" rx="5.2" ry="3" fill="#ff8fa3" opacity="0.52" />
            <ellipse cx="78" cy="66" rx="5.2" ry="3" fill="#ff8fa3" opacity="0.52" />
            <ellipse cx="48" cy="58" rx="4.4" ry="5.4" fill="#231915" />
            <ellipse cx="72" cy="58" rx="4.4" ry="5.4" fill="#231915" />
            <circle cx="49.5" cy="56" r="1.8" fill="#ffffff" />
            <circle cx="73.5" cy="56" r="1.8" fill="#ffffff" />
            <path d="M54 69 Q60 74 66 68" fill="none" stroke="#8a4437" strokeWidth="2.4" strokeLinecap="round" />
            <line x1="94" y1="96" x2="104" y2="106" stroke="#78350f" strokeWidth="4.5" strokeLinecap="round" />
            <circle cx="88" cy="90" r="10" fill="rgba(255,255,255,0.38)" stroke="#fef3c7" strokeWidth="2.8" />
            <path d="M84 86 Q88 83 91 86" fill="none" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" />
          </>
        )}

        {kind === 'ops-reviewer' && (
          <>
            {/* Sky-Blue Headphones & Outfit (Original Character Color) */}
            <circle cx="25" cy="70" r="13" fill="#4c2c24" />
            <circle cx="95" cy="70" r="13" fill="#4c2c24" />
            <path d="M23 120 C26 92 40 83 60 83 C80 83 94 92 97 120 Z" fill="#2563eb" />
            <path d="M48 84 Q60 95 72 84" fill="#e0f2fe" />
            <rect x="53" y="75" width="14" height="12" rx="6" fill="#fdd5b8" />
            <circle cx="60" cy="57" r="29" fill="#ffe5d0" />
            <path
              d="M30 57 C29 31 44 21 60 21 C76 21 91 31 90 57 C85 43 78 37 69 36 C65 44 55 44 51 36 C42 37 35 43 30 57 Z"
              fill="#4c2c24"
            />
            <path d="M26 56 C26 27 42 16 60 16 C78 16 94 27 94 56" fill="none" stroke="#e0f2fe" strokeWidth="5.2" strokeLinecap="round" />
            <rect x="20" y="48" width="11" height="20" rx="5.5" fill="#38bdf8" stroke="#e0f2fe" strokeWidth="2" />
            <rect x="89" y="48" width="11" height="20" rx="5.5" fill="#38bdf8" stroke="#e0f2fe" strokeWidth="2" />
            <ellipse cx="42" cy="65" rx="5.5" ry="3.2" fill="#fb7185" opacity="0.52" />
            <ellipse cx="78" cy="65" rx="5.5" ry="3.2" fill="#fb7185" opacity="0.52" />
            <ellipse cx="48" cy="57" rx="4.5" ry="5.5" fill="#1e1b24" />
            <ellipse cx="72" cy="57" rx="4.5" ry="5.5" fill="#1e1b24" />
            <circle cx="49.5" cy="55" r="1.9" fill="#ffffff" />
            <circle cx="73.5" cy="55" r="1.9" fill="#ffffff" />
            <path d="M53 67 Q60 75 67 67 Z" fill="#f43f5e" />
            <circle cx="88" cy="95" r="9" fill="#e0f2fe" />
            <path d="M88 90 L89.6 93.4 L93.4 93.8 L90.6 96.3 L91.3 100 L88 98.1 L84.7 100 L85.4 96.3 L82.6 93.8 L86.4 93.4 Z" fill="#f59e0b" />
          </>
        )}

        {kind === 'explorer' && (
          <>
            {/* Violet Explorer Jacket & Gold Star (Original Character Color) */}
            <path d="M22 120 C24 91 38 82 60 82 C82 82 96 91 98 120 Z" fill="#7c3aed" />
            <path d="M46 84 Q60 97 74 84" fill="#f3e8ff" />
            <rect x="53" y="75" width="14" height="12" rx="6" fill="#fdd5b8" />
            <circle cx="29" cy="59" r="7" fill="#fdd5b8" />
            <circle cx="91" cy="59" r="7" fill="#fdd5b8" />
            <circle cx="60" cy="57" r="29" fill="#ffe3cc" />
            <path
              d="M29 56 C28 31 44 20 60 20 C76 20 92 31 91 56 C86 43 79 36 70 36 C65 44 55 43 49 35 C41 40 34 45 29 56 Z"
              fill="#2e1f47"
            />
            <path d="M60 20 Q64 9 72 12" fill="none" stroke="#2e1f47" strokeWidth="3.2" strokeLinecap="round" />
            <circle cx="74" cy="12" r="4.2" fill="#fde047" />
            <ellipse cx="42" cy="65" rx="5.2" ry="3" fill="#f472b6" opacity="0.52" />
            <ellipse cx="78" cy="65" rx="5.2" ry="3" fill="#f472b6" opacity="0.52" />
            <ellipse cx="48" cy="57" rx="4.5" ry="5.5" fill="#1e1b24" />
            <ellipse cx="72" cy="57" rx="4.5" ry="5.5" fill="#1e1b24" />
            <circle cx="49.5" cy="55" r="1.9" fill="#ffffff" />
            <circle cx="73.5" cy="55" r="1.9" fill="#ffffff" />
            <path d="M54 68 Q60 73 66 68" fill="none" stroke="#8a4437" strokeWidth="2.4" strokeLinecap="round" />
            <circle cx="89" cy="94" r="9.5" fill="#1e1038" stroke="#e9d5ff" strokeWidth="1.8" />
            <polygon points="89,87 92,94 89,101 86,94" fill="#fde047" />
          </>
        )}
      </svg>
    </div>
  );
}

function AnimeSkillOverlay({ botId }: { botId?: string }) {
  if (botId === 'baiyou') {
    // 白游：烛微感知波纹 + 银蓝扫描线 + 灵质粒子
    return (
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="avatar-fx-zhuwei-scan" />
        <div className="avatar-fx-zhuwei-ring" />
        <span
          className="avatar-fx-mote"
          style={{ left: '20%', bottom: '12%', width: 3.5, height: 3.5, background: '#bae6fd', boxShadow: '0 0 6px #38bdf8', animationDelay: '0s' }}
        />
        <span
          className="avatar-fx-mote"
          style={{ left: '72%', bottom: '18%', width: 3, height: 3, background: '#e0f2fe', boxShadow: '0 0 6px #7dd3fc', animationDelay: '0.65s' }}
        />
        <span
          className="avatar-fx-mote"
          style={{ left: '48%', bottom: '8%', width: 2.5, height: 2.5, background: '#7dd3fc', boxShadow: '0 0 5px #0ea5e9', animationDelay: '1.25s' }}
        />
      </div>
    );
  }

  if (botId === 'kali') {
    // 卡里：经典动漫墨镜斜向反光「叮！」+ 翡翠木系灵质粒子
    return (
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="avatar-fx-shades-glint" />
        <svg viewBox="0 0 24 24" className="avatar-fx-shades-star" fill="none">
          <path d="M12 1L14.4 9.6L23 12L14.4 14.4L12 23L9.6 14.4L1 12L9.6 9.6L12 1Z" fill="#ffffff" />
        </svg>
        <span
          className="avatar-fx-mote"
          style={{ left: '18%', bottom: '10%', width: 3.5, height: 3.5, background: '#a7f3d0', boxShadow: '0 0 6px #10b981', animationDelay: '0.1s' }}
        />
        <span
          className="avatar-fx-mote"
          style={{ left: '78%', bottom: '16%', width: 3, height: 3, background: '#6ee7b7', boxShadow: '0 0 6px #34d399', animationDelay: '0.85s' }}
        />
      </div>
    );
  }

  if (botId === 'nezha') {
    // 哪吒：无底色、大号细体滚动字幕从头像正中滑过「空间系真是烦死啦！」
    return (
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="avatar-fx-nezha-banner">
          <span className="avatar-fx-nezha-text">空间系真是烦死啦！</span>
        </div>
      </div>
    );
  }

  // Fallback subtle anime spirit motes for custom bots without a GIF
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="avatar-fx-zhuwei-scan" />
      <span
        className="avatar-fx-mote"
        style={{ left: '26%', bottom: '12%', width: 3, height: 3, background: '#fef08a', boxShadow: '0 0 6px #fbbf24', animationDelay: '0.2s' }}
      />
      <span
        className="avatar-fx-mote"
        style={{ left: '70%', bottom: '16%', width: 3, height: 3, background: '#ffffff', boxShadow: '0 0 6px var(--accent)', animationDelay: '1.0s' }}
      />
    </div>
  );
}

export function BotAvatar({
  src,
  workingSrc,
  botId,
  fallback,
  size = 32,
  active = false,
  working = false,
}: {
  src?: string;
  workingSrc?: string;
  botId?: string;
  fallback: string;
  size?: number;
  active?: boolean;
  working?: boolean;
}) {
  const [failed, setFailed] = React.useState(false);
  const [workingFailed, setWorkingFailed] = React.useState(false);
  React.useEffect(() => {
    setFailed(false);
  }, [src]);
  React.useEffect(() => {
    setWorkingFailed(false);
  }, [workingSrc]);
  const chibiKey = resolveChibiKey(src);

  const frameStyle: React.CSSProperties = {
    width: size,
    height: size,
    borderColor: active
      ? 'color-mix(in srgb, var(--accent) 75%, white 20%)'
      : 'color-mix(in srgb, var(--accent) 32%, var(--border-subtle))',
    boxShadow: active
      ? '0 0 14px color-mix(in srgb, var(--accent) 48%, transparent)'
      : '0 0 8px color-mix(in srgb, var(--accent) 14%, transparent)',
  };

  const renderInner = (extraClass = '') => {
    if (chibiKey) {
      return (
        <div className={`h-full w-full ${extraClass}`}>
          <ChibiSvg kind={chibiKey} />
        </div>
      );
    }
    if (src && !failed) {
      return (
        <img
          src={src}
          alt={fallback}
          onError={() => setFailed(true)}
          className={`h-full w-full object-cover bg-[var(--bg-surface)] ${extraClass}`}
        />
      );
    }
    return (
      <div
        style={{ background: 'color-mix(in srgb, var(--accent) 18%, var(--bg-surface))' }}
        className={`flex h-full w-full items-center justify-center text-[12px] font-semibold text-[var(--text-primary)] ${extraClass}`}
      >
        {fallback}
      </div>
    );
  };

  if (working) {
    const useWorkingImage = Boolean(workingSrc && !workingFailed);
    const isAnimatedWorkingGif = Boolean(useWorkingImage && /\.gif(?:$|[?#])/i.test(workingSrc || ''));
    return (
      <div style={{ width: size, height: size }} className="shrink-0 overflow-hidden avatar-working-shell">
        <div className="avatar-working-inner">
          {useWorkingImage ? (
            <>
              <img
                src={workingSrc}
                alt={fallback}
                onError={() => setWorkingFailed(true)}
                className={`h-full w-full object-cover bg-[var(--bg-surface)] ${isAnimatedWorkingGif ? '' : 'avatar-anime-zoom'}`}
              />
              {(!isAnimatedWorkingGif || botId === 'nezha') && <AnimeSkillOverlay botId={botId} />}
            </>
          ) : (
            <>
              {renderInner('avatar-anime-zoom')}
              <AnimeSkillOverlay botId={botId} />
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div style={frameStyle} className="shrink-0 overflow-hidden rounded-xl border">
      {renderInner()}
    </div>
  );
}
