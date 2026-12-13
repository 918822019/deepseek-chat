import { create } from 'zustand'

const key = 'chat-demo:pinned-sessions'
function readPins(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(ids) ? [...new Set(ids.filter((id) => typeof id === 'string'))] : []
  } catch {
    return []
  }
}

export const usePinnedSessions = create<{ ids: string[] }>(() => ({ ids: readPins() }))

export function savePins(ids: string[]) {
  usePinnedSessions.setState({ ids })
  try {
    localStorage.setItem(key, JSON.stringify(ids))
  } catch {
    // Pins remain available for the current page.
  }
}

export function unpinSession(id: string) {
  const { ids } = usePinnedSessions.getState()
  if (ids.includes(id)) {
    savePins(ids.filter((pin) => pin !== id))
  }
}

export function toggleSessionPin(id: string) {
  const { ids } = usePinnedSessions.getState()
  if (ids.includes(id)) {
    unpinSession(id)
  } else {
    savePins([id, ...ids])
  }
}
