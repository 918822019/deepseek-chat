export type ZlibraryPaginationRaw = {
  limit?: number | string | null
  current?: number | string | null
  before?: number | string | boolean | null
  next?: number | string | boolean | null
  after?: number | string | boolean | null
  total_items?: number | string | null
  total_pages?: number | string | null
  totalItems?: number | string | null
  totalPages?: number | string | null
}

export type ZlibraryPaginationState = {
  page: number
  limit: number
  totalPages: number | null
  totalItems: number | null
  hasPrev: boolean
  hasNext: boolean
}

export type PageToken = number | 'ellipsis'

const toPositiveInt = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10)
    return parsed >= 1 ? parsed : null
  }
  return null
}

const toNonNegativeInt = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10)
    return parsed >= 0 ? parsed : null
  }
  return null
}

export function normalizeZlibraryPagination(
  raw: ZlibraryPaginationRaw | null | undefined,
  requestedPage: number,
  requestedLimit: number,
  bookCount: number,
  exactBooksCount?: number | string | null
): ZlibraryPaginationState {
  const safeRequestedPage = toPositiveInt(requestedPage) ?? 1
  const safeRequestedLimit = toPositiveInt(requestedLimit) ?? 12
  const page = toPositiveInt(raw?.current) ?? safeRequestedPage
  const limit = toPositiveInt(raw?.limit) ?? safeRequestedLimit
  const totalItems = toNonNegativeInt(raw?.total_items ?? raw?.totalItems ?? exactBooksCount)

  let totalPages = toPositiveInt(raw?.total_pages ?? raw?.totalPages)
  if (totalPages === null && totalItems !== null) {
    totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit)
  }

  const hasPrev = page > 1
  let hasNext: boolean

  if (bookCount <= 0) {
    hasNext = false
  } else if (totalPages !== null) {
    hasNext = page < totalPages
  } else if (raw && (raw.next !== undefined || raw.after !== undefined)) {
    const nextValue = raw.next !== undefined ? raw.next : raw.after
    if (nextValue === false || nextValue === null) {
      hasNext = false
    } else if (nextValue === true) {
      hasNext = true
    } else {
      const nextPage = toPositiveInt(nextValue)
      hasNext = nextPage !== null ? nextPage > page : bookCount >= limit
    }
  } else {
    hasNext = bookCount >= limit
  }

  return {
    page,
    limit,
    totalPages,
    totalItems,
    hasPrev,
    hasNext,
  }
}

export function buildPageTokens(currentPage: number, totalPages: number): PageToken[] {
  if (totalPages <= 1) {
    return totalPages === 1 ? [1] : []
  }
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1)
  }

  const current = Math.min(Math.max(1, Math.floor(currentPage)), totalPages)
  const tokens: PageToken[] = [1]

  let start = Math.max(2, current - 1)
  let end = Math.min(totalPages - 1, current + 1)

  if (current <= 3) {
    start = 2
    end = 4
  } else if (current >= totalPages - 2) {
    start = totalPages - 3
    end = totalPages - 1
  }

  if (start > 2) {
    tokens.push('ellipsis')
  }
  for (let p = start; p <= end; p += 1) {
    tokens.push(p)
  }
  if (end < totalPages - 1) {
    tokens.push('ellipsis')
  }
  tokens.push(totalPages)

  return tokens
}

export function parseJumpPage(input: string, totalPages: number | null): number | null {
  const parsed = toPositiveInt(input)
  if (parsed === null) {
    return null
  }
  if (totalPages !== null && totalPages >= 1) {
    return Math.min(parsed, totalPages)
  }
  return parsed
}
