/** 展示层格式化：所有字符串都在 JS 里算好，WXML 只负责渲染。 */

function pct(v) {
    if (v === null || v === undefined || v === '') return '—';
    return (Number(v) * 100).toFixed(1) + '%';
}

function num(v, d) {
    if (v === null || v === undefined || v === '') return '—';
    return Number(v).toFixed(d === undefined ? 2 : d);
}

function sample(v) {
    if (v === null || v === undefined || v === '') return '—';
    const n = Number(v);
    return n >= 1000 ? (n / 1000).toFixed(1) + 'K' : String(n);
}

function tierClass(t) {
    return ['S', 'A', 'B', 'C'].indexOf(t) >= 0 ? t : 'none';
}

function costClass(cost) {
    // 1–5 费之外，S19 还有 4 张 7 费（史密奇 / 洛 / 纳什男爵 / 娑娜），单独给一档配色
    const c = Math.min(7, Math.max(1, Number(cost) || 1));
    return 'cost' + c;
}

function starText(star) {
    const n = Math.min(3, Math.max(1, Number(star) || 1));
    return '★'.repeat(n);
}

function initial(name) {
    return String(name || '?').slice(0, 1);
}

function costLabel(cost) {
    return (Number(cost) || 1) + '费';
}

function tierZh(tier) {
    return { silver: '银', gold: '金', prismatic: '棱彩' }[tier] || '?';
}

function sourceLabel(source) {
    if (!source) return '—';
    if (source.indexOf('tftnotes') >= 0) return 'tftnotes 测评';
    if (source.indexOf('web-review') >= 0) return '公开测评';
    if (source.indexOf('demo') >= 0) return '示例数据';
    return source;
}

function checkMark(status) {
    if (status === 'pass') return '✓';
    if (status === 'warn') return '!';
    return '✕';
}

module.exports = {
    pct: pct,
    num: num,
    sample: sample,
    tierClass: tierClass,
    costClass: costClass,
    starText: starText,
    initial: initial,
    costLabel: costLabel,
    tierZh: tierZh,
    sourceLabel: sourceLabel,
    checkMark: checkMark,
};
