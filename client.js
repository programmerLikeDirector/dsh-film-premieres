window.__ModuleLoader__.load({
  id: 'dsh-film-premieres',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PANEL_ID = 'film-premieres'
    const NS = 'film-premieres'

    const SOURCE_LABELS = {
      maoyan: '猫眼电影',
      zgdypw: '中国电影数据信息网',
      'maoyan+zgdypw': '猫眼电影、中国电影数据信息网',
      douban: '豆瓣电影',
      hkcine: '百老汇院线',
      bom: 'Box Office Mojo',
      justwatch: 'JustWatch',
    }

    const REGIONS = [
      { id: 'cn', label: '中国大陆', ready: true },
      { id: 'hk', label: '中国香港', ready: true },
      { id: 'us', label: '北美', ready: true },
    ]

    const MODES = [
      { id: 'cinema', key: 'mode.cinema' },
      { id: 'streaming', key: 'mode.streaming' },
    ]

    const PLATFORMS = [
      { id: 'netflix', label: 'Netflix', ready: true },
      // The legacy request id also works with a Host that has not reloaded
      // the new hbo-max mapping yet; the Host normalizes it to hbo-max.
      { id: 'max', label: 'HBO Max', ready: true },
      { id: 'disney-plus', label: 'Disney+', ready: true },
      { id: 'apple-tv-plus', label: 'Apple TV+', ready: true },
    ]

    const ZH = {
      'panel': '今日首映',
      'title': '今日首映',
      'refresh': '刷新',
      'loading': '加载中…',
      'today': '今天',
      'backToday': '回到今天',
      'empty.title': '今天没有新片首映',
      'empty.title.other': '这一天没有新片首映',
      'empty.hint': '新片多在周五上映，可以换个日期看看。',
      'next': '最近上映',
      'error.title': '数据获取失败',
      'retry': '重试',
      'notready': '数据源将在后续版本接入。',
      'director': '导演',
      'cast': '主演',
      'runtime': '片长',
      'minutes': '分钟',
      'missing': '--',
      'preview': '点映',
      'rerelease': '重映',
      'series': '剧集',
      'event': '特别放映',
      'flip': '查看外部链接',
      'count': '部影片',
      'mode.cinema': '院线',
      'mode.streaming': '流媒体',
      'empty.stream.title': '这一天没有新片上线',
      'empty.stream.other': '这一天没有新片上线',
      'empty.stream.hint': '流媒体上新以平台当天新增记录为准。',
      'history.title': '历史上的今天',
      'history.first': '全球首次上映',
      'history.douban': '豆瓣',
      'history.imdb': 'IMDb',
    }

    const EN = {
      'panel': 'Premieres',
      'title': "Today's premieres",
      'refresh': 'Refresh',
      'loading': 'Loading…',
      'today': 'Today',
      'backToday': 'Back to today',
      'empty.title': 'No premieres today',
      'empty.title.other': 'No premieres on this date',
      'empty.hint': 'New releases usually open on Fridays.',
      'next': 'Next release',
      'error.title': 'Failed to load data',
      'retry': 'Retry',
      'notready': 'This source arrives in a later version.',
      'director': 'Director',
      'cast': 'Cast',
      'runtime': 'Runtime',
      'minutes': 'min',
      'missing': '--',
      'preview': 'Preview',
      'rerelease': 'Re-release',
      'series': 'TV series',
      'event': 'Special screening',
      'flip': 'External links',
      'count': 'films',
      'mode.cinema': 'Cinema',
      'mode.streaming': 'Streaming',
      'empty.stream.title': 'No films added today',
      'empty.stream.other': 'No films added on this date',
      'empty.stream.hint': 'Based on each platform’s new additions for the day.',
      'history.title': 'On this day',
      'history.first': 'First released',
      'history.douban': 'Douban',
      'history.imdb': 'IMDb',
    }

    let dict = ZH
    const t = (key) => dict[key] ?? ZH[key] ?? key

    const ANIMATION_CACHE_NAME = 'dsh-film-premieres-anim-v1'
    const LEGACY_ANIMATION_DURATION_MS = 5200
    const animationAssetCache = new Map()

    const isSafariBrowser = () => {
      const ua = navigator.userAgent || ''
      return /Safari/.test(ua) && !/Chrome|CriOS|FxiOS|Edg|OPR|Android/i.test(ua)
    }

    const animationSrcFor = (item) => {
      if (!item || item.animate !== true) return ''
      const fallback = item.animationFallback || ''
      return isSafariBrowser() && fallback ? fallback : item.animation || fallback
    }

    // Prefetch + Cache Storage. The Map deduplicates concurrent fetches; the
    // browser cache keeps the bytes across refreshes. Both paths are keyed by
    // the remote animation URL and are shared by all titles generically.
    const loadAnimationAsset = (url) => {
      if (!url) return Promise.resolve('')
      const existing = animationAssetCache.get(url)
      if (existing) return existing
      const pending = (async () => {
        if (typeof caches !== 'undefined') {
          try {
            const cache = await caches.open(ANIMATION_CACHE_NAME)
            const hit = await cache.match(url)
            if (hit) return URL.createObjectURL(await hit.blob())
          } catch {
            // Cache Storage can be unavailable (for example, insecure origins).
          }
        }
        const response = await fetch(url)
        if (!response.ok) throw new Error(`animation HTTP ${response.status}`)
        if (typeof caches !== 'undefined') {
          try {
            const cache = await caches.open(ANIMATION_CACHE_NAME)
            await cache.put(url, response.clone())
          } catch {
            // The in-memory object URL below still makes this click immediate.
          }
        }
        return URL.createObjectURL(await response.blob())
      })().catch((error) => {
        animationAssetCache.delete(url)
        throw error
      })
      animationAssetCache.set(url, pending)
      return pending
    }

    const CSS = `
.fp-root{min-height:100%;height:100%;overflow:auto;scrollbar-gutter:stable;box-sizing:border-box;padding:28px 32px 48px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:14px}
.fp-anim-overlay{position:fixed;z-index:1000;overflow:hidden;pointer-events:none;background:transparent}
.fp-anim-overlay video,.fp-anim-overlay img{display:block;width:100%;height:100%;object-fit:cover;background:transparent;pointer-events:none}
.fp-head{display:flex;align-items:flex-end;gap:12px;margin-bottom:16px}
.fp-title{font-size:20px;font-weight:600;margin:0;line-height:1.3}
.fp-sub{font-size:12px;color:var(--dsw-alias-label-secondary);margin-top:4px}
.fp-spacer{flex:1}
.fp-refresh{appearance:none;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:8px;padding:6px 14px;font-size:13px;cursor:pointer}
.fp-refresh:hover{border-color:var(--dsw-alias-border-l2)}
.fp-refresh:disabled{opacity:.5;cursor:default}
.fp-tabs{display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap}
.fp-tab{appearance:none;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);border-radius:999px;padding:5px 14px;font-size:13px;cursor:pointer}
.fp-tab[aria-pressed="true"]{border-color:var(--dsw-alias-label-primary);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);box-shadow:inset 0 0 0 1px var(--dsw-alias-label-primary)}
.fp-tab[disabled]{opacity:.45;cursor:not-allowed}
.fp-cal{display:flex;gap:6px;overflow-x:auto;padding:2px 0 14px;margin-bottom:6px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.fp-day{flex:0 0 auto;min-width:52px;appearance:none;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:8px;padding:6px 4px;font-size:12px;line-height:1.35;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:1px}
.fp-day:hover{background:var(--dsw-alias-bg-layer-1)}
.fp-day[aria-pressed="true"]{border-color:var(--dsw-alias-label-primary);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);box-shadow:inset 0 0 0 1px var(--dsw-alias-label-primary)}
.fp-day.past{opacity:.55}
.fp-day .dow{font-size:11px}
.fp-day .num{font-weight:600;font-size:13px}
.fp-day .dot{width:4px;height:4px;border-radius:50%;background:var(--dsw-alias-label-primary)}
.fp-grid{display:grid;grid-template-columns:repeat(auto-fill,218px);gap:18px}
.fp-card{position:relative;min-width:0;display:flex;flex-direction:column;gap:10px}
.fp-poster-flip{position:relative;aspect-ratio:2/3;border-radius:10px;perspective:800px}
.fp-poster-flip.fp-flippable{cursor:pointer}
.fp-poster-inner{position:relative;width:100%;height:100%;transform-style:preserve-3d;transition:transform .45s}
.fp-poster-flip.fp-flipped .fp-poster-inner{transform:rotateY(180deg)}
.fp-poster-face{position:absolute;inset:0;backface-visibility:hidden;-webkit-backface-visibility:hidden;border-radius:10px;overflow:hidden}
.fp-poster-front{background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1)}
.fp-poster-front img{width:100%;height:100%;object-fit:cover;display:block}
.fp-poster-back{transform:rotateY(180deg);background:#f5f5f5;display:flex;align-items:center;justify-content:center;gap:22px}
.fp-info{position:absolute;top:6px;right:6px;z-index:3;appearance:none;background:transparent;border:0;margin:0;padding:0;min-width:0;min-height:0;width:22px;height:22px;line-height:0;cursor:pointer;opacity:.5;display:block}
.fp-info-circle{box-sizing:border-box;display:flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.fp-info-circle svg{display:block}
.fp-flip-link{display:flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;overflow:hidden;text-decoration:none}
.fp-poster img{width:100%;height:100%;object-fit:cover;display:block}
.fp-poster-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-secondary);font-size:12px}
.fp-body{min-width:0}
.fp-name{font-size:14px;font-weight:600;line-height:1.4;height:2.8em;min-height:2.8em;margin:0 0 6px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.fp-line{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fp-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.fp-chip{font-size:11px;line-height:18px;padding:0 7px;border-radius:5px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary)}
.fp-flags{display:flex;flex-wrap:wrap;gap:10px;margin-top:6px;font-size:12px;line-height:1.6}
.fp-flag{white-space:nowrap;color:var(--dsw-alias-label-secondary)}
.fp-flags .fp-flag{background:rgba(128,128,128,0.16);background:color-mix(in srgb, var(--dsw-alias-label-secondary) 16%, transparent);border-radius:4px;padding:1px 4px}
.fp-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:72px 16px;text-align:center;color:var(--dsw-alias-label-secondary)}
.fp-empty strong{color:var(--dsw-alias-label-primary);font-size:15px;font-weight:600}
.fp-empty.fp-empty-history{align-items:flex-start;text-align:left;padding:18px 0 10px}
.fp-history{width:fit-content;max-width:100%;margin:18px 0 0;padding:16px 18px 18px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}
.fp-history-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px;margin-bottom:12px}
.fp-history-kicker{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.fp-history-meta{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.fp-history .fp-name{height:auto;min-height:0;display:block;overflow:visible}
.fp-error{margin:32px 0;padding:16px 18px;border:1px solid var(--dsw-alias-state-error-primary);border-radius:10px;color:var(--dsw-alias-state-error-primary);font-size:13px}
.fp-loading{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:90px 16px;font-size:13px;color:var(--dsw-alias-label-secondary)}
.fp-spinner{width:24px;height:24px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-label-primary);animation:fp-spin .8s linear infinite}
@keyframes fp-spin{to{transform:rotate(360deg)}}
.fp-foot{margin-top:28px;font-size:11px;color:var(--dsw-alias-label-secondary)}
@keyframes fp-shimmer{from{background-position:120% 0}to{background-position:-120% 0}}
`

    function pad(value) {
      return String(value).padStart(2, '0')
    }

    function ymd(date) {
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    }

    function parseIso(iso) {
      const [y, m, d] = String(iso).split('-').map(Number)
      return new Date(y, m - 1, d)
    }

    function addDays(iso, offset) {
      const date = parseIso(iso)
      date.setDate(date.getDate() + offset)
      return ymd(date)
    }

    function weekday(iso) {
      return '日一二三四五六'[parseIso(iso).getDay()]
    }

    function monthDay(iso) {
      const date = parseIso(iso)
      return `${date.getMonth() + 1}/${date.getDate()}`
    }

    const LOCAL_TODAY = ymd(new Date())
    // Last successful response per query, kept across panel mounts so reopening
    // the panel renders immediately while it revalidates in the background.
    const panelCache = new Map()

    function posterSrc(url, title, region, originalTitle) {
      const parts = []
      if (url) parts.push(`u=${encodeURIComponent(url)}`)
      if (title) parts.push(`t=${encodeURIComponent(title)}`)
      if (region) parts.push(`r=${encodeURIComponent(region)}`)
      if (originalTitle) parts.push(`o=${encodeURIComponent(originalTitle)}`)
      return parts.length ? `/film-premieres/poster?${parts.join('&')}` : ''
    }

    function BackIcon() {
      return h(
        'svg',
        { width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M15.5 5L8.5 12l7 7',
          stroke: 'currentColor',
          strokeWidth: 2.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function DoubanIcon() {
      return h(
        'svg',
        { width: 32, height: 32, viewBox: '0 0 24 24', 'aria-hidden': true },
        h('rect', { width: 24, height: 24, rx: 5, fill: '#2D963D' }),
        h('path', {
          d: 'M.51 3.06h22.98V.755H.51V3.06Zm20.976 2.537v9.608h-2.137l-1.669 5.76H24v2.28H0v-2.28h6.32l-1.67-5.76H2.515V5.597h18.972Zm-5.066 9.608H7.58l1.67 5.76h5.501l1.67-5.76ZM18.367 7.9H5.634v5.025h12.733V7.9Z',
          fill: '#fff',
          transform: 'translate(3 3) scale(0.75)',
        }),
      )
    }

    function ImdbIcon() {
      return h(
        'svg',
        { width: 32, height: 32, viewBox: '0 0 48 48', 'aria-hidden': true },
        h('rect', { width: 48, height: 48, rx: 8, fill: '#F5C518' }),
        h(
          'text',
          {
            x: 24,
            y: 31,
            textAnchor: 'middle',
            fontFamily: 'Arial Black, Arial, Helvetica, sans-serif',
            fontWeight: 900,
            fontSize: 15,
            fill: '#000',
          },
          'IMDb',
        ),
      )
    }

    function Card({ item, onFlipToBack }) {
      const [broken, setBroken] = React.useState(false)
      const [flipped, setFlipped] = React.useState(false)
      const src = posterSrc(item.posterUrl, item.title, item.region, item.originalTitle)
      const cast = item.cast && item.cast.length ? item.cast.join(' / ') : t('missing')
      const director = item.director || t('missing')
      const runtime = item.runtimeMinutes ? `${item.runtimeMinutes} ${t('minutes')}` : t('missing')
      const badges = []
      if (item.tag) {
        badges.push({ kind: 'tag', label: item.tag })
      } else {
        if (item.isEvent) badges.push({ kind: 'event', label: t('event') })
        if (item.isPreview) badges.push({ kind: 'preview', label: t('preview') })
        if (item.isReRelease) badges.push({ kind: 'rerelease', label: t('rerelease') })
        if (item.isSeries) badges.push({ kind: 'series', label: t('series') })
      }

      const links = item.links || {}
      const hasLinks = Boolean(links.douban || links.imdb)
      const flip = () => {
        if (!flipped) onFlipToBack?.(item)
        setFlipped((value) => !value)
      }
      return h(
        'div',
        { className: 'fp-card' },
        h(
          'div',
          {
            className: `fp-poster-flip${hasLinks ? ' fp-flippable' : ''}${flipped ? ' fp-flipped' : ''}`,
            onClick: hasLinks ? flip : undefined,
          },
          h(
            'div',
            { className: 'fp-poster-inner' },
            h(
              'div',
              { className: 'fp-poster-face fp-poster-front' },
              src && !broken
                ? h('img', { src, alt: item.title, loading: 'lazy', onError: () => setBroken(true) })
                : h('div', { className: 'fp-poster-empty' }, '暂无海报'),
            ),
            h(
              'div',
              { className: 'fp-poster-face fp-poster-back' },
              links.douban
                ? h(
                    'a',
                    {
                      className: 'fp-flip-link',
                      href: links.douban,
                      target: '_blank',
                      rel: 'noopener noreferrer',
                      'aria-label': '豆瓣',
                      onClick: (event) => event.stopPropagation(),
                    },
                    h(DoubanIcon),
                  )
                : null,
              links.imdb
                ? h(
                    'a',
                    {
                      className: 'fp-flip-link',
                      href: links.imdb,
                      target: '_blank',
                      rel: 'noopener noreferrer',
                      'aria-label': 'IMDb',
                      onClick: (event) => event.stopPropagation(),
                    },
                    h(ImdbIcon),
                  )
                : null,
              hasLinks
                ? h(
                    'span',
                    {
                      role: 'button',
                      tabIndex: 0,
                      className: 'fp-info',
                      'aria-label': t('flip'),
                      style: {
                        position: 'absolute',
                        top: 6,
                        right: 6,
                        zIndex: 3,
                        width: 22,
                        height: 22,
                        lineHeight: 0,
                        cursor: 'pointer',
                        opacity: 0.5,
                        display: 'block',
                      },
                      onClick: (event) => {
                        event.stopPropagation()
                        flip()
                      },
                      onKeyDown: (event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          event.stopPropagation()
                          flip()
                        }
                      },
                    },
                    h(
                      'span',
                      {
                        className: 'fp-info-circle',
                        style: {
                          boxSizing: 'border-box',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: 22,
                          height: 22,
                          borderRadius: '50%',
                          border: '1px solid var(--dsw-alias-border-l2)',
                          background: 'var(--dsw-alias-bg-base)',
                          color: 'var(--dsw-alias-label-primary)',
                        },
                      },
                      h(BackIcon),
                    ),
                  )
                : null,
            ),
          ),
        ),
        h(
          'div',
          { className: 'fp-body' },
          h('p', { className: 'fp-name' }, item.title),
          h('div', { className: 'fp-line' }, `${t('director')}：${director}`),
          h('div', { className: 'fp-line' }, `${t('cast')}：${cast}`),
          h('div', { className: 'fp-line' }, `${t('runtime')}：${runtime}`),
          item.formatsConfirmed && item.formats.length
            ? h(
                'div',
                { className: 'fp-chips' },
                ...item.formats.map((format) => h('span', { key: format, className: 'fp-chip' }, format)),
              )
            : null,
          badges.length
            ? h(
                'div',
                { className: 'fp-flags' },
                ...badges.map((badge) =>
                  h('span', { key: badge.kind, className: `fp-flag ${badge.kind}` }, badge.label),
                ),
              )
            : null,
        ),
      )
    }

    function HistorySection({ item }) {
      const score = (value) =>
        value === null || value === undefined ? '' : Number(value).toFixed(1)
      const meta = [
        item.globalReleaseDate,
        t('history.first'),
        item.doubanRating ? `${t('history.douban')} ${score(item.doubanRating)}` : '',
        item.imdbScore ? `${t('history.imdb')} ${score(item.imdbScore)}` : '',
      ].filter(Boolean)
      return h(
        'section',
        { className: 'fp-history' },
        h(
          'div',
          { className: 'fp-history-head' },
          h('span', { className: 'fp-history-kicker' }, t('history.title')),
          h('span', { className: 'fp-history-meta' }, meta.join(' · ')),
        ),
        h('div', { className: 'fp-grid' }, h(Card, { key: item.id, item })),
      )
    }

    function Calendar({ today, selected, onPick }) {
      // Fixed window centred on the region's current day; selecting a day does
      // not re-centre the strip.
      const days = []
      for (let offset = -7; offset <= 7; offset += 1) {
        days.push(addDays(today, offset))
      }
      return h(
        'div',
        { className: 'fp-cal', role: 'group', 'aria-label': '日期' },
        ...days.map((day) => {
          const isSelected = day === selected
          const isToday = day === today
          return h(
            'button',
            {
              key: day,
              type: 'button',
              className: `fp-day${!isSelected && day < today ? ' past' : ''}${isToday ? ' today' : ''}`,
              'aria-pressed': isSelected ? 'true' : 'false',
              onClick: () => onPick(day),
            },
            h('span', { className: 'dow' }, isToday ? t('today') : `周${weekday(day)}`),
            h('span', { className: 'num' }, monthDay(day)),
            h('span', { className: 'dot', style: { visibility: isToday ? 'visible' : 'hidden' } }),
          )
        }),
      )
    }

    function Panel() {
      const [mode, setMode] = React.useState('cinema')
      const [region, setRegion] = React.useState('cn')
      const [platform, setPlatform] = React.useState('netflix')
      const [date, setDate] = React.useState('')
      const [state, setState] = React.useState(() => {
        const cached = panelCache.get('cinema|cn|')
        return cached
          ? { loading: false, data: cached, error: null }
          : { loading: true, data: null, error: null }
      })
      const abortRef = React.useRef(null)
      const rootRef = React.useRef(null)
      const animationSeq = React.useRef(0)
      const [overlay, setOverlay] = React.useState(null)

      const playAnimation = async (item) => {
        if (!item || !item.animate) return
        const root = rootRef.current
        if (!root) return
        const box = root.getBoundingClientRect()
        if (box.width <= 0 || box.height <= 0) return
        const fallback = item.animationFallback || ''
        const useFallback = isSafariBrowser() && Boolean(fallback)
        const originalSrc = useFallback ? fallback : item.animation || fallback
        const configuredDuration = Number(item.animationDurationMs)
        const durationMs =
          Number.isFinite(configuredDuration) && configuredDuration > 0
            ? configuredDuration
            : LEGACY_ANIMATION_DURATION_MS
        if (!originalSrc) return
        const requestKey = ++animationSeq.current
        let src = originalSrc
        try {
          src = await loadAnimationAsset(originalSrc)
        } catch {
          // Keep the direct URL as a last-resort path on a prefetch failure.
        }
        if (requestKey !== animationSeq.current) return
        setOverlay({
          key: requestKey,
          src,
          fallback,
          kind: useFallback ? 'image' : 'video',
          durationMs,
          left: box.left,
          top: box.top,
          width: box.width,
          height: box.height,
        })
      }

      const overlayKey = overlay ? overlay.key : null

      React.useEffect(() => {
        if (!overlay) return
        const key = overlay.key
        const safetyMs = Math.max(15000, (overlay.durationMs || LEGACY_ANIMATION_DURATION_MS) + 8000)
        const timer = window.setTimeout(() => {
          setOverlay((current) => (current && current.key === key ? null : current))
        }, safetyMs)
        const onResize = () => {
          const root = rootRef.current
          if (!root) return
          const box = root.getBoundingClientRect()
          setOverlay((current) =>
            current && current.key === key
              ? { ...current, left: box.left, top: box.top, width: box.width, height: box.height }
              : current,
          )
        }
        window.addEventListener('resize', onResize)
        return () => {
          window.clearTimeout(timer)
          window.removeEventListener('resize', onResize)
        }
      }, [overlayKey])

      const load = React.useCallback(
        (nextMode, nextRegion, nextPlatform, nextDate, force = false) => {
          if (abortRef.current) abortRef.current.abort()
          const controller = new AbortController()
          abortRef.current = controller
          const cacheKey = [
            nextMode,
            nextMode === 'streaming' ? nextPlatform : nextRegion,
            nextDate || '',
          ].join('|')
          const cached = force ? undefined : panelCache.get(cacheKey)
          if (cached) setState({ loading: false, data: cached, error: null })
          else setState((prev) => ({ loading: true, data: prev.data, error: null }))
          const parts = []
          if (nextMode === 'streaming') {
            parts.push('mode=streaming', `platform=${encodeURIComponent(nextPlatform)}`)
          } else {
            parts.push(`region=${encodeURIComponent(nextRegion)}`)
          }
          if (nextDate) parts.push(`date=${encodeURIComponent(nextDate)}`)
          if (force) parts.push('force=1')
          fetch(`/film-premieres/api?${parts.join('&')}`, { signal: controller.signal })
          .then(async (response) => {
            const body = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`)
            if (!controller.signal.aborted) {
              panelCache.set(cacheKey, body)
              setState({ loading: false, data: body, error: null })
            }
          })
          .catch((error) => {
            if (controller.signal.aborted || error.name === 'AbortError') return
            if (cached) return
            setState({ loading: false, data: null, error: String(error.message || error) })
          })
        },
        [],
      )

      React.useEffect(() => {
        load(mode, region, platform, date)
        return () => {
          if (abortRef.current) abortRef.current.abort()
        }
      }, [mode, region, platform, date, load])

      const refresh = () => {
        load(mode, region, platform, date, true)
      }

      const pickDate = (nextDate) => {
        if (state.loading && nextDate === shownDate) return
        setDate(nextDate)
      }

      const current =
        mode === 'streaming'
          ? PLATFORMS.find((entry) => entry.id === platform)
          : REGIONS.find((entry) => entry.id === region)
      const data = state.data
      React.useEffect(() => {
        if (!data || !Array.isArray(data.items)) return
        for (const item of data.items) {
          const url = animationSrcFor(item)
          if (url) loadAnimationAsset(url).catch(() => {})
        }
      }, [data])
      const count = data && Array.isArray(data.items) ? data.items.length : 0
      const today = (data && data.today) || LOCAL_TODAY
      // The clicked date is selected immediately; do not wait for the old
      // day's request state to finish before moving the highlight.
      const shownDate = date || today
      const isOtherDay = Boolean(data) && shownDate !== today

      const header = h(
        'div',
        { className: 'fp-head' },
        h(
          'div',
          null,
          h('h1', { className: 'fp-title' }, t('title')),
          h(
            'div',
            { className: 'fp-sub' },
            `${data ? data.date : ''}${data ? ` · ${count} ${t('count')}` : ''}`,
          ),
        ),
        h('div', { className: 'fp-spacer' }),
        shownDate !== today
          ? h(
              'button',
              { className: 'fp-refresh', type: 'button', onClick: () => setDate('') },
              t('backToday'),
            )
          : null,
        h(
          'button',
          { className: 'fp-refresh', type: 'button', onClick: refresh, disabled: state.loading },
          state.loading ? t('loading') : t('refresh'),
        ),
      )

      const modeTabs = h(
        'div',
        { className: 'fp-tabs', role: 'tablist' },
        ...MODES.map((entry) =>
          h(
            'button',
            {
              key: entry.id,
              type: 'button',
              role: 'tab',
              className: 'fp-tab',
              'aria-pressed': entry.id === mode ? 'true' : 'false',
              onClick: () => setMode(entry.id),
            },
            t(entry.key),
          ),
        ),
      )

      const filterEntries = mode === 'streaming' ? PLATFORMS : REGIONS
      const activeFilterId = mode === 'streaming' ? platform : region
      const filterTabs = h(
        'div',
        { className: 'fp-tabs', role: 'tablist' },
        ...filterEntries.map((entry) =>
          h(
            'button',
            {
              key: entry.id,
              type: 'button',
              role: 'tab',
              className: 'fp-tab',
              'aria-pressed': entry.id === activeFilterId ? 'true' : 'false',
              disabled: entry.ready === false,
              onClick: () => {
                if (entry.ready === false) return
                if (mode === 'streaming') setPlatform(entry.id)
                else setRegion(entry.id)
              },
            },
            entry.label,
          ),
        ),
      )

      let content
      if (current && !current.ready) {
        content = h(
          'div',
          { className: 'fp-empty' },
          h('strong', null, current.label),
          h('span', null, t('notready')),
        )
      } else if (state.loading) {
        content = h('div', { className: 'fp-loading' }, h('span', { className: 'fp-spinner' }), t('loading'))
      } else if (state.error) {
        content = h(
          'div',
          null,
          h('div', { className: 'fp-error' }, `${t('error.title')}：${state.error}`),
          h('button', { className: 'fp-refresh', type: 'button', onClick: refresh }, t('retry')),
        )
      } else if (data && count === 0) {
        const emptyTitle =
          mode === 'streaming'
            ? isOtherDay
              ? t('empty.stream.other')
              : t('empty.stream.title')
            : isOtherDay
              ? t('empty.title.other')
              : t('empty.title')
        const history = mode === 'cinema' && data.history ? data.history : null
        const empty = h(
          'div',
          { className: `fp-empty${history ? ' fp-empty-history' : ''}` },
          h('strong', null, emptyTitle),
          h('span', null, mode === 'streaming' ? t('empty.stream.hint') : t('empty.hint')),
          data.next ? h('span', null, `${t('next')}：${data.next.date}《${data.next.title}》`) : null,
        )
        content = history
          ? h(React.Fragment, null, empty, h(HistorySection, { item: history }))
          : empty
      } else {
        content = h(
          'div',
          { className: 'fp-grid' },
          ...(data ? data.items : []).map((item) =>
            h(Card, { key: item.id, item, onFlipToBack: playAnimation }),
          ),
        )
      }

      const overlayNode = overlay
        ? h(
            'div',
            {
              key: overlay.key,
              className: 'fp-anim-overlay',
              'aria-hidden': true,
              style: {
                left: overlay.left,
                top: overlay.top,
                width: overlay.width,
                height: overlay.height,
              },
            },
            overlay.kind === 'image'
              ? h('img', {
                  src: overlay.src,
                  alt: '',
                  draggable: false,
                  onLoad: () => {
                    const key = overlay.key
                    window.setTimeout(() => {
                      setOverlay((current) => (current && current.key === key ? null : current))
                    }, (overlay.durationMs || LEGACY_ANIMATION_DURATION_MS) + 200)
                  },
                  onError: () =>
                    setOverlay((current) => (current && current.key === overlay.key ? null : current)),
                })
              : h('video', {
                  src: overlay.src,
                  autoPlay: true,
                  muted: true,
                  playsInline: true,
                  preload: 'auto',
                  onEnded: () =>
                    setOverlay((current) => (current && current.key === overlay.key ? null : current)),
                  onError: () => {
                    if (!overlay.fallback) {
                      setOverlay((current) => (current && current.key === overlay.key ? null : current))
                      return
                    }
                    const key = overlay.key
                    loadAnimationAsset(overlay.fallback)
                      .catch(() => overlay.fallback)
                      .then((src) => {
                        setOverlay((current) =>
                          current && current.key === key
                            ? { ...current, src, kind: 'image' }
                            : current,
                        )
                      })
                  },
                }),
          )
        : null

      return h(
        'div',
        { className: 'fp-root', ref: rootRef },
        h('style', null, CSS),
        header,
        modeTabs,
        filterTabs,
        h(Calendar, { today, selected: shownDate, onPick: pickDate }),
        content,
        data && !state.error
          ? h(
              'div',
              { className: 'fp-foot' },
              [data.note, `数据来源：${SOURCE_LABELS[data.source] ?? data.source}${data.enriched ? `（${data.enriched} 部字段由豆瓣补全）` : ''} · 更新于 ${new Date(data.fetchedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`]
                .filter(Boolean)
                .join(' · '),
            )
          : null,
        overlayNode,
      )
    }

    function Icon({ size = 20, active = false }) {
      const stroke = active ? 1.8 : 1.6
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: stroke,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('circle', { cx: 6.6, cy: 6.4, r: 3.1 }),
        h('circle', { cx: 16.5, cy: 5.5, r: 3.1 }),
        h('circle', { cx: 6.6, cy: 6.4, r: 0.7, fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: 16.5, cy: 5.5, r: 0.7, fill: 'currentColor', stroke: 'none' }),
        h('path', { d: 'M6.6 9.5v0.7M16.5 8.6v1.4' }),
        h('rect', { x: 5.6, y: 10.2, width: 11.8, height: 9.6, rx: 1.6 }),
        h('path', { d: 'M17.4 12.2l3.6-1.8v7.2l-3.6-1.8z' }),
        h('path', { d: 'M8 14h4M8 16.4h2.8' }),
        h('path', { d: 'M8.6 19.8v1.6M14.4 19.8v1.6' }),
        h('path', { d: 'M6.8 22h3M13 22h3' }),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        try {
          const locale = ctx.get('locale')
          if (locale && typeof locale.register === 'function') {
            locale.register(NS, 'zh', ZH)
            locale.register(NS, 'en', EN)
          }
          if (String(navigator.language || '').toLowerCase().startsWith('en')) dict = EN
        } catch {
          dict = ZH
        }

        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID }, Panel),
        )

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 30, label: () => t('panel') },
            Icon,
          ),
        )
      },
    }
  },
})
