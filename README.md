# 金铲铲阵容教练（JCC Comp Coach）

![ci](https://github.com/1968927260-creator/golden-shovel-coach/actions/workflows/ci.yml/badge.svg)
![license](https://img.shields.io/badge/license-MIT-blue)
![tests](https://img.shields.io/badge/tests-300%2B%20assertions-brightgreen)
![endpoints](https://img.shields.io/badge/%E7%AB%AF-5%20%E7%A7%8D-8a4aff)

本地运行的金铲铲之战阵容推荐工具：**摆盘 → 拿到匹配阵容 + 后续玩法建议**，顺便看当前赛季的版本强度榜。

主界面做成金铲铲「编辑阵容」的样子：4×7 六边形棋盘，左侧弈子池按 1–5 费分组，直接把弈子拖到棋盘或备战席；点棋子会在棋子正上方浮出 1★/2★/3★ 和三格装备（改星级、卸装备都在这里，右侧没有单独的「选中弈子」面板），点棋盘空白处收起。右侧实时面板把羁绊做成游戏里那种徽章图标——激活的亮金、没激活的灰，右下角标当前人数或档位，点徽章展开二级面板看各档位效果。

所有"有唯一正确答案"的计算（羁绊数量、激活档位、装备能否合成、装备重复、人口上限、转型金币成本）都由确定性函数完成；推荐结果输出前必须通过一轮确定性核验，核验不通过的阵容会被过滤或降权。

---

## 五个端

同一套 S19 数据和确定性引擎（`backend/engine/*.py` ↔ `miniprogram/utils/engine.js`），做成了五种形态：

| 目录 | 形态 | 状态 |
| --- | --- | --- |
| `frontend/` + `backend/` | 本地 Web（FastAPI + 原生 JS） | 可用，`./run.sh` 直接跑 |
| `miniprogram/` | 微信小程序 | 代码完成 |
| `miniprogram-xhs/` | 小红书小程序（4 页，DSL 已转 `.xhsml`） | 官方 IDE 编译通过 |
| `miniprogram-xhs-widget/` | 小红书小组件（单页，≤2MB） | 单页版完成，受邀请制限制 |
| `minitool-xhs/` | **小红书小工具**（离线 H5，zip 直传） | **已发布，审核中**，AppID `6b1e40c30eddc3001502f19c` |

小工具版是目前唯一上线的形态：不用主体认证、不用 AppID、不用备案，包体 0.45MB（上限 10MB），全部资源打进包内、零网络请求。上传包用 `python3 scripts/build_xhs_minitool.py` 重新生成，发布记录与笔记文案见 `minitool-xhs/发布记录.md`。

---

## 这一版补的三件事（工程化）

### 1. 战绩分享卡（Canvas，离线也能出图）

小工具沙盒禁网络、禁 `a[download]`，唯一能"凭空造图"的路径是 Canvas 2D。推荐浮层里点「生成本局战绩卡」，就用 `canvas` 画出 **1080×1440（3:4）** 的竖版卡：六边形棋盘 + 弈子头像 + 星级 + 激活羁绊 + 运营建议 + 推荐阵容与匹配度，截图即可发笔记。

![战绩卡示例](screenshots/战绩卡-示例.jpg)

实现要点（坑都在注释里）：所有头像先 `Promise.all` 加载完再画，单张 `onerror` 给占位不阻塞整张卡，长文本按 `measureText()` 手动折行，`ctx.save()/restore()` 包住 `clip()`。

### 2. 埋点：一条主链路的漏斗，跨端同名

```
app_open → recommend_click → recommend_served（服务端）→ apply_comp → share_card
```

| 位置 | 文件 | 说明 |
| --- | --- | --- |
| 写入 | `POST /api/track` | 批量 ≤200 条，`events` 表（`name / session_id / props_json / source`） |
| 读取 | `GET /api/stats/events?days=7` | 事件名 × 次数 × 独立会话 × 最近时间 |
| Web SDK | `frontend/analytics.js` | 满 20 条或静默 2 秒批量发；`pagehide` 用 `sendBeacon` 兜底；全链路 try/catch |
| 小工具 SDK | `minitool-xhs/src/analytics.js` | 离线沙箱没有网络，只做本地环形缓冲（`Track.dump()` / `Track.summary()`），事件名与 Web 完全一致 |
| 服务端 | `/api/recommend` 内部 | 每次推荐写一条 `recommend_served`，作为客户端埋点的对账基准 |

`session_id` 存 `sessionStorage`，用来区分「多少人用了」和「用了多少次」。

### 3. 测试与 CI：把历史 bug 钉死

| 测试 | 覆盖 | 结果 |
| --- | --- | --- |
| `tests/test_engine.py` | 引擎/评分/核验/规则单元测试 | 10 项通过 |
| `tests/test_recommend_contract.py` | 真实 S19 数据：`matches` 必须带 `board/core_units/items`、同名弈子不叠加羁绊、结果确定性 | 3 项通过 |
| `tests/engine_contract.test.js` | 同一组断言在 JS 引擎上跑一遍 | 4 项通过 |
| `tests/parity_check.js` | 5 个局面 × 17 套阵容，Python 与 JS 逐字段对拍 | 完全一致 |
| `tests/miniprogram_pages.test.js` / `xhs_miniprogram_pages.test.js` / `xhs_widget.test.js` | 三套页面逻辑（含拖拽、推荐浮层、一键摆盘） | 137 / 137 / 8 项通过 |
| `tools/minitool_smoke.html` | 真实浏览器点一遍小工具：无 JS 报错、无横向溢出、卡片确实是 1080×1440 PNG、埋点落地 | 12 项通过 |

```bash
python3 -m unittest discover -s tests -v      # Python：13 项
node tests/engine_contract.test.js            # JS 引擎契约
node tests/parity_check.js /tmp/parity_py.json  # 双端对拍（先生成 python 基准）
```

`.github/workflows/ci.yml` 在每次 push 跑上面全部；`LICENSE` 为 MIT。

产品视角的三个技能笔记（埋点 / Canvas / 共享平台，含踩坑清单和五端能力差异表）在 `docs/产品技能笔记-埋点-画布-共享平台.md`。

**想按"学"的顺序读代码**，建议这条线：`frontend/analytics.js`（12 行看懂批量+兜底）→ `backend/main.py` 的 `/api/track`（服务端怎么落表）→ `minitool-xhs/src/app.js` 的 `drawShareCard`（Canvas 怎么造一张图）→ `tests/parity_check.js`（两个引擎怎么对拍）。每个文件顶部注释都写了"为什么这么写"，而不是"这是什么"。

---

## 快速开始

```bash
./run.sh
# 终端会打印实际地址（默认 8765，被占用就自动顺延到 8766/8767…），浏览器打开即可
```

`run.sh` 会依次：装依赖 → 采集/更新数据（失败则用本地已缓存的数据）→ 起服务。

手动方式：

```bash
python3 -m pip install -r requirements.txt
python3 -m uvicorn backend.main:app --host 127.0.0.1 --port 8765
```

需要 Python 3.10+。前端是纯 HTML/JS/CSS，无需 npm 构建。

---

## 界面怎么用

1. **拖弈子**：从左栏「英雄」页的弈子池拖到棋盘任意六边形格；拖到已占用的格子会互换位置；拖到备战席可以在不下场的情况下先存着。同一个弈子可以上场多只（比如追二星复制体），但羁绊人数按「有哪几个弈子」算：上两只同名弈子只算 1 个人头，不会把羁绊人数翻倍。人口满了会提示，把等级往上调就行。
2. **点棋子**：棋子上方就地浮出星级条——三颗星点哪个就是几星；右边三格显示身上装备，点一下即卸回手里。改星级、换装备都不用离开棋盘，点空白处浮层收起。
3. **左栏分页**：左栏加宽到 316px，「英雄」页是弈子池——按 1–5 费筛选、还能用「全部羁绊」下拉只留某个羁绊的弈子（数量实时显示成「24 / 94 个弈子」），弈子按五列网格铺开、名字不再被压成一条线；「装备」页是散件和成装的拖拽源，散件一排一排铺（11 件全露），成装是四列网格、名字最多折两行，也不是一行一个上下滑。
4. **顶部状态**：等级、金币、阶段、血量决定后续建议（拉 8 还是 D 牌）。阶段条「前期 / 中期 / 后期」点一下就切到 2-7 / 4-1 / 5-2，和后面的运营建议联动。
5. **装备直接拖**：左栏「装备」页里的散件和成装都是可拖的牌子，**抓住直接扔到棋盘上的棋子身上就装上了**（一根手指/鼠标拖也行）；点一下不装，只记库存（×N，满了 3 次清零）。棋子最多 3 件，重复装备、超出三件、拖到空格都会在屏幕底部弹提示。
   装备页上方还有一块**「能做的成装」**：手里点出来的散件会自动算成能合出哪几件成装（贪心匹配，一件散件不会算两次），点成装名字就直接扣掉两件散件、把成装放进手里。
6. **散件自动合成**：同一直棋子上已经有散件时，再拖一件散件上去会自动合成对应的成装（配方来自官方 equip.js 的 54 组两件套，全部唯一无歧义），屏幕底部会提示「锁子甲 + 暴风大剑 → 夜之锋刃」，不占第三个槽位、也不消耗额外空间。
7. **看羁绊**：右栏「羁绊」是一格格官方徽章图标（4 列），激活的描金发光、没激活的灰度，徽章右下角标当前档位（未激活标人数）。点任意徽章弹出二级面板：`场上 x 人 · 已激活 (n)`，下面按 2 / 4 / 6 列出每档的官方效果原文，达到的档位金色打「已激活」，差一档的虚线框标「还差 n 人」，底部是羁绊总述。图标与效果文本都来自 `race.js` / `job.js`，49 个羁绊全部命中；面板底部还有「池里还能补」——列出现在不在场上、但天生带这个羁绊的弈子（按费用从低到高），补人不用回头翻弈子池。官方文本里的 `%i:scaleArmor%` 这类图标占位符会翻成中文（护甲 / 魔抗 / 法强…）再显示。
8. **填海克斯**：三个六边形槽位，点空槽就弹出一张选择面板——351 个海克斯先按**经济 / 战力 / 装备 / 羁绊 / 其它**分类，再叠一层**阶位筛选（全部阶位 / 银 / 金 / 棱彩）**，两级都显示各自剩下多少个，每个都带官方图标和阶位色条，点一个直接填进槽里关面板，槽上的 × 可移除。不用记名字，也不用打字搜。列表按**与当前阵容的契合度**排序——描述里点到了场上已激活的羁绊算重分、点到了没激活的羁绊和场上弈子算轻分，最契合的前 8 个左右上角标「最契合 / 契合」。海克斯描述里点到当前体系羁绊的会加分并写进理由；强化的是别的体系时还会提示「别为它硬转型」。
9. **生成推荐**：给出 2–3 套匹配阵容，每套带匹配度分项（核心就位、羁绊契合、装备可复用、榜单强度、海克斯契合、等级匹配、转型成本）和核验徽章（上阵人数 / 核心搜卡 / 羁绊可凑 / 装备可做 / 转型成本 / 装备约束）。
10. **强度榜**：按梯队、平均排名、前四率、登顶率、样本排序，点「摆到棋盘」直接铺到盘上。落位规则写死在一处（`layoutBoard`）：棋盘 4 行 7 列、**第 1 行是最前排**；**坦克（Tank）全部进最前排**，一字排放；**输出（AD / AP Carry）坐后排**，每行最多 3 个、从最后一排往前铺，中间不留空行；**主 C**（装备最多、星级最高、费用最高）压在它那行的正中，其余按强度往两侧排；每行的人连续居中，行内不留空洞。**人口不够时**（比如 5 级点了 9 人阵容）：等级不动你的设置，前排最多占一半人口——先保住 2 个坦克、其余给强度最高的输出，剩下的进备战席并在底部提示「这套要 9 人口，你现在 5 级只有 5 人口：4 个先放备战席」。
11. **截图导入**：把对局截图拖进棋盘区或粘贴，自动识别场上弈子（星级和装备仍需手动确认）。
12. **手机 / 小程序形态**：窗口窄于 760px 自动切手机版——棋盘完整露在上半屏，底部三个标签「英雄 / 装备 / 推荐」，点标签弹出对应面板抽屉（再点同一个标签收起）；**抓装备开始拖的瞬间抽屉自动收起**，整个棋盘都当落点，松手不再被面板挡住。
13. **拖拽手感**：落点先按指针下的元素判，偏了就在 48px 内找最近的格子兜底，手机上抬起位置不精准也能装上；拖动时整屏进入 dragging 状态、不会误触发页面滚动。
14. 棋盘、装备与海克斯的状态都存在 localStorage，刷新页面不会丢。

---

## 数据口径（重要，别把它当成"官方统计"）

| 内容 | 来源 | 是否真实 |
| --- | --- | --- |
| S19 英雄 / 羁绊 / 档位阈值 / 装备 / 强化符文 | 国服官方 CDN `game.gtimg.cn` 的 `chess.js` `race.js` `job.js` `equip.js` `hex.js`（版本 16.24，赛季标识 2026.S19） | **真实**，94 位可上场弈子 / 49 个羁绊 / 71 件装备 / 351 条海克斯（含阶位、官方图标与「经济/战力/装备/羁绊」分类）；49 个羁绊全部带官方徽章图标与各档位效果原文；装备图标直接用 `equip.js` 的 `imagePath`（官方 CDN 直链，71 件全部命中） |
| S17 / S18 英雄 / 羁绊 / 装备 | Riot CommunityDragon `cdragon/tft/zh_cn.json`（按赛季裁剪） | **真实** |
| S19 阵容名 / 梯队 / 平均排名 / 前四率 / 登顶率 / 样本 | tftnotes.com 当前版本测评（首页梯队卡 + 每套的详情页棋盘与统计） | **真实转载口径**，17 套；原文没给统计的套数显示「—」 |
| S17 / S18 阵容名 / 梯队 | 中文公开测评文章（金铲铲之战助手、17173 等） | **真实转载口径** |
| 兜底示例榜 | 本项目的确定性生成器 | **占位**，仅在抓取失败时启用，界面标注「示例数据」 |

抓取遵守 `robots.txt`，只访问白名单页面，请求带明确 UA、固定超时、结果本地缓存，不做批量爬取，也不复刻正文。

### 榜单日日更新

版本一动，强度榜就会变。`scripts/refresh_tierlist.py` 是每天的入口，一条命令把「抓榜 → 入库 → 快照 → 差分 → 导出 → 打包」全做完：

```bash
python3 scripts/refresh_tierlist.py          # 抓取 + 导出 + 重打包最小工具
python3 scripts/refresh_tierlist.py --no-build   # 只更新数据
python3 scripts/refresh_tierlist.py --offline    # 用本地缓存（断网/调试）
```

- **快照**：`data/tierlist/S19/latest.json` + `history/YYYY-MM-DD.json`，记录每套的名次、名次变化、统计值与变化摘要。
- **差分**：对前一天算 `rank / prevRank / rankDelta / trend(up|down|new|keep) / avgDelta`，并汇总「新上榜 / 掉榜 / 前三换位 / 升几降几」。是否值得提审看 `meta.diff.significant`。
- **同步推荐**：`season.js` 里每套补 `rank`，引擎强度分从「只看梯队」改成 `0.55*梯队 + 0.45*统计均值`（均名、前四率、登顶率，按偏离度打分），权重提到 `WEIGHTS.strength = 0.20`。所以榜单变了，「今日最强」推荐跟着变，但排序仍以玩家棋盘实况为主（这是个人工智能的影子都没有的确定性规则）。
- **失败不降级**：抓不到就保留旧快照、退出码 2，不写半截数据、不用示例数据冒充真实榜单。
- **自动跑**：macOS 用 `scripts/install_daily_job.sh` 装 launchd 任务（每天 08:30）；云端用 `.github/workflows/tierlist.yml` 的定时 job（同样 08:30，顺手 commit 快照并上传 zip 产物）。
- **日更 ≠ 日发版**：小红书每次提审都要排队，脚本只准备「待发布」的包，`significant` 为真再人工提审；线上版本不会随抓取自动变。

---

## 赛季 / 模式

顶部选择器是「当前赛季的不同模式」，同一个赛季下四个通道：

- **S19（棱彩音乐盛典，当前版本）· 经典模式（排位）** — 完整可用，17 套测评榜。
- 狂暴模式 / 双人作战 / 无尽狂欢 — **预留为「开发中」**，点进去会提示该通道榜单暂未接入，不做假数据。
- S17 / S18 的经典模式也仍在下拉里，历史对照用。

模式在库里是 `modes` 表（`season_id + code + status`），后续接入新通道只需加数据、把 `status` 改成 `ready`，前端自动可用。

---

## 目录结构

```
backend/
  main.py             FastAPI 入口与所有接口
  db.py / schema.sql  SQLite 访问层与结构（seasons/modes/units/traits/items/augments/comps/snapshots）
  models.py           Pydantic 模型（含 BoardState、Recommendation）
  bootstrap.py        启动引导：S19 走 gtimg + tftnotes，S17/S18 走 cdragon + 文章测评（已有则用缓存）
  ingest/gtimg.py     国服官方 CDN 静态数据（chess/race/job/equip）+ 头像模板
  ingest/tftnotes.py  版本测评榜抓取（梯队卡 + 详情页棋盘 + 真实统计）
  ingest/cdragon.py   CommunityDragon 静态数据（S17/S18）
  ingest/web_review.py 中文测评文章梯队解析（S17/S18）
  seed/comps_demo.py  兜底示例榜生成
  engine/rules.py     确定性规则：羁绊计数/档位/人口上限/装备合成/唯一性/价格
  engine/score.py     匹配打分（分项可解释）
  engine/verify.py    推荐前硬核验
  engine/advice.py    D牌 vs 升级、装备优先级、节奏点、转型方向
  engine/recommend.py 编排：打分 → 核验 → 过滤 → 建议
  vision/recognize.py 截图识别（ONNX 可选 / OpenCV 模板匹配默认）
frontend/             棋盘界面：index.html / style.css / app.js
scripts/fetch_templates.py  生成离线识别用的英雄头像模板库
tests/test_engine.py  规则与解析的单元测试
data/                 SQLite、静态 fixture、缓存、头像模板（运行时生成）
```

---

## 小程序「阵容个性化推荐」（miniprogram/）

原生微信小程序，**不带后端**：S19 静态数据与 17 套榜单在构建时导出成一个数据模块，推荐引擎从 `backend/engine/*.py` 一比一移植成 JS，全部计算在手机上离线完成。

```
miniprogram/
  data/season.js        导出的数据模块（94 弈子 / 49 羁绊 / 64 装备 / 351 海克斯 / 17 套阵容，约 190KB）
  utils/engine.js       规则 / 打分 / 核验 / 建议 / 摆位（与 Python 端逐字段对拍）
  utils/store.js        棋盘状态与增删改（人口、装备合成、唯一性、套用阵容）
  utils/format.js       展示格式化
  pages/index           强度榜（按评级 / 均排 / 前四 / 登顶 / 样本排序）
  pages/comp            阵容详情（六边形摆位图、核心弈子、羁绊档位、装备、变体）
  pages/board           棋盘（4×7 点选上阵、星级、装备、海克斯、羁绊、生成推荐）
  pages/recommend       推荐结果（分项打分、核验徽章、后续玩法建议）
```

重新生成数据与校验：
```bash
python3 scripts/export_miniprogram_data.py     # fixture + SQLite -> miniprogram/data/season.js
python3 scripts/check_miniprogram.py           # 配置 / 引用 / WXML 标签 / 事件绑定
node tests/miniprogram_pages.test.js           # 4 个页面 + 状态层运行时冒烟测试
python3 scripts/parity_check.py > /tmp/parity_py.json
node tests/parity_check.js /tmp/parity_py.json # Python 与 JS 引擎对拍
```

棋盘几何可以用 `preview/board-preview.html` 直接看：4 排 × 7 格、排间半格错位咬合的等比示意（1rpx = 0.5px）。

费用档位：S19 除 1–5 费外还有 4 张 **7 费**（史密奇 / 洛 / 纳什男爵 / 娑娜），小程序里单列一档——筛选 chip 有「7费」，配色是金边 + 紫色外圈，不再并到 5 费。费用筛选做成开关：点中某档只显示该费用，再点一次取消即回到全部，所以不需要「全部」按钮。

榜单档位：源站备注里的细分梯队（S+ / S / S- / A+ / A / A-）映射成 T 档——S+、S → T0，S- → T0.5，A+、A → T1，A- → T1.5；同档内先按细分档位、再按平均排名排序，卡面同时标注原名档位（原档 S-）方便对照。

与桌面版的差异：**交互改成原生拖拽**——按住棋盘上的棋子拖到空格是换位、拖到别的棋子是交换（星级和装备整只跟着走）、拖到棋盘右下角的垃圾桶即删除（4 秒内可撤销，身上的装备回到手里）；英雄池里的弈子长按拿起后可直接拖到棋盘落子；**装备页只做拖拽**，长按散件或成装拖到棋子身上即装上，散件自动合成，不做单点装/单点记库存。没拖动就是点击，保留「点空格 → 点弈子」和「点一下上场」的老路径。**没有备战席、也没有人口和阶段限制**：28 格随便摆，摆满才提示；顶部状态栏整行去掉，高度全给棋盘——格子放大到 96×112、头像 64rpx、装备 16rpx。棋盘按金铲铲客户端同构：4 排 × 7 格、尖顶六边形、第 2/4 排右移半格、纵向压 0.75 格高咬合成蜂窝；弈子身上带 3 件以内的装备显示在格子下部，星级用头像上方的小金点表示。页面结构是「上棋盘 + 下内容区」两段式：底部四个按钮切换下方常驻内容区，棋子信息、装备选择、羁绊详情也在这块区域就地展开并带返回，不再弹遮罩窗口。截图识别、S17/S18 历史赛季、多模式通道未移植。弈子与羁绊图标直接用官方 CDN 直链，加载失败时回落到文字占位。

### 小红书小程序版（miniprogram-xhs/）

同一份代码的小红书适配版：`.wxml → .xhsml`、`.wxss → .css`、模板指令 `wx: → xhs:`、接口 `wx.* → xhs.*`，去掉 `sitemap.json`、`app.json` 里的 `style / sitemapLocation / lazyCodeLoading` 以及模板里的 `enhanced / show-scrollbar`。业务逻辑一行没改，界面和数据与微信版一致。

```bash
python3 scripts/port_to_xhs.py            # 从 miniprogram/ 生成 miniprogram-xhs/
python3 scripts/check_xhs_miniprogram.py  # 静态校验：后缀、前缀、接口、事件绑定
node tests/xhs_miniprogram_pages.test.js  # 运行时冒烟：xhs mock 跑真实页面逻辑（137 项断言）
```

上架流程与需要自备的材料（AppID、类目、图片域名白名单）写在 `miniprogram-xhs/README.md`。

---

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/seasons` | 赛季 + 各模式状态 + 榜单来源 |
| GET | `/api/comps?season=S19&mode=classic&sort=tier&order=asc` | 强度榜（可按 tier/平均排名/前四/登顶/样本排序） |
| GET | `/api/comps/{id}` | 单套阵容详情（构成、羁绊、装备、变体） |
| GET | `/api/units` `/api/items` `/api/augments` `/api/traits` | 棋盘与面板用的静态数据 |
| GET | `/api/icon?season=S19&name=贾克斯` | 弈子头像（本地模板库） |
| POST | `/api/recommend` | `BoardState` → 推荐 + 核验 + 建议 |
| POST | `/api/recognize` | 截图（multipart）→ `BoardState` |
| POST | `/api/admin/refresh` | 重新采集静态数据与榜单 |
| GET | `/api/health` | 健康检查 + 视觉后端能力 |

`BoardState` 示例：

```json
{
  "season": "S19", "mode": "classic",
  "level": 8, "gold": 35, "stage": "4-1", "hp": 48,
  "units": [
    {"name": "贾克斯", "star": 2, "items": ["朔极之矛"]},
    {"name": "内瑟斯", "star": 2, "items": []}
  ],
  "bench": [],
  "owned_items": ["无用大棒", "锁子甲"],   // 手里还没装上的散件/成装
  "augments": ["棱彩巡演：K/DA"]           // 已选强化符文
}
```

> 装备配方在客户端里有两套命名（散件是 `DA_Component_X`，成装 formula 引用 `TFT_Item_X`），ingest 时按词干对齐成中文散件名；不同赛季对同一散件的译名差异（暴风之剑 / 暴风大剑）在读取时归一到最新赛季的名字。

---

## 推荐引擎

打分权重（全部确定性，输出分项明细）：

| 分项 | 权重 | 计算方式 |
| --- | --- | --- |
| 核心已就位 | 0.28 | 已有核心数 / 关键核心数 |
| 羁绊契合 | 0.22 | Σ min(当前羁绊数, 目标数) / 目标数 |
| 装备可复用 | 0.16 | 成装直接可用计 1，散件可合成计 0.6；已装和「手里有但没装」的装备都算 |
| 榜单强度 | 0.16 | 由平均排名或梯队评级映射 |
| 海克斯契合 | 0.08 | 已选海克斯的描述点名了该体系羁绊就加分，完全无关取 0.5 中性不惩罚 |
| 等级匹配 | 0.06 | 核心费用 vs 当前等级 |
| 转型成本 | −0.12 | 需要新买的核心金币成本 |

核验项（任一 `error` 直接过滤，`warn` 则总分 ×0.75）：

1. 上阵人数 — 超过当前等级常规人口只提示（warn），不再否决阵容
2. 核心搜卡 — 5 费核心在 8 级以下会被标记风险
3. 羁绊可凑 — 大羁绊完全没有铺垫时提示重买成本
4. 装备可做 — 推荐装备是否已有或可由散件合成
5. 转型成本 — 缺核心金币是否超出当前经济
6. 装备约束 — 每单位 ≤3 件、同名不重复、唯一装备全队一件

后续建议由规则模板生成（等级/金币/血量/阶段 → 升级或 D 牌、装备合成顺序、4-1 拉 8 等节奏点、匹配度低于 45% 时给转型方向与成本）。

---

## 截图识别

默认后端是 **OpenCV 多尺度模板匹配（全离线）**：

```bash
python3 scripts/fetch_templates.py     # 生成 data/templates 头像库（S17 83 / S18 90 / S19 94）
```

- 截图统一缩放到 1280 宽，在下半屏做 NCC 匹配（阈值 0.80），再做非极大值抑制；
- 输出弈子名 + 置信度 + 坐标，回填到与手动拖拽相同的棋盘状态；
- **星级、装备栏、海克斯不做自动识别**，界面上明确提示人工确认；
- 建议 1920×1080 完整对局截图；分辨率/UI 版本不同需要重新校准 `SCALES` 与阈值。

> 老实说明：模板匹配已在「模板同源合成图」上验证，S19 的头像来自官方方形立绘，与游戏内六边形截图的比例/裁切有差异，真实截图的命中率需要用你自己的截图校准一次；识别永远只是草稿，最终以手动确认为准。

ONNX 后端（可选）：把检测模型放到 `data/models/board_detector.onnx`、类别顺序放 `data/models/labels.json`，安装 `onnxruntime` 即自动启用（契约见 `backend/vision/README.md`）。模型缺失时自动回落到模板匹配，不会报错。

---

## 边界与合规

- 只读取公开 CDN 静态定义与少量公开测评页；不逆向游戏客户端、不抓取需登录的数据、不做大规模爬取。
- 海克斯的阶位来自客户端 `type` 字段（1/2/3 = 银/金/棱彩），描述是官方原文，不做效果解读和强度评价。
- 榜单强度是「社区测评梯队 + 原文统计」，不是本项目逐局统计；页面始终标注来源，缺失值显示「—」不估算。
- 赛季数据缺失时优雅降级：显示「该赛季/模式数据暂未接入」，不返回空列表或 500。
- 这是个人向辅助工具，不做多租户、不做账号体系。

---

## 测试

```bash
python3 -m unittest discover -s tests -v      # 后端规则与解析
node tests/miniprogram_pages.test.js           # 小程序 4 个页面 + 状态层（wx/Page mock）
node tests/parity_check.js /tmp/parity_py.json # 小程序引擎与 Python 引擎对拍
```

覆盖：人口上限、羁绊计数与档位、散件合成、装备硬约束、打分单调性、核验拦截、梯队解析与名称清洗。
