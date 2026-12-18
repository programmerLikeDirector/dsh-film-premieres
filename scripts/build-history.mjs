#!/usr/bin/env node
// Refresh data/history-top250.json from Douban Top250 and JustWatch metadata.
// This is an offline maintenance script; the plugin never calls it at runtime.
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { SimpleJustWatch } = require('simple-justwatch-js')

const OUT = new URL('../data/history-top250.json', import.meta.url)
const DOUBAN_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
  Referer: 'https://m.douban.com/',
  Accept: 'application/json',
}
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

const listResponse = await fetch(
  'https://m.douban.com/rexxar/api/v2/subject_collection/movie_top250/items?start=0&count=250',
  { headers: DOUBAN_HEADERS },
)
if (!listResponse.ok) throw new Error(`Douban Top250 HTTP ${listResponse.status}`)
const list = await listResponse.json()
const rows = Array.isArray(list.subject_collection_items) ? list.subject_collection_items : []
if (rows.length !== 250) throw new Error(`Douban Top250 returned ${rows.length} items`)

const jw = new SimpleJustWatch()
let completed = 0
const items = []
const unmatched = []

await mapLimit(rows, 3, async (row) => {
  const parts = String(row.card_subtitle ?? '').split(' / ')
  const year = Number(String(row.card_subtitle ?? '').match(/^(\d{4})/)?.[1]) || null
  let found = null
  for (const language of ['zh', 'en']) {
    try {
      const result = await jw.search(row.title, {
        country: 'US',
        language,
        count: 6,
        objectTypes: ['MOVIE'],
        ...(year ? { minReleaseYear: year, maxReleaseYear: year } : {}),
      })
      const nodes = (result.edges ?? []).map((edge) => edge.node).filter((node) => node?.originalReleaseDate)
      found =
        nodes.find((node) => node.originalReleaseYear === year && norm(node.title) === norm(row.title)) ??
        nodes.find((node) => node.originalReleaseYear === year)
      if (found) break
    } catch (error) {
      console.warn(`JustWatch search failed: ${row.title} (${language}): ${error.message}`)
    }
    await sleep(80)
  }
  completed += 1
  if (!found) {
    unmatched.push({ id: String(row.id), title: row.title, year })
    console.log(`No match ${row.rank}. ${row.title} (${year})`)
    return
  }
  items.push({
    id: `douban-top250:${row.id}`,
    doubanId: String(row.id),
    title: String(row.title),
    year,
    globalReleaseDate: found.originalReleaseDate,
    doubanRank: Number(row.rank) || null,
    doubanRating: Number(row.rating?.value) || null,
    imdbScore: found.scoring?.imdbScore ?? null,
    justwatchId: found.id,
    imdbId: found.externalIds?.imdbId ?? null,
    doubanUrl: `https://movie.douban.com/subject/${row.id}/`,
    imdbUrl: found.externalIds?.imdbId
      ? `https://www.imdb.com/title/${found.externalIds.imdbId}/`
      : null,
    posterUrl: String(row.cover_url ?? ''),
    director: parts[3] ?? '',
    cast: (parts[4] ?? '').split(/\s+/).filter(Boolean).slice(0, 3),
    runtimeMinutes: found.runtime ?? null,
  })
  if (completed % 25 === 0) console.log(`${completed}/${rows.length}`)
})

items.sort((a, b) => (a.doubanRank ?? 9999) - (b.doubanRank ?? 9999))
const output = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  source: 'douban-top250',
  dateSource: 'JustWatch originalReleaseDate',
  items,
}
fs.writeFileSync(OUT, `${JSON.stringify(output, null, 2)}\n`)
console.log(
  `Wrote ${items.length} films, ${new Set(items.map((item) => item.globalReleaseDate.slice(5))).size} MM-DD dates` +
    `${unmatched.length ? `; unmatched: ${unmatched.map((item) => item.title).join(', ')}` : ''}`,
)
