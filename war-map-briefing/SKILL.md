---
name: war-map-briefing
description: |
  从一句战役名做到成片：查证史实，生成「纸质作战地图推演」竖屏视频（1080×1920，30fps，无声，字幕承担口播）。
  Use this skill when the user wants a 战争、战役或战斗的推演短视频、沙盘地图动画、战史讲解视频，
  或说出「做个××战役的视频」「战争地图推演」「沙盘推演」「把这战役做成视频」「战史地图动画」。
  Do not use it for 三维地形飞越（用 3d-map-video）、要配音配乐的成片、真实卫星影像地图、或非战争题材的地图动画。
---

# 纸质作战地图推演

产出竖屏的纸质作战地图风格战役推演视频：纸白底图、等高线、蓝色河流，番号方块、箭头、烟尘、信息卡、时间戳、图例和两行字幕在地图上推演。成片无声，讲解全靠字幕。

只依赖 Node ≥ 22 和本机的 Chrome 或 Edge。不需要 npm 包、Python 或 ffmpeg。

## Inputs to collect

- 战役名：必填。
- 片长：用户没说就按 60–90 秒做。
- 地理范围：默认取战役核心区；用户指定了就照用。
- 交付位置：默认 `<工作区>/war-map-briefing/episodes/<英文短名>/`。
- 配音配乐：本 skill 不做。用户要配音就说明成片无声，由用户后期配音。

## Procedure

1. 跑环境自检，确认 Node、浏览器和 H.264 编码器可用。
   原因：编码器不可用时整条流水线出不了片，早发现比渲染到最后再报错省时间。

   ```powershell
   node "$Skill\scripts\doctor.mjs"
   ```

2. 选题闸口：把战役、片长、双方阵营与颜色、地理范围、镜头结构列给用户确认。
   原因：战役选错或范围不对，后面所有工作都要重做。
   确认后写 `episode.json`，字段见 `references/scene-schema.md`：
   - 底图 bbox 要盖住全景镜头的整个画面，竖幅取景的算法见 `references/scene-schema.md`。
   - 河流用 `rivers` 从 OpenStreetMap 抓，`names` 要和 OSM 的 `name` 标签一致。
   - 地名坐标用 `geocode.mjs` 查（Photon 不通会自动换 Nominatim、Overpass）；查不到精确坐标的战场地点在 `note` 里写「位置示意」。

   ```powershell
   node "$Skill\scripts\geocode.mjs" "土城镇" --bbox 105.5,27.8,106.5,28.6
   ```

3. 史实闸口：查证后写 `sources.md`，再交给用户确认。
   原因：上屏的每条事实都要能回溯到出处，这一步出错，片子越好看越危险。
   规则见 `references/facts-and-compliance.md`。

4. 写分镜：每句字幕配一个镜头和一组元素，先列表再写 `scene.json`。
   - 结构、镜头语言、字幕写法见 `references/shots-and-pacing.md`。
   - 番号位置和箭头走向属于示意，`watermark` 要写「示意」。
   - 交火、渡河、攻城这类细节用 `squad`（小人）、`bridge`（浮桥）、`wall`（城墙）、`trench`（战壕）、`artillery`（炮位）、`smoke`（烟柱）。带阵营的元素必须显式写 `faction`，`wall` 写 `owner` / `fallenTo`，字段见 `references/scene-schema.md`。

5. 生成地理数据。首次运行下载高程瓦片到 `<单集>/geo/cache`，之后走缓存。

   ```powershell
   node "$Skill\scripts\prep_geo.mjs" "<单集目录>"
   ```

