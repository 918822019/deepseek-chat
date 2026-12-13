const paths = {
  pin: 'M9 4h6M10 4v6l-4 4v2h12v-2l-4-4V4M12 16v5',
  folder: 'M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
  file: 'M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6',
  image: 'M4 4h16v16H4z M4 16l5-5 4 4 2-2 5 5 M16 8a1 1 0 1 0 0 .01Z',
  tasks:
    'M7 3h11a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z M8 9l1 1 2-2 M13 9h4 M8 15l1 1 2-2 M13 15h4',
  history: 'M3 11a9 9 0 1 1 2.6 7 M3 5v6h6 M12 7v5l3 2',
  plugin: 'M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-12 0V8Zm6 9v4',
  arrow: 'M5 12h14 M14 7l5 5-5 5',
  add: 'M12 5v14 M5 12h14',
  layers: 'm12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5',
  send: 'M12 19V5m-6 6 6-6 6 6',
  calendar: 'M4 6h16v15H4z M4 10h16 M8 3v5 M16 3v5 M8 14h2 M13 14h3 M8 17h4',
  compare: 'M4 4h7v14H4z M14 7h6v14h-6z M6 8h3 M6 11h3 M16 11h2 M16 14h2',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM3 12h18 M12 3c4 4 4 14 0 18-4-4-4-14 0-18Z',
  files: 'M8 3h8l4 4v13H8z M15 3v5h5 M5 7H3v15h12v-1',
  down: 'm6 9 6 6 6-6',
  back: 'M19 12H5m5-5-5 5 5 5',
  preview: 'M4 4h16v16H4z M13 4v16 M16 9h2 M16 12h2',
  external: 'M13 4h7v7 M20 4l-8 8 M10 5H5v14h14v-5',
  check: 'm5 12 4 4 10-10',
  stop: 'M7 7h10v10H7z',
  dot: 'M11 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0',
  shield: 'M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z',
  dashboard: 'M4 19h16 M7 16v-5 M12 16V7 M17 16v-8',
} as const

export const TaskIcon = ({ name, size = 18 }: { name: keyof typeof paths; size?: number }) => (
  <svg
    aria-hidden="true"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.65"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d={paths[name]} />
  </svg>
)
