# war-map-briefing

一句战役名做到成片：查证史实，生成「纸质作战地图推演」竖屏视频（1080×1920，30fps，无声，字幕承担口播）。

技能本体在 [`war-map-briefing/`](./war-map-briefing)，包含 `SKILL.md`、`references/` 和 `scripts/`。

## 依赖

- Node ≥ 22
- 本机的 Chrome 或 Edge（无头运行）

不需要 npm 包、Python 或 ffmpeg：编码走浏览器 WebCodecs H.264，MP4 由内置封装器写出，自检和抽帧都在浏览器里解码完成。

## 用法

把 `war-map-briefing/` 放进支持 Skills 的应用的技能目录，然后说「做个××战役的视频」。完整战役默认约两分钟，从各方的战前态势讲到战役结果与后续。

可以复制[平型关两分钟样例](./war-map-briefing/references/pingxingguan)到一个单集目录，先按章节预览，再编码成片。

```powershell
node "war-map-briefing\scripts\run.mjs" "<单集目录>" --preview
node "war-map-briefing\scripts\run.mjs" "<单集目录>" --bitrate 8
```

## 目录

```
war-map-briefing/
├── SKILL.md                     技能说明
├── references/                  场景字段、镜头节奏、史实与合规规范、样片数据
└── scripts/                     渲染引擎、地理预处理、编码、自检、抽帧
```

## 数据与授权

- 地形高程：AWS Terrain Tiles（Mapzen Terrarium），开放数据
- 河道与地名：OpenStreetMap contributors，ODbL 1.0
- 内置字体：Noto Sans SC Bold，SIL OFL 1.1（见 `war-map-briefing/scripts/fonts/LICENSE`）

成片里的番号位置、箭头走向、阵型和烟尘都是示意。发布前请自行完成地图审核，并按平台要求声明 AI 生成。
