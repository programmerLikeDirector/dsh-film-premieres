/**
 * Host half of the film-premieres bundle.
 *
 * Regions:
 * - cn: Maoyan mobile endpoints
 * - hk: Broadway Circuit (cinema.com.hk) ticket page RSC payload
 * - us: Box Office Mojo calendar + The Numbers for director
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const nodeRequire = createRequire(import.meta.url)

export const name = 'film-premieres'
export const inject = ['tools', 'webServer']

const CN_TZ = 'Asia/Shanghai'
const HK_TZ = 'Asia/Hong_Kong'
const US_TZ = 'America/New_York'
// Schedule caches live until the region's local midnight: a day's line-up is
// stable while that day lasts. Streaming lists use a short TTL instead because
// JustWatch can add titles throughout the day.

const META_TTL = 10 * 24 * 60 * 60_000
const POSTER_TTL = 7 * 24 * 60 * 60_000
const INDEX_TTL = 24 * 60 * 60_000
const STREAM_TTL = 10 * 60_000
// A failed lookup must not stick for the whole metadata lifetime.
const NEG_TTL = 60 * 60_000
const ENRICH_NEG_TTL = 6 * 60 * 60_000
const MAX_SWEEP = 14
const MAX_POSTERS = 80

const HISTORY_REGION_ORDER = ['cn', 'hk', 'us']
const HISTORY_BY_DAY = (() => {
  const byDay = new Map()
  try {
    const file = new URL('./data/history.json', import.meta.url)
    const data = JSON.parse(readFileSync(file, 'utf8'))
    for (const film of Array.isArray(data?.items) ? data.items : []) {
      const date = String(film?.globalReleaseDate ?? '')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
      const md = date.slice(5)
      if (!byDay.has(md)) byDay.set(md, [])
      byDay.get(md).push(film)
    }
    for (const films of byDay.values()) {
      films.sort(
        (a, b) =>
          (Number(a.doubanRank) || 9999) - (Number(b.doubanRank) || 9999) ||
          (Number(b.doubanRating) || 0) - (Number(a.doubanRating) || 0),
      )
    }
  } catch {
    // Keep the historical fallback optional if the snapshot is unavailable.
  }
  return byDay
})()

function pickHistory(region, date, emptyRegions = null) {
  const normalized = String(region ?? 'cn').toLowerCase()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date ?? ''))) return null
  const films = (HISTORY_BY_DAY.get(String(date).slice(5)) ?? []).filter(
    (film) => film.globalReleaseDate < date,
  )
  if (films.length === 0) return null
  const regions = (Array.isArray(emptyRegions) ? emptyRegions : HISTORY_REGION_ORDER).filter((r) =>
    HISTORY_REGION_ORDER.includes(r),
  )
  const regionIndex = regions.indexOf(normalized)
  const film = films[(regionIndex < 0 ? 0 : regionIndex) % films.length]
  return {
    ...film,
    region: normalized,
    releaseDate: film.globalReleaseDate,
    originalTitle: film.title,
    links: {
      ...(film.doubanUrl ? { douban: film.doubanUrl } : {}),
      ...(film.imdbUrl ? { imdb: film.imdbUrl } : {}),
    },
  }
}

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const BROWSER_HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
}
const MAOYAN_HEADERS = {
  'User-Agent': UA,
  Referer: 'https://www.maoyan.com/',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
}
const POSTER_HOSTS = new Set([
  'p0.pipi.cn',
  'p1.pipi.cn',
  'p2.pipi.cn',
  'p3.pipi.cn',
  'p0.meituan.net',
  'p1.meituan.net',
  'm.media-amazon.com',
  'media.grabticks.com',
  'www.zgdypw.cn',
])

function isAllowedPosterHost(hostname) {
  return (
    POSTER_HOSTS.has(hostname) ||
    hostname.endsWith('.doubanio.com') ||
    hostname === 'doubanio.com' ||
    hostname === 'images.justwatch.com'
  )
}

/** @type {Map<string, { at: number, value: unknown }>} */
const cache = new Map()
/** @type {Map<string, Promise<unknown>>} */
const inflight = new Map()
/** @type {Map<string, { at: number, buf: Buffer, type: string }>} */
const posters = new Map()

function cacheGet(key, ttl) {
  const hit = cache.get(key)
  if (!hit) return undefined
  if (Date.now() - hit.at > ttl) {
    cache.delete(key)
    return undefined
  }
  return hit.value
}

function cacheGetMeta(key, positiveTtl, negativeTtl) {
  const hit = cache.get(key)
  if (!hit) return undefined
  const ttl = hit.value ? positiveTtl : negativeTtl
  if (Date.now() - hit.at > ttl) {
    cache.delete(key)
    return undefined
  }
  return hit.value
}

function cacheSet(key, value) {
  cache.set(key, { at: Date.now(), value })
}

/** Entries that expire at an absolute local midnight (computed when written). */
const dayCache = new Map()

function dayGet(key) {
  const hit = dayCache.get(key)
  if (!hit) return undefined
  if (Date.now() >= hit.expiresAt) {
    dayCache.delete(key)
    return undefined
  }
  return hit.value
}

function daySet(key, value, timeZone) {
  dayCache.set(key, { value, expiresAt: Date.now() + msUntilLocalMidnight(timeZone) })
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isoInTz(date, timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

function todayInTz(timeZone) {
  return isoInTz(new Date(), timeZone)
}

function msUntilLocalMidnight(timeZone) {
  const now = new Date()
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now)
  const value = (type) => Number(parts.find((part) => part.type === type)?.value ?? 0)
  const hour = value('hour') % 24
  const elapsed = ((hour * 60 + value('minute')) * 60 + value('second')) * 1000 + now.getMilliseconds()
  return Math.max(60_000, 24 * 60 * 60 * 1000 - elapsed)
}

function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&middot;/g, '·')
    .replace(/&lrm;|&rlm;/g, '')
    .replace(/[\u200e\u200f]/g, '')
}

function stripTags(text) {
  return String(text ?? '').replace(/<[^>]*>/g, '')
}

async function fetchText(url, headers, timeoutMs = 10000) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return res.text()
}

async function fetchJson(url, headers, timeoutMs = 8500) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  const text = await res.text()
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    throw new Error('source returned a non-JSON response (risk control or changed endpoint)')
  }
  const parsed = JSON.parse(trimmed)
  if (parsed && typeof parsed === 'object' && typeof parsed.code === 'number' && parsed.code >= 400) {
    throw new Error(`source rejected the request: ${parsed.msg ?? `code ${parsed.code}`}`)
  }
  return parsed
}

async function withRetry(task, attempts = 2) {
  let last
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await task()
    } catch (error) {
      last = error
      if (i < attempts - 1) await sleep(400 + i * 900)
    }
  }
  throw last
}

function maoyanJson(path) {
  return withRetry(() => fetchJson(`https://m.maoyan.com${path}`, MAOYAN_HEADERS))
}

// ---------------------------------------------------------------------------
// Shared parsing helpers
// ---------------------------------------------------------------------------

function parseFormats(version) {
  const text = String(version ?? '').toUpperCase()
  if (!text) return []
  const formats = []
  const add = (value) => {
    if (!formats.includes(value)) formats.push(value)
  }
  if (text.includes('IMAX')) add('IMAX')
  if (text.includes('杜比影院') || text.includes('DOLBY CINEMA')) add('杜比影院')
  else if (text.includes('杜比全景声') || text.includes('ATMOS')) add('杜比全景声')
  if (text.includes('杜比视界') || text.includes('DOLBY VISION')) add('杜比视界')
  if (text.includes('CINITY')) add('CINITY')
  if (text.includes('中国巨幕') || text.includes('CGS')) add('中国巨幕')
  if (text.includes('SCREENX')) add('ScreenX')
  if (text.includes('MX4D')) add('MX4D')
  else if (text.includes('4DX')) add('4DX')
  if (text.includes('3D')) add('3D')
  if (text.includes('2D')) add('2D')
  return formats
}

function splitNames(value, limit) {
  return String(value ?? '')
    .split(/[,，、/]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, limit)
}

const DOUBAN_MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1'
const DOUBAN_SUGGEST_HEADERS = {
  'User-Agent': DOUBAN_MOBILE_UA,
  Referer: 'https://movie.douban.com/',
  Accept: 'application/json',
}
const DOUBAN_HEADERS = {
  'User-Agent': DOUBAN_MOBILE_UA,
  Referer: 'https://m.douban.com/',
  Accept: 'application/json',
}
const MAX_DOUBAN_ENRICH = 5

function parseDoubanDurations(durations) {
  const first = Array.isArray(durations) ? durations[0] : ''
  const match = String(first ?? '').match(/(\d+)/)
  return match ? Number(match[1]) : null
}

function pickDoubanDate(pubdate) {
  if (!Array.isArray(pubdate)) return ''
  const mainland = pubdate.find((entry) => String(entry).includes('中国大陆')) ?? pubdate[0]
  const match = String(mainland ?? '').match(/(\d{4}-\d{2}-\d{2})/)
  return match ? match[1] : ''
}

