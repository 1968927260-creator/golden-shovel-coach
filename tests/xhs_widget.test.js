/**
 * 小红书小组件（单页版）运行时冒烟：
 * 用 xhs / Page 的轻量 mock 在 node 里跑 miniprogram-xhs-widget 的真实页面逻辑。
 * 校验：只有一个页面、能算推荐、推荐浮层能开、能一键摆盘。
 */

const path = require('path');
const assert = require('assert');

const MP = path.join(__dirname, '..', 'miniprogram-xhs-widget');

const store4mem = {};
global.xhs = {
    getStorageSync(key) {
        return store4mem[key];
    },
    setStorageSync(key, value) {
        store4mem[key] = value;
    },
    removeStorageSync(key) {
        delete store4mem[key];
    },
    showToast(opts) {
        store4mem.__toast = opts && opts.title;
    },
    navigateTo() {
        throw new Error('小组件只允许一个页面，不应再调用 navigateTo');
    },
    navigateBack() {
        throw new Error('小组件只允许一个页面，不应再调用 navigateBack');
    },
    createSelectorQuery() {
        return null;
    },
    vibrateShort() {},
};

let pageConfig = null;
global.Page = function (cfg) {
    pageConfig = cfg;
};

require(path.join(MP, 'pages/index/index.js'));
assert(pageConfig, 'Page 没有注册');

const page = Object.assign({}, pageConfig);
page.data = JSON.parse(JSON.stringify(pageConfig.data));
page.setData = function (patch) {
    Object.assign(this.data, patch);
};

let checks = 0;
function ok(name, fn) {
    fn();
    checks += 1;
    process.stdout.write('  ✓ ' + name + '\n');
}

ok('只有一个页面', () => {
    const app = JSON.parse(require('fs').readFileSync(path.join(MP, 'app.json'), 'utf8'));
    assert.deepStrictEqual(app.pages, ['pages/index/index']);
});

page.onLoad();
ok('onLoad 后棋盘有 28 格', () => assert.strictEqual(page.data.rows.length * page.data.rows[0].cells.length, 28));

const store = require(path.join(MP, 'utils/store.js'));
page.state = page.state || store.loadState();
store.addUnit(page.state, page.data.pool ? page.data.pool[0].name : '伊莉丝', 0);
page.commit();
ok('场上至少有 1 个弈子', () => assert(store.onBoardCount(page.state) >= 1));

page.goRecommend();
ok('推荐浮层打开', () => assert.strictEqual(page.data.recOpen, true));
ok('推荐结果非空', () => assert(page.data.recMatches.length > 0 && page.data.recMatches[0].scorePct >= 0));
ok('匹配度有 7 个分项', () => assert(page.data.recMatches[0].breakdown.length === 7));

const top = page.data.recMatches[0];
page.applyMatch({ currentTarget: { dataset: { id: top.compId } } });
ok('一键摆盘后浮层收起', () => assert.strictEqual(page.data.recOpen, false));
ok('摆盘后棋盘人数 > 0', () => assert(store.onBoardCount(page.state) > 0));

process.stdout.write('PASS ' + checks + ' 项断言（小组件单页 + 推荐浮层 + 一键摆盘）\n');
