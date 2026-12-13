const paths = {
  cards: 'M8 7h12a1 1 0 0 1 1 1v12H7V8a1 1 0 0 1 1-1ZM4 16 2 5l14-2 .4 2M11 12h6M11 15h4',
  plan: 'M4 5h16v16H4z M8 3v4M16 3v4M4 10h16M8 15l3 3 5-5',
  translate: 'M3 5h12M9 3v2M12 5Q11 13 3 17M6 8q1 4 6 7M13 21l4-11 4 11M14 18h6',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  shelf: 'M3 4h4v16H3z M7 6h4v14H7z M13 5l4-1 4 15-4 1z M3 8h4 M7 16h4',
  bookmark: 'M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4z',
  outline: 'M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1',
  fit: 'M3 4v16M21 4v16M6 12h12M9 9l-3 3 3 3M15 9l3 3-3 3',
  prev: 'M15 6l-6 6 6 6',
  next: 'M9 6l6 6-6 6',
  minus: 'M5 12h14',
  plus: 'M5 12h14M12 5v14',
  spark: 'M10 4Q11 12 19 13Q11 14 10 22Q9 14 1 13Q9 12 10 4ZM19 2v6M16 5h6',
  concepts: 'M12 2l4 4-4 4-4-4z M3 15h6v6H3z M21 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M12 10v2M6 15v-3h12v3',
  teach: 'M3 5h18v13H3zM8 22l4-4 4 4M7 13l3-3 3 2 4-4',
}

export function BookIcon({ name, size = 18, filled = false }: { name: keyof typeof paths; size?: number; filled?: boolean }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>
}