async function doubanDetail(id) {
  const key = `douban:detail:${id}`
  const cached = cacheGetMeta(key, META_TTL, NEG_TTL)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running
  const task = fetchJson(`https://m.douban.com/rexxar/api/v2/movie/${encodeURIComponent(id)}`, DOUBAN_HEADERS, 10000)
    .catch(() => null)
    .then((value) => {
      cacheSet(key, value)
      return value
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, task)
  return task
}

async function doubanSuggestHit(title) {
  const key = `douban:suggest:${normAnyTitle(title)}`
  const cached = cacheGetMeta(key, META_TTL, ENRICH_NEG_TTL)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running
  const task = (async () => {
    try {
      const list = await fetchJson(
        `https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(title)}`,
        DOUBAN_SUGGEST_HEADERS,
        8000,
      )
      const rows = Array.isArray(list) ? list : []
      const target = normAnyTitle(title)
      // Only an exact title/original-title match counts: a fuzzy or "first row"
      // fallback links to the wrong film (e.g. "Scrambled" -> an unrelated 2010 title).
      const hit =
        rows.find((row) => row && normAnyTitle(row.title) === target) ??
        rows.find((row) => row && normAnyTitle(row.sub_title) === target) ??
        null
      return hit && hit.id ? hit : null
    } catch {
      return null
    }
  })()
  inflight.set(key, task)
  try {
    const value = await task
    cacheSet(key, value)
    return value
  } finally {
    inflight.delete(key)
  }
}

async function doubanIsReRelease(title, releaseDate) {
  const key = `douban:rerelease:${normAnyTitle(title)}:${releaseDate}`
  const cached = cacheGetMeta(key, META_TTL, ENRICH_NEG_TTL)
  if (cached !== undefined) return cached
  const hit = await doubanSuggestHit(title)
  if (!hit?.id) {
    cacheSet(key, false)
    return false
  }
  const detail = await doubanDetail(hit.id)
  const dates = (Array.isArray(detail?.pubdate) ? detail.pubdate : [])
    .filter((entry) => String(entry).includes('中国大陆'))
    .map((entry) => String(entry).match(/(\d{4}-\d{2}-\d{2})/)?.[1])
    .filter(Boolean)
  const value = dates.some((date) => date < releaseDate)
  cacheSet(key, value)
  return value
}

async function doubanEnrich(title) {
  const key = `douban:enrich:${normAnyTitle(title)}`
  const cached = cacheGetMeta(key, META_TTL, ENRICH_NEG_TTL)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running
  const task = (async () => {
    try {
      const hit = await doubanSuggestHit(title)
      if (!hit?.id) return null
      const detail = await doubanDetail(hit.id)
      if (!detail) return null
      return {
        director: String(detail.directors?.[0]?.name ?? '').trim(),
        cast: (detail.actors ?? []).map((actor) => actor?.name).filter(Boolean).slice(0, 3),
        runtimeMinutes: parseDoubanDurations(detail.durations),
        posterUrl: String(detail.cover_url ?? detail.cover?.url ?? ''),
        releaseDate: pickDoubanDate(detail.pubdate),
        title: String(detail.title ?? ''),
      }
    } catch {
      return null
    }
  })()
  inflight.set(key, task)
  try {
    const value = await task
    cacheSet(key, value)
    return value
  } finally {
    inflight.delete(key)
  }
}

function applyDouban(item, extra) {
  let used = false
  if (!item.director && extra.director) {
    item.director = extra.director
    used = true
  }
  if ((!item.cast || item.cast.length === 0) && extra.cast?.length) {
    item.cast = extra.cast
    used = true
  }
  if (!item.runtimeMinutes && extra.runtimeMinutes) {
    item.runtimeMinutes = extra.runtimeMinutes
    used = true
  }
  if (!item.posterUrl && extra.posterUrl) {
    item.posterUrl = extra.posterUrl
    used = true
  }
  if (!used) return false
  const filled = {
    director: Boolean(item.director),
    cast: Boolean(item.cast?.length),
    runtime: Boolean(item.runtimeMinutes),
    poster: Boolean(item.posterUrl),
  }
  item.partial = (item.partial ?? []).filter((field) => !filled[field])
  item.enrichedBy = 'douban'
  return true
}

function formatName(english, chinese) {
  const en = String(english ?? '').trim()
  const zh = String(chinese ?? '').trim()
  if (!en) return zh
  if (!zh || zh === en) return en
  return `${en}（${zh}）`
}

function pairNames(english, chinese, limit) {
  const en = splitNames(english, limit)
  const zh = splitNames(chinese, limit)
  const total = Math.min(Math.max(en.length, zh.length), limit)
  const out = []
  for (let i = 0; i < total; i += 1) {
    const value = formatName(en[i], zh[i])
    if (value) out.push(value)
  }
  return out
}

function normAnyTitle(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function normTitle(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(the|a|an)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function parseRuntimeMinutes(text) {
  const value = String(text ?? '')
  const hours = value.match(/(\d+)\s*hr/)
  const minutes = value.match(/(\d+)\s*min/)
  const total = (hours ? Number(hours[1]) * 60 : 0) + (minutes ? Number(minutes[1]) : 0)
  return total > 0 ? total : null
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (cursor < list.length) {
      const index = cursor
      cursor += 1
      out[index] = await fn(list[index], index)
    }
  })
  await Promise.all(workers)
  return out
}

function dedupe(items) {
  const seen = new Set()
  return items.filter((item) => {
    const key = String(item.id ?? item.title)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// ---------------------------------------------------------------------------
// Mainland China: Maoyan
// ---------------------------------------------------------------------------

async function getMaoyanDetail(movieId) {
  const key = `detail:${movieId}`
  const cached = cacheGetMeta(key, META_TTL, NEG_TTL)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running
  const task = maoyanJson(`/ajax/detailmovie?movieId=${encodeURIComponent(movieId)}`)
    .then((json) => json.detailMovie ?? null)
    .then((value) => {
      cacheSet(key, value)
      return value
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, task)
  return task
}

function assembleCn(entry, detail) {
  const formats = parseFormats(detail?.ver ?? '')
  const partial = []
  const director = String(detail?.dir ?? '').trim()
  if (!director) partial.push('director')
  const cast = splitNames(detail?.star ?? entry?.star, 3)
  if (cast.length === 0) partial.push('cast')
  const runtimeMinutes = Number(detail?.dur)
  if (!Number.isFinite(runtimeMinutes) || runtimeMinutes <= 0) partial.push('runtime')
  const posterUrl = String(detail?.img ?? entry?.img ?? '')
  if (!posterUrl) partial.push('poster')

  return {
    id: String(entry?.id ?? detail?.id ?? ''),
    region: 'cn',
    title: String(detail?.nm ?? entry?.nm ?? ''),
    originalTitle: String(detail?.enm ?? ''),
    posterUrl,
    director,
    cast,
    runtimeMinutes: Number.isFinite(runtimeMinutes) && runtimeMinutes > 0 ? runtimeMinutes : null,
    formats,
    formatsConfirmed: formats.length > 0,
    releaseDate: String(detail?.rt ?? entry?.rt ?? ''),
    isPreview: Boolean(entry?.preShow),
    isReRelease: false,
    source: 'maoyan',
    partial,
  }
}

async function getCnPool() {
  const key = 'cn:pool'
  const cached = dayGet(key)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running

  const task = (async () => {
    const [now, coming] = await Promise.allSettled([
      maoyanJson('/ajax/movieOnInfoList?token=&optimus_uuid=&optimus_risk_level=&optimus_code=10'),
      maoyanJson('/ajax/comingList?ci=1&limit=10&token=&optimus_uuid=&optimus_risk_level=&optimus_code=10'),
    ])
    if (now.status === 'rejected' && coming.status === 'rejected') {
      throw new Error(`Maoyan unavailable: ${now.reason?.message ?? coming.reason?.message ?? 'unknown error'}`)
    }
    const nowValue = now.status === 'fulfilled' && now.value && typeof now.value === 'object' ? now.value : {}
    const comingValue =
      coming.status === 'fulfilled' && coming.value && typeof coming.value === 'object' ? coming.value : {}
    const ids = Array.isArray(nowValue.movieIds) ? nowValue.movieIds : []
    const upcoming = Array.isArray(comingValue.coming) ? [...comingValue.coming] : []

    // Extend the coming-soon window so the calendar can cover the next week.
    let cursor = upcoming.map((entry) => entry.id).filter(Boolean).slice(-10)
    for (let page = 0; page < 2 && cursor.length > 0; page += 1) {
      await sleep(200)
      try {
        const more = await maoyanJson(
          `/ajax/moreComingList?token=&movieIds=${cursor.join(',')}&limit=10`,
        )
        const list = Array.isArray(more.coming) ? more.coming : []
        const known = new Set(upcoming.map((entry) => entry.id))
        const fresh = list.filter((entry) => !known.has(entry.id))
        if (fresh.length === 0) break
        upcoming.push(...fresh)
        cursor = fresh.map((entry) => entry.id).slice(-10)
      } catch {
        break
      }
    }

    const pool = [
      ...(Array.isArray(nowValue.movieList) ? nowValue.movieList : []),
      ...upcoming,
    ]
    if (ids.length === 0 && pool.length === 0) {
      throw new Error('Maoyan returned an empty list; the source may be rate-limiting this machine')
    }
    return { ids, pool, ok: { now: now.status === 'fulfilled', coming: coming.status === 'fulfilled' } }
  })()

  inflight.set(key, task)
  try {
    const value = await task
    daySet(key, value, CN_TZ)
    return value
  } finally {
    inflight.delete(key)
  }
}

async function fetchCnFromDouban(date) {
  const today = todayInTz(CN_TZ)
  const mmdd = date.slice(5).replace('-', '.')
  const year = date.slice(0, 4)
  const collections = ['movie_showing', 'movie_soon']
  const lists = await Promise.allSettled(
    collections.map((collection) =>
      fetchJson(
        `https://m.douban.com/rexxar/api/v2/subject_collection/${collection}/items?start=0&count=40`,
        DOUBAN_HEADERS,
        12000,
      ),
    ),
  )
  if (lists.every((result) => result.status === 'rejected')) {
    throw new Error('Maoyan and Douban are both unavailable')
  }

  const rows = []
  for (const result of lists) {
    if (result.status !== 'fulfilled') continue
    const entries = Array.isArray(result.value?.subject_collection_items)
      ? result.value.subject_collection_items
      : []
    for (const row of entries) {
      if (!row?.id || !row?.title) continue
      if (String(row.release_date ?? '') !== mmdd) continue
      if (row.year && String(row.year) !== year) continue
      rows.push(row)
    }
  }

  const items = []
  const seen = new Set()
  for (const row of rows) {
    if (seen.has(row.id)) continue
    if (seen.size >= 12) break
    seen.add(row.id)
    await sleep(400)
    const detail = await doubanDetail(row.id)
    const posterUrl = String(detail?.cover_url ?? detail?.cover?.url ?? row.cover?.url ?? '')
    const director = String(detail?.directors?.[0]?.name ?? '').trim()
    const cast = (detail?.actors ?? []).map((actor) => actor?.name).filter(Boolean).slice(0, 3)
    const runtimeMinutes = parseDoubanDurations(detail?.durations)
    const releaseDate = pickDoubanDate(detail?.pubdate) || date
    const partial = []
    if (!director) partial.push('director')
    if (cast.length === 0) partial.push('cast')
    if (!runtimeMinutes) partial.push('runtime')
    if (!posterUrl) partial.push('poster')
    items.push({
      id: String(row.id),
      region: 'cn',
      title: String(detail?.title ?? row.title),
      originalTitle: String(detail?.original_title ?? row.sub_title ?? ''),
      posterUrl,
      director,
      cast,
      runtimeMinutes,
      formats: [],
      formatsConfirmed: false,
      releaseDate,
      isPreview: false,
      isReRelease: false,
      source: 'douban',
      partial,
    })
  }

  return {
    region: 'cn',
    date,
    today,
    items,
    next: null,
    fetchedAt: new Date().toISOString(),
    source: 'douban',
    degraded: true,
    note: '猫眼暂时不可用，已使用豆瓣兜底；制式与部分字段可能缺失。',
  }
}

const CN_PREVIEW_CITY_IDS = [1, 20, 30]
const CN_OFFICIAL_LIST_URL = 'https://www.zgdypw.cn/sc/scxx/'
const CN_OFFICIAL_LOOKBACK_DAYS = 14

function normalizeCnReleaseDate(value) {
  const match = String(value ?? '')
    .trim()
    .match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/)
  if (!match) return ''
  return `${match[1]}-${String(match[2]).padStart(2, '0')}-${String(match[3]).padStart(2, '0')}`
}

function shiftDateDays(date, days) {
  const value = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(value.getTime())) return ''
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

function cnTitleInfo(value) {
  const normalized = normAnyTitle(value)
  const numbers = []
  const stripped = normalized.replace(/(^|\s)(\d{3,})(?=\s|$)/g, (_, lead, digits) => {
    numbers.push(digits)
    return lead
  })
  return {
    exact: normalized.replace(/\s+/g, ''),
    loose: stripped.replace(/\s+/g, ''),
    numbers,
  }
}

function cnTitlesEquivalent(left, right) {
  const a = cnTitleInfo(left)
  const b = cnTitleInfo(right)
  if (!a.exact || !b.exact) return false
  if (a.exact === b.exact) return true
  if (!a.loose || !b.loose || a.loose !== b.loose) return false
  // Allow a title variant that only omits a tour-number token, but do not merge
  // two different numbered titles into one.
  return a.numbers.length === 0 || b.numbers.length === 0
}

function parseCnOfficialArticleList(html) {
  const items = []
  for (const match of html.matchAll(
    /<li[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>新片上映预告<\/a>[\s\S]*?<span[^>]*>\s*(\d{4}-\d{2}-\d{2})\s*<\/span>[\s\S]*?<\/li>/g,
  )) {
    try {
      items.push({
        url: new URL(match[1], CN_OFFICIAL_LIST_URL).href,
        publishedAt: match[2],
      })
    } catch {
      // Ignore malformed links and keep the rest of the list.
    }
  }
  return items
}

function parseCnOfficialArticle(html, articleUrl) {
  const entries = []
  for (const table of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/g)) {
    const columns = [{}, {}, {}]
    for (const row of table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)) {
      const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)]
      if (cells.length === 0) continue
      cells.slice(0, 3).forEach((cell, index) => {
        const image = cell[1].match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i)
        if (image) {
          if (!columns[index].poster) {
            try {
              columns[index].poster = new URL(decodeEntities(image[1]), articleUrl).href
            } catch {
              columns[index].poster = ''
            }
          }
          return
        }
        const text = decodeEntities(stripTags(cell[1])).replace(/\s+/g, ' ').trim()
        const label = text.match(/^([^：:]+)\s*[：:]\s*(.*)$/)
        if (!label) return
        const name = label[1].trim()
        if (
          name !== '电影名称' &&
          name !== '上映日期' &&
          name !== '导演' &&
          name !== '主演' &&
          name !== '国别/地区'
        ) {
          return
        }
        columns[index][name] = label[2].trim()
      })
    }
    for (const column of columns) {
      const title = String(column['电影名称'] ?? '').trim()
      const releaseDate = normalizeCnReleaseDate(column['上映日期'])
      if (!title || !releaseDate) continue
      entries.push({
        title,
        releaseDate,
        director: String(column['导演'] ?? '').trim(),
        cast: splitNames(column['主演'], 3),
        posterUrl: String(column.poster ?? ''),
      })
    }
  }
  return entries
}

