#!/usr/bin/env node
// Refresh data/history.json from Douban Top250 + Douban High Score and
// JustWatch metadata. This is an offline maintenance script; the plugin never
// calls it at runtime.
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { SimpleJustWatch } = require('simple-justwatch-js')

const OUT = new URL('../data/history.json', import.meta.url)
const DOUBAN_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
  Referer: 'https://m.douban.com/',
  Accept: 'application/json',
}
const LISTS = [
  { id: 'movie_top250', source: 'douban-top250', expected: 250 },
  { id: 'movie_high_score', source: 'douban-high-score', expected: 500 },
]
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const norm = (value) => String(value ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length)
  let next = 0
  async function worker() {
    while (true) {
      const index = next++
      if (index >= items.length) return
      out[index] = await fn(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

async function fetchCollection(list) {
  const rows = []
  let total = null
  for (let start = 0; total === null || start < total; ) {
    const url =
      `https://m.douban.com/rexxar/api/v2/subject_collection/${list.id}/items` +
      `?start=${start}&count=100`
    const response = await fetch(url, { headers: DOUBAN_HEADERS })
    if (!response.ok) throw new Error(`Douban ${list.id} HTTP ${response.status}`)
    const data = await response.json()
    if (total === null) total = Number(data.total) || 0
    const chunk = Array.isArray(data.subject_collection_items) ? data.subject_collection_items : []
    rows.push(...chunk)
    if (chunk.length === 0) break
    start += chunk.length
  }
  if (total === null || rows.length < total) {
    throw new Error(`Douban ${list.id} returned ${rows.length}/${total ?? '?'} items`)
  }
  if (rows.length < list.expected) {
    throw new Error(`Douban ${list.id} returned ${rows.length} items, expected at least ${list.expected}`)
  }
  return rows
}

const maps = new Map()
for (const list of LISTS) {
  const rows = await fetchCollection(list)
  for (const [rowIndex, row] of rows.entries()) {
    if (!row?.id || !row?.title) continue
    let entry = maps.get(String(row.id))
    if (!entry) {
      entry = { sources: new Set(), topRank: null, highScoreOrder: Infinity, row: {} }
      maps.set(String(row.id), entry)
    }
    entry.sources.add(list.source)
    if (list.id === 'movie_top250') {
      entry.topRank = Number(row.rank) || entry.topRank
    } else if (list.id === 'movie_high_score') {
      entry.highScoreOrder = Math.min(entry.highScoreOrder, rowIndex)
    }
    // Keep the first non-empty value across both lists; high-score rows also
    // expose original_title, directors and actors which Top250 rows omit.
    for (const key of Object.keys(row)) {
      if (entry.row[key] === undefined || entry.row[key] === '' || entry.row[key] === null) {
        entry.row[key] = row[key]
      }
    }
  }
}

const entries = [...maps.entries()].map(([doubanId, entry]) => {
  const row = entry.row
  const parts = String(row.card_subtitle ?? '').split(' / ')
  const year = Number(row.year) || Number(String(row.card_subtitle ?? '').match(/^(\d{4})/)?.[1]) || null
  const directors = Array.isArray(row.directors) && row.directors.length
    ? row.directors
    : [parts[3]].filter(Boolean)
  const actors = Array.isArray(row.actors) && row.actors.length
    ? row.actors
    : (parts[4] ?? '').split(/\s+/).filter(Boolean)
  return {
    doubanId,
    title: String(row.title),
    year,
    originalTitle: String(row.original_title ?? ''),
    doubanRank: entry.topRank || null,
    doubanRating: Number(row.rating?.value) || null,
    doubanRatingCount: Number(row.rating?.count) || null,
    posterUrl: String(row.cover?.url ?? row.cover_url ?? ''),
    director: directors.slice(0, 2).join(' / '),
    cast: actors.slice(0, 3),
    sources: [...entry.sources],
  }
})

const jw = new SimpleJustWatch()
let completed = 0
const matched = []
const unmatched = []

async function justwatchSearch(query, options) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await jw.search(query, options)
    } catch (error) {
      if (attempt === 4) throw error
      const wait = (error.status === 403 ? 30_000 : 1_000) * (attempt + 1)
      console.warn(`JustWatch retry in ${Math.round(wait / 1000)}s: ${query} (${error.status ?? error.message})`)
      await sleep(wait)
    }
  }
}

