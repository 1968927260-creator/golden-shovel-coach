/**
 * 小程序运行时配置。
 *
 * rankSourceUrl：每日榜单数据的公网地址（JSON，结构与 data/tierlist/S19/latest.json 一致）。
 * 微信真机小程序要求 wx.request 的域名是「request 合法域名」（已备案 + HTTPS），
 * 请把这里换成你自己的合法域名/云函数地址。留空字符串 '' 表示禁用联网拉取，
 * 此时小程序完全使用包内的榜单快照（离线兜底），功能照样可用。
 *
 * 数据来源与每日刷新见 scripts/refresh_tierlist.py。
 */
const RANK_SOURCE_URL = '';

module.exports = {
    rankSourceUrl: RANK_SOURCE_URL,
};