async function getCnOfficialArticleList(force = false) {
  const key = 'cn:official:list'
  const cached = force ? undefined : cacheGetMeta(key, INDEX_TTL, NEG_TTL)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running
  const task = (async () => {
    const html = await withRetry(() =>
      fetchText(CN_OFFICIAL_LIST_URL, BROWSER_HEADERS, 12000),
    )
    return parseCnOfficialArticleList(html)
  })()
  inflight.set(key, task)
  try {
    const value = await task
    if (value.length > 0) cacheSet(key, value)
    return value
  } finally {
    inflight.delete(key)
  }
}

async function getCnOfficialArticle(url, force = false) {
  const key = `cn:official:article:${url}`
  const cached = force ? undefined : cacheGetMeta(key, META_TTL, NEG_TTL)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running
  const task = (async () => {
    const html = await fetchText(url, BROWSER_HEADERS, 12000)
    return parseCnOfficialArticle(html, url)
  })()
  inflight.set(key, task)
  try {
    const value = await task
    if (value.length > 0) cacheSet(key, value)
    return value
  } finally {
    inflight.delete(key)
  }
}

async function getCnOfficialReleases(date, force = false) {
  // The official site publishes weekly articles instead of date-addressed pages.
  // Its first listing page covers recent weeks, which is enough for the panel's
  // near-term historical window; older dates keep the existing Maoyan path.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !shiftDateDays(date, 0)) return []
  let list
  try {
    list = await getCnOfficialArticleList(force)
  } catch {
    return []
  }
  const cutoff = shiftDateDays(date, -CN_OFFICIAL_LOOKBACK_DAYS)
  const articles = list.filter(
    (article) => article.publishedAt >= cutoff && article.publishedAt <= date,
  )
  if (articles.length === 0) return []
  const resolved = await mapLimit(articles, 2, async (article) => {
    try {
      return await getCnOfficialArticle(article.url, force)
    } catch {
      return []
    }
  })
  const entries = []
  for (const articleEntries of resolved) {
    for (const entry of articleEntries) {
      if (entry.releaseDate !== date) continue
      if (entries.some((existing) => cnTitlesEquivalent(existing.title, entry.title))) continue
      entries.push(entry)
    }
  }
  return entries
}

async function getMaoyanOfficialRuntime(title, date) {
  const key = `maoyan:official-runtime:${normAnyTitle(title)}:${date}`
  const cached = cacheGetMeta(key, META_TTL, NEG_TTL)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running
  const task = (async () => {
    try {
      const data = await maoyanJson(
        `/ajax/search?kw=${encodeURIComponent(title)}&cityId=1&stype=-1`,
      )
      const target = normAnyTitle(title)
      const rows = Array.isArray(data?.movies?.list) ? data.movies.list : []
      const row = rows.find(
        (entry) => normAnyTitle(entry.nm) === target && String(entry.rt ?? '') === date,
      )
      const runtime = Number(row?.dur)
      return Number.isFinite(runtime) && runtime > 0 ? runtime : null
    } catch {
      return null
    }
  })()
  inflight.set(key, task)
  try {
    const value = await task
    cacheSet(key, value)
    return value
  } finally {
    inflight.delete(key)
  }
}

function buildCnOfficialItem(entry, date) {
  const partial = []
  if (!entry.director) partial.push('director')
  if (entry.cast.length === 0) partial.push('cast')
  partial.push('runtime')
  if (!entry.posterUrl) partial.push('poster')
  return {
    id: `zgdypw:${date}:${normAnyTitle(entry.title)}`,
    region: 'cn',
    title: entry.title,
    originalTitle: '',
    posterUrl: entry.posterUrl,
    director: entry.director,
    cast: entry.cast,
    runtimeMinutes: null,
    formats: [],
    formatsConfirmed: false,
    releaseDate: date,
    isPreview: false,
    isReRelease: false,
    source: 'zgdypw',
    partial,
  }
}

async function maoyanHasScreening(movieId, date, cityId) {
  const key = `maoyan:screen:${movieId}:${date}:${cityId}`
  const cached = cacheGetMeta(key, META_TTL, NEG_TTL)
  if (cached !== undefined) return cached
  try {
    const data = await fetchJson(
      `https://m.maoyan.com/api/mtrade/mmcs/cinema/movie/cinemas.json?movieId=${encodeURIComponent(movieId)}&cityId=${cityId}&showDate=${date}&channelId=40009&limit=1&offset=0`,
      MAOYAN_HEADERS,
      9000,
    )
    const total = Number(data?.data?.paging?.total ?? 0)
    const value = data?.success === true && total > 0
    cacheSet(key, value)
    return value
  } catch {
    cacheSet(key, false)
    return false
  }
}

async function fetchCn(date, force = false) {
  const key = `cn:${date}`
  const cached = force ? undefined : dayGet(key)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running

  const today = todayInTz(CN_TZ)
  const task = (async () => {
    let ids
    let pool
    let ok
    try {
      ;({ ids, pool, ok } = await getCnPool())
    } catch {
      return await fetchCnFromDouban(date)
    }
    const matches = pool.filter((entry) => String(entry.rt ?? '') === date)

    // The list endpoints only expose the first screen of titles. If today has no
    // candidate, sweep a bounded slice of the now-playing ids once per day
    // (details are cached for 10 days) so a release is not missed.
    if (matches.length === 0 && date === today) {
      const known = new Set(pool.map((entry) => String(entry.id)))
      const unknown = ids.map(String).filter((id) => !known.has(id)).slice(0, MAX_SWEEP)
      for (const id of unknown) {
        await sleep(320)
        try {
          const detail = await getMaoyanDetail(id)
          if (detail && String(detail.rt ?? '') === date) {
            matches.push({ id, nm: detail.nm, img: detail.img, rt: detail.rt, star: detail.star })
          }
        } catch {
          // A single failed detail request does not abort the region.
        }
      }
    }

    // Pre-release screenings (点映): films flagged preShow that are not yet
    // officially released may still have tickets on sale for this date.
    const previewCandidates = pool
      .filter((entry) => entry.preShow === true && String(entry.rt ?? '') > date)
      .slice(0, 8)
    for (const entry of previewCandidates) {
      if (matches.some((match) => String(match.id) === String(entry.id))) continue
      for (const cityId of CN_PREVIEW_CITY_IDS) {
        if (await maoyanHasScreening(entry.id, date, cityId)) {
          matches.push({ ...entry, preShow: true })
          break
        }
      }
    }

    const items = []
    let enriched = 0
    for (const entry of matches) {
      let detail = null
      try {
        detail = await getMaoyanDetail(entry.id)
      } catch {
        detail = null
      }
      const item = assembleCn(entry, detail)
      if (detail && detail.onSale === false) {
        let hasScreening = false
        for (const cityId of CN_PREVIEW_CITY_IDS) {
          if (await maoyanHasScreening(entry.id, date, cityId)) {
            hasScreening = true
            break
          }
        }
        if (!hasScreening) {
          await sleep(120)
          continue
        }
      }
      if (item.partial.length > 0 && enriched < MAX_DOUBAN_ENRICH) {
        const extra = await doubanEnrich(item.title)
        if (extra && applyDouban(item, extra)) {
          enriched += 1
          await sleep(350)
        }
      }
      if (item.isPreview && item.releaseDate && item.releaseDate !== date) {
        item.previewDate = date
      }
      try {
        if (item.releaseDate && (await doubanIsReRelease(item.title, item.releaseDate))) {
          item.isReRelease = true
        }
      } catch {
        // release history is optional; leave the flag off when it cannot be resolved
      }
      items.push(item)
      await sleep(180)
    }

    // Live Maoyan remains authoritative for today/future; only past dates use
    // the official release-preview supplement.
    if (date < today) {
      try {
        const officialEntries = await getCnOfficialReleases(date, force)
        const knownTitles = items.map((item) => item.title)
        const officialCandidates = []
        for (const entry of officialEntries) {
          if (knownTitles.some((title) => cnTitlesEquivalent(title, entry.title))) continue
          knownTitles.push(entry.title)
          officialCandidates.push(entry)
        }
        const officialItems = []
        for (const entry of officialCandidates) {
          const item = buildCnOfficialItem(entry, date)
          if (item.partial.length > 0 && enriched < MAX_DOUBAN_ENRICH) {
            try {
              const extra = await doubanEnrich(item.title)
              if (extra && applyDouban(item, extra)) {
                enriched += 1
                await sleep(350)
              }
            } catch {
              // Douban fallback is optional; official fields remain usable.
            }
          }
          if (!item.runtimeMinutes) {
            try {
              // Douban suggestions can be unavailable; Maoyan search fills the
              // runtime while keeping the official fields and source intact.
              const runtime = await getMaoyanOfficialRuntime(item.title, date)
              if (runtime) {
                item.runtimeMinutes = runtime
                item.partial = item.partial.filter((field) => field !== 'runtime')
              }
            } catch {
              // Keep the official runtime empty when the title search misses.
            }
          }
          officialItems.push(item)
        }
        items.push(...officialItems)
      } catch {
        // Official source is a supplement; a failure must not break the Maoyan path.
      }
    }


    await mapLimit(items, 3, async (item) => {
      await attachLinks(item)
    })

    const future = pool
      .filter((entry) => String(entry.rt ?? '') > date)
      .sort((a, b) => String(a.rt).localeCompare(String(b.rt)))
    let next = future[0] ? { date: String(future[0].rt), title: String(future[0].nm ?? '') } : null
    // Maoyan's coming-soon pool includes titles that have no tickets on sale
    // yet. An empty date must not point at one of those dates as "next".
    if (items.length === 0 && next) {
      try {
        const following = await fetchCn(next.date, force)
        next = following.items.length > 0
          ? { date: following.date, title: following.items[0].title }
          : following.next
      } catch {
        next = null
      }
    }

    const sourceList = [...new Set(items.map((item) => item.source).filter(Boolean))]
    const source =
      sourceList.length === 0
        ? 'maoyan'
        : sourceList.length === 1
          ? sourceList[0]
          : sourceList.sort().join('+')

    return {
      region: 'cn',
      date,
      today,
      items: dedupe(items),
      next,
      fetchedAt: new Date().toISOString(),
      source,
      degraded: !ok.now || !ok.coming,
      enriched,
      swept: matches.length === 0 ? Math.min(MAX_SWEEP, ids.length) : 0,
    }
  })()

  inflight.set(key, task)
  try {
    const value = await task
    daySet(key, value, CN_TZ)
    return value
  } finally {
    inflight.delete(key)
  }
}

// ---------------------------------------------------------------------------
// Hong Kong: Broadway Circuit ticket page (Next.js RSC payload)
// ---------------------------------------------------------------------------

