# 场景数据字段

本页适用于直接编写场景的旧版项目。新版单集从 [故事输入](story-schema.md) 编译。

## 单集目录

```
<episode_dir>/
├── episode.json   地理范围、河流来源、地名
├── scene.json     镜头、字幕、番号、箭头、烟尘、信息卡、结尾
├── sources.md     史实出处表（上屏事实逐条对应）
├── geo/           prep_geo.mjs 的产物：geo.json、hs_*.png、cache/
├── work/          静帧与临时文件
└── out/           成片 <id>.mp4 与 verify.json
```

## episode.json

| 字段 | 类型 | 说明 |
|---|---|---|
| id | string | 单集标识，也是成片文件名 |
| size | [w, h] | 画面尺寸，竖屏用 [1080, 1920] |
| fps | number | 帧率，用 30 |
| areas | array | 底图区域，见下 |
| rivers | object | 从 OpenStreetMap 抓河流：`{ bbox: [西, 南, 东, 北], names: ["长江", "乌江"], cls: { "长江": "major" }, keep: [西, 南, 东, 北] }`。`names` 按 OSM 的 `name` 标签精确匹配，不给就抓范围内全部河流；`cls` 把干流标成 `major`；`keep` 只留战场范围内的河段（同名河流在别处也有时用）。抓取结果会打印河名与段数，对不上就改 `names` |
| riverSources | array | 本地河流折线：`{ name, cls: "main" 或 "major", path, key?, encoding? }`。可与 rivers 同时用，同名会合并 |
| roads | object | `{ bbox }`：抓现代道路与铁路。历史战役默认不写这个字段：现代路网和当时不一样 |
| places | array | 地名：`{ name, at: [经度, 纬度], cls, minZoom, note?, color? }` |

### areas

| 字段 | 说明 |
|---|---|
| id | 区域名，产物是 `hs_<id>.png` |
| bbox | [西, 南, 东, 北] |
| z | 高程瓦片级别。全景用 10，特写用 13 |
| levels | 等高线层级：`[{ "step": 200, "minZoom": 10.2 }]`。step 单位米；minZoom 是这一级开始显示的镜头缩放 |

`areas[0]` 是底图，其余是叠在上面的详图区，底图在详图区范围内会被挖掉。区域按 z 排序。

### places 的 cls

| cls | 用途 | 字号 |
|---|---|---|
| city | 大城市 | 30 |
| town | 县城 | 24 |
| ferry | 渡口 | 24 |
| pass | 关隘 | 24 |
| tactical | 战场地点（常带 note「位置示意」） | 26 |

`minZoom` 是这个地名开始显示的镜头缩放：全景 9 只放城市，县城 9.6–10，渡口与关隘 10.6，战术地点 11.4 以上。完整战役应尽量收录战区的大小城镇、渡口和关隘；需要它们在全景出现时调低 `minZoom`，不要为了画面简洁隐藏地名。

`cls: "city"` 的地点采用城郭或开放街区图例。故事编译出的 `cityStyles` 按地名记录单集的 `walled` 或 `open` 样式；直接运行旧场景时也可在地理数据的对应城市填 `cityStyle`。资料不足或未指定时显示开放街区。街巷、屋舍和墙线均属地图示意。

## 竖幅取景

镜头缩放 z 下，画面横向跨过的经度是 `360 × 1080 / (256 × 2^z)` 度，纵向跨过的纬度约是横向的 `(1920 / 1080) × cos(纬度)` 倍。

| z | 横向经度跨度 | 纬度 28° 处的纵向跨度 |
|---|---|---|
| 8.95 | 3.11° | 4.88° |
| 9.1 | 2.80° | 4.40° |
| 10.4 | 1.06° | 1.66° |
| 12.8 | 0.17° | 0.27° |

底图 bbox 要能盖住全景镜头的整个画面，否则地图只占中间一条，上下露出空白纸面。详图区 bbox 按特写镜头的缩放反推：特写 z=12.8 时，详图区至少要 0.17° × 0.27°，留出余量取 0.3° × 0.45°。

## scene.json

