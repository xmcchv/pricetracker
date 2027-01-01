# PriceTracker 推进文档

> 基线版本：v1.1.2（2027-01-01）
> 说明：按影响排序，已完成项标注实现位置；后续迭代按 P0 → P1 → P2 → P3 推进。

## P0：稳定性与数据正确性（本轮落地）

- [x] **本机数据库分片存储，规避 AsyncStorage 单条 2MB 限制**
  - 实现：`app/src/local/engine.ts`
  - 主 key `pricetracker_local_db_v1` 只保存商品 / 价格项 / 序号 / meta 等小数据；
  - 每个价格项的历史点单独保存到 `pricetracker_points_v1:<itemId>`；
  - 刷新时只重写发生变化的 item 分片，不再全量序列化整个数据库；
  - 启动时自动识别旧版单 key 全量库并迁移为分片格式（迁移后覆盖旧主 key，删除旧内嵌 `points`）；
  - 删除价格项 / 商品时同步移除对应分片；写入失败自动把 dirty 标记放回队列重试。
  - 已验证：旧库迁移、刷新落盘、重启重载、删除清理、新增价格点均通过本地 Node 模拟测试。

- [x] **删除最后一个链接不再连带删除整个商品 / 嵌入详情页状态错乱**
  - 实现：`app/src/local/engine.ts` `deleteItem`
  - 删除价格项只删除该价格项及其历史，保留商品本体；比价列表回到空态并提示「+ 添加第一个链接」；
  - 删除整个商品仍走商品页顶部「删除」按钮（带二次确认）。

- [x] **编辑页支持修改店铺名 / 原链接并写回 `params`**
  - 实现：`app/src/screens/AddItemScreen.tsx`
  - 多链接比价价格项在编辑页显示「店铺 / 渠道名称」「原链接 URL」，保存时同步更新 `name / params.shop / params.url`（手动/网页源同时更新 `source_ref`）；
  - 京东/淘宝自动抓价仍按已识别的 SKU / 商品 ID 执行，修改链接只影响「打开」跳转地址（界面已说明）。

- [x] **K 线不再使用降采样后的折线数据推算**
  - 实现：`app/src/local/engine.ts` `buildDailyCandles` + `HistoryResponse.candles`；`app/src/screens/DetailScreen.tsx`
  - `api.history` 直接基于未降采样的原始价格点按自然日聚合日 K（单日多点为 开=首/收=末/高=最高/低=最低；单点为 开=前收、高低=当日记录极值）；
  - 基础金价仍优先使用金投网/同花顺真实日 K（开/高/低/收，2006 年至今），加载前或失败时回退到 `candles`；
  - 金条 / 首饰金 / 普通商品的 K 线切换后使用完整日 K 数据，长区间由图表自动合并为周 / 月。

## P1：数据源与刷新体验（本轮落地）

- [x] **分时行情节流与重试**
  - 实现：`app/src/local/collectors.ts`、`app/src/screens/DetailScreen.tsx`
  - 新增 `httpGetTextWithRetry`（分时行情最多 3 次、报价/日K 2 次、指数退避 350ms 起），银行金条长历史分页请求也带重试；
  - 新增 `isGoldMarketOpen()`（北京时间，含日盘 09:00-11:30 / 13:30-15:30 与夜盘 20:00-次日 02:30）；
  - 分时刷新改为递归定时：盘中每 30 秒、休市降频到每 5 分钟；监听 `AppState`，切到后台暂停轮询，回到前台立即刷新并恢复调度；
  - 休市/节假日源站用昨收填满分时模板（成交量全 0）时不再绘制伪分时曲线，只展示最近报价并提示休市；
  - 实时涨跌额/幅改为由「最新价 - 昨收」计算，避免源站偶发过期涨跌字段导致口径不一致。

- [x] **Python 开发后端补齐新接口与长历史源**
  - 实现：`backend/app/main.py`、`backend/app/collectors/gold_real.py`、`backend/app/gold_history.py`
  - 新增 `GET /api/items/{id}/gold-intraday`、`GET /api/items/{id}/gold-candles`、`POST /api/gold/backfill-bank-bars`；
  - 后端 `history` 同步返回 `candles`（未降采样日K）与 `coverage`；黄金默认角色改为 `base`、商品列表按最低价选 primary、删除价格项保留商品本体，与手机端一致；
  - 银行金条回填改用金投网/同花顺长历史（失败回退 t-goldream），并支持只补银行金条。