function unescapeRsc(text) {
  return text.replace(/\\\\"/g, '"').replace(/\\"/g, '"').replace(/\\\//g, '/')
}

function pickField(chunk, key) {
  const match = chunk.match(new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`))
  return match ? match[1].replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))) : ''
}

function pickZh(chunk, key) {
  const object = chunk.match(new RegExp(`"${key}":"(\\{[^}]*\\})"`))
  if (object) {
    const zh = object[1].match(/"zh_hk":"((?:[^"\\\\]|\\\\.)*)"/)
    if (zh) return zh[1]
  }
  const block = chunk.match(new RegExp(`"${key}":"(.*?)","description"`, 's'))
  if (!block) return ''
  const zh = block[1].match(/"zh_hk":"([^"]*)"/)
  return zh ? zh[1] : ''
}

function hkBaseTitle(title) {
  let value = String(title ?? '')
  value = value.replace(/^(IMAX|4DX|CGS|CINITY LED|CINITY|MX4D|DBOX|3D|ScreenX|Dolby)\s+/i, '')
  value = value.replace(/\s*\((?:Early Bird Screening|Atmos|Special Screening|Preview)\)/gi, '')
  value = value.replace(/\s+(?:Preview|Special|Early Bird) Screening\b/gi, '')
  value = value.replace(/\s*\((?:bc30|bcSunday|GFF)[^)]*\)/gi, '')
  value = value.replace(/\s*Infinity Vision.*$/i, '')
  value = value.replace(/[“”"']/g, '')
  return value.trim()
}

function hkIsPreview(title, zh) {
  return /special screening|preview|early bird|優先場|特典場|特别场|特别場/i.test(`${title} ${zh}`)
}

function hkFormats(titles) {
  const text = titles.join(' | ')
  const upper = text.toUpperCase()
  const formats = []
  const add = (value) => {
    if (!formats.includes(value)) formats.push(value)
  }
  if (upper.includes('IMAX')) add('IMAX')
  if (upper.includes('4DX')) add('4DX')
  if (upper.includes('CGS')) add('CGS')
  if (upper.includes('CINITY')) add('CINITY')
  if (upper.includes('DBOX')) add('DBOX')
  if (upper.includes('ATMOS') || upper.includes('DOLBY') || text.includes('全景聲')) add('杜比全景聲')
  if (upper.includes('SCREENX')) add('ScreenX')
  if (upper.includes('3D')) add('3D')
  return formats
}

function parseHkFilms(html) {
  const text = unescapeRsc(html)
  const chunks = text.split('{"id":').slice(1)
  const films = []
  for (const chunk of chunks) {
    if (!chunk.includes('"filmId"')) continue
    const opening = chunk.match(/^(\d+),"openingDate":"([^"]*)"/)
    if (!opening) continue
    const id = opening[1]
    const openingDate = opening[2]
    const name = pickField(chunk, 'name')
    const title = pickField(chunk, 'title') || name
    const zh = pickZh(chunk, 'title_lang')
    const director = pickField(chunk, 'director')
    const directorZh = pickZh(chunk, 'director_lang')
    const cast = pickField(chunk, 'cast')
    const castZh = pickZh(chunk, 'cast_lang')
    const duration = Number((chunk.match(/"duration":(\d+)/) ?? [])[1])
    const masterId = (chunk.match(/"masterId":"([^"]*)"/) ?? [])[1] ?? ''
    const image = (chunk.match(/"images":\["([^"]+)"/) ?? [])[1] ?? ''
    films.push({
      id,
      openingDate,
      masterId,
      name,
      title,
      zh,
      director,
      directorZh,
      cast,
      castZh,
      duration: Number.isFinite(duration) ? duration : null,
      image,
    })
  }
  return films
}

async function getHkFilms() {
  const key = 'hk:films'
  const cached = dayGet(key)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running
  const task = (async () => {
    const html = await withRetry(() =>
      fetchText('https://www.cinema.com.hk/hk/movie/ticketing', BROWSER_HEADERS, 15000),
    )
    return parseHkFilms(html)
  })()
  inflight.set(key, task)
  try {
    const value = await task
    daySet(key, value, HK_TZ)
    return value
  } finally {
    inflight.delete(key)
  }
}

async function fetchHk(date, force = false) {
  const key = `hk:${date}`
  const cached = force ? undefined : dayGet(key)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running

  const today = todayInTz(HK_TZ)
  const task = (async () => {
    const allFilms = await getHkFilms()
    const films = allFilms.filter((film) => film.openingDate.slice(0, 10) === date)

    const groups = new Map()
    for (const film of films) {
      const special = hkIsPreview(film.title, film.zh)
      const groupKey = film.masterId
        ? `master:${film.masterId}`
        : `title:${hkBaseTitle(film.title).toLowerCase()}`
      const group = groups.get(groupKey)
      if (group) {
        group.variants.push(film)
        group.special = group.special || special
        group.hasRegular = group.hasRegular || !special
      } else {
        groups.set(groupKey, {
          base: hkBaseTitle(film.title),
          special,
          hasRegular: !special,
          variants: [film],
        })
      }
    }

    const items = []
    for (const group of groups.values()) {
      const plain = group.variants.find((film) => film.title === group.base || film.name === group.base)
      const representative = plain ?? group.variants[0]
      const titles = group.variants.map((film) => film.title)
      const posterFile = representative.image
      const posterUrl = posterFile ? `https://media.grabticks.com/${posterFile}` : ''
      const partial = []
      const director = pairNames(representative.director, representative.directorZh, 3).join('、')
      if (!director) partial.push('director')
      const cast = pairNames(representative.cast, representative.castZh, 3)
      if (cast.length === 0) partial.push('cast')
      if (!representative.duration) partial.push('runtime')
      if (!posterUrl) partial.push('poster')
      const formats = hkFormats([...titles, representative.zh])
      items.push({
        id: representative.id,
        region: 'hk',
        title: String(representative.zh || representative.title).replace(/\s+/g, ' ').trim(),
        originalTitle: hkBaseTitle(representative.title),
        posterUrl,
        director,
        cast,
        runtimeMinutes: representative.duration,
        formats,
        formatsConfirmed: formats.length > 0,
        releaseDate: date,
        isPreview: group.special && !group.hasRegular,
        isReRelease: group.variants.some((film) =>
          /bcSunday|bc30|經典|4K復修|restoration|re-release/i.test(`${film.title} ${film.zh}`),
        ),
        source: 'hkcine',
        partial,
      })
    }

    await mapLimit(items, 3, async (item) => {
      await attachLinks(item)
    })
    items.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant'))
    const upcoming = allFilms
      .filter((film) => film.openingDate.slice(0, 10) > date)
      .sort((a, b) => a.openingDate.localeCompare(b.openingDate))
    const next = upcoming[0]
      ? { date: upcoming[0].openingDate.slice(0, 10), title: upcoming[0].zh || upcoming[0].title }
      : null

    return {
      region: 'hk',
      date,
      today,
      items,
      next,
      fetchedAt: new Date().toISOString(),
      source: 'hkcine',
      degraded: false,
    }
  })()

  inflight.set(key, task)
  try {
    const value = await task
    daySet(key, value, HK_TZ)
    return value
  } finally {
    inflight.delete(key)
  }
}

// ---------------------------------------------------------------------------
// North America: Box Office Mojo calendar + The Numbers
// ---------------------------------------------------------------------------

const MONTHS = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' }

function bomLabelToIso(label) {
  const match = String(label).match(/([A-Z][a-z]{2})\s+(\d{1,2}),\s*(\d{4})/)
  if (!match || !MONTHS[match[1]]) return ''
  return `${match[3]}-${MONTHS[match[1]]}-${String(match[2]).padStart(2, '0')}`
}

