const engine = require('./utils/engine.js');

App({
    globalData: {
        seasonLabel: engine.season.meta.label,
        clientVersion: engine.season.meta.clientVersion,
    },
});
