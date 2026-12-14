const engine = require('./utils/engine.js');
const rankSync = require('./utils/rankSync.js');

App({
    globalData: {
        seasonLabel: engine.season.meta.label,
        clientVersion: engine.season.meta.clientVersion,
        // 榜单更新状态：页面可读取展示「数据更新于 X」
        rankDate: engine.season.meta.rankDate || '',
        rankUpdatedAt: engine.season.meta.rankUpdatedAt || '',
        rankMode: 'builtin', // builtin | cache | live
    },

    onLaunch() {
        const self = this;
        // 先用缓存秒开覆盖，再后台拉当天最新榜单；成功后同步全局状态。
        rankSync.bootstrap(function (res) {
            const meta = engine.season.meta;
            self.globalData.rankDate = meta.rankDate || '';
            self.globalData.rankUpdatedAt = meta.rankUpdatedAt || '';
            self.globalData.rankMode = res.ok ? 'live' : (res.cachedAt ? 'cache' : 'builtin');
        });
    },
});