function parseBomGroups(html) {
  const marks = [...html.matchAll(/mojo-group-label-text">([^<]+)<\/span>/g)]
  const groups = []
  for (let i = 0; i < marks.length; i += 1) {
    const start = marks[i].index
    const end = i + 1 < marks.length ? marks[i + 1].index : html.length
    const segment = html.slice(start, end)
    const date = bomLabelToIso(marks[i][1])
    if (!date) continue
    const rows = []
    for (const match of segment.matchAll(/<h3>(.*?)<\/h3>/gs)) {
      const title = decodeEntities(match[1])
      if (!title) continue
      const titleIndex = match.index ?? 0
      // Each BOM row holds the poster and the release details; splitting on the
      // details marker would pair every title with the *next* row's poster.
      const rowStart = segment.lastIndexOf('<tr', titleIndex)
      const before = segment.slice(rowStart >= 0 ? rowStart : 0, titleIndex)
      const rawPoster = (before.match(/data-a-hires="([^"]+)"/) ?? [])[1] ?? ''
      // BOM uses a relative generic plate (e.g. /film-173410679.png) for event
      // listings that have no real poster; treat it as absent.
      const posterUrl = /^https?:\/\//.test(rawPoster) ? rawPoster : ''
      const nextRow = segment.indexOf('<tr', titleIndex + match[0].length)
      const after = segment.slice(
        titleIndex + match[0].length,
        nextRow > 0 ? nextRow : segment.length,
      )
      const castText = (after.match(/With:\s*<\/span>(.*?)<\/div>/s) ?? [])[1] ?? ''
      const runtimeText = (after.match(/(\d+ hr(?: \d+ min)?|\d+ min)/) ?? [])[1] ?? ''
      const note = decodeEntities(
        (after.match(/<span class="a-size-base a-color-secondary">(.*?)<\/span>/) ?? [])[1] ?? '',
      )
      // Stable identifiers used for de-duplication: the IMDb title id is the
      // film's identity; the BOM release id identifies one release event.
      const imdbId = (after.match(/pro\.imdb\.com\/title\/(tt\d+)/) ?? [])[1] ?? ''
      const releaseId =
        (before.match(/\/release\/(rl\d+)\//) ?? after.match(/\/release\/(rl\d+)\//) ?? [])[1] ?? ''
      rows.push({
        title,
        posterUrl,
        castText: decodeEntities(stripTags(castText)),
        runtimeMinutes: parseRuntimeMinutes(runtimeText),
        note,
        imdbId,
        releaseId,
      })
    }
    groups.push({ date, rows })
  }
  return groups
}

async function numbersIndex() {
  const key = 'numbers:index'
  const cached = cacheGet(key, INDEX_TTL)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running
  const task = (async () => {
    const html = await fetchText('https://www.the-numbers.com/movies/release-schedule', BROWSER_HEADERS, 15000)
    const rows = [...html.matchAll(/<tr(?:\s[^>]*)?>([\s\S]*?)<\/tr>/g)]
    const index = new Map()
    let current = null
    for (const row of rows) {
      const attr = row[0].match(/^<tr([^>]*)>/)?.[1] ?? ''
      const date = attr.match(/\bid="(\d{4}-\d{2}-\d{2})"/)?.[1]
      if (date) current = date
      if (!current) continue
      const link = row[1].match(/<a href="(\/movie\/[^"]+)">([^<]+)<\/a>/)
      if (!link) continue
      const title = decodeEntities(link[2])
      const list = index.get(current) ?? []
      list.push({ title, slug: link[1] })
      index.set(current, list)
    }
    return index
  })()
  inflight.set(key, task)
  try {
    const value = await task
    cacheSet(key, value)
    return value
  } finally {
    inflight.delete(key)
  }
}

function parseNumbersDirector(html) {
  const matches = [
    ...html.matchAll(
      /<li>\s*<span class="who">\s*<b>(?:<a[^>]*>)?([^<]+)(?:<\/a>)?<\/b>\s*<\/span>\s*<span class="what">Director<\/span>\s*<\/li>/g,
    ),
    ...html.matchAll(
      /<td[^>]*>\s*<b>(?:<a[^>]*>)?([^<]+)(?:<\/a>)?<\/b>\s*<\/td>\s*<td>(?:&nbsp;|\s)+<\/td>\s*<td[^>]*>\s*Director\s*<\/td>/g,
    ),
  ]
  return [...new Set(matches.map((match) => decodeEntities(match[1]).trim()).filter(Boolean))].join(', ')
}

async function numbersSearchDirector(title, castText = '') {
  const key = `numbers:search:${normTitle(title)}`
  const cached = cacheGetMeta(key, META_TTL, ENRICH_NEG_TTL)
  if (cached !== undefined) return cached
  try {
    const html = await fetchText(
      `https://www.the-numbers.com/search?q=${encodeURIComponent(title)}`,
      BROWSER_HEADERS,
      15000,
    )
    const target = normTitle(title)
    const slugs = []
    for (const match of html.matchAll(/<a href="(\/movie\/[^"]+)"[^>]*>([^<]+)<\/a>/g)) {
      if (normTitle(decodeEntities(match[2])) === target && !slugs.includes(match[1])) slugs.push(match[1])
    }
    for (const slug of slugs.slice(0, 5)) {
      try {
        const page = await fetchText(`https://www.the-numbers.com${slug}`, BROWSER_HEADERS, 12000)
        const director = parseNumbersDirector(page)
        if (director) {
          cacheSet(key, director)
          return director
        }
      } catch {
        // try the next search result
      }
    }
  } catch {
    // fall through to the negative cache below
  }
  cacheSet(key, '')
  return ''
}

async function numbersCastDirector(date, castText = '') {
  const cast = splitNames(castText, 6)
    .map((name) => titleKey(name))
    .filter(Boolean)
  if (cast.length === 0) return ''
  const key = `numbers:cast:${date}:${cast.join('|')}`
  const cached = cacheGetMeta(key, META_TTL, ENRICH_NEG_TTL)
  if (cached !== undefined) return cached
  const index = await numbersIndex()
  const sameDay = index.get(date) ?? []
  for (const entry of sameDay) {
    try {
      const html = await fetchText(`https://www.the-numbers.com${entry.slug}`, BROWSER_HEADERS, 12000)
      const pageKey = titleKey(html)
      if (!cast.some((name) => pageKey.includes(name))) continue
      const director = parseNumbersDirector(html)
      if (!director) continue
      cacheSet(key, director)
      return director
    } catch {
      // try the next same-day title
    }
  }
  cacheSet(key, '')
  return ''
}

async function numbersDirector(title, date, castText = '') {
  try {
    const index = await numbersIndex()
    const target = normTitle(title)
    const sameDay = index.get(date) ?? []
    const exact = sameDay.find((entry) => normTitle(entry.title) === target)
    const fuzzy =
      exact ??
      sameDay.find(
        (entry) => normTitle(entry.title).startsWith(target) || target.startsWith(normTitle(entry.title)),
      )
    const nearby = []
    for (const [day, list] of index) {
      if (Math.abs(Date.parse(day) - Date.parse(date)) > 45 * 86400000) continue
      for (const entry of list) nearby.push(entry)
    }
    const match =
      fuzzy ??
      nearby.find((entry) => normTitle(entry.title) === target) ??
      nearby.find(
        (entry) => normTitle(entry.title).startsWith(target) || target.startsWith(normTitle(entry.title)),
      )
    const fuzzyMatch = match
    if (fuzzyMatch) {
      const key = `director:${fuzzyMatch.slug}`
      const cached = cacheGetMeta(key, META_TTL, ENRICH_NEG_TTL)
      if (cached !== undefined) return cached
      const html = await fetchText(`https://www.the-numbers.com${fuzzyMatch.slug}`, BROWSER_HEADERS, 12000)
      const director = parseNumbersDirector(html)
      cacheSet(key, director)
      if (director) return director
    }
    const searched = await numbersSearchDirector(title, castText)
    if (searched) return searched
    return await numbersCastDirector(date, castText)
  } catch {
    return ''
  }
}

function slugifyTitle(title) {
  return String(title ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’‘]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function titleKey(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

async function letterboxdDirector(title, date) {
  const year = String(date).slice(0, 4)
  const slug = slugifyTitle(title)
  if (!slug) return ''
  const key = `lb:${slug}:${year}`
  const cached = cacheGetMeta(key, META_TTL, ENRICH_NEG_TTL)
  if (cached !== undefined) return cached
  const candidates = [...new Set([`${slug}-${year}`, slug, `${slug}-${Number(year) - 1}`])]
  const target = titleKey(title)
  for (const candidate of candidates) {
    try {
      const html = await fetchText(`https://letterboxd.com/film/${candidate}/`, BROWSER_HEADERS, 10000)
      const head = html.match(/<title>(.*?)<\/title>/s)
      const pageTitle = decodeEntities(stripTags(head ? head[1] : ''))
      const pageKey = titleKey(pageTitle)
      const yearOk = pageTitle.includes(`(${year})`) || pageTitle.includes(`(${Number(year) - 1})`)
      if (!pageKey.includes(target) || !yearOk) continue
      const jsonLd = html.match(/"director":\[\{"@type":"Person","name":"([^"]+)"/)
      const crew = html.match(/<a href="\/director\/[^"]+" class="text-slug">([^<]+)<\/a>/)
      const director = decodeEntities(jsonLd ? jsonLd[1] : crew ? crew[1] : '').trim()
      if (!director) continue
      cacheSet(key, director)
      return director
    } catch {
      // try the next slug candidate
    }
  }
  cacheSet(key, '')
  return ''
}

async function getBomGroups(date) {
  const key = `us:groups:${date}`
  const cached = dayGet(key)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running
  const task = (async () => {
    const html = await withRetry(() =>
      fetchText(
        `https://www.boxofficemojo.com/calendar/${encodeURIComponent(date)}/`,
        BROWSER_HEADERS,
        15000,
      ),
    )
    return parseBomGroups(html)
  })()
  inflight.set(key, task)
  try {
    const value = await task
    daySet(key, value, US_TZ)
    return value
  } finally {
    inflight.delete(key)
  }
}

async function fetchUs(date, force = false) {
  const key = `us:${date}`
  const cached = force ? undefined : dayGet(key)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running

  const today = todayInTz(US_TZ)
  const task = (async () => {
    const groups = await getBomGroups(date)
    const group = groups.find((entry) => entry.date === date)
    const rows = group ? group.rows : []

    const items = await mapLimit(rows.slice(0, 10), 3, async (row) => {
      const director = (await numbersDirector(row.title, date, row.castText)) || (await letterboxdDirector(row.title, date))
      const cast = splitNames(row.castText, 3)
      const partial = []
      if (!director) partial.push('director')
      if (cast.length === 0) partial.push('cast')
      if (!row.runtimeMinutes) partial.push('runtime')
      if (!row.posterUrl) partial.push('poster')
      return {
        id: row.imdbId || row.releaseId || `${date}:${normTitle(row.title)}`,
        imdbId: row.imdbId || undefined,
        region: 'us',
        title: row.title,
        originalTitle: row.title,
        posterUrl: row.posterUrl,
        director,
        cast,
        runtimeMinutes: row.runtimeMinutes,
        formats: [],
        formatsConfirmed: false,
        releaseDate: date,
        isPreview: false,
        isReRelease: /re-?release|anniversary/i.test(row.note ?? ''),
        isEvent: cast.length === 0 && !row.runtimeMinutes,
        source: 'bom',
        partial,
      }
    })


    await mapLimit(items, 3, async (item) => {
      await attachLinks(item)
    })

    const future = groups
      .filter((entry) => entry.date > date && entry.rows.length > 0)
      .sort((a, b) => a.date.localeCompare(b.date))
    const next = future[0] ? { date: future[0].date, title: future[0].rows[0].title } : null

    return {
      region: 'us',
      date,
      today,
      items: dedupe(items),
      next,
      fetchedAt: new Date().toISOString(),
      source: 'bom',
      degraded: groups.length === 0,
      note: undefined,
    }
  })()

  inflight.set(key, task)
  try {
    const value = await task
    daySet(key, value, US_TZ)
    return value
  } finally {
    inflight.delete(key)
  }
}

// ---------------------------------------------------------------------------
// Streaming premieres: JustWatch provider "new movies" pages (US catalogue)
// ---------------------------------------------------------------------------

const STREAM_PLATFORMS = {
  netflix: 'Netflix',
  'hbo-max': 'HBO Max',
  'disney-plus': 'Disney+',
  'apple-tv-plus': 'Apple TV+',
}

function normalizeStreamPlatform(value) {
  const platform = String(value ?? '').toLowerCase()
  return platform === 'max' ? 'hbo-max' : platform
}

const SPECIALS_URLS = [
  'https://raw.githubusercontent.com/programmerLikeDirector/dsh-film-premieres/main/data/specials.json',
  'https://cdn.jsdelivr.net/gh/programmerLikeDirector/dsh-film-premieres@main/data/specials.json',
]
const SPECIALS_ASSET_BASE =
  'https://cdn.jsdelivr.net/gh/programmerLikeDirector/dsh-film-premieres@main/'
const SPECIALS_TTL = 24 * 60 * 60_000
const SPECIALS_RETRY = 10 * 60_000
const SPECIALS_META_TTL = 10 * 24 * 60 * 60_000
const SPECIALS_NEGATIVE_TTL = 30 * 60_000
const { SimpleJustWatch } = nodeRequire('simple-justwatch-js')
const specialJustwatch = new SimpleJustWatch()
const ANIMATION_RULES_URLS = [
  'https://raw.githubusercontent.com/programmerLikeDirector/dsh-film-premieres/main/data/animations.json',
  'https://cdn.jsdelivr.net/gh/programmerLikeDirector/dsh-film-premieres@main/data/animations.json',
]
const ANIMATION_RULES_TTL = 24 * 60 * 60_000
const ANIMATION_RULES_RETRY = 10 * 60_000

function parseSpecialAssetUrl(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw)) return raw
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return ''
  try {
    return new URL(raw.replace(/^\/+/, ''), SPECIALS_ASSET_BASE).href
  } catch {
    return ''
  }
}

function parseSpecialItems(payload) {
  const rows = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.items)
      ? payload.items
      : []
  const items = []
  const seen = new Set()
  for (const row of rows) {
    const title = String(row?.title ?? '').trim()
    const date = String(row?.date ?? '').trim()
    const platform = normalizeStreamPlatform(row?.platform)
    const tag = String(row?.tag ?? '').trim()
    if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !STREAM_PLATFORMS[platform]) continue
    const key = `${platform}|${date}|${normAnyTitle(title)}`
    if (seen.has(key)) continue
    seen.add(key)
    items.push({ title, date, platform, ...(tag ? { tag } : {}) })
  }
  return items
}

function loadBundledSpecials() {
  try {
    return parseSpecialItems(
      JSON.parse(readFileSync(new URL('./data/specials.json', import.meta.url), 'utf8')),
    )
  } catch {
    return []
  }
}

let specialItems = loadBundledSpecials()
let specialsFetchedAt = 0
let specialsLastAttempt = 0
let specialsInflight = null

async function getSpecials(force = false) {
  const now = Date.now()
  if (!force && specialsFetchedAt && now - specialsFetchedAt < SPECIALS_TTL) return specialItems
  if (!force && specialsLastAttempt && now - specialsLastAttempt < SPECIALS_RETRY) return specialItems
  if (specialsInflight) return specialsInflight

  specialsLastAttempt = now
  specialsInflight = (async () => {
    for (const base of SPECIALS_URLS) {
      try {
        // Always bypass GitHub's short-lived shared HTTP cache for this small
        // config; otherwise a freshly pushed duration can lag behind the
        // in-process 24-hour TTL and be cached without the new field.
        const url = `${base}${base.includes('?') ? '&' : '?'}_=${now}`
        const data = await fetchJson(
          url,
          {
            'User-Agent': UA,
            Accept: 'application/json',
            'Cache-Control': 'no-cache',
          },
          8000,
        )
        specialItems = parseSpecialItems(data)
        specialsFetchedAt = Date.now()
        return specialItems
      } catch {
        // Try the next remote source, then keep the last good/bundled list.
      }
    }
    return specialItems
  })()

  try {
    return await specialsInflight
  } finally {
    specialsInflight = null
  }
}

const UPCOMING_STREAMING_URLS = [
  'https://raw.githubusercontent.com/programmerLikeDirector/dsh-film-premieres/main/data/upcoming-streaming.json',
  'https://cdn.jsdelivr.net/gh/programmerLikeDirector/dsh-film-premieres@main/data/upcoming-streaming.json',
]
const UPCOMING_STREAMING_TTL = 24 * 60 * 60_000
const UPCOMING_STREAMING_RETRY = 10 * 60_000

function parseUpcomingStreaming(payload) {
  const rows = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.items)
      ? payload.items
      : []
  const grouped = new Map()
  const seen = new Set()
  for (const row of rows) {
    const title = String(row?.title ?? '').trim()
    const date = String(row?.date ?? '').trim()
    const platform = normalizeStreamPlatform(row?.platform)
    const justwatchId = String(row?.justwatchId ?? '').trim()
    if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !STREAM_PLATFORMS[platform]) continue
    const dedupeKey = `${platform}|${date}|${justwatchId || normAnyTitle(title)}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    const groupKey = `${platform}|${date}`
    const entry = { title, date, platform, justwatchId }
    const group = grouped.get(groupKey)
    if (group) group.push(entry)
    else grouped.set(groupKey, [entry])
  }
  return grouped
}

function loadBundledUpcomingStreaming() {
  try {
    return parseUpcomingStreaming(
      JSON.parse(readFileSync(new URL('./data/upcoming-streaming.json', import.meta.url), 'utf8')),
    )
  } catch {
    return new Map()
  }
}

let upcomingStreamingIndex = null
let upcomingStreamingFetchedAt = 0
let upcomingStreamingLastAttempt = 0
let upcomingStreamingInflight = null

async function getUpcomingStreaming(force = false) {
  if (!upcomingStreamingIndex) upcomingStreamingIndex = loadBundledUpcomingStreaming()
  const now = Date.now()
  if (!force && upcomingStreamingFetchedAt && now - upcomingStreamingFetchedAt < UPCOMING_STREAMING_TTL) {
    return upcomingStreamingIndex
  }
  if (!force && upcomingStreamingLastAttempt && now - upcomingStreamingLastAttempt < UPCOMING_STREAMING_RETRY) {
    return upcomingStreamingIndex
  }
  if (upcomingStreamingInflight) return upcomingStreamingInflight

  upcomingStreamingLastAttempt = now
  upcomingStreamingInflight = (async () => {
    for (const base of UPCOMING_STREAMING_URLS) {
      try {
        const url = `${base}${base.includes('?') ? '&' : '?'}_=${now}`
        const data = await fetchJson(
          url,
          {
            'User-Agent': UA,
            Accept: 'application/json',
            'Cache-Control': 'no-cache',
          },
          6000,
        )
        upcomingStreamingIndex = parseUpcomingStreaming(data)
        upcomingStreamingFetchedAt = Date.now()
        return upcomingStreamingIndex
      } catch {
        // Try the next remote source, then keep last good/bundled data.
      }
    }
    return upcomingStreamingIndex
  })()

  try {
    return await upcomingStreamingInflight
  } finally {
    upcomingStreamingInflight = null
  }
}

function parseAnimationRules(payload) {
  const rows = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.items)
      ? payload.items
      : []
  const rules = []
  const seen = new Set()
  for (const row of rows) {
    const title = String(row?.title ?? '').trim()
    const date = String(row?.date ?? '').trim()
    const platform = normalizeStreamPlatform(row?.platform)
    const region = String(row?.region ?? '').trim().toLowerCase()
    if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    if ((platform && region) || (!platform && !region)) continue
    if (platform && !STREAM_PLATFORMS[platform]) continue
    if (region && !['cn', 'hk', 'us'].includes(region)) continue
    const animation = parseSpecialAssetUrl(row?.animation)
    const animationFallback = parseSpecialAssetUrl(row?.animationFallback)
    const duration = Number(row?.duration)
    if (!animation && !animationFallback) continue
    const key = `${platform ? `streaming|${platform}` : `cinema|${region}`}|${date}|${normAnyTitle(title)}`
    if (seen.has(key)) continue
    seen.add(key)
    rules.push({
      title,
      date,
      ...(platform ? { platform } : { region }),
      animation,
      animationFallback,
      ...(Number.isFinite(duration) && duration > 0 ? { duration } : {}),
    })
  }
  return rules
}

function loadBundledAnimationRules() {
  try {
    return parseAnimationRules(
      JSON.parse(readFileSync(new URL('./data/animations.json', import.meta.url), 'utf8')),
    )
  } catch {
    return []
  }
}

let animationRules = loadBundledAnimationRules()
let animationRulesFetchedAt = 0
let animationRulesLastAttempt = 0
let animationRulesInflight = null

async function getAnimationRules(force = false) {
  const now = Date.now()
  if (!force && animationRulesFetchedAt && now - animationRulesFetchedAt < ANIMATION_RULES_TTL) {
    return animationRules
  }
  if (!force && animationRulesLastAttempt && now - animationRulesLastAttempt < ANIMATION_RULES_RETRY) {
    return animationRules
  }
  if (animationRulesInflight) return animationRulesInflight

  animationRulesLastAttempt = now
  animationRulesInflight = (async () => {
    for (const base of ANIMATION_RULES_URLS) {
      try {
        const url = force
          ? `${base}${base.includes('?') ? '&' : '?'}_=${now}`
          : base
        const data = await fetchJson(
          url,
          {
            'User-Agent': UA,
            Accept: 'application/json',
            'Cache-Control': 'no-cache',
          },
          3000,
        )
        animationRules = parseAnimationRules(data)
        animationRulesFetchedAt = Date.now()
        return animationRules
      } catch {
        // Try the next remote source, then keep the last good/bundled rules.
      }
    }
    return animationRules
  })()

  try {
    return await animationRulesInflight
  } finally {
    animationRulesInflight = null
  }
}

function applyAnimationRules(result, context, rules) {
  if (!result || !Array.isArray(result.items) || result.items.length === 0 || rules.length === 0) {
    return result
  }
  const byTitle = new Map()
  for (const rule of rules) {
    if (rule.date !== context.date) continue
    if (context.mode === 'streaming') {
      if (rule.platform !== context.platform) continue
    } else if (!rule.region || rule.region !== context.region) {
      continue
    }
    const key = normAnyTitle(rule.title)
    if (key && !byTitle.has(key)) byTitle.set(key, rule)
  }
  if (byTitle.size === 0) return result
  return {
    ...result,
    items: result.items.map((item) => {
      const rule =
        byTitle.get(normAnyTitle(item.title)) || byTitle.get(normAnyTitle(item.originalTitle))
      if (!rule) return item
      return {
        ...item,
        animate: true,
        animation: rule.animation || undefined,
        animationFallback: rule.animationFallback || undefined,
        animationDurationMs: rule.duration ? Math.round(rule.duration * 1000) : undefined,
      }
    }),
  }
}

async function searchSpecialJustwatch(entry) {
  const key = `special:jw:${entry.date}:${normAnyTitle(entry.title)}`
  const cached = cacheGetMeta(key, SPECIALS_META_TTL, SPECIALS_NEGATIVE_TTL)
  if (cached !== undefined) return cached

  let found = null
  let failures = 0
  const languages = /[\u3400-\u9fff]/.test(entry.title) ? ['zh', 'en'] : ['en', 'zh']
  for (const language of languages) {
    for (const objectTypes of [['SHOW'], ['MOVIE']]) {
      try {
        const result = await specialJustwatch.search(entry.title, {
          country: 'US',
          language,
          count: 20,
          objectTypes,
        })
        const nodes = (result.edges ?? [])
          .map((edge) => edge.node)
          .filter((node) => String(node?.originalReleaseDate ?? '') === entry.date)
        found =
          nodes.find((node) => normAnyTitle(node.title) === normAnyTitle(entry.title)) ??
          nodes[0] ??
          null
        if (found) break
      } catch {
        failures += 1
      }
    }
    if (found) break
  }

  if (found || failures === 0) cacheSet(key, found)
  return found
}

async function getSpecialJustwatchPage(fullPath) {
  if (!/^\/us\/(?:movie|tv-show)\//.test(String(fullPath ?? ''))) return null
  const key = `jw:special-page:${fullPath}`
  const cached = cacheGetMeta(key, META_TTL, NEG_TTL)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running

  const task = (async () => {
    try {
      const html = await fetchText(
        `https://www.justwatch.com${fullPath}`,
        { ...BROWSER_HEADERS, 'Accept-Language': 'en-US,en;q=0.9' },
        18000,
      )
      for (const match of html.matchAll(
        /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
      )) {
        let parsed
        try {
          parsed = JSON.parse(match[1])
        } catch {
          continue
        }
        const graph = Array.isArray(parsed?.['@graph']) ? parsed['@graph'] : [parsed]
        const node = graph.find((entry) =>
          ['Movie', 'TVSeries', 'TVMiniSeries'].includes(entry?.['@type']),
        )
        if (!node) continue
        return {
          title: String(node.name ?? '').trim(),
          year: Number(String(node.dateCreated ?? '').slice(0, 4)) || null,
          director: justwatchPersonNames(node.director, 3).join(', '),
          cast: justwatchPersonNames(node.actor, 3),
          runtimeMinutes: parseIsoDuration(node.duration),
        }
      }
      return null
    } catch {
      return null
    }
  })()

  inflight.set(key, task)
  try {
    const value = await task
    cacheSet(key, value)
    return value
  } finally {
    inflight.delete(key)
  }
}