| 字段 | 类型 | 说明 |
|---|---|---|
| w, h | number | 画面尺寸，与 episode.json 的 size 一致 |
| fps | number | 帧率 |
| duration | number | 片长（秒） |
| geo | string | 地理数据路径，相对 scene.json，固定写 `geo/geo.json` |
| watermark | string | 时间戳下方的小字。画面里有番号、箭头或标注时必须含「示意」 |
| captionY | number | 字幕第一行的中心 y，默认 1250 |
| camera | array | 镜头关键帧，见下 |
| timestamp | array | 左上角时间戳：`{ t0, t1, text }`，不重叠 |
| legend | object | 右上角图例：`{ t0, t1, items: [{ color, label, strength?, faction?, kind? }] }`。`faction` 让色块取阵营色；`kind: "zone"` 画成控制区样式（浅底、斜线、虚线边） |
| progress | object | 可选，顶栏进度条：`{ t0, t1, nodes: [{ t, label }] }`。节点按时间排在顶栏，已到达的节点填实 |
| inset | object | 可选，右上角小地图：`{ t0, t1, bbox: [西, 南, 东, 北], label? }`。按 `bbox` 自适应取景，用红框标出当前镜头范围；只画河流与城市、县城、关隘点位 |
| captions | array | 字幕，见下 |
| elements | array | 地图元素，见下 |
| explosions | array | 爆炸：`{ t, at: [经度, 纬度], scale?, seed?, shake?, kind?, smoke?, wind?, linger? }`。冲击波、火球、火星、随风烟柱加地面焦痕，烟柱约 5 秒、焦痕约 6 秒；`kind: "fire"` 火球更久；`smoke` 是烟量倍数；`wind` 是每秒像素风向；`linger` 是总时长 |
| end | object | 结语与数字卡：`{ t0, y?, archive?: { title, rows: [{ label, value }] }, archiveEnd?, stats?: [{ label, value, color }], messageAt?, line?, lineSize?, sub? }`。有 `archive` 时先显示量化档案卡到 `archiveEnd`，再显示伤亡卡到 `messageAt`，最后显示结语 |

### camera

`{ t, center: [经度, 纬度], zoom, ease? }`。第一个关键帧的 t 必须是 0，最后一个的 t 要不小于 duration。`ease` 作用于「到达这个关键帧」的那一段：`io`（默认）、`linear`、`out`、`in`。

停留时给两个关键帧一点缩放差（0.1–0.3），画面会有缓慢推进，不会死掉。

### captions

`{ t0, t1, size?, lines: [string], hl?: [string] }`。

- 1–3 行，行距是字号的 1.3 倍，默认字号 62。
- 每行宽度不能超过画面宽度的 92%：汉字按 1 个字号算，数字和字母按 0.56 个字号算。超了就把 size 调到 52–56，或拆成三行。
- `hl` 里的词会标红，必须是某一行里出现的原文。
- 字幕之间不能重叠。

### elements

