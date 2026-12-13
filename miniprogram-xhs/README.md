# 小红书小程序版 · 阵容个性化推荐

这是 `miniprogram/`（微信小程序版）对应的小红书小程序版本，界面、数据与推荐逻辑完全一致，只按小红书的工程规范和接口做了适配，可直接用「小红书小程序开发者工具」导入。

## 一、目录结构

```
miniprogram-xhs/
├── app.js              小程序逻辑（注册 App、读赛季元信息）
├── app.json            全局配置：4 个页面 + 导航栏配色
├── app.css             全局样式（紫金主题、rpx 尺寸）
├── project.config.json 工程配置（appid 留空，导入时填自己的）
├── data/season.js      S19 固化数据：94 弈子 / 49 羁绊 / 装备 / 351 海克斯 / 17 套榜单
├── utils/
│   ├── engine.js       确定性推荐引擎（纯 JS，无网络请求）
│   ├── store.js        棋盘状态与本地缓存
│   └── format.js       数字与文本格式化
└── pages/
    ├── index/          强度榜（首个页面）
    ├── comp/           阵容详情
    ├── board/          你的阵容（4×7 棋盘、拖拽、装备、海克斯）
    └── recommend/      推荐结果
```

单页四件套：`js + json + xhsml + css`。整包 364 KB，远低于主包体积限制。

## 二、和微信版的差异（已全部改完）

| 项目 | 微信小程序 | 小红书小程序 |
| --- | --- | --- |
| 页面结构文件 | `.wxml` | `.xhsml` |
| 页面/全局样式 | `.wxss` | `.css`（`app.wxss` → `app.css`） |
| 模板指令前缀 | `wx:if` / `wx:for` / `wx:key` | `xhs:if` / `xhs:for` / `xhs:key` |
| JS 接口命名空间 | `wx.*` | `xhs.*` |
| 站点地图 | `sitemap.json` | 不支持，已删除（`app.json` 里的 `sitemapLocation` 一并去掉） |
| `app.json` 微信专有字段 | `style` / `lazyCodeLoading` | 已删除，只留 `pages` 与 `window` |
| 模板专有属性 | `enhanced` / `show-scrollbar` | 已删除（小红书无此属性） |

已迁移的接口：`xhs.showToast`、`xhs.navigateTo`、`xhs.navigateBack`、`xhs.getStorageSync`、`xhs.setStorageSync`、`xhs.removeStorageSync`、`xhs.createSelectorQuery`、`xhs.vibrateShort`（后两个在代码里都做了存在性判断，接口缺失也不会报错）。

## 三、上架步骤

1. 注册并实名认证小红书开放平台（open.xiaohongshu.com），创建「小程序」应用，拿到 AppID。
2. 下载安装「小红书小程序开发者工具」，选择「导入项目」，目录选本文件夹，AppID 填自己的。
3. 编译预览：重点自测摆盘页——从弈子池按住拖到棋盘、拖到备战席、拖动棋子换位、把装备拖到棋子身上、拖到右下角垃圾桶删除。
4. 完善小程序资料：名称、图标、简介、服务类目、隐私协议（本小程序不采集任何用户信息，全部计算在本地完成，隐私说明可直接写「不收集个人信息」）。
5. 上传版本 → 提交审核 → 审核通过后发布。
6. 发布后可在笔记里挂载小程序卡片引流。

## 四、上架前需要你补的三件事

1. **AppID**：`project.config.json` 里留空是故意的，避免写死别人的号；导入时在工具里填自己的即可。
2. **服务类目**：这是《金铲铲之战》的阵容工具，建议按「工具 / 效率」或平台允许的游戏攻略类目提交；游戏相关类目各平台审核尺度不同，若被拒，按审核意见补资质或调整类目再提。
3. **图片域名白名单**：弈子、羁绊、装备、海克斯图标都直接引用国服官方 CDN（`game.gtimg.cn`）。如果小红书侧对网络图片有域名限制，需要在开放平台把 `https://game.gtimg.cn` 加入图片/下载域名白名单；若不允许外链图，只能把图标下载进包内，但 94 弈子 + 49 羁绊 + 装备 + 海克斯的图标总量会明显撑大包体，建议优先走白名单。

## 五、已验证 / 待真机确认

已验证（本地跑通）：

- 静态校验：4 个页面四件套齐全、JSON 全部合法、JS 全部通过语法检查、模板无 `wx:` 残留、无 `.wxml/.wxss` 残留、事件绑定都能在对应 JS 里找到、CSS 花括号配平。
- 运行时冒烟：用 `xhs` 接口 mock 在 Node 里跑真实页面逻辑，137 项断言全过（榜单渲染、详情页、拖拽上阵/换位、装备合成、海克斯、羁绊统计、推荐结果、套用阵容、本地缓存）。

待真机确认（只有真机才能验的部分）：

- `xhs.createSelectorQuery()` 返回的 28 个格子矩形是否正常。它用于拖拽落点判定；万一某端拿不到，拖拽上阵会退化成「先点格子、再点弈子」的上阵路径，功能不丢但手感变差，届时补一层按 rpx 估算的坐标兜底即可。
- 长按拖动装备（`bindlongpress`）在小红书宿主里的触发时机。

## 六、以后怎么改

源头始终是 `miniprogram/`（微信版）。改完跑一次：

```bash
python3 scripts/port_to_xhs.py          # 重新生成 miniprogram-xhs/
python3 scripts/check_xhs_miniprogram.py # 静态校验
node tests/xhs_miniprogram_pages.test.js # 运行时冒烟
```

转换规则写在 `scripts/port_to_xhs.py` 顶部，只做「后缀 / 指令前缀 / 接口命名空间 / 微信专有配置」四类替换，不改业务逻辑，所以两端不会跑偏。
