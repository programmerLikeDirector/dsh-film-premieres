# dsh-film-premieres

A DeepSeek Harness plugin that adds a **Premieres** panel to the sidebar, showing today's film premieres for mainland China, Hong Kong and North America, and films newly added to four US streaming platforms.

![Illustration of the Premieres panel and film cards with Douban and IMDb links](docs/preview.svg)

Source and issues: <https://github.com/programmerLikeDirector/dsh-film-premieres>.

## What it does

- Theatrical premieres for mainland China, Hong Kong and North America, with poster, title, director, lead cast, runtime, formats, and labels for previews, re-releases and special screenings.
- Streaming premieres for Netflix, HBO Max, Disney+ and Apple TV+ (US catalogue), using each platform's "new movies" page.
- A fixed ±7-day date strip centered on the region's today, plus a "Back to today" action.
- Click a poster to flip the card and reveal Douban and IMDb links; click the arrow on the back to flip back. Links go to the film page when a reliable match exists and otherwise fall back to the site's search page.
- A `today_premieres` agent tool with `region` (`cn` / `hk` / `us`), `platform` (`netflix` / `max` / `disney-plus` / `apple-tv-plus`) and optional `date` arguments.

## Requirements

- DSH `0.3.0-alpha.1`, or any later `0.3.x` release (`engines.dsh` is `^0.3.0-alpha.1`).
- No runtime dependencies and no build step.
- Outbound network access from the Host is required (see [Data sources and privacy](#data-sources-and-privacy)).

## Install

The package is designed to be installed from npm:

```sh
dsh plugin --profile web add dsh-film-premieres
```

Restart or refresh the Web page after installation. To test a local checkout instead, install it with a `link:` spec:

```sh
dsh plugin --profile web add link:/absolute/path/to/film-premieres
```

## Usage

- Open **Premieres** in the sidebar (Chinese UI: 「今日首映」).
- Switch **Theatrical / Streaming** in the top tabs, then choose a region or streaming platform in the next row.
- Pick a day in the ±7-day strip. The strip stays centered on today; use **Back to today** to reset.
- Click a poster to flip it. The back shows the Douban and IMDb icons; click them to open the pages in a new tab, or click the arrow to flip back.
- **Refresh** re-fetches the selected date. It does not poll in the background.

## Data sources and privacy

The plugin makes requests directly from the DSH Host to these public sites:

| Content | Sources |
|---|---|
| Mainland China | Maoyan (`maoyan.com`, `m.maoyan.com`) and Douban (`movie.douban.com`) as metadata/fallback |
| Hong Kong | Broadway Circuit (`cinema.com.hk`) |
| North America | Box Office Mojo (`boxofficemojo.com`), The Numbers (`the-numbers.com`), Letterboxd (`letterboxd.com`) |
| Streaming (US catalogue) | JustWatch (`justwatch.com`) |
| Links | Douban and IMDb suggestion endpoints |
| Posters | The poster CDNs behind the sources above (e.g. pipi.cn, meituan.net, m.media-amazon.com, media.grabticks.com, doubanio.com, images.justwatch.com) |

Only titles, regions, dates and platform names are sent as query parameters. The plugin does not use API keys or credentials, does not send telemetry, and writes nothing to disk; caches stay in memory. Posters are proxied through a Host route that allows only an explicit list of image hosts.

These sites are unofficial sources whose content and terms are controlled by their operators. This plugin is not affiliated with Maoyan, Douban, Broadway Circuit, Box Office Mojo, The Numbers, Letterboxd, IMDb, JustWatch or Netflix/HBO Max/Disney+/Apple TV+.

## Caching and refresh

- Source list pages and per-date results are cached until that region's local midnight (mainland China `Asia/Shanghai`, Hong Kong `Asia/Hong_Kong`, North America and streaming `America/New_York`).
- Film metadata and link lookups are cached for 10 days; The Numbers schedule index for 24 hours; poster bytes for 7 days. Failed lookups have short 1-hour or 6-hour negative caches, and an unreachable poster host is skipped for 10 minutes.
- **Refresh** bypasses only the currently selected date's result cache. The shared source lists remain cached until midnight and metadata/link caches are not cleared.
- The Web client keeps the last response per query for instant display when reopening the panel and revalidates it silently; the loading spinner appears only on the first request, on switching to an uncached query, or on Refresh.
- Everything is memory-only: restarting DSH clears all caches.

## Data rules and known limitations

- "Today" is the local date of the region (Asia/Shanghai, Asia/Hong_Kong, America/New_York).
- Previews are kept and labeled. A Maoyan `preShow` title is shown only when at least one of Beijing/Shanghai/Shenzhen has a cinema with tickets on that date. Mainland titles whose Maoyan detail has `onSale=false` and no such screening are filtered out.
- Re-releases are labeled when the source provides evidence: Hong Kong programme titles (`bcSunday`, `bc30`, `經典`, `4K復修`, `restoration`, `re-release`), Box Office Mojo `Re-release` / `Anniversary` notes, and older mainland Douban release dates. No label is added without evidence.
- Hong Kong formats and special screenings are merged by the cinema's `masterId`.
- Format data comes from Maoyan `ver` and Hong Kong version names; North America usually has no per-film format data, so the format row is hidden.
- Past dates: Maoyan and Box Office Mojo do not keep historical schedules, so those dates can be empty and show a note. Hong Kong's page covers both current and upcoming dates.
- Coverage can be incomplete. Some North American films have no director when neither The Numbers nor Letterboxd provides a verifiable match. Some Douban/IMDb lookups fall back to search pages. Streaming covers the US catalogue only and can include films re-added to a platform; it is not a global "first time ever" feed.
- The sources are public pages; a redesign or rate limit can break a parser. The panel shows the error with a Retry button instead of failing silently.

## Development

There are no runtime dependencies and no build step. A checkout can be syntax-checked with:

```sh
node --check index.js
node --check client.js
```

The Host half is `index.js`; the browser half is `client.js` and registers itself as the `dsh-film-premieres` client module. Display metadata is in `locale/en.json` and `locale/zh.json`; the detail page images are `docs/preview.svg` and the two `DETAIL` Markdown files.

## License

[MIT](LICENSE). Copyright (c) 2026 sure.

## Trademarks

Douban and IMDb names and marks belong to their respective owners and are used only to identify links. The Douban glyph is taken from Simple Icons (CC0; trademark use remains subject to the owner's guidelines), and the IMDb icon is drawn in its public yellow-and-black style. The plugin is an independent project and is not endorsed by or affiliated with any of the data providers or streaming services named above. Their own terms and guidelines apply to the data and marks.

---

## 中文说明

在 DSH 侧边栏添加「今日首映」：展示中国大陆、中国香港、北美的当日院线首映，以及 Netflix、HBO Max、Disney+、Apple TV+（美国区目录）当日新上线电影。卡片含海报、片名、导演、主演、片长、制式，以及点映/重映/特别放映标识；点击海报翻面显示豆瓣与 IMDb 链接。面板还提供 `today_premieres` 智能体工具。

- 安装：`dsh plugin --profile web add dsh-film-premieres`；需要 DSH `0.3.0-alpha.1` 或后续 `0.3.x`。
- 数据来自猫眼、豆瓣、百老汇院线、Box Office Mojo、The Numbers、Letterboxd、IMDb、JustWatch 及其海报图片域名。Host 只发送片名、日期、地区/平台等查询参数；不使用凭据，无遥测，不写磁盘。
- 源列表与单日结果缓存到当地午夜；元数据与链接查询缓存 10 天；海报缓存 7 天；全部在内存中。「刷新」只绕过当前选中日期的结果缓存。
- 已知限制：北美部分影片导演可能缺失、制式行默认隐藏；不覆盖英国；部分豆瓣/IMDb 链接退化为搜索页；流媒体仅美国区目录，JustWatch 的「新上线」可能包含重新上架；源站改版或限流会导致某次请求失败并给出重试按钮。
- 与上述数据源和平台无关联；商标与数据源条款归各自权利人所有。许可证：MIT。
