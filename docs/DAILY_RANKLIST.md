# 每日榜单热更新 · 接入说明

## 一、已经做好的部分（代码层，已完成）

| 组件 | 作用 |
|---|---|
| `scripts/refresh_tierlist.py` | 每天抓取真实榜单 → 生成当日快照 + 与前一天的排名差（升/降/新上榜）→ 导出 `season.js` |
| `.github/workflows/daily-tierlist.yml` | GitHub Actions 每天北京时间 09:00 自动跑上面的脚本，把新榜单提交回仓库 |
| `miniprogram/utils/rankSync.js` | 小程序启动时：先读本地缓存秒开，再联网拉最新榜单覆盖引擎数据，失败静默用包内数据兜底 |
| `miniprogram/utils/engine.js` | 新增 `applyRankData()`：热更新按 id 就地覆盖榜单字段，保留包内出装，推荐引擎同步读新数据 |
| `miniprogram/pages/index` | 榜单页展示「已更新至今日 · 日期」、每套阵容的排名与升降箭头（红升绿跌） |

**推荐会自动跟着榜单变**：推荐引擎的「榜单强度」是评分维度（权重 0.20），榜单数据一更新，`engine.recommend()` 就会重新排序，优先推荐当前最强阵容。

## 二、你要做的唯一一步：给小程序配一个可访问的榜单 URL

小程序是离线包，**必须联网拉取**才能拿到每天的新榜单。微信真机小程序对网络请求有硬性要求：

> `wx.request` 的目标域名必须是「request 合法域名」——已在微信公众平台备案、配置、且是 HTTPS。

所以需要一个**你能控制的、已备案的 HTTPS 地址**来托管 `data/tierlist/S19/latest.json`。三种方式任选其一：

### 方式 A：微信云开发（最省事，无需备案域名）
1. 开通云开发：https://tcb.cloud.tencent.com/dev
2. 建一个云函数 `getRanklist`，读取云数据库/云存储里的 `latest.json` 并返回。
3. 在云开发控制台每天定时触发该函数刷新（或用 GitHub Actions 把最新 JSON 上传到云存储）。
4. 把 `miniprogram/utils/config.js` 里的 `rankSourceUrl` 改成云函数的调用地址。
   - 云开发 SDK 走 `wx.cloud.callFunction`，免配 request 合法域名；若用 HTTP 访问地址，则该域名要在小程序后台加白名单。

### 方式 B：自己的已备案域名 + 静态托管（最通用）
1. 把 `data/tierlist/S19/latest.json` 放到你已备案域名的 HTTPS 站点，例如 `https://你的域名/jcc/latest.json`。
2. 微信公众平台 → 开发管理 → 开发设置 → 服务器域名 → `request 合法域名` 加上 `https://你的域名`。
3. 改 `config.js` 的 `rankSourceUrl` 为这个地址。
4. GitHub Actions 每天刷新后，用脚本（见下方「自动同步到你的域名」）把最新 JSON scp/上传到你的站点。

### 方式 C：先用包内数据（不联网）
`config.js` 的 `rankSourceUrl` 保持空字符串 `''`。
此时小程序完全用打包时的数据，功能正常，只是榜单不会自动更新——需要你重新发版才会带新榜单。

## 三、把"每日刷新"和"发布到域名"连起来

GitHub Actions 已经每天把最新 `latest.json` 提交回仓库。要让它同步到你的托管地址，在 `.github/workflows/daily-tierlist.yml` 的「提交」步骤后追加一步，例如：

- **自建服务器**：用 `scp`/`rsync` + SSH key（存到 GitHub Secrets）上传 `latest.json`。
- **对象存储（COS/OSS）**：用云厂商 CLI 上传，密钥存 GitHub Secrets。
- **云开发**：用云开发 CLI 上传文件到云存储。

示例（SCP，需先在项目 Settings → Secrets 里加 `SERVER_HOST`/`SERVER_USER`/`SERVER_KEY`）：
```yaml
- name: 发布榜单到你的域名
  run: |
    mkdir -p ~/.ssh && echo "$SERVER_KEY" > ~/.ssh/id_rsa && chmod 600 ~/.ssh/id_rsa
    scp -o StrictHostKeyChecking=no data/tierlist/S19/latest.json \
      "$SERVER_USER@$SERVER_HOST:/var/www/jcc/latest.json"
  env:
    SERVER_HOST: ${{ secrets.SERVER_HOST }}
    SERVER_USER: ${{ secrets.SERVER_USER }}
    SERVER_KEY: ${{ secrets.SERVER_KEY }}
```

## 四、验证是否生效

1. 真机打开小程序，榜单页顶部应显示「已更新至今日 · YYYY-MM-DD」。
2. 每套阵容名前有 `#排名` 和升降箭头。
3. 推荐页推荐的是榜单靠前的阵容。
4. 断网打开：顶部显示「内置榜单」或「本地缓存」，功能照常用。

## 五、数据安全

- 拉取失败、超时、返回坏数据一律静默兜底，不会让小程序白屏或崩溃。
- 缓存超过 7 天自动失效，避免离线时展示陈旧榜单。
- 榜单口径、来源始终在页面标注，缺失值显示「—」不估算。
