# war-map-briefing

基于史料制作中文历史战役地图片。完整战役默认约两分钟，片头自动加同风格封面，输出 1080×1920、30 fps 的无声 H.264 MP4，附封面帧、成片抽帧与出处。

## 快速开始

将 [war-map-briefing](./war-map-briefing) 放入支持 Skills 的应用的技能目录。把 [平型关两分钟样例](./war-map-briefing/references/pingxingguan) 复制到工作目录，也可以根据 [故事输入格式](./war-map-briefing/references/story-schema.md) 编写新的单集。

```powershell
node "war-map-briefing\scripts\run.mjs" "<单集目录>" --preview
node "war-map-briefing\scripts\run.mjs" "<单集目录>"
```

`episode.json` 管地理，`story.json` 管历史章节、字幕和地图信息。引擎编译场景、固定编排并检查镜头、路线、番号牌和战斗效果；交战可选 `front`、`column`、`breach`、`assault`、`pincer`、`breakout` 与 `skirmish` / `battle` / `grand` 规模，路线自动平滑成弧线。成片在 `out/`，并导出 `cover.png`。已有 `scene.json` 的单集也可以直接运行。

## 依赖与数据

- Node ≥ 22 和 Chrome 或 Edge。WebCodecs 在浏览器内完成 H.264 编码。
- 高程为 AWS Terrain Tiles。河道与地名来自 OpenStreetMap contributors，ODbL 1.0。
- 字体 Noto Sans SC Bold，SIL OFL 1.1。参见 [字体授权](./war-map-briefing/scripts/fonts/LICENSE)。

番号位置、路线、队形和烟尘均为示意。发布前请核对地图审核与 AI 生成标注要求。
