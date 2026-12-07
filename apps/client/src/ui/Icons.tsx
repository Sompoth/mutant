import type { CSSProperties } from 'react'

const paths = {
  shop: 'M3 10l2-6h14l2 6M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0M5 13v7h14v-7',
  mission: 'M7 4h2l1-2h4l1 2h2v3H7zM5 5H3v16h18V5h-2M7 14l3 3 6-7',
  pass: 'M3 7l15-4 3 11-15 4-1-4a2 2 0 0 0-1-4zM15 6l2 7',
  bell: 'M5 16l2-3V9a5 5 0 0 1 10 0v4l2 3v1H5zM10 20a2 2 0 0 0 4 0',
  coin: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4 3 5-3 5-3-5z',
  crystal: 'm2 9 5-5h10l5 5-10 12zM2 9h20M8 9l4 12 4-12-4-5z',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  orbit: 'M12 3a9 9 0 1 0 9 9M20 3l1 3 2 1-2 1-1 3-1-3-2-1 2-1zM8 13a4 4 0 1 0 8 0 4 4 0 0 0-8 0z',

  endless: 'M12 12c-2-3-4-5-6-5a5 5 0 0 0 0 10c2 0 4-2 6-5s4-5 6-5a5 5 0 0 1 0 10c-2 0-4-2-6-5Z',
  duel: 'm4 3 3 1 11 12-2 2L4 6zM3 20l4-4m-4-1 6 6M21 3l-1 4-5 5m-5 2-3 4-2-2 4-4m8 5 4 4m-6 0 6-6',
  people:
    'M15 20v-2a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Zm4-3a3.5 3.5 0 0 1 0 7m3 3a5 5 0 0 1 3 5',
  trophy:
    'M7 3h10v5a5 5 0 0 1-10 0V3Zm0 2H3v2a4 4 0 0 0 5 4m9-6h4v2a4 4 0 0 1-5 4m-4 2v5m-4 3h8m-6-3h4',
  flag: 'M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0',
  person: 'M15.5 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM4 21v-2a8 8 0 0 1 16 0v2',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-5v6l4 2',
  box: 'm3 7 9-4 9 4-9 5-9-5Zm0 0v10l9 5 9-5V7m-9 5v10',
  close: 'm6 6 12 12M18 6 6 18',
  settings: 'M4 7h6m4 0h6M4 17h10m4 0h2M10 4v6m6 4v6',
  rank: 'm4 9 4 3 4-7 4 7 4-3-2 9H6z',
  map: 'm3 5 6-2 6 3 6-2v15l-6 2-6-3-6 2zm6-2v15m6-12v15',
  split: 'M12 21v-5c0-5-5-5-7-11m0 5V5h5m2 11c0-5 5-5 7-11m-5 0h5v5',
  disruptor: 'm3 20 5-5m1 0 7-7m-2-2 5-3 2 2-3 5m-8 5-2-2',
  dust: 'M12 2v4m-2-2h4M5 10v4m-2-2h4m9-2v6m-3-3h6m-9 4v4m-2-2h4m9 0v2',
  wave: 'M4 10a3 3 0 0 1 0 4m4-7a7 7 0 0 1 0 10m5-13a11 11 0 0 1 0 16m5-18a15 15 0 0 1 0 20',
  eject: 'm5 18 5-5m2-3 6-6m-5 0h5v5M5 18c-2-2-3-5-1-7s5-1 7 1 3 5 1 7-5 1-7-1z',
  lock: 'M6 10h12v10H6zm3 0V7a3 3 0 0 1 6 0v3',
  fullscreen: 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5',
  minimize: 'M3 8h5V3m13 5h-5V3M8 21v-5H3m13 5v-5h5',
  scope: 'M12 2v4m0 12v4M2 12h4m12 0h4M18 12a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm-6-1v2',
  pulse: 'M2 13h4l3-8 4 14 3-9 2 3h4',
  chevron: 'm6 14 6-6 6 6',
  minus: 'M5 12h14',
  plus: 'M5 12h14m-7-7v14',
  fit: 'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5m-3-10a2 2 0 1 0 0 4 2 2 0 0 0 0-4',
  mouse: 'M7 11V8a5 5 0 0 1 10 0v8a5 5 0 0 1-10 0v-5Zm5-5v5',
  hand: 'M7.2 12V6a1.4 1.4 0 0 1 2.8 0v5-7a1.4 1.4 0 0 1 2.8 0v7-6a1.4 1.4 0 0 1 2.8 0v6-3a1.4 1.4 0 0 1 2.8 0v7c0 4-2.8 6-6.2 6-2.2 0-3.5-.9-4.9-2.7l-3.5-4.7a1.4 1.4 0 0 1 2.1-1.9l2 2',
  layers: 'm3 8 9-5 9 5-9 5-9-5Zm1 5 8 4 8-4M4 17l8 4 8-4',
  signal: 'M4 19v-3m5 3v-7m5 7V8m5 11V4',
  terminal: 'm4 6 5 5-5 5m8 1h7',
}
export type IconName = keyof typeof paths
export function Icon({
  name,
  size = 16,
  style,
}: {
  name: IconName
  size?: number
  style?: CSSProperties
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      style={style}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}
