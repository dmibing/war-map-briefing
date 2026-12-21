---
name: war-map-briefing
description: >-
  制作中文历史战役地图视频。将史料、地理焦点和章节填入 story.json，
  由内置 Node + Chrome 引擎统一编排镜头、字幕、路线、番号与交战特效，
  输出竖屏 MP4、抽帧和史实出处。适合历史战役全程、单场战斗和战史地图讲解。
---

# 战史地图视频

完整战役默认约两分钟。用 `scope: "campaign"` 强制要求双方指挥关系卡，以及至少两个章节覆盖双方的部队协同。逐项核对指挥官姓名、职务、部队番号和配合任务，区分部署与实战。优先交代战前态势、双方目标与行动、并行战线、决定结局的转折、结果与后续。明确区分一场战斗的胜负与整个战役的结局。证据不足或用户指定片长时，按实际内容增删事实段落。默认输出 1080×1920、30 fps、无声 H.264 MP4。

## 制作

1. **查证。** 按 [史实规范](references/facts-and-compliance.md) 写 `sources.md`，让片中的日期、番号、地名与结论可溯源。兵力位置、路线、车辆和战斗标记属于示意。
2. **填故事。** 同目录写 `episode.json` 和 `story.json`，新片一律填写 `story.version: 2`。地图配置须交代山脉、战时铁路、关楼与城墙、树木。提供地图数据或说明为什么某类图层不适用于本战场。从 [故事输入](references/story-schema.md) 与 [平型关样例](references/pingxingguan/story.json) 开始。模型填写地理焦点、字幕、史实支持的地图动作和章节类型。实际交战的章节选 `battle`，明确选择冲击或炮火预设。关口入片须有一镜同时看得清关楼和城墙。把背景与事件写进章节，不用空镜凑片长。
3. **预览。** 运行 `run.mjs <单集目录> --preview`。引擎生成 `scene.json`、执行出画检查并从每章选帧。检查首要地名、字幕与动作是否对得上。需要修改时回到故事或地理配置。生成的场景由引擎重算。
4. **交付。** 运行 `run.mjs <单集目录>`，确认通过成片自检并看真实 MP4 抽帧。交付 `out/<id>.mp4`、`out/contact.jpg` 与 `sources.md`。对外发布时提醒核对地图审核要求、标注 AI 辅助制作。

```powershell
$Skill = '<war-map-briefing 安装目录>'
$Ep = '<单集目录>'
node "$Skill/scripts/run.mjs" "$Ep" --preview
node "$Skill/scripts/run.mjs" "$Ep"
```

引擎统一控制每句字幕的时长、章节镜头、图例、路线增长、番号入场、战斗标记、闪光、冲击环与烟尘。故事输入只开放历史内容和有限预设。相同的输入与引擎版本可重复渲染。史实取舍与地理重心仍由脚本作者根据来源确定。

修改地理范围、地名或河流后使用 `--force-geo`。依赖 Node ≥ 22 和 Chrome 或 Edge。必要时通过 `CHROME` 指定浏览器。已有项目可按 [旧版场景字段](references/scene-schema.md) 使用原有 `scene.json`。直接运行的旧样例为 [四渡赤水节选](references/sample/scene.json)。
