# dsh-film-premieres

A DeepSeek Harness plugin that adds a **Premieres** panel to the sidebar, showing today's film premieres for mainland China, Hong Kong and North America, and films newly added to four US streaming platforms.

![Product illustration of the Premieres panel with theatrical/streaming and region filters and five film posters](docs/preview.svg)

Source and issues: <https://github.com/programmerLikeDirector/dsh-film-premieres>.

## What it does

- Theatrical premieres for mainland China, Hong Kong and North America, with poster, title, director, lead cast, runtime, formats, and labels for previews, re-releases and special screenings.
- Streaming premieres for Netflix, HBO Max, Disney+ and Apple TV+ (US catalogue).
- A small curated list of special streaming titles (for example TV premieres), with their own date and platform.
- On theatrical dates with no new releases, an "On this day" card picks a film from Douban Top250 or Douban High Score that was first released on that month and day in an earlier year.
- A fixed ±7-day date strip centered on the region's today, plus a "Back to today" action.
- Click a poster to flip the card and reveal Douban and IMDb links; click the arrow or a blank area on the back to flip back.
- A `today_premieres` agent tool that returns the same listings.

## Requirements

- DSH 0.2.0 or later, before 0.4.0.
- Outbound network access from the Host is required.

## Install

```sh
dsh plugin --profile web add dsh-film-premieres
```

Refresh the Web page after installation.

## Usage

- Open **Premieres** in the sidebar (Chinese UI: 「今日首映」).
- Switch **Theatrical / Streaming** in the top tabs, then choose a region or streaming platform in the next row.
- Pick a day in the ±7-day strip; use **Back to today** to reset.
- Click a poster to flip it. The back shows the Douban and IMDb icons; click them to open the pages in a new tab, or click the arrow or a blank area on the back to flip back.
- **Refresh** re-fetches the selected date.

## Special streaming titles

Add entries to `data/specials.json` on the `main` branch. Each entry needs a `title` (Chinese or original English), a `date` (`YYYY-MM-DD`), and a `platform` (`netflix`, `hbo-max`, `disney-plus`, or `apple-tv-plus`). An optional `tag` string replaces the automatic preview/re-release/series label. Optional `animate: true` plays a full-panel effect when the poster is flipped from front to back; `animation` points at the transparent WebM and `animationFallback` at the Safari APNG (repository-relative paths or absolute HTTPS URLs). The selected animation asset is prefetched as soon as an `animate` item appears in the current panel and is reused from the browser cache. The flip and the animation run independently. JustWatch/Douban lookup supplies the remaining details. The plugin reads this list from the repository with a 24-hour cache, so a list change does not require a new npm release. **Refresh** bypasses the list cache.

## Data sources and privacy

The plugin fetches information directly from public film sites (Maoyan, Douban, Broadway Circuit, Box Office Mojo, The Numbers, Letterboxd, IMDb and JustWatch) and a GitHub-hosted special-title list, and loads posters from their image hosts. Requests only send titles, dates, regions and platform names; the plugin uses no credentials, sends no telemetry and writes nothing to disk. It is an independent project and is not affiliated with or endorsed by these services.

## License

[MIT](LICENSE). Copyright (c) 2026 sure.

## Trademarks

Douban and IMDb names and marks belong to their respective owners and are used only to identify links. The Douban glyph is taken from Simple Icons (CC0; trademark use remains subject to the owner's guidelines), and the IMDb icon is drawn in its public yellow-and-black style. The plugin is an independent project and is not endorsed by or affiliated with any of the data providers or streaming services named above. Their own terms and guidelines apply to the data and marks.

---

## 中文说明

在 DSH 侧边栏添加「今日首映」：展示中国大陆、中国香港、北美的当日院线首映，以及 Netflix、HBO Max、Disney+、Apple TV+（美国区目录）当日新上线电影。卡片含海报、片名、导演、主演、片长、制式，以及点映、重映和特别放映标识；点击海报翻面显示豆瓣与 IMDb 链接。院线地区当天没有新片时，会显示「历史上的今天」：从豆瓣 Top250 或豆瓣高分中选一部全球首次上映日期为同月同日的经典影片。还可以在仓库的 `data/specials.json` 中手动添加流媒体特别作品，只需片名、日期和平台。面板还提供 `today_premieres` 智能体工具。

- 安装：`dsh plugin --profile web add dsh-film-premieres`；需要 DSH `0.2.0` 及以上、`0.4.0` 之前。
- 数据来自猫眼、豆瓣、百老汇院线、Box Office Mojo、The Numbers、Letterboxd、IMDb、JustWatch 及其图片域名，以及仓库中的流媒体特别名单；请求只发送片名、日期、地区/平台等查询参数，不使用凭据、无遥测、不写入磁盘。与这些服务无关联。
- 许可证：MIT；商标与数据源条款归各自权利人所有。