6. 自检场景并抽静帧看效果。

   ```powershell
   node "$Skill\scripts\lint_scene.mjs" "<单集目录>"
   node "$Skill\scripts\render.mjs" "<单集目录>" --frames 45,150,420,885 --scale 0.5
   ```

   lint 的错误全部修掉，警告逐条判断。静帧用 Read 工具逐张看：字幕有没有压住番号、箭头有没有指向错地方、镜头有没有把要点放到画面外。
   预览缩放不影响显示内容：0.5 倍静帧和全尺寸成片显示同样的地名与等高线。
   lint 还会提醒「整片里从未完整出现」的地名：要么调镜头或 `minZoom`，要么从 `places` 里删掉并同步 `sources.md` 的地名清单。

7. 一条命令出片：环境自检、场景自检、编码、成片自检、成片抽帧连跑。38 秒的片子约 3 分钟，码率用 `--bitrate` 调，默认 8 Mbps。抽帧会写出 `out/contact.jpg`。

   ```powershell
   node "$Skill\scripts\run.mjs" "<单集目录>"
   ```

8. 终审闸口：把成片抽帧和 `sources.md` 一起交给用户。
   - 看 `out/contact.jpg`（从成片 MP4 解码抽的帧，不是重新渲染的静帧），覆盖每个镜头组。
   - 抽帧不合用时单独跑 `node "$Skill\scripts\sheet.mjs" "<单集目录>" --times 2,8,15`，指定时间点。
   - 交付时写明：成片路径、时长与分辨率、`sources.md` 位置、哪些内容是示意、地图审核与 AI 生成声明的提示。

## Output contract

- `<单集>/out/<id>.mp4`：H.264，1080×1920，30fps，无音轨。
- `<单集>/out/verify.json`：成片自检结果。
- `<单集>/out/contact.jpg`：从成片抽帧拼的联系表，终审看这个。
- `<单集>/episode.json`、`scene.json`、`sources.md`、`geo/`：可复现的全部输入。
- 交付消息里要有成片文件、史实出处表和示意清单。

## Failure handling

- `doctor.mjs` 报「WebCodecs H.264 编码器」失败：用 `render.mjs` 出 JPEG 序列，再让用户用 ffmpeg 编码（`ffmpeg -framerate 30 -i f%05d.jpg -c:v libx264 -crf 18 -pix_fmt yuv420p out.mp4`）。
- 找不到浏览器：让用户设置环境变量 `CHROME=<浏览器可执行文件路径>`。
- OpenStreetMap 数据源不可用：`prep_geo.mjs` 会换镜像重试；全部失败时本片不含河流，在交付消息里说明。
- 高程瓦片下载失败：重跑 `prep_geo.mjs`；仍失败就报告给用户，不要用旧数据硬出片。
- `lint_scene.mjs` 报坐标出图：检查 `areas[0].bbox` 是否覆盖了全景镜头。
- 史实查不到出处：这条不上屏；确实需要就标「示意」或「待考」。
- `geocode.mjs` 三个来源都不通：按提示放宽 `--bbox` 或换写法，仍查不到就用网络搜索查坐标后手工填进 `places[].at`，并在 `sources.md` 记下来源。
- `sheet.mjs` 失败：成片不受影响，但终审要看真成片，单独重跑 `sheet.mjs`。

## Windows (win32) platform notes

- `$Skill` 是本 skill 的安装目录，命令里的路径按 Windows 写法加引号。
- PowerShell 里不要用 `&&`；命令分开写，或用 `;`。
- 脚本只用 Node 内置模块，不用 `npm install`。
- 浏览器用本机的 Chrome 或 Edge，无头运行，不需要打开窗口。

## Examples

Input：「做个枣宜会战沙盘推演的视频」

Output：`episodes/zaoyi/out/zaoyi.mp4`（1080×1920，30fps，无声），配 `sources.md` 与 `verify.json`。

过程：确认战役与范围 → 查证并写 `sources.md` → 写 `episode.json` 与 `scene.json` → `prep_geo.mjs` → `lint_scene.mjs` 加抽帧 → `run.mjs` → 抽帧终审。

完整样片（四渡赤水节选，38 秒）在 `references/sample/`。