| type | 字段 | 说明 |
|---|---|---|
| arrow | `faction`, `path`, `t0`, `t1`, `t2?`, `width?`, `style?` | 沿 path 从 t0 生长到 t1；`t2` 开始淡出；`style: "dashed"` 是虚线 |
| unit | `faction`, `label`, `sub?`, `at` 或 `move`, `t0`, `t1?`, `size?` | 番号方块。`move: { t0, t1, path }` 让它沿 path 移动 |
| flag | `faction`, `at`, `t0`, `t1` | 兵力到达/驻扎位置旗标；剧情编译器会按箭头终点自动生成，一般不用手写 |
| card | `faction`, `at`, `title`, `lines`, `t0`, `t1?` | 深色信息卡，画在锚点上方，用引线连到锚点 |
| pulse | `at`, `t0`, `t1?`, `color?` | 原地扩散的圆环，用来提示位置 |
| riverGlow | `name`, `t0`, `t1?`, `width?`, `color?` | 高亮 geo.json 里的某条河流 |
| mark | `at`, `text`, `t0`, `t1?`, `dx?`, `dy?`, `size?` | 地图上的小字标注 |
| squad | `faction`, `at`, `t0`, `t1?`, `count?`, `style?`, `formation?`, `target?`, `facing?`, `fire?`, `interval?`, `move?`, `scale?`, `label?` | 一队小旗。`style` 默认 `flag`（几面小旗表示阵营，默认 3 面），`dot` 是圆点，`figure` 是带钢盔和枪的人形（特写用）；`formation` 取 `line` / `wedge` / `column`；`target` 决定朝向并让曳光弹打向那里，`fire` 开火；`move` 与 unit 相同 |
| trench | `faction`, `path`, `t0`, `t1?`, `fire?`, `interval?`, `label?` | 战壕 / 阵地线：沿 path 的锯齿线，`fire` 加火力点 |
| artillery | `faction`, `at`, `t0`, `t1?`, `target?`, `facing?`, `fire?`, `interval?`, `scale?` | 炮位：炮口火光、后坐、抛物线弹道和落点尘柱 |
| bridge | `from`, `to`, `t0`, `t1?`, `build?`, `style?`, `width?`, `label?` | 浮桥 / 栈桥：从 `from` 向 `to` 逐段铺开，`build` 是搭建秒数（默认 3）；`style: "timber"` 不画浮桥船 |
| wall | `owner`, `at`, `t0`, `t1?`, `fallenTo?`, `stateAt?`, `size?`, `label?` | 城墙：城垛、城门和旗。写了 `fallenTo` 就要给 `stateAt`，到点换旗并留焦痕 |
| smoke | `at`, `t0`, `t1?`, `scale?`, `wind?`, `seed?` | 持续烟柱：城头或阵地起火，循环上升 |
| siege | `faction`, `at`, `radiusKm`, `t0`, `t1?`, `label?` | 围城圈：阵营色虚线环加向内短齿，`radiusKm` 为半径公里数（正数） |
| eventTag | `at`, `text`, `t0`, `t1?`, `faction?` | 事件斜标签，用引线连到地点；`faction` 为 `dark` 时用中性棕 |
| timer | `at`, `title`, `total`, `t0`, `t1?`, `unit?` | 计时卡：`total` 为终值（正数），数字在 t0 到 t1 之间从 0 走到 `total`，`unit` 默认「小时」 |
| dots | `faction`, `at`, `count`, `spreadKm`, `t0`, `t1?` | 兵力点阵：`count` 为 3–60 的整数，`spreadKm` 为散布半径公里数（正数） |
| capture | `faction`, `at`, `place`, `t0` | 地点易手：从 t0 起把 `place` 的地名改成该阵营色，城市另加同色环；同一地点后写的覆盖先写的 |

`faction` 取 `red`、`blue`、`dark`。颜色只区分阵营：同一方在整片里只用一种颜色。

## 阵营确认

- `squad`、`trench`、`artillery`、`siege`、`dots` 必须显式写 `faction`，不写就是错：阵营不能靠默认色，标错阵营比不画更糟。
- 队旗形状区分阵营：红方三角旗，蓝方方旗；`style: "figure"` 时红方圆顶钢盔、蓝方平顶钢盔。
- `wall` 用 `owner` 写守方，`fallenTo` 写攻方；只写 `fallenTo` 不写 `stateAt` 会被 lint 拦下。
- lint 会拿同一时段最近的番号牌比对：阵营不一致就报警告，先确认是标反了还是两支不同的部队。

番号方块会盖住同位置的地名。番号停在某地时，把地名写进 `sub`（如 `"遵义 · 3万"`）。

## 特效元素示例

```json
"elements": [
  { "type": "squad", "faction": "red", "at": [105.96, 28.288], "count": 6, "target": [105.988, 28.31], "t0": 2, "fire": true, "label": "红军" },
  { "type": "squad", "faction": "blue", "at": [105.988, 28.31], "count": 6, "target": [105.96, 28.288], "t0": 2, "fire": true, "label": "川军" },
  { "type": "bridge", "from": [105.9669, 28.2936], "to": [105.9751, 28.3024], "t0": 1.5, "build": 3, "label": "浮桥 · 示意" },
  { "type": "wall", "owner": "red", "fallenTo": "blue", "stateAt": 9.5, "at": [105.995, 28.277], "label": "土城", "t0": 0 },
  { "type": "trench", "faction": "red", "path": [[105.95, 28.286], [105.955, 28.294], [105.96, 28.301]], "t0": 0.6, "fire": true },
  { "type": "artillery", "faction": "red", "at": [105.945, 28.3], "target": [105.988, 28.31], "t0": 1.2, "fire": true },
  { "type": "smoke", "at": [105.995, 28.277], "t0": 9.6, "scale": 1.2 }
],
"explosions": [
  { "t": 3.2, "at": [105.985, 28.305], "scale": 1, "seed": 11, "shake": 6 },
  { "t": 8, "at": [105.98, 28.285], "scale": 1.2, "seed": 5, "kind": "fire" }
]
```