await mapLimit(entries, 2, async (entry) => {
  const names = []
  const add = (value, language) => {
    value = String(value ?? '').trim()
    if (value && !names.some((name) => name.value === value)) names.push({ value, language })
  }
  if (entry.originalTitle) {
    add(entry.originalTitle, /[\u3400-\u9fff]/.test(entry.originalTitle) ? 'zh' : 'en')
  }
  add(entry.title, 'zh')
  let found = null
  for (const candidate of names) {
    for (const language of [candidate.language, candidate.language === 'en' ? 'zh' : 'en']) {
      try {
        // Douban and JustWatch do not always agree on the first release year
        // (festival / local release differences, re-edits, etc.), so do not
        // filter by year. Prefer an exact title match; use the closest year
        // only to choose between same-title remakes.
        const year = entry.year
        const result = await justwatchSearch(candidate.value, {
          country: 'US',
          language,
          count: 10,
          objectTypes: ['MOVIE'],
        })
        const nodes = (result.edges ?? [])
          .map((edge) => edge.node)
          .filter((node) => node?.originalReleaseDate)
          .sort(
            (a, b) =>
              (Number(a.originalReleaseYear) === year ? 0 : 1) -
                (Number(b.originalReleaseYear) === year ? 0 : 1) ||
              Math.abs(Number(a.originalReleaseYear) - (year || 0)) -
                Math.abs(Number(b.originalReleaseYear) - (year || 0)),
          )
        const wanted = [candidate.value, entry.title, entry.originalTitle].map(norm).filter(Boolean)
        found =
          nodes.find((node) => wanted.includes(norm(node.title))) ??
          nodes[0] ??
          null
        if (found) break
      } catch (error) {
        console.warn(`JustWatch search failed: ${entry.title} (${language}): ${error.message}`)
      }
      await sleep(80)
    }
    if (found) break
  }
  completed += 1
  if (!found) {
    unmatched.push({ id: entry.doubanId, title: entry.title, year: entry.year })
    console.log(`No match ${entry.title} (${entry.year})`)
    return
  }
  matched.push({
    id: `douban:${entry.doubanId}`,
    doubanId: entry.doubanId,
    title: entry.title,
    year: entry.year,
    globalReleaseDate: found.originalReleaseDate,
    doubanRank: entry.doubanRank,
    doubanRating: entry.doubanRating,
    doubanRatingCount: entry.doubanRatingCount,
    imdbScore: found.scoring?.imdbScore ?? null,
    justwatchId: found.id,
    imdbId: found.externalIds?.imdbId ?? null,
    doubanUrl: `https://movie.douban.com/subject/${entry.doubanId}/`,
    imdbUrl: found.externalIds?.imdbId
      ? `https://www.imdb.com/title/${found.externalIds.imdbId}/`
      : null,
    posterUrl: entry.posterUrl,
    director: entry.director,
    cast: entry.cast,
    runtimeMinutes: found.runtime ?? null,
    sources: entry.sources,
  })
  if (completed % 25 === 0) console.log(`${completed}/${entries.length}`)
})

// One film may appear more than once across the two source lists. Prefer the
// entry carrying a Top250 rank, then the higher Douban rating.
const films = new Map()
for (const film of matched) {
  const key = film.justwatchId || `douban:${film.doubanId}`
  const previous = films.get(key)
  if (!previous) {
    films.set(key, film)
    continue
  }
  console.log(`Duplicate JustWatch id ${key}: ${previous.title} / ${film.title}`)
  previous.sources = [...new Set([...previous.sources, ...film.sources])]
  if (
    !previous.doubanRank ||
    (film.doubanRank && film.doubanRank < previous.doubanRank)
  ) {
    const sources = previous.sources
    films.set(key, { ...film, sources })
  }
}

const items = [...films.values()].sort(
  (a, b) =>
    (a.doubanRank ?? 9999) - (b.doubanRank ?? 9999) ||
    (b.doubanRating ?? 0) - (a.doubanRating ?? 0) ||
    a.title.localeCompare(b.title, 'zh-Hans-CN'),
)

const output = {
  schema: 2,
  generatedAt: new Date().toISOString(),
  sources: ['douban-top250', 'douban-high-score'],
  dateSource: 'JustWatch originalReleaseDate',
  items,
}
fs.writeFileSync(OUT, `${JSON.stringify(output, null, 2)}\n`)
console.log(
  `Unique Douban IDs: ${entries.length}; matched with JustWatch dates: ${matched.length}; ` +
    `deduped films by JustWatch ID: ${items.length}; ` +
    `${new Set(items.map((item) => item.globalReleaseDate.slice(5))).size} MM-DD dates` +
    `${unmatched.length ? `; unmatched: ${unmatched.map((item) => item.title).join(', ')}` : ''}`,
)
