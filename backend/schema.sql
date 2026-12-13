-- 金铲铲阵容教练：本地 SQLite 结构
-- 设计要点：静态数据按「赛季 + 版本」做快照，阵容榜通过 snapshot_id 关联，
-- 便于同一赛季多版本并存、回滚与对比。

CREATE TABLE IF NOT EXISTS seasons (
    id          TEXT PRIMARY KEY,      -- 'S17' / 'S18'
    name        TEXT NOT NULL,
    set_number  INTEGER,
    version     TEXT,                  -- 版本号，如 '17.5'
    source      TEXT,                  -- 'communitydragon' / 'demo'
    data_status TEXT,                  -- 'live'（真实静态数据）/ 'missing'（未接入）
    updated_at  TEXT
);

-- 模式：同一赛季下的不同玩法通道（经典排位 / 狂暴 / 双人 / 无尽狂欢…）
CREATE TABLE IF NOT EXISTS modes (
    id        TEXT PRIMARY KEY,        -- 'S18:classic'
    season_id TEXT NOT NULL,
    code      TEXT NOT NULL,           -- classic / frenzy / double / carnival
    name      TEXT NOT NULL,           -- 经典模式（排位）
    status    TEXT NOT NULL,           -- ready / developing
    note      TEXT,
    UNIQUE (season_id, code)
);

CREATE TABLE IF NOT EXISTS snapshots (
    id          TEXT PRIMARY KEY,
    season_id   TEXT NOT NULL,
    version     TEXT,
    source      TEXT,
    fetched_at  TEXT,
    payload_sha TEXT,                  -- 内容摘要，用于判断是否需要重新入库
    note        TEXT
);

CREATE TABLE IF NOT EXISTS units (
    id          TEXT PRIMARY KEY,      -- 'S17:TFT17_Briar'
    season_id   TEXT NOT NULL,
    api_name    TEXT,
    name        TEXT NOT NULL,
    cost        INTEGER,
    role        TEXT,                  -- ADCarry / APCarry / Tank / Support ...
    traits_json TEXT,                  -- ["狂战士","主宰"]
    UNIQUE (season_id, name)
);

CREATE TABLE IF NOT EXISTS traits (
    id             TEXT PRIMARY KEY,
    season_id      TEXT NOT NULL,
    api_name       TEXT,
    name           TEXT NOT NULL,
    thresholds_json TEXT,              -- [2,4,6] 激活档位，升序
    desc           TEXT,
    icon           TEXT,                -- 官方 race/job.js 的 imagePath
    levels_json     TEXT,               -- {"2": "…", "4": "…"} 各档位的效果原文
    intro          TEXT,                -- 羁绊总述（二级面板用）
    UNIQUE (season_id, name)
);

CREATE TABLE IF NOT EXISTS items (
    id               TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    type             TEXT,             -- component / completed / emblem / special
    composition_json TEXT,             -- ["TFT_Item_BFSword","TFT_Item_RecurveBow"]
    season_id        TEXT,             -- NULL 表示全赛季通用
    unique_flag      INTEGER DEFAULT 0,
    desc             TEXT,
    UNIQUE (id, season_id)
);

CREATE TABLE IF NOT EXISTS augments (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    season_id  TEXT,
    tier       TEXT,                   -- silver / gold / prismatic / unknown
    desc       TEXT,
    icon       TEXT,                   -- 官方 hex.js 的 imgUrl
    category   TEXT,                   -- econ / combat / item / trait / other
    UNIQUE (season_id, name)
);

CREATE TABLE IF NOT EXISTS comps (
    id              TEXT PRIMARY KEY,
    season_id       TEXT NOT NULL,
    snapshot_id     TEXT,
    name            TEXT NOT NULL,
    core_units_json TEXT,              -- [{"name":"贝蕾亚","star":2,"items":[...]}]
    board_json      TEXT,              -- 完整 8 人口构成，用于凑羁绊
    traits_json     TEXT,              -- [{"name":"狂战士","count":4,"tier_index":1}]
    items_json      TEXT,              -- 推荐装备（按 carry 分组）
    variants_json   TEXT,              -- 常见变体
    avg_placement   REAL,
    top4_rate       REAL,
    win_rate        REAL,
    sample_size     INTEGER,
    tier            TEXT,              -- S / A / B / C
    source          TEXT,              -- 'demo-seed' / 'web-review' / 'metatft'
    note            TEXT,
    mode            TEXT DEFAULT 'classic',
    source_url      TEXT
);

CREATE TABLE IF NOT EXISTS recommendation_logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at  TEXT,
    season_id   TEXT,
    board_json  TEXT,
    result_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_units_season  ON units (season_id);
CREATE INDEX IF NOT EXISTS idx_traits_season ON traits (season_id);
CREATE INDEX IF NOT EXISTS idx_comps_season  ON comps (season_id);
CREATE INDEX IF NOT EXISTS idx_comps_rank    ON comps (season_id, avg_placement);
CREATE INDEX IF NOT EXISTS idx_comps_mode    ON comps (season_id, mode);

-- 埋点事件：前端 /api/track 批量写入，按 (name, created_at) 聚合做漏斗
CREATE TABLE IF NOT EXISTS events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    name       TEXT NOT NULL,
    session_id TEXT,
    props_json TEXT,
    source     TEXT DEFAULT 'web'
);

CREATE INDEX IF NOT EXISTS idx_events_name_time ON events (name, created_at);