浮桥的 `from` / `to` 要跨在河道两侧：lint 会检查中点离最近的河道够不够近。

## 最小示例

```json
{
  "id": "demo",
  "w": 1080, "h": 1920, "fps": 30, "duration": 12,
  "geo": "geo/geo.json",
  "watermark": "示意地图 · 番号与位置为示意",
  "camera": [
    { "t": 0, "center": [106.05, 28.15], "zoom": 9.0 },
    { "t": 5, "center": [105.99, 28.3], "zoom": 12.6, "ease": "io" },
    { "t": 12, "center": [105.99, 28.3], "zoom": 12.8 }
  ],
  "timestamp": [{ "t0": 0, "t1": 99, "text": "1935年1月28日" }],
  "legend": { "t0": 0, "items": [{ "color": "#C8102E", "label": "红军" }, { "color": "#1E5FD8", "label": "川军" }] },
  "captions": [
    { "t0": 0.5, "t1": 4.5, "lines": ["1月28日 土城青杠坡", "情报出了错"], "hl": ["土城青杠坡", "情报"] }
  ],
  "elements": [
    { "type": "unit", "faction": "red", "label": "红军", "sub": "示意", "at": [106.02, 28.288], "t0": 1 },
    { "type": "card", "faction": "blue", "at": [105.985, 28.305], "t0": 4.5, "t1": 9, "title": "情报有误", "lines": ["原以为：川军4个团", "实际：6个团1万余人"] }
  ],
  "explosions": [{ "t": 5.5, "at": [105.985, 28.305], "scale": 0.8, "seed": 11, "shake": 6 }],
  "end": { "t0": 9.5, "line": "四渡赤水", "sub": "示意地图 · 史实出处见 sources.md" }
}
```

完整样片见 `references/sample/` 下的 episode.json、scene.json、sources.md。

### 章节地图样式

新片设置 `"presentation": "briefing"`。旧场景可省略此字段，沿用原样式。

- `title` 为顶部栏里的短片名。
- `detailZoom` 为等高线与晕渲达到局部对比度的逻辑 zoom。通常接近细等高线的 `minZoom`。
- 此样式的 `timestamp` 为连续章节。每项含 `t0`、`t1`、日期 `text`、简短 `chapter`，可选 `previewAt`。从 0 连续到 duration。未填 `previewAt` 时抽章节中点。
- 默认 `captionY` 为 1510，默认字幕字号 54。顶部栏约占 220 px。预览与编码使用同一画面布局。
- `arrowhead: false` 隐藏箭头尖端，适用于旧道路等非单向示意线。路径仍在 t0 到 t1 间生长。

下面是一项章节和对应的一段画面变化。其他章节使用相同结构，按全片时长连续衔接。

```json
{
  "title": "平型关战役",
  "presentation": "briefing",
  "detailZoom": 13.4,
  "timestamp": [
    { "t0": 20, "t1": 32, "text": "1937年9月24日", "chapter": "从关隘到乔沟", "previewAt": 29 }
  ],
  "elements": [
    {
      "type": "arrow", "faction": "dark", "style": "dashed", "arrowhead": false,
      "path": [[114.005, 39.363], [113.982, 39.349], [113.957, 39.340]],
      "t0": 27, "t1": 30, "t2": 33
    }
  ]
}
```

## 交战特效预设

在 `presentation: "briefing"` 的分镜里，将有正面争夺、伏击、突围等交战情节的章节写为 `timestamp[].kind: "battle"`。每章至少填写一项完整落在本章的 `engagement`，并用同一套引擎渲染。位置只指示事件发生区域。

```json
{
  "type": "engagement",
  "variant": "column",
  "at": [113.957, 39.339],
  "t0": 57.2,
  "t1": 64.8
}
```

- `variant` 为 `front`（正面争夺，默认）、`column`（运输队遇袭）、`breach`（关口突破）。预设使用示意标记和固定效果曲线，图标不表示真实编制、数量、方位或队形。
- 开始后标记依序显现并靠近交战区。随后按固定的节奏出现闪光、土尘和扩散环，尾段淡出；参数和随机种子由引擎确定，分镜无需拆写粒子。
- 时段为 4–9 秒，在地图中部为交战图形预留空间。时间越界、镜头位置不合格、交战章节缺失预设都会在场景检查报错。默认抽取交战中段；可通过 `previewAt` 指定要检查的另一帧。