async function getUpcomingJustwatchDetails(id) {
  if (!id) return null
  const key = `jw:upcoming:${id}`
  const cached = cacheGetMeta(key, META_TTL, NEG_TTL)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running

  const task = (async () => {
    try {
      const found = await specialJustwatch.details(id, { country: 'US', language: 'en' })
      return found && found.objectType === 'MOVIE' ? found : null
    } catch {
      return null
    }
  })()

  inflight.set(key, task)
  try {
    const value = await task
    cacheSet(key, value)
    return value
  } finally {
    inflight.delete(key)
  }
}

async function findUpcomingJustwatchByTitle(entry) {
  const key = `jw:upcoming-title:${normAnyTitle(entry.title)}`
  const cached = cacheGetMeta(key, META_TTL, NEG_TTL)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running

  const task = (async () => {
    const languages = /[\u3400-\u9fff]/.test(entry.title) ? ['zh', 'en'] : ['en', 'zh']
    for (const language of languages) {
      try {
        const result = await specialJustwatch.search(entry.title, {
          country: 'US',
          language,
          count: 20,
          objectTypes: ['MOVIE'],
        })
        const found = (result.edges ?? [])
          .map((edge) => edge.node)
          .filter((node) => node?.objectType === 'MOVIE')
          .find((node) => normAnyTitle(node.title) === normAnyTitle(entry.title))
        if (found) return found
      } catch {}
    }
    return null
  })()

  inflight.set(key, task)
  try {
    const value = await task
    cacheSet(key, value)
    return value
  } finally {
    inflight.delete(key)
  }
}

async function resolveUpcomingItem(entry) {
  let found = entry.justwatchId ? await getUpcomingJustwatchDetails(entry.justwatchId) : null
  if (!found) found = await findUpcomingJustwatchByTitle(entry)
  if (!found) return null

  const page = found.fullPath ? await getSpecialJustwatchPage(found.fullPath) : null
  const missing = {
    director: !page?.director,
    cast: !page?.cast?.length,
    runtime: !(page?.runtimeMinutes ?? found?.runtime),
    poster: !(found?.posterFullUrl || found?.posterUrl),
  }
  const douban = Object.values(missing).some(Boolean)
    ? await doubanEnrich(entry.title).catch(() => null)
    : null
  const posterUrl =
    found.posterFullUrl ||
    (found.posterUrl ? `https://images.justwatch.com${found.posterUrl}` : '') ||
    douban?.posterUrl ||
    ''
  const director = page?.director || douban?.director || ''
  const cast = page?.cast?.length ? page.cast : (douban?.cast ?? [])
  const runtimeMinutes =
    page?.runtimeMinutes ?? found.runtime ?? douban?.runtimeMinutes ?? null
  const partial = []
  if (!director) partial.push('director')
  if (cast.length === 0) partial.push('cast')
  if (!runtimeMinutes) partial.push('runtime')
  if (!posterUrl) partial.push('poster')
  return {
    id: `upcoming:${entry.platform}:${entry.date}:${entry.justwatchId || normAnyTitle(entry.title)}`,
    region: 'us',
    platform: entry.platform,
    title: entry.title,
    originalTitle: found.title || entry.title,
    posterUrl,
    director,
    cast,
    runtimeMinutes,
    filmYear: found.originalReleaseYear || Number(String(entry.date).slice(0, 4)) || null,
    formats: [],
    formatsConfirmed: false,
    releaseDate: entry.date,
    isPreview: false,
    isReRelease: false,
    isEvent: false,
    isSeries: false,
    imdbId: found.externalIds?.imdbId || undefined,
    source: 'upcoming',
    partial,
  }
}

async function resolveSpecialItem(entry) {
  const found = await searchSpecialJustwatch(entry)
  const page = found?.fullPath ? await getSpecialJustwatchPage(found.fullPath) : null
  const missing = {
    director: !page?.director,
    cast: !page?.cast?.length,
    runtime: !(page?.runtimeMinutes ?? found?.runtime),
    poster: !(found?.posterFullUrl || found?.posterUrl),
  }
  const douban = Object.values(missing).some(Boolean)
    ? await doubanEnrich(entry.title).catch(() => null)
    : null
  const posterUrl =
    found?.posterFullUrl ||
    (found?.posterUrl ? `https://images.justwatch.com${found.posterUrl}` : '') ||
    douban?.posterUrl ||
    ''
  const director = page?.director || douban?.director || ''
  const cast = page?.cast?.length ? page.cast : (douban?.cast ?? [])
  const runtimeMinutes =
    page?.runtimeMinutes ?? found?.runtime ?? douban?.runtimeMinutes ?? null
  const partial = []
  if (!director) partial.push('director')
  if (cast.length === 0) partial.push('cast')
  if (!runtimeMinutes) partial.push('runtime')
  if (!posterUrl) partial.push('poster')
  return {
    id: `special:${entry.platform}:${entry.date}:${normAnyTitle(entry.title)}`,
    region: 'us',
    platform: entry.platform,
    title: entry.title,
    originalTitle: found?.title || entry.title,
    posterUrl,
    director,
    cast,
    runtimeMinutes,
    filmYear: found?.originalReleaseYear || Number(String(entry.date).slice(0, 4)) || null,
    formats: [],
    formatsConfirmed: false,
    releaseDate: entry.date,
    isPreview: false,
    isReRelease: false,
    isEvent: false,
    isSeries: found?.objectType === 'SHOW',
    tag: entry.tag || undefined,
    imdbId: found?.externalIds?.imdbId || undefined,
    source: 'special',
    partial,
  }
}

