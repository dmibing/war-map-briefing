# 故事输入

新片使用三个文件。`episode.json` 提供地理范围、比例和地名。`story.json` 提供历史叙事。`sources.md` 逐章记录史实出处。编译器生成 `scene.json`，已有直接写场景的项目使用 [旧版场景字段](scene-schema.md)。

## 故事与章节

| 字段 | 用法 |
| --- | --- |
| `version` | 可选，填 `1` |
| `title` | 简短片名 |
| `legend` | `{ "red": "一方名称", "blue": "另一方名称" }`。同一阵营全片用同一颜色 |
| `watermark` | 必须含「示意」 |
| `detailZoom` | 局部地形开始成为主要信息的镜头缩放，结合底图范围选取 |
| `chapters` | 按时间排序的章节。每章要增加一个可以在地图上识别的变化 |
| `closing` | `{ "line": "战役结局", "sub": "简短补充" }` |

每章含 `title`、`date`、`kind`、`focus`、`zoom`、`captions`。地理焦点填 `episode.places` 中的准确地名或经纬度 `[lon, lat]`。每章 2–4 条字幕，每条为 1–2 行字符串，固定 4 秒。末尾结果画面固定 4 秒。两分钟的样例写了 29 条字幕。首章须为 `overview`，且仅最后一章可为 `outcome`。每行字幕的宽度上限相当于 16 个汉字。

| `kind` | 地图如何讲这章 |
| --- | --- |
| `overview` | 从方位和焦点建立全景 |
| `advance` | 至少一条带阵营的推进或撤离方向线 |
| `battle` | 必须配置 `engagement`，引擎安排接触动画 |
| `turning` | 至少一条有意义的路线变化或一张地点信息卡 |
| `outcome` | 收束战役结果，末章进入结束画面 |

`engagement` 含 `variant`（`front` 正面争夺、`column` 运输队遇袭、`breach` 关口突破）、可选的 `at`（不填时沿用本章焦点）、可选的 `faction`（运输队或突破方，默认 `blue`）和可选的 `beat`（接触动作对应的字幕序号，从 1 开始，默认 2）。引擎为三种预设安排固定的标记运动、闪光、冲击环和烟尘。所有图标用于说明接触关系，实际部队数量和队形以史料为准。

## 地图元素

`motifs` 中的 `beat` 表示对应第几条字幕，从 1 开始，省略时从该章第一条触发。路线、番号和信息卡的 `at` 或路径中的点可填地名或经纬度。推进、后撤和番号使用 `red` 或 `blue`，公路示意使用 `dark`。

| `type` | 可填写的地图信息 |
| --- | --- |
| `arrow` | `faction`、`path`（至少两个地理点）、`intent`（`movement`、`withdrawal`、`road`） |
| `unit` | `faction`、`label`、可选 `sub`、`at` 或 `path` |
| `card` | `faction`、`title`、`lines`、`at` |
| `mark` | `text`、`at` |
| `pulse` | `at` |
| `riverGlow` | 对应地理数据中的 `name` |

相机转场、路线生长速度、编号牌的造型、描边、透明度、粒子、图例、版面位置与抽帧点由引擎决定。直接指定 `t0`、`width`、`scale` 或粒子参数会报错。完整可运行的 [平型关故事](pingxingguan/story.json) 包含各章如何配合字幕与画面。按 `run.mjs <单集目录> --preview` 可以直接检查。
