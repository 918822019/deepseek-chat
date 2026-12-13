import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleZlibraryWorker } from '../../proxy/zlibrary-worker.mjs'
import {
  buildPageTokens,
  normalizeZlibraryPagination,
  parseJumpPage,
} from '../../src/services/zlibraryPagination.ts'

test('normalizeZlibraryPagination handles Phalcon-style pagination metadata', () => {
  const first = normalizeZlibraryPagination(
    { limit: 12, current: 1, before: 1, next: 2, total_pages: 42, total_items: 500 },
    1,
    12,
    12
  )
  assert.deepEqual(first, {
    page: 1,
    limit: 12,
    totalPages: 42,
    totalItems: 500,
    hasPrev: false,
    hasNext: true,
  })

  const last = normalizeZlibraryPagination(
    { limit: 12, current: 42, before: 41, next: 42, total_pages: 42, total_items: 500 },
    42,
    12,
    8
  )
  assert.deepEqual(last, {
    page: 42,
    limit: 12,
    totalPages: 42,
    totalItems: 500,
    hasPrev: true,
    hasNext: false,
  })
})

test('normalizeZlibraryPagination respects total_pages cap and string values', () => {
  const capped = normalizeZlibraryPagination(
    { limit: '12', current: '10', total_pages: '10', total_items: '500' },
    10,
    12,
    12
  )
  assert.deepEqual(capped, {
    page: 10,
    limit: 12,
    totalPages: 10,
    totalItems: 500,
    hasPrev: true,
    hasNext: false,
  })
})

test('normalizeZlibraryPagination falls back cleanly when pagination is missing or partial', () => {
  const fullWithoutMeta = normalizeZlibraryPagination(undefined, 2, 12, 12)
  assert.deepEqual(fullWithoutMeta, {
    page: 2,
    limit: 12,
    totalPages: null,
    totalItems: null,
    hasPrev: true,
    hasNext: true,
  })

  const partialWithoutMeta = normalizeZlibraryPagination(undefined, 2, 12, 5)
  assert.deepEqual(partialWithoutMeta, {
    page: 2,
    limit: 12,
    totalPages: null,
    totalItems: null,
    hasPrev: true,
    hasNext: false,
  })

  const withExactCount = normalizeZlibraryPagination(undefined, 1, 12, 12, 37)
  assert.deepEqual(withExactCount, {
    page: 1,
    limit: 12,
    totalPages: 4,
    totalItems: 37,
    hasPrev: false,
    hasNext: true,
  })

  const nextFalse = normalizeZlibraryPagination({ current: 3, next: false }, 3, 12, 12)
  assert.equal(nextFalse.hasNext, false)
  assert.equal(nextFalse.hasPrev, true)

  const emptyPage = normalizeZlibraryPagination({ current: 2, total_pages: 5 }, 2, 12, 0)
  assert.equal(emptyPage.hasNext, false)
  assert.equal(emptyPage.hasPrev, true)
})

test('buildPageTokens generates compact windows with ellipses', () => {
  assert.deepEqual(buildPageTokens(1, 0), [])
  assert.deepEqual(buildPageTokens(1, 1), [1])
  assert.deepEqual(buildPageTokens(3, 5), [1, 2, 3, 4, 5])
  assert.deepEqual(buildPageTokens(4, 7), [1, 2, 3, 4, 5, 6, 7])
  assert.deepEqual(buildPageTokens(1, 20), [1, 2, 3, 4, 'ellipsis', 20])
  assert.deepEqual(buildPageTokens(3, 20), [1, 2, 3, 4, 'ellipsis', 20])
  assert.deepEqual(buildPageTokens(4, 20), [1, 'ellipsis', 3, 4, 5, 'ellipsis', 20])
  assert.deepEqual(buildPageTokens(10, 20), [1, 'ellipsis', 9, 10, 11, 'ellipsis', 20])
  assert.deepEqual(buildPageTokens(18, 20), [1, 'ellipsis', 17, 18, 19, 20])
  assert.deepEqual(buildPageTokens(20, 20), [1, 'ellipsis', 17, 18, 19, 20])
})

test('parseJumpPage validates and clamps page numbers', () => {
  assert.equal(parseJumpPage('3', 10), 3)
  assert.equal(parseJumpPage('99', 10), 10)
  assert.equal(parseJumpPage('99', null), 99)
  assert.equal(parseJumpPage('0', 10), null)
  assert.equal(parseJumpPage('-2', 10), null)
  assert.equal(parseJumpPage('abc', 10), null)
  assert.equal(parseJumpPage('', 10), null)
})

test('handleZlibraryWorker forwards search page, limit, pagination, and exactBooksCount', async (t) => {
  const seen = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push({ url: String(url), method: init?.method, body: init?.body })
    if (String(url).endsWith('/eapi/user/profile')) {
      return Response.json({
        success: 1,
        user: { id: 123, remix_userkey: 'abc', email: 'u@example.test', name: 'Test' },
      })
    }
    if (String(url).endsWith('/eapi/book/search')) {
      return Response.json({
        success: 1,
        books: [{ id: 1, hash: 'h1', title: '行测真题' }],
        pagination: { limit: 12, current: 2, before: 1, next: 3, total_pages: 5, total_items: 58 },
        exactBooksCount: 58,
      })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })

  const req = new Request('https://example.test/api/zlibrary/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      credentials: { remix_userid: '123', remix_userkey: 'abc', domain: 'zlib.bz' },
      query: '行测',
      page: 2,
      limit: 12,
    }),
  })
  const res = await handleZlibraryWorker(req, {})
  assert.equal(res.status, 200)
  const data = await res.json()
  assert.equal(data.ok, true)
  assert.equal(data.books.length, 1)
  assert.deepEqual(data.pagination, {
    limit: 12,
    current: 2,
    before: 1,
    next: 3,
    total_pages: 5,
    total_items: 58,
  })
  assert.equal(data.exactBooksCount, 58)

  const searchCall = seen.find((entry) => entry.url.endsWith('/eapi/book/search'))
  assert.ok(searchCall)
  const params = new URLSearchParams(searchCall.body)
  assert.equal(params.get('message'), '行测')
  assert.equal(params.get('page'), '2')
  assert.equal(params.get('limit'), '12')
})