function mergeStreamingSpecials(items, specials) {
  if (specials.length === 0) return items
  const specialKeys = new Set()
  for (const item of specials) {
    for (const title of [item.title, item.originalTitle]) {
      const normalized = normAnyTitle(title)
      if (!normalized) continue
      specialKeys.add(item.filmYear ? `${normalized}|${item.filmYear}` : normalized)
    }
  }
  const base = items.filter((item) => {
    return ![item.title, item.originalTitle].some((title) => {
      const normalized = normAnyTitle(title)
      if (!normalized) return false
      return specialKeys.has(item.filmYear ? `${normalized}|${item.filmYear}` : normalized)
    })
  })
  return dedupe([...base, ...specials])
}

function parseJustwatchNewPage(html) {
  const marks = [...html.matchAll(/timeline__timeframe--(\d{4}-\d{2}-\d{2}) timeline__timeframe/g)]
  const byDate = new Map()
  for (let i = 0; i < marks.length; i += 1) {
    const start = marks[i].index ?? 0
    const end = i + 1 < marks.length ? marks[i + 1].index ?? html.length : html.length
    const segment = html.slice(start, end)
    const movies = []
    for (const part of segment.split('horizontal-title-list__item').slice(1)) {
      const slug = (part.match(/<a href="\/us\/movie\/([^"]+)"/) ?? [])[1]
      if (!slug) continue
      const alt = (part.match(/<img[^>]*alt="([^"]*)"/) ?? [])[1] ?? ''
      const poster =
        (part.match(/<source type="image\/jpeg" srcset="([^"]+)"/) ?? part.match(/<img[^>]*src="([^"]+)"/) ?? [])[1] ??
        ''
      movies.push({ slug, title: decodeEntities(alt), posterUrl: poster })
    }
    if (movies.length > 0) byDate.set(marks[i][1], movies)
  }
  return byDate
}

async function getJustwatchNew(platform, force = false) {
  const key = `jw:new:${platform}`
  if (!force) {
    const cached = cacheGet(key, STREAM_TTL)
    if (cached !== undefined) return cached
  }
  const running = inflight.get(key)
  if (running) return running
  const task = (async () => {
    const html = await withRetry(() =>
      fetchText(`https://www.justwatch.com/us/provider/${platform}/new/movies`, {
        ...BROWSER_HEADERS,
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: 'https://www.justwatch.com/',
      }, 20000),
    )
    return parseJustwatchNewPage(html)
  })()
  inflight.set(key, task)
  try {
    const value = await task
    cacheSet(key, value)
    return value
  } finally {
    inflight.delete(key)
  }
}

function justwatchPersonNames(value, limit) {
  const list = Array.isArray(value) ? value : value ? [value] : []
  return list
    .map((entry) => (typeof entry === 'string' ? entry : (entry?.name ?? entry?.actor?.name ?? '')))
    .map((name) => String(name).trim())
    .filter(Boolean)
    .slice(0, limit)
}

function parseIsoDuration(text) {
  const match = String(text ?? '').match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/)
  if (!match) return null
  const total = Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0) + Number(match[3] ?? 0) / 60
  return total > 0 ? Math.round(total) : null
}

async function getJustwatchMovie(slug) {
  const key = `jw:movie:${slug}`
  const cached = cacheGetMeta(key, META_TTL, NEG_TTL)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running
  const task = (async () => {
    try {
      const html = await fetchText(
        `https://www.justwatch.com/us/movie/${slug}`,
        { ...BROWSER_HEADERS, 'Accept-Language': 'en-US,en;q=0.9' },
        18000,
      )
      for (const match of html.matchAll(
        /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
      )) {
        let parsed
        try {
          parsed = JSON.parse(match[1])
        } catch {
          continue
        }
        const graph = Array.isArray(parsed?.['@graph']) ? parsed['@graph'] : [parsed]
        const movie = graph.find((node) => node && node['@type'] === 'Movie')
        if (!movie) continue
        return {
          title: String(movie.name ?? '').trim(),
          year: Number(String(movie.dateCreated ?? '').slice(0, 4)) || null,
          director: justwatchPersonNames(movie.director, 3).join(', '),
          cast: justwatchPersonNames(movie.actor, 3),
          runtimeMinutes: parseIsoDuration(movie.duration),
        }
      }
      return null
    } catch {
      return null
    }
  })()
  inflight.set(key, task)
  try {
    const value = await task
    cacheSet(key, value)
    return value
  } finally {
    inflight.delete(key)
  }
}

async function fetchStreaming(platform, date, force = false) {
  const normalPlatform = normalizeStreamPlatform(platform)
  const platformLabel = STREAM_PLATFORMS[normalPlatform]
  if (!platformLabel) throw new Error(`unsupported platform: ${platform}`)
  const today = todayInTz(US_TZ)
  const key = `stream:${normalPlatform}:${date}`
  const cached = force ? undefined : cacheGet(key, STREAM_TTL)
  if (cached !== undefined) return cached
  const running = inflight.get(key)
  if (running) return running

  const task = (async () => {
    const [byDate, allSpecials, allAnimationRules, allUpcomingStreaming] = await Promise.all([
      getJustwatchNew(normalPlatform, force),
      getSpecials(force),
      getAnimationRules(force),
      getUpcomingStreaming(force),
    ])
    const movies = byDate.get(date) ?? []
    const specialEntries = allSpecials.filter(
      (item) => item.platform === normalPlatform && item.date === date,
    )
    const scheduledEntries = allUpcomingStreaming.get(`${normalPlatform}|${date}`) ?? []
    const items = await mapLimit(movies, 3, async (movie) => {
      const detail = await getJustwatchMovie(movie.slug)
      const director = detail?.director ?? ''
      const cast = detail?.cast ?? []
      const runtimeMinutes = detail?.runtimeMinutes ?? null
      const partial = []
      if (!director) partial.push('director')
      if (cast.length === 0) partial.push('cast')
      if (!runtimeMinutes) partial.push('runtime')
      if (!movie.posterUrl) partial.push('poster')
      return {
        id: `${normalPlatform}:${movie.slug}`,
        region: 'us',
        platform: normalPlatform,
        title: detail?.title || movie.title,
        originalTitle: movie.title,
        posterUrl: movie.posterUrl,
        director,
        cast,
        runtimeMinutes,
        filmYear: detail?.year ?? null,
        formats: [],
        formatsConfirmed: false,
        releaseDate: date,
        isPreview: false,
        isReRelease: false,
        isEvent: false,
        source: 'justwatch',
        partial,
      }
    })

    const specialItems = (
      await mapLimit(specialEntries, 2, async (entry) => {
        try {
          return await resolveSpecialItem(entry)
        } catch {
          return null
        }
      })
    ).filter(Boolean)
    const occupiedKeys = new Set()
    const addTitleKeys = (source, target) => {
      for (const value of [source?.title, source?.originalTitle]) {
        const key = normAnyTitle(value)
        if (key) target.add(key)
      }
    }
    for (const item of items) addTitleKeys(item, occupiedKeys)
    for (const entry of specialEntries) addTitleKeys(entry, occupiedKeys)
    const pendingScheduled = scheduledEntries.filter((entry) => {
      const key = normAnyTitle(entry.title)
      return key && !occupiedKeys.has(key)
    })
    const resolvedScheduled = (
      await mapLimit(pendingScheduled, 3, async (entry) => {
        try {
          return await resolveUpcomingItem(entry)
        } catch {
          return null
        }
      })
    ).filter(Boolean)
    const upcomingItems = resolvedScheduled.filter((item) => {
      return ![item.title, item.originalTitle].some((value) => {
        const key = normAnyTitle(value)
        return key && occupiedKeys.has(key)
      })
    })
    const combined = mergeStreamingSpecials([...items, ...upcomingItems], specialItems)

    await mapLimit(combined, 3, async (item) => {
      await attachLinks(item)
    })
    const animated = applyAnimationRules(
      { items: combined },
      { mode: 'streaming', platform: normalPlatform, date },
      allAnimationRules,
    ).items

    return {
      kind: 'streaming',
      platform: normalPlatform,
      platformLabel,
      date,
      today,
      items: dedupe(animated),
      source: 'justwatch',
      fetchedAt: new Date().toISOString(),
      degraded: false,
      note:
        specialItems.length > 0 || upcomingItems.length > 0
          ? undefined
          : date > today
            ? 'JustWatch 只记录已发生的上线，未来日期暂无数据。'
            : date === today && items.length === 0
              ? 'JustWatch 当日上新记录可能稍晚更新；可先查看前一日。'
              : undefined,
    }
  })()

  inflight.set(key, task)
  try {
    const value = await task
    cacheSet(key, value)
    return value
  } finally {
    inflight.delete(key)
  }
}

// ---------------------------------------------------------------------------
// Query dispatch, tool, and HTTP routes
// ---------------------------------------------------------------------------

async function fetchRegion(region, day, force = false) {
  if (region === 'cn') return fetchCn(day ?? todayInTz(CN_TZ), force)
  if (region === 'hk') return fetchHk(day ?? todayInTz(HK_TZ), force)
  if (region === 'us') return fetchUs(day ?? todayInTz(US_TZ), force)
  throw new Error(`unsupported region: ${region}`)
}

async function emptyHistoryRegions(selected, date, force = false) {
  const empty = { [selected]: true }
  await Promise.all(
    HISTORY_REGION_ORDER.filter((region) => region !== selected).map(async (region) => {
      try {
        const result = await fetchRegion(region, date, force)
        empty[region] = result.items.length === 0
      } catch {
        empty[region] = false
      }
    }),
  )
  return HISTORY_REGION_ORDER.filter((region) => empty[region])
}

async function query(region, date, force = false) {
  const normalized = String(region ?? 'cn').toLowerCase()
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date ?? '')) ? String(date) : null
  const [initialResult, rules] = await Promise.all([
    fetchRegion(normalized, day, force),
    getAnimationRules(force),
  ])
  let result = initialResult
  if (result.items.length > 0) {
    result = applyAnimationRules(
      result,
      { mode: 'cinema', region: normalized, date: result.date },
      rules,
    )
  }

  if (result.items.length === 0) {
    const films = (HISTORY_BY_DAY.get(String(result.date).slice(5)) ?? []).filter(
      (film) => film.globalReleaseDate < result.date,
    )
    if (films.length > 0) {
      const emptyRegions = films.length > 1
        ? await emptyHistoryRegions(normalized, result.date, force)
        : [normalized]
      const history = pickHistory(normalized, result.date, emptyRegions)
      if (history) return { ...result, history }
    }
  }
  return result
}

function formatToolResult(result) {
  const scope = result.platformLabel ? `${result.platformLabel} (streaming)` : String(result.region ?? '').toUpperCase()
  const lines = [`${scope} ${result.date}: ${result.items.length} premiere(s)`]
  for (const item of result.items) {
    const bits = []
    if (item.title) bits.push(item.title)
    if (item.director) bits.push(`dir. ${item.director}`)
    if (item.cast.length) bits.push(`cast ${item.cast.join(', ')}`)
    if (item.runtimeMinutes) bits.push(`${item.runtimeMinutes} min`)
    if (item.formats.length) bits.push(item.formats.join('/'))
    if (item.isPreview) bits.push('preview')
    if (item.isReRelease) bits.push('re-release')
    if (item.isEvent) bits.push('special screening')
    lines.push(`- ${bits.join(' | ')}`)
  }
  if (result.items.length === 0) {
    lines.push(
      result.platformLabel
        ? '- no new streaming title on this date'
        : '- no theatrical premiere on this date',
    )
    if (result.next) lines.push(`- next listed: ${result.next.date} ${result.next.title}`)
    if (result.history) {
      const h = result.history
      const ratings = [
        h.doubanRating ? `Douban ${Number(h.doubanRating).toFixed(1)}` : '',
        h.imdbScore ? `IMDb ${Number(h.imdbScore).toFixed(1)}` : '',
      ].filter(Boolean).join(', ')
      lines.push(
        `- history: ${h.title}${h.year ? ` (${h.year})` : ''} — first released ${h.globalReleaseDate}` +
          `${h.doubanRank ? `; Douban Top250 #${h.doubanRank}` : h.sources?.includes('douban-high-score') ? '; Douban High Score' : ''}` +
          `${ratings ? `; ${ratings}` : ''}`,
      )
    }
  }
  lines.push(`(source: ${result.source}, fetched ${result.fetchedAt})`)
  return lines.join('\n')
}

