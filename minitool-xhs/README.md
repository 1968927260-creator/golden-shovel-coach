# 小红书「小工具」版 · 金铲铲阵容教练

这是走 **创作服务平台 → Builder hub → 小工具** 这条路的产物，不是小程序、也不是小组件。

和前面两条路的关键差别：

| | 小程序 | 小组件 | **小工具（本目录）** |
| --- | --- | --- | --- |
| 主体认证 | 必须有，个人不可 | 个人可，但邀请制灰度 | **不需要**，创作者账号即可 |
| AppID / IDE | 需要 | 需要 | **不需要** |
| 备案 | 需要（管局最长 20 工作日） | 未涉及 | **不需要** |
| 技术栈 | 小红书小程序 DSL（.xhsml/.css/.js） | 同小程序 | **标准 HTML/CSS/JS** |
| 包体 | — | ≤ 2MB | ≤ 10MB（推荐 < 2MB） |
| 联网 | 可以 | 受限 | **完全禁止**，资源必须全部打进包 |
| 上架后 | 独立小程序 | 笔记半屏 | 挂在**笔记下方**，读者点开即用 |

## 目录

```
minitool-xhs/
├── src/                  # 手写源码（改这里）
│   ├── index.html        # 单页入口，脚本全部外置
│   ├── style.css         # 紫金主题，移动优先
│   └── app.js            # 棋盘 / 拖拽 / 装备 / 海克斯 / 羁绊 / 推荐
├── dist/                 # 构建产物（不要手改）
│   ├── index.html
│   └── assets/{data.js, engine.js, app.js, style.css, icons/*.webp}
├── icon-512.png          # 上传时填的图标（512×512）
└── icon-src.jpg          # 图标原图（2048×2048）
```

## 构建

```bash
# 需要 Pillow（转 webp）；没有的话脚本会退回 sips
python3 scripts/build_xhs_minitool.py

# 产物
minitool-xhs/dist/                          # 目录形态
小红书小工具-金铲铲阵容教练.zip                # 上传用（index.html 在 zip 根）
```

构建时脚本会：把 `miniprogram/data/season.js` 里的图标改成包内相对路径并压成 webp、
把 `miniprogram/utils/engine.js` 的 `require` 换成 `window.SEASON`、
跑一遍官方规范校验（无内联脚本 / 无外链 / 无被禁 API / 文件类型 / 体积），
最后按「压缩目录内容而非目录本身」打包，保证 `index.html` 在 zip 根。

## 上传步骤（对照后台实际字段）

1. 创作服务平台 → 左侧 **Builder hub → 小工具**
2. 类型选 **实用工具**（也可以选「娱乐测试」，看你想挂在什么笔记下）
3. **第一步 调整为符合小红书规范的代码格式**：这一步已经做完了（就是上面的构建脚本，等价于官方 `minitool-zip-builder 1.2.0` 的要求）
4. **第二步 上传并部署代码**：拖入 `小红书小工具-金铲铲阵容教练.zip`（0.45MB）
5. 版本号 `1.0.0`；**所需权限选「不需要权限」**（本地存档用的是 localStorage，商品图片全在包内）
6. 手机扫码预览 → 填写名称 / Slogan / 图标（用 `icon-512.png`）→ 发布 → 审核
7. 审核通过后，发笔记时在「添加小工具」里挂上

Slogan 建议：`拖棋子摆阵容，一键看差哪张卡`

## 功能（都在包内离线跑）

- 4×7 蜂巢棋盘，从英雄池**拖**上阵、棋盘内换位、点击选中后调星级 / 卸装备 / 下阵
- 人口上限按等级实时校验，超员标红
- 装备：10 种散件点选计数 → 自动列出「能做的成装」→ 合成进背包 → 点棋子装上（每子 3 件）
- 海克斯：3 槽，按战力/经济/装备/羁绊 + 银/金/棱彩筛选
- 羁绊：当前人数、下一档、各档位效果原文
- 推荐：本地确定性引擎（`Engine.recommend`）给出 3 套匹配阵容、匹配度百分比、缺哪个核心、核验状态、运营/节奏/装备建议，可一键摆上棋盘
- 自动存档：localStorage 记住上一次的盘面和散件

## 已验证 / 待确认

已验证（Edge 无头浏览器，492×1000 视口，`file://` 直开）：

- 28 格棋盘渲染正常，7 列无横向溢出，读到 94 弈子 / 64 装备 / 351 海克斯 / 17 套榜单
- 点推荐出 3 套结果，匹配度 34% / 22% / 19%，无 JS 报错
- 一键摆盘落到 9 人，场上人数按等级标红
- 英雄池拖拽落子成功（5 → 6）
- 点棋子弹出操作条（星级 / 装备 / 下阵）
- 散件、合成、海克斯筛选、羁绊详情均可用

待真机确认：

- 小红书容器内的触摸拖拽手感与滚动冲突（代码用 pointer events + `touch-action:none`）
- 沙箱里 localStorage 是否落盘（官方文档写可用且按小工具隔离，数据不保证永久）

## 一个数据层的坑（已绕过）

`miniprogram/utils/engine.js` 的 `recommend()` 里 `enriched` 算出来后返回的是 `chosen`，
所以 `matches[i]` 上没有 `board / core_units / items`。小工具版在 `applyMatch` 里
按 `comp_id` 回退到 `season.comps` 取原始阵容，不影响功能；
如果以后要统一，应该把 `return { ... matches: chosen }` 改成 `matches: enriched`。

## V1.1 新增（需重新上传小工具）

- **战绩分享卡**：推荐浮层底部「生成本局战绩卡」，Canvas 画 1080×1440 PNG（六边形棋盘 + 头像 + 星级 + 激活羁绊 + 运营建议 + 推荐阵容），截图即可发笔记；示例图在 `screenshots/战绩卡-示例.jpg`。
- **埋点**（离线）：`src/analytics.js` 把 `app_open / recommend_click / apply_comp / equip_item / augment_pick / share_card` 存进 localStorage 环形缓冲，事件名与 Web 端一致；调试环境用 `window.Track.dump()` / `Track.summary()` 取出。
- **引擎返回修正**：`recommend()` 的 `matches` 现在带 `board/core_units/items`（此前拿到的是未 enrich 的 `chosen`，一键摆盘会空棋盘）。
- 真实浏览器冒烟：`tools/minitool_smoke.html`（12 项断言），跑法见仓库根 README。

重新打包：`python3 scripts/build_xhs_minitool.py`（图标已缓存时加 `--no-icons`）。
