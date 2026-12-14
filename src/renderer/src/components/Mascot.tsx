export function Mascot({ size, className }: { size?: number | string; className?: string }) {
  return (
    <svg
      className={`mascot ${className ?? ''}`}
      style={{ width: size ?? '100%', height: size ?? '100%' }}
      viewBox="0 0 200 200"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="mHead" cx="36%" cy="28%" r="76%">
          <stop offset="0%" stopColor="#ffe6c2" />
          <stop offset="52%" stopColor="#ffb257" />
          <stop offset="100%" stopColor="#ee7538" />
        </radialGradient>
        <radialGradient id="mBody" cx="40%" cy="30%" r="75%">
          <stop offset="0%" stopColor="#ffa566" />
          <stop offset="100%" stopColor="#e0642f" />
        </radialGradient>
        <linearGradient id="mEar" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#b6f5dc" />
          <stop offset="100%" stopColor="#3fae87" />
        </linearGradient>
      </defs>

      <ellipse className="m-shadow" cx="100" cy="194" rx="44" ry="6" fill="#000000" opacity="0.16" />

      {/* 耳朵（左：截图，右：通话） */}
      <g className="m-ear m-ear--l">
        <ellipse
          cx="41"
          cy="82"
          rx="20"
          ry="31"
          fill="url(#mEar)"
          stroke="rgba(20,104,80,0.25)"
          strokeWidth="1.4"
          transform="rotate(-12 41 82)"
        />
        <ellipse
          cx="43"
          cy="84"
          rx="8"
          ry="16"
          fill="#ffffff"
          opacity="0.42"
          transform="rotate(-12 43 84)"
        />
      </g>
      <g className="m-ear m-ear--r">
        <ellipse
          cx="159"
          cy="82"
          rx="20"
          ry="31"
          fill="url(#mEar)"
          stroke="rgba(20,104,80,0.25)"
          strokeWidth="1.4"
          transform="rotate(12 159 82)"
        />
        <ellipse
          cx="157"
          cy="84"
          rx="8"
          ry="16"
          fill="#ffffff"
          opacity="0.42"
          transform="rotate(12 157 84)"
        />
      </g>

      {/* 触角 */}
      <path
        d="M86 52 C80 36 68 26 57 22"
        stroke="#c96c33"
        strokeWidth="6.5"
        fill="none"
        strokeLinecap="round"
      />
      <circle cx="57" cy="22" r="7.5" fill="#c96c33" />
      <path
        d="M114 52 C120 36 132 26 143 22"
        stroke="#c96c33"
        strokeWidth="6.5"
        fill="none"
        strokeLinecap="round"
      />
      <circle cx="143" cy="22" r="7.5" fill="#c96c33" />

      {/* 头 */}
      <circle className="m-head" cx="100" cy="94" r="46" fill="url(#mHead)" />
      <ellipse cx="84" cy="72" rx="18" ry="12" fill="#ffffff" opacity="0.18" transform="rotate(-18 84 72)" />

      {/* 眼睛 */}
      <g className="m-eyes">
        <ellipse cx="84" cy="90" rx="8.6" ry="9.8" fill="#33200f" />
        <ellipse cx="116" cy="90" rx="8.6" ry="9.8" fill="#33200f" />
        <circle cx="87" cy="86" r="3" fill="#ffffff" opacity="0.95" />
        <circle cx="119" cy="86" r="3" fill="#ffffff" opacity="0.95" />
      </g>

      {/* 腮红 + 嘴 */}
      <ellipse cx="68" cy="110" rx="8" ry="5" fill="#ff8f5a" opacity="0.35" />
      <ellipse cx="132" cy="110" rx="8" ry="5" fill="#ff8f5a" opacity="0.35" />
      <path
        d="M92 110 Q100 116 108 110"
        stroke="#33200f"
        strokeWidth="3.6"
        fill="none"
        strokeLinecap="round"
      />

      {/* 身体 */}
      <ellipse cx="100" cy="158" rx="33" ry="25" fill="url(#mBody)" />
      <ellipse cx="100" cy="161" rx="19" ry="14" fill="#ffe0c2" opacity="0.5" />
      <rect x="82" y="178" width="13" height="9" rx="4.5" fill="#c96c33" />
      <rect x="105" y="178" width="13" height="9" rx="4.5" fill="#c96c33" />
    </svg>
  )
}
