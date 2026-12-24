# war-map-briefing

基于史料制作中文历史战役地图视频。完整战役成片至少两分钟，情节较多时按实际叙事需要延长；只讲一个点时走 45–70 秒短片通道（`scope: "action"`）。封面同时是开头钩子，须直接给出数字、兵力对比或反常识结论。片头自动加同风格封面，输出 1080×1920、30 fps 的无声 H.264 MP4，附封面帧、成片抽帧与出处。

## 快速开始

将 [war-map-briefing](./war-map-briefing) 放入支持 Skills 的应用的技能目录。把 [平型关两分钟样例](./war-map-briefing/references/pingxingguan) 复制到工作目录，也可以根据 [故事输入格式](./war-map-briefing/references/story-schema.md) 编写新的单集。

```powershell
node "war-map-briefing\scripts\run.mjs" "<单集目录>" --preview
node "war-map-briefing\scripts\run.mjs" "<单集目录>"
```

`episode.json` 管地理，`story.json` 管历史章节、字幕和地图信息。引擎编译场景、固定编排并检查镜头、路线、番号牌和战斗效果；交战可选 `front`、`column`、`breach`、`assault`、`pincer`、`breakout` 与 `skirmish` / `battle` / `grand` 规模，路线自动平滑成弧线；主要城市按叙事年代选用薄墙城郭或开放街区图例，卡片会避让地图标签与城防标识，跨章节连续机动用 `route` 串联并检查首尾相接。移动箭头到达终点后自动插阵营旗，旗保留到下一次从该地出发或片尾；多路兵力分别画箭头，不合并成一条。首章要有双方部署标记，双方最高主官要在交战前用指挥卡介绍（不写学校、字号；第一张主官卡必须明确写主要指挥等主官身份，不能写参与/协助指挥），每场交战必须写结果和双方损失并生成战果卡。字幕提到飞机、空袭或空中支援时必须配航空特效；片尾结束语只简洁交代战果。成片在 `out/`，并导出 `cover.png`；画面底部不显示地图数据署名。已有 `scene.json` 的单集也可以直接运行。

## 依赖与数据

- Node ≥ 22 和 Chrome 或 Edge。Chrome 或 Edge 绘制 Canvas，FFmpeg 优先完成 H.264 编码。仓库附 Windows x64 压缩版 FFmpeg，首次使用自动解包到 `scripts/bin/`。其他平台可从技能目录的 `scripts/bin/ffmpeg`、`FFMPEG` 或 `PATH` 读取支持 `libx264` 的本机 FFmpeg。WebCodecs 为自动模式备用。 [FFmpeg 构建来源与许可](./war-map-briefing/scripts/vendor/ffmpeg/NOTICE.md)
- 高程为 AWS Terrain Tiles。河道与地名来自 OpenStreetMap contributors，ODbL 1.0。
- 字体 Noto Sans SC Bold，SIL OFL 1.1。参见 [字体授权](./war-map-briefing/scripts/fonts/LICENSE)。

番号位置、路线、队形和烟尘均为示意。发布前请核对地图审核与 AI 生成标注要求。