- [x] **实时价与历史 hero 统一口径**
  - 实现：`app/src/local/engine.ts`、`app/src/screens/DetailScreen.tsx`、`backend/app/main.py`
  - 基础金价 30 分钟自动刷新落库优先使用与分时卡片一致的金投网/同花顺实时报价（失败回退新浪）；
  - 同一分钟内或当日同价已记录时不再重复落点（提示「当前价未变，未重复记录」）；
  - 基础金价详情页顶部 hero 现价与涨跌改为实时报价（展示「今日涨跌 · 区间涨跌」），与分时卡片一致。

- [x] **升级补拉只跑银行金条**
  - 实现：`app/src/local/engine.ts` `backfillBankBarsInternal` / `runBankBackfillOnly`
  - 首次安装仍走完整黄金回填；老用户 `barHistoryV2Done` 升级补拉只请求 4 家银行金条，不再重跑上金所多页与首饰金。

- [x] **长历史覆盖说明与缺口标注**
  - 实现：`app/src/screens/DetailScreen.tsx`、`HistoryResponse.coverage`
  - 详情页图表卡下方显示「数据覆盖：起始日期 ~ 结束日期（共 N 条真实记录）」；
  - 金条页明确说明：建行/工行/中行可回溯至 2016-04，招行公开历史源从 2025-06 开始，2020-01-03 ~ 2020-04-02 源站无报价属正常断层。

## P2：界面与交互细节（本轮落地）

- [x] **历史区间增加 3 年 / 5 年档并记住上次选择**
  - 实现：`app/src/screens/DetailScreen.tsx`
  - 区间档位新增「3年」「5年」；上次选择的区间存入 `pricetracker_chart_range_v1`，下次打开详情页自动恢复；
  - 首次查看金条页且无历史偏好时默认展示 5 年长区间（其余品类保持默认 1 年）。
- [x] **首页黄金卡片口径统一**
  - 实现：`app/src/screens/HomeScreen.tsx`、`engine.ts`、`backend/app/main.py`
  - 黄金卡片主价改为「基础金价」并展示当前最低基础金价品种；下方两格分别为「首饰金价格」「金条价格」，点击卡片主体与「基础金价」一致。
- [x] **多链接比价增强**
  - 实现：`app/src/screens/ProductScreen.tsx`、`app/src/screens/AddItemScreen.tsx`
  - 新增「多链接同图走势对比」，一键把当前比价列表的链接送去多维对比页同图叠加；
  - 新增排序：价格 / 比最低贵、7日涨跌（跌得多在前）、最近更新；
  - 新增「运费 / 券后调整（元）」字段（正数加价/运费，负数券后优惠），列表按调整后的到手价排序与标注；
  - 添加链接时做重复检测（同 URL / 京东 SKU / 淘宝商品 ID / 自动源标识）；
  - 「刷新可抓取链接」改为 3 并发并显示 `x/y` 进度。
- [x] **K 线与分时细节**
  - 记住「折线 / K线」偏好（`pricetracker_chart_mode_v1`）；
  - 分时图底部新增成交量柱。

## P3：工程化（本轮落地）

- [x] **CI 增加类型检查与单元测试**
  - `.github/workflows/build-app.yml` 在 `npm ci` 后增加 `npx tsc --noEmit` 与 `npm test`；
  - 新增 `app/tsconfig.test.json` 与 `app/tests/engine.test.js`（Node 内置 test runner），覆盖平台识别、黄金交易时段判断、旧库迁移分片与重启恢复、删除价格项保留商品、日K聚合、商品最低价 primary 等。
- [x] **清理无用代码**
  - 移除 `DetailScreen` 未使用的 `lineColor`、`formatDateShort` 导入与 `toggleCompare` 解构。
- [x] **数据库体积 / 点数观测入口**
  - `localApi.storageStats()` / `GET /api/storage-stats` 返回总点数、总字节数及每个价格项的分片大小；
  - 首页副标题展示「N 条 / X.XX MB」本机数据占用。
