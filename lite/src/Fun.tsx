import { useEffect, useMemo, useState } from 'react'

export const APP_NAME = 'Glitz Pit'

/** The app's sign: a marquee with bulbs. */
export function Sign() {
  return (
    <div className="sign" role="img" aria-label={APP_NAME}>
      <span className="sign-name" aria-hidden>Glitz <span className="star">★</span> Pit</span>
      <span className="sign-tag" aria-hidden>Every contender, ranked</span>
    </div>
  )
}

/** A paper star that flips while the AI works. */
export function StarSpinner() {
  return (
    <svg className="spinner" viewBox="0 0 100 100" aria-hidden>
      <polygon
        points="50,5 62,36 96,37 69,58 79,92 50,72 21,92 31,58 4,37 38,36"
        fill="#ffcf3f" stroke="#2a1f3d" strokeWidth="6" strokeLinejoin="round"
      />
      <circle cx="40" cy="50" r="4" fill="#2a1f3d" />
      <circle cx="60" cy="50" r="4" fill="#2a1f3d" />
    </svg>
  )
}

const COLORS = ['#ff6b6b', '#ffa94d', '#ffd93d', '#8ce99a', '#74c0fc', '#b197fc', '#ffffff', '#f783ac']

/** Paper confetti, falling once, for when a list is done. */
export function Confetti({ pieces = 80 }: { pieces?: number }) {
  const [on, setOn] = useState(true)
  useEffect(() => {
    const timer = setTimeout(() => setOn(false), 4500)
    return () => clearTimeout(timer)
  }, [])
  const scraps = useMemo(() => Array.from({ length: pieces }, (_, i) => ({
    left: `${Math.random() * 100}%`,
    background: COLORS[i % COLORS.length],
    '--time': `${2.2 + Math.random() * 1.6}s`,
    '--delay': `${Math.random() * 0.6}s`,
    '--drift': `${(Math.random() - 0.5) * 160}px`,
    '--spin': `${(Math.random() - 0.5) * 1440}deg`,
    width: `${7 + Math.random() * 7}px`,
  }) as React.CSSProperties), [pieces])
  if (!on) return null
  return <div className="confetti" aria-hidden>{scraps.map((style, i) => <i key={i} style={style} />)}</div>
}