function optimizePosterUrl(raw) {
  try {
    const parsed = new URL(raw)
    if (parsed.hostname.endsWith('amazon.com')) {
      return raw.replace(/_SX\d+_CR[^.]*_\.jpg$/, '_SX400_.jpg')
    }
    if (!(parsed.hostname.endsWith('.pipi.cn') || parsed.hostname.endsWith('.meituan.net'))) return raw
    if (parsed.search.includes('thumbnail')) return raw
    if (parsed.search.includes('imageMogr2')) {
      parsed.search = parsed.search.replace(
        /imageMogr2\/quality\/\d+/,
        'imageMogr2/quality/80/thumbnail/420x',
      )
    } else {
      parsed.search = '?imageMogr2/quality/80/thumbnail/420x'
    }
    return parsed.toString()
  } catch {
    return raw
  }
}

const posterHostState = new Map()
const POSTER_HOST_FAILURE_LIMIT = 1
const POSTER_HOST_COOLDOWN = 10 * 60_000

function posterHostBlocked(host) {
  const record = posterHostState.get(host)
  if (!record) return false
  if (Date.now() - record.at > POSTER_HOST_COOLDOWN) {
    posterHostState.delete(host)
    return false
  }
  return record.failures >= POSTER_HOST_FAILURE_LIMIT
}

function notePosterHost(host, ok) {
  if (ok) {
    posterHostState.delete(host)
    return
  }
  const record = posterHostState.get(host)
  if (!record || Date.now() - record.at > POSTER_HOST_COOLDOWN) {
    posterHostState.set(host, { failures: 1, at: Date.now() })
  } else {
    record.failures += 1
    record.at = Date.now()
  }
}

async function imdbPoster(title) {
  const key = `imdb:poster:${normAnyTitle(title)}`
  const cached = cacheGetMeta(key, META_TTL, ENRICH_NEG_TTL)
  if (cached !== undefined) return cached
  try {
    const data = await fetchJson(
      `https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(title)}.json`,
      { 'User-Agent': UA },
      8000,
    )
    const rows = Array.isArray(data?.d) ? data.d : []
    const target = normAnyTitle(title)
    const hit =
      rows.find((row) => normAnyTitle(row?.l) === target && row?.i?.imageUrl) ??
      rows.find((row) => row?.i?.imageUrl && normAnyTitle(row?.l).startsWith(target))
    const url = String(hit?.i?.imageUrl ?? '')
    cacheSet(key, url)
    return url
  } catch {
    cacheSet(key, '')
    return ''
  }
}

async function fallbackPoster(title, region, originalTitle = '') {
  if (!title && !originalTitle) return ''
  const candidates = searchTitleVariants(title, originalTitle)
  if (region === 'us') {
    for (const candidate of candidates) {
      const imdb = await imdbPoster(candidate)
      if (imdb) return imdb
    }
  }
  for (const candidate of candidates) {
    const hit = await doubanSuggestHit(candidate)
    if (hit?.img) return String(hit.img)
  }
  for (const candidate of searchTitleVariants(originalTitle, title)) {
    const imdb = await imdbPoster(candidate)
    if (imdb) return imdb
  }
  return ''
}

async function imdbSearchId(title, year = 0) {
  const key = `imdb:id:${normAnyTitle(title)}${year ? `:${year}` : ''}`
  const cached = cacheGetMeta(key, META_TTL, ENRICH_NEG_TTL)
  if (cached !== undefined) return cached
  try {
    const data = await fetchJson(
      `https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(title)}.json`,
      { 'User-Agent': UA },
      8000,
    )
    const rows = Array.isArray(data?.d) ? data.d : []
    const target = normAnyTitle(title)
    const withId = rows.filter((row) => /^tt\d+$/.test(row?.id ?? ''))
    const exact = withId.filter((row) => normAnyTitle(row?.l) === target)
    const fuzzy = withId.filter((row) => normAnyTitle(row?.l).startsWith(target))
    const pick = (list) => {
      if (!list.length) return null
      if (year) {
        return (
          list.find((row) => Number(row?.y) === Number(year)) ??
          list.find((row) => Math.abs(Number(row?.y) - Number(year)) <= 1) ??
          null
        )
      }
      // Several exact-title matches from different years (e.g. a remake and the
      // original) cannot be told apart without a year; report no direct match so
      // the caller falls back to the IMDb search page instead of a wrong film.
      const years = new Set(list.map((row) => Number(row?.y)).filter(Boolean))
      if (years.size > 1) return null
      return list[0]
    }
    const hit = pick(exact) ?? pick(fuzzy)
    const id = String(hit?.id ?? '')
    cacheSet(key, id)
    return id
  } catch {
    cacheSet(key, '')
    return ''
  }
}

function cleanSearchTitle(raw) {
  let value = String(raw ?? '')
    .replace(/^(IMAX|4DX|CGS|CINITY LED|CINITY|MX4D|DBOX|3D|ScreenX|Dolby)\s*/i, '')
    .replace(/[“”"']/g, '')
    .replace(/[《》「」]/g, '')
    .replace(/\s*\((?:Early Bird Screening|Atmos|Special Screening|Preview)\)/gi, '')
    .replace(/\s+(?:Preview|Special|Early Bird) Screening\b/gi, '')
    .replace(/(?:優先場|優先放映|特別場|特典場|優先睇)\s*$/i, '')
    .replace(/\s*Infinity Vision.*$/i, '')
  while (/\s*\([^)]*\)\s*$/.test(value)) value = value.replace(/\s*\([^)]*\)\s*$/, '')
  return value.trim()
}

function searchTitleVariants(...titles) {
  const variants = []
  const add = (value) => {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim()
    if (text && !variants.includes(text)) variants.push(text)
  }
  for (const raw of titles) {
    if (!raw) continue
    add(raw)
    add(cleanSearchTitle(raw))
  }
  return variants
}

function imdbSearchLink(query) {
  return `https://www.imdb.com/find/?q=${encodeURIComponent(query)}`
}

function doubanSearchLink(query) {
  return `https://movie.douban.com/subject_search?search_text=${encodeURIComponent(query)}`
}

async function attachLinks(item) {
  let doubanHit = null
  for (const candidate of searchTitleVariants(item.title, item.originalTitle)) {
    doubanHit = await doubanSuggestHit(candidate)
    if (doubanHit?.id) break
  }
  const doubanYear = Number(doubanHit?.year) || 0
  let yearHint = doubanYear || Number(item.filmYear) || 0
  if (
    !yearHint &&
    item.region &&
    item.region !== 'us' &&
    item.source !== 'justwatch' &&
    !item.isReRelease &&
    item.releaseDate
  ) {
    yearHint = Number(String(item.releaseDate).slice(0, 4)) || 0
  }

  let imdbUrl = ''
  if (item.imdbId) {
    imdbUrl = `https://www.imdb.com/title/${item.imdbId}/`
  } else {
    for (const candidate of searchTitleVariants(item.originalTitle, item.title)) {
      const id = await imdbSearchId(candidate, yearHint)
      if (id) {
        imdbUrl = `https://www.imdb.com/title/${id}/`
        break
      }
    }
    if (!imdbUrl) {
      const query = cleanSearchTitle(item.originalTitle || item.title) || item.title || ''
      imdbUrl = imdbSearchLink(query)
    }
  }

  let doubanUrl = ''
  if (doubanHit?.id) {
    doubanUrl = `https://movie.douban.com/subject/${doubanHit.id}/`
  } else {
    // Never link to a guessed subject; fall back to the site's own search page.
    const query = cleanSearchTitle(item.title) || item.originalTitle || item.title || ''
    doubanUrl = doubanSearchLink(query)
  }

  item.links = {
    ...(imdbUrl ? { imdb: imdbUrl } : {}),
    ...(doubanUrl ? { douban: doubanUrl } : {}),
  }
}

async function fetchPoster(url) {
  const hit = posters.get(url)
  if (hit && Date.now() - hit.at < POSTER_TTL) return hit
  if (hit) posters.delete(url)
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' || !isAllowedPosterHost(parsed.hostname)) {
    throw new Error('poster host is not allowed')
  }
  if (posterHostBlocked(parsed.hostname)) {
    throw new Error('poster host is temporarily unreachable')
  }
  let referer = 'https://www.maoyan.com/'
  if (parsed.hostname.endsWith('amazon.com')) {
    referer = 'https://www.boxofficemojo.com/'
  } else if (parsed.hostname.includes('grabticks')) {
    referer = 'https://www.cinema.com.hk/'
  } else if (parsed.hostname.endsWith('doubanio.com')) {
    referer = 'https://movie.douban.com/'
  } else if (parsed.hostname.includes('justwatch')) {
    referer = 'https://www.justwatch.com/'
  } else if (parsed.hostname.endsWith('zgdypw.cn')) {
    referer = 'https://www.zgdypw.cn/'
  }
  let res
  try {
    res = await fetch(optimizePosterUrl(url), {
      headers: { 'User-Agent': UA, Referer: referer },
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) throw new Error(`poster HTTP ${res.status}`)
  } catch (error) {
    notePosterHost(parsed.hostname, false)
    throw error
  }
  notePosterHost(parsed.hostname, true)
  const type = res.headers.get('content-type') ?? 'image/jpeg'
  const buf = Buffer.from(await res.arrayBuffer())
  const entry = { at: Date.now(), buf, type }
  if (posters.size >= MAX_POSTERS) {
    const oldest = posters.keys().next().value
    if (oldest !== undefined) posters.delete(oldest)
  }
  posters.set(url, entry)
  return entry
}

export function apply(ctx) {
  ctx.tools.register({
    name: 'today_premieres',
    description:
      'List films premiering today: theatrical releases by region (cn mainland China, hk Hong Kong, us North America), or films newly added to a US streaming platform (netflix, hbo-max, disney-plus, apple-tv-plus). Returns poster, director, lead cast and runtime. When a theatrical region has no releases, may include one Douban Top250 or Douban High Score film first released on the same month and day in an earlier year.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        region: {
          type: 'string',
          enum: ['cn', 'hk', 'us'],
          description: 'cn | hk | us. Defaults to cn. Ignored when platform is given.',
        },
        platform: {
          type: 'string',
          enum: ['netflix', 'hbo-max', 'disney-plus', 'apple-tv-plus', 'max'],
          description:
            'Streaming platform (US catalogue); use hbo-max (the legacy alias max is also accepted).',
        },
        date: {
          type: 'string',
          description: 'YYYY-MM-DD; defaults to today in the region (or US) time zone.',
        },
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args) {
      if (args?.platform) {
        return formatToolResult(
          await fetchStreaming(args.platform, args.date || todayInTz(US_TZ)),
        )
      }
      return formatToolResult(await query(args?.region, args?.date))
    },
  })

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: '/film-premieres/api',
      resource: async (request) => {
        const url = new URL(request.url, 'http://local')
        try {
          const force = url.searchParams.get('force') === '1'
          let data
          if (url.searchParams.get('mode') === 'streaming') {
            const platform = url.searchParams.get('platform') || 'netflix'
            data = await fetchStreaming(
              platform,
              url.searchParams.get('date') || todayInTz(US_TZ),
              force,
            )
          } else {
            data = await query(url.searchParams.get('region'), url.searchParams.get('date'), force)
          }
          return Response.json(data, { headers: { 'Cache-Control': 'no-store' } })
        } catch (error) {
          return Response.json(
            { error: error instanceof Error ? error.message : String(error) },
            { status: 502, headers: { 'Cache-Control': 'no-store' } },
          )
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: '/film-premieres/poster',
      resource: async (request) => {
        const url = new URL(request.url, 'http://local')
        const target = url.searchParams.get('u') || ''
        const title = url.searchParams.get('t') || ''
        const originalTitle = url.searchParams.get('o') || ''
        const region = url.searchParams.get('r') || 'cn'
        if (!target && !title) return new Response('missing u', { status: 400 })
        let entry = null
        if (target) {
          try {
            entry = await fetchPoster(target)
          } catch {
            entry = null
          }
        }
        if (!entry && title) {
          try {
            const fallback = await fallbackPoster(title, region, originalTitle)
            if (fallback) entry = await fetchPoster(fallback)
          } catch {
            entry = null
          }
        }
        if (!entry) return new Response('poster failed', { status: 404 })
        return new Response(entry.buf, {
          headers: {
            'Content-Type': entry.type,
            'Cache-Control': 'public, max-age=86400',
          },
        })
      },
    }),
  )
}
