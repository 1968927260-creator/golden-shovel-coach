/**
 * 每日榜单热更新：启动时从公网拉取最新榜单，覆盖引擎内的 comps/meta，
 * 让「强度榜」和「生成推荐」都读到当天数据。失败一律静默用包内快照兜底。
 *
 * 设计要点：
 * 1. 秒开优先：先用本地缓存（storage）覆盖一次，不等待网络；
 * 2. 后台更新：再发 wx.request 拉最新，成功则覆盖 + 写缓存；
 * 3. 只认合法结构，防止半截/坏数据把界面搞坏；
 * 4. 缓存带 fetchedAt，过期（>7 天）不用于首屏，避免展示陈旧榜单；
 * 5. 任何异常都不抛给页面，纯离线也能正常用。
 */

const engine = require('./engine.js');
const config = require('./config.js');

const CACHE_KEY = 'jcc-rank-cache-v1';
const MAX_CACHE_AGE_MS = 7 * 24 * 3600 * 1000;

/** 结构校验：必须是 { meta:{...}, comps:[{id,name,...}, ...] } 且阵容非空。 */
function isValid(payload) {
    if (!payload || typeof payload !== 'object') return false;
    const comps = payload.comps;
    if (!Array.isArray(comps) || comps.length === 0) return false;
    const okComps = comps.every(function (c) {
        return c && typeof c.id === 'string' && typeof c.name === 'string'
            && (Array.isArray(c.core_units) || Array.isArray(c.core));
    });
    if (!okComps) return false;
    // 至少要有榜单日期或 fetcheAt 之一，避免误把无关 JSON 当成榜单
    const meta = payload.meta || {};
    return !!(meta.fetchedAt || meta.date || meta.rankDate);
}

/** 把榜单 payload 应用到引擎（覆盖 comps + 榜单 meta，重建 id 索引）。 */
function apply(payload) {
    if (!isValid(payload)) return false;
    engine.applyRankData(payload);
    return true;
}

/** 读缓存并应用；返回缓存的 fetchedAt（成功）或 null。 */
function applyFromCache() {
    let raw;
    try {
        raw = wx.getStorageSync(CACHE_KEY);
    } catch (e) {
        return null;
    }
    if (!raw) return null;
    let cached;
    try {
        cached = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) {
        return null;
    }
    const fetchedAt = (cached.meta || {}).fetchedAt || '';
    // 缓存太旧就不用，避免离线时展示几周的旧榜
    const ts = Date.parse(fetchedAt.replace(' ', 'T') + ':00');
    if (fetchedAt && isFinite(ts) && Date.now() - ts > MAX_CACHE_AGE_MS) return null;
    if (!apply(cached)) return null;
    return fetchedAt;
}

/** 从公网拉最新榜单并应用；成功时通过 cb 回传 { ok, fetchedAt, date }。 */
function fetchLatest(cb) {
    const url = config.rankSourceUrl;
    if (!url) {
        if (cb) cb({ ok: false, reason: 'disabled' });
        return;
    }
    const done = function (res) {
        if (cb) cb(res);
    };
    try {
        wx.request({
            url: url,
            method: 'GET',
            timeout: 8000,
            header: { 'content-type': 'application/json' },
            success: function (r) {
                if (r.statusCode !== 200 || !r.data) {
                    done({ ok: false, reason: 'http ' + (r && r.statusCode) });
                    return;
                }
                const payload = typeof r.data === 'string' ? (function () {
                    try { return JSON.parse(r.data); } catch (e) { return null; }
                }()) : r.data;
                if (!apply(payload)) {
                    done({ ok: false, reason: 'bad payload' });
                    return;
                }
                const meta = payload.meta || {};
                try {
                    wx.setStorageSync(CACHE_KEY, payload);
                } catch (e) {
                    // 缓存写失败不影响本次使用
                }
                done({ ok: true, fetchedAt: meta.fetchedAt || '', date: meta.date || meta.rankDate || '' });
            },
            fail: function () { done({ ok: false, reason: 'network' }); },
        });
    } catch (e) {
        done({ ok: false, reason: 'exception' });
    }
}

/** 启动时调用：先套缓存（同步秒开），再后台拉最新（异步）。 */
function bootstrap(cb) {
    const cachedAt = applyFromCache();
    fetchLatest(function (res) {
        if (cb) cb(Object.assign({ cachedAt: cachedAt }, res));
    });
}

module.exports = {
    bootstrap: bootstrap,
    applyFromCache: applyFromCache,
    fetchLatest: fetchLatest,
    isValid: isValid,
    apply: apply,
    CACHE_KEY: CACHE_KEY,
};
