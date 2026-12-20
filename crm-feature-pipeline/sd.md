# 系统设计 · 每天 200 GB 的 CRM 事件实时特征流水线（假设场景）

> 这是一道**假设场景**的系统设计题，所有数字都是面试里口头说出来的假设，不是任何公司的生产数据。
> 用法：面试官问「pipeline 多大、补算多久、怎么扩」时，用「In this design I'm assuming…」开头，把下面的推算当场讲出来。
> 结构严格按 HelloInterview 六步：Requirements → Core Entities → API → Data Flow → High-Level Design → Deep Dives，六步之后才是数字卡和追问。

---

## Step 1 · Requirements

### Beat 1.1 · Clarify the workload
**Say:**
Let me make sure I understand the problem. We're a B2B CRM product. Our customers' users send emails, book meetings, update deals and visit web pages, and each of those actions becomes an activity event. A recommendation service, for example "which contact should this sales rep call next", needs fresh per-contact features computed from those events. A training pipeline needs the same features historically. So I'm designing the path from raw activity events to features that are both served online and stored offline. Is that right? I'll also assume events come from many internal producer services, not one.
**中文讲解：** 先复述题目：CRM 里的邮件、会议、商机更新、网页访问都会变成 activity event。推荐服务要按联系人（contact）实时拿特征，训练要拿同样的历史特征。我要设计的就是从原始事件到「线上能查、线下能训」的特征这一段。

### Beat 1.2 · Top three functional requirements
**Say:**
I'll keep three functional requirements. One, ingest activity events from many producers and land a clean, deduplicated copy. Two, compute per-contact features continuously, like email opens in the last seven days, days since the last meeting, and deal stage changes, and serve the latest values with low latency. Three, recompute features for any past date range, which is a backfill, when we fix a bug or add a new feature, and produce point-in-time-correct training data.
**中文讲解：** 功能需求只留三条：①摄取并落一份去重后的干净数据；②持续算每个联系人的特征，并低延迟提供最新值；③能对任意历史时间段重算（backfill），并产出按时间点正确的训练数据。

### Beat 1.3 · Out of scope
**Say:**
Out of scope: the recommendation model itself and its training, the producers' own databases, and the UI. I'm also not building a general-purpose feature store product for the whole company. This pipeline owns one feature family, activity features, though the design could be generalized later.
**中文讲解：** 不做：推荐模型和训练本身、上游业务库、界面、全公司通用的 feature store。只负责 activity 这一类特征。

### Beat 1.4 · Non-functional requirements
**Say:**
For non-functional requirements, I'll state numbers as assumptions. Freshness: an event should be reflected in online features within two minutes at p95. Correctness: each event counted exactly once in the features, even with producer retries and pipeline restarts. Scale: around 200 gigabytes of raw events a day, with about 100 days of history, so roughly 20 terabytes. Backfill: a one-week recompute should finish in about an hour, without hurting live freshness. And consistency: the offline training features must match what was served online.
**中文讲解：** 非功能需求五条，数字都是假设：新鲜度 p95 两分钟内；正确性，每条事件只算一次；规模，每天约 200 GB 原始数据、保留约 100 天也就是约 20 TB；补算一周约一小时、不影响实时；线上线下特征一致。后面每个 deep dive 对应其中一条。

### Beat 1.5 · The estimates that change the design
**Say:**
I'll only do the math that changes decisions. At 200 gigabytes a day and about 2 kilobytes per event, that's 100 million events a day, about 1,200 events per second on average. If peak is five times average, that's about 5,800 events per second, or roughly 12 megabytes per second. That's modest for Kafka, so throughput isn't the hard part. The harder parts are exactly-once counting, skew from very active contacts, and backfills. The backfill math does matter: one week is 1.4 terabytes, and at an effective 500 megabytes per second that's about 47 minutes. That tells me a backfill needs its own batch job with around 20 workers, not the streaming job.
**中文讲解：** 只算会改变设计的数。200 GB ÷ 2 KB = 1 亿条/天，平均约 1,200 条/秒，峰值按 5 倍约 5,800 条/秒、约 12 MB/秒。这个量 Kafka 毫无压力，难点不在吞吐，而在只算一次、热点联系人造成的倾斜，以及补算。补算一周是 1.4 TB，按每秒 500 MB 算约 47 分钟，所以补算必须是单独的批处理作业，大约 20 个 worker，不能塞进实时作业里。

---

## Step 2 · Core Entities

### Beat 2.1 · Core entities
**Say:**
Core entities, names only for now: Activity event, the raw fact. Contact, the entity we compute features for. Tenant, the customer account a contact belongs to. Feature definition, which says how a feature is computed and its version. Feature value, one value for a contact, feature and point in time. And Backfill run, one recomputation over a date range.
**中文讲解：** 实体只报名字：Activity event、Contact、Tenant、Feature definition（带版本）、Feature value、Backfill run。字段等到落库时再补。

---

## Step 3 · API / System Interface

### Beat 3.1 · Producer contract and read API
**Say:**
There are three interfaces. First, the producer contract: every producer publishes to a Kafka topic with a schema registered in a schema registry. Every event carries an event ID, a tenant ID, a contact ID, an event type, an event time, and a payload. The event ID is what makes deduplication possible. Second, the read API for online serving: GetFeatures takes a tenant ID, a list of contact IDs and feature names, and returns values plus the timestamp each value was computed. Third, an offline call: GetTrainingFeatures takes a list of contacts with label timestamps and returns feature values as of each timestamp.
**中文讲解：** 三个接口：①生产者契约，事件必须带 event_id、tenant_id、contact_id、类型、事件时间，schema 在 registry 里登记，event_id 是去重的关键；②线上 GetFeatures，返回值和计算时间；③线下 GetTrainingFeatures，按每条标签的时间点返回当时的特征。

### Beat 3.2 · Backfill control
**Say:**
And one operational interface: StartBackfill takes a feature version, a date range and an idempotency key, and returns a run ID. GetBackfill returns per-partition progress and validation results. Making it an API, rather than someone running a script by hand, is what lets us make it safe to rerun.
**中文讲解：** 还有一个运维接口：StartBackfill 带特征版本、时间范围和幂等键。做成接口而不是手跑脚本，才能保证重跑安全。

---

## Step 4 · Data Flow

### Beat 4.1 · One event, end to end
**Say:**
One event, end to end. A sales rep opens an email. The email service publishes an event to Kafka, keyed by contact ID. A streaming Beam job on Dataflow reads it, validates it against the schema, drops duplicates by event ID, and enriches it with tenant config. It then updates windowed aggregates for that contact and writes the new feature values to the online store. In parallel, a second path archives the clean events to GCS as Parquet, partitioned by event date. The archive is the source for training data and backfills.
**中文讲解：** 走一遍：销售打开邮件 → 邮件服务按 contact_id 发到 Kafka → Dataflow 上的 Beam 流作业校验 schema、按 event_id 去重、补租户配置 → 更新该联系人的窗口聚合 → 写线上特征库。同时另一路把干净事件按日期分区存成 GCS 上的 Parquet，这份存档是训练和补算的来源。

---

## Step 5 · High-Level Design

### Beat 5.1 · Ingestion (requirement 1)
**Say:**
For ingestion, the bad option is producers writing directly into a database or the feature store. Every producer then needs to know our schema, and we can't replay anything. A good option is Kafka as the ingestion buffer. The great option is Kafka with a schema registry, an event ID required by the contract, and seven days of retention, so we can replay the last week if the streaming job has a bug. Seven days of raw data is about 1.4 terabytes, roughly 4 terabytes with three replicas before compression, which is very manageable. For partitioning, I'd key by contact ID, not tenant ID. Tenant ID looks natural, but one large enterprise tenant would become a hot partition. Contact ID still keeps every contact's events in order, which is all the features need.
**中文讲解：** 摄取三档。差：生产者直接写库，没法重放。好：Kafka 做缓冲。最好：Kafka + schema registry + 强制 event_id + 保留 7 天，作业出 bug 能重放一周（7 天原始约 1.4 TB，三副本未压缩约 4 TB）。分区键用 contact_id 而不是 tenant_id：按租户分，大客户会把一个分区打爆；按联系人分，同一联系人的事件仍然有序，特征只需要这个。

### Beat 5.2 · Partition count
**Say:**
On partition count: peak is about 5,800 events per second. If one consumer thread can comfortably process around a thousand enriched events per second, six partitions would cover peak. But I want headroom for catching up after an outage and for growth, and partitions are hard to add later because adding them changes which partition a key lands on. So I'd start with 48. That gives about 8x peak headroom, and 48 divides evenly across many worker counts.
**中文讲解：** 分区数：峰值约 5,800 条/秒，单个消费线程假设每秒处理约 1,000 条，6 个分区就够峰值。但要留追赶积压和增长的余量，而且分区以后不好加（一加，key 落到哪个分区就变了），所以起步 48 个，约 8 倍余量，也方便均分给不同数量的 worker。

### Beat 5.3 · Streaming feature computation (requirement 2)
**Say:**
For feature computation, the bad option is a nightly batch job, which gives day-old features. A good option is a streaming job that recomputes a contact's features from scratch on every event, which is correct but reads too much history. The great option is incremental: Beam keeps per-contact state, sliding windows on event time for things like opens in the last seven days, and a combine function so only partial aggregates move across the network. Each update touches only the affected contact. I'd write the latest values to a low-latency key-value store like Bigtable or Redis, keyed by tenant and contact. With an assumed 50 million active contacts and around 500 bytes of features each, that's about 25 gigabytes, which is small.
**中文讲解：** 特征计算三档。差：每晚批量，特征晚一天。好：每来一条就从头重算该联系人，正确但读太多历史。最好：增量——Beam 按联系人维护状态，基于事件时间的滑动窗口（比如近 7 天打开次数），用 combine 只在网络上传部分聚合，每条事件只更新受影响的那个联系人。最新值写进 Bigtable 或 Redis，按 tenant+contact 查。假设 5,000 万活跃联系人、每人约 500 字节，总共约 25 GB，很小。

### Beat 5.4 · Offline storage and backfill (requirement 3)
**Say:**
For history, the archive path writes clean events to GCS as Parquet, partitioned by event date and sorted by tenant. Twenty terabytes of raw data compresses to roughly 4 to 5 terabytes of Parquet, assuming four to five times compression. For analysis I'd load it into a native BigQuery table partitioned by date and clustered by tenant and contact. An external table over GCS is fine for occasional queries, but native tables are much faster for repeated ones. Backfills reuse the same Beam transforms in batch mode, reading from GCS instead of Kafka. That one codebase is what keeps online and offline features consistent.
**中文讲解：** 历史数据：干净事件按日期分区、租户排序存成 Parquet。20 TB 原始按 4–5 倍压缩约 4–5 TB。分析用 BigQuery 原生表（按日期分区、按租户和联系人聚簇）；GCS 外部表适合偶尔查，常查要原生表。补算复用同一套 Beam 变换，只是改成批模式、从 GCS 读。同一份代码就是线上线下一致的保证。

---

## Step 6 · Deep Dives

### Beat 6.1 · Exactly-once counting (correctness)
**Say:**
Duplicates come from two places: producers retrying, and our pipeline restarting. For producer retries, I deduplicate on event ID with keyed state that expires after, say, 24 hours, which covers realistic retry windows. For pipeline restarts, Dataflow checkpoints state and its Kafka offsets together, so a restart doesn't double-count. The last piece is the sink: writes to the online store are upserts keyed by tenant, contact and feature. Writing the same value twice is harmless. That's what idempotent means here: running the same step twice leaves the same result.
**中文讲解：** 重复有两个来源：生产者重试、我们自己的作业重启。前者靠 event_id 去重，状态 24 小时过期；后者靠 Dataflow 把状态和 Kafka offset 一起做检查点。最后写库用按 tenant+contact+feature 的 upsert，写两次结果一样，这就是幂等。

### Beat 6.2 · Freshness and late data (freshness)
**Say:**
To hit two minutes at p95, I measure three things separately, because each points to a different bottleneck: Kafka consumer lag, watermark age, which tells me event-time freshness, and online-store write latency. Late events, like a mobile client that was offline, are handled with event-time windows and allowed lateness of about an hour. Anything later than that is still archived to GCS, and the nightly correction job fixes those features. So we don't block freshness waiting for stragglers.
**中文讲解：** 两分钟要分开量三件事：消费延迟、watermark 落后多少（事件时间新鲜度）、写库延迟，各自对应不同瓶颈。迟到事件用事件时间窗口加约 1 小时的 allowed lateness；更晚的照样进 GCS，由夜间修正作业补，不为了等迟到的拖慢新鲜度。

### Beat 6.3 · Skew and hot keys (scale)
**Say:**
Skew is the real scaling risk. A few contacts, often bots or shared inboxes, can generate thousands of times more events than normal. Then one worker grinds while the rest sit idle, which is the long tail where the last 10 percent takes longer than the first 90. My fixes, in order: filter known bot traffic early; use combiners with hot-key fanout, so a hot key's partial sums are spread across workers before the final merge; cap per-contact state; and in batch backfills, rely on Dataflow's dynamic work rebalancing and split very large files.
**中文讲解：** 倾斜是真正的扩展风险：少数联系人（机器人、共享邮箱）事件量是正常的几千倍，一个 worker 累死、其他闲着，最后 10% 比前 90% 还慢。按顺序处理：尽早过滤机器人流量；combine 开 hot key fanout，先在多个 worker 上部分求和再合并；限制单个联系人的状态大小；批量补算靠 Dataflow 动态再平衡，大文件切开。

### Beat 6.4 · Backfill without hurting live traffic (backfill)
**Say:**
A backfill has to answer three questions: how big, how long, and how downstream finds out. Size: I identify only the affected date range and partitions. One week is 1.4 terabytes, a month is 6. Time: at 500 megabytes per second, about 20 workers if each manages roughly 25 megabytes per second, a week takes about 47 minutes and a month about 3.3 hours. Isolation: it runs as a separate batch job with its own quota, and writes to a new versioned feature table, not the live one. Downstream: after validating counts and feature distributions against the old version, we flip a pointer to the new version and notify consumers. If validation fails, we just don't flip, so a rollback is free.
**中文讲解：** 补算这题本身是三问合一：多大、多久、下游怎么知道。先复述再逐条答。规模：只补受影响的日期分区，一周 1.4 TB、一个月 6 TB。时间：每秒 500 MB（约 20 个 worker，每个约 25 MB/秒），一周约 47 分钟、一个月约 3.3 小时。隔离：单独批作业、单独配额，写进新版本的特征表，不碰线上表。下游：核对条数和特征分布后切换版本指针并通知；校验不过就不切，回滚零成本。

### Beat 6.5 · Online and offline consistency (consistency)
**Say:**
Training-serving skew usually comes from two different code paths. Here, streaming and batch share the same Beam transforms. Training data uses a point-in-time join: for each label at time T, we take the feature values as of T, never after, so the model doesn't learn from the future. And I'd sample a small percentage of online reads, log what was served, and compare it against the offline recomputation daily. The mismatch rate becomes a monitored metric.
**中文讲解：** 线上线下不一致通常是两套代码。这里流批共用一套变换；训练数据按时间点 join，只取标签时刻 T 之前的特征，不偷看未来；再抽样记录线上实际返回值，每天和线下重算比对，不一致率作为监控指标。

### Beat 6.6 · Final design and level expectations
**Say:**
To sum up: producers write to Kafka with a schema and an event ID, partitioned by contact. One Beam codebase runs in streaming mode to keep online features fresh within two minutes, and in batch mode over Parquet in GCS for backfills and training data. Correctness comes from event-ID dedup, checkpointed state and idempotent upserts. Scale risk comes from skew, not volume. A mid-level answer gets the pipeline shape right. A senior answer should cover dedup, late data, skew and safe backfills. A staff answer adds versioned feature rollout, skew monitoring, and cost.
**中文讲解：** 收尾：Kafka（schema + event_id、按联系人分区）→ 同一套 Beam 代码，流模式保两分钟新鲜度，批模式读 GCS Parquet 做补算和训练数据；正确性靠去重 + 检查点 + 幂等写；扩展风险在倾斜不在数据量。中级讲对整体形状，高级讲去重、迟到、倾斜、安全补算，staff 再讲特征版本发布、一致性监控和成本。

---

## 数字卡（全部是假设，推算过程要能当场讲）

| 项 | 数字 | 怎么来的 |
|---|---|---|
| 每日原始数据 | 200 GB | 假设 |
| 单条事件 | 约 2 KB | 假设 |
| 每日事件数 | 1 亿 | 200 GB ÷ 2 KB |
| 平均写入 | 约 1,157 条/秒，约 2.3 MB/秒 | 1 亿 ÷ 86,400 |
| 峰值写入 | 约 5,800 条/秒，约 12 MB/秒 | 平均 × 5（假设） |
| 历史数据 | 约 20 TB 原始，Parquet 约 4–5 TB | 100 天 × 200 GB；压缩比按 4–5 倍假设 |
| Kafka 保留 7 天 | 1.4 TB，三副本约 4.2 TB（未压缩） | 7 × 200 GB × 3 |
| Kafka 分区 | 48 | 峰值 ÷ 每线程约 1,000 条/秒 ≈ 6，留约 8 倍余量 |
| 线上特征库 | 约 25 GB | 5,000 万联系人 × 约 500 B（假设） |
| 补算吞吐 | 500 MB/秒 ≈ 20 worker | 每个 worker 约 25 MB/秒（假设） |
| 补算 1 天 / 7 天 / 30 天 / 全量 | 约 7 分钟 / 47 分钟 / 3.3 小时 / 11 小时 | 0.2 / 1.4 / 6 / 20 TB ÷ 500 MB/秒 |
| 新鲜度目标 | p95 < 2 分钟 | 假设的需求 |

**要注意：**线上推理的 QPS（读特征的请求数）和 Kafka 写入的事件数是两个不同的数，不要混着说。理论耗时只算了读和算，实际还要加 shuffle、倾斜、worker 启动、写库和重试，口头上说「理论值约 47 分钟，实际我会按 1.5–2 倍预留」。

---

## 8 个追问（30 秒版）

**1. Your Dataflow workers get OOM-killed during a backfill. What do you do?**
First check what's big. If it's a large side input, switch it to a join. If one hot key's state is huge, add hot-key fanout or cap it. Then reduce threads per worker so fewer large elements sit in memory at once, or move to high-memory machines. Last, process large objects in smaller batches.
> 中文：先看是什么占内存：大 side input 改 join；热点 key 状态太大就 fanout 或设上限；减少每个 worker 的线程数，或换高内存机型；大对象分批处理。

**2. The job is 90% done in 5 hours but the last 10% takes 10 more, on one or two workers. Why, and what's the fix?**
That's skew, a straggler. A few keys or files hold most of the work. Dynamic work rebalancing helps for splittable input. For hot keys, use fanout or salting, then merge. Split very large files, and add a Reshuffle after the read so work spreads evenly.
> 中文：这是倾斜导致的拖尾。可切分的输入靠动态再平衡；热点 key 用 fanout 或加盐再合并；大文件切开；读完加一步 Reshuffle 打散。

**3. How do new files get picked up for the archive or a backfill?**
I don't scan the bucket with a glob. The archive job writes each partition with a success marker and appends to a manifest table. Backfills read the manifest for the date range, and record which partitions they've finished, so a rerun skips completed ones.
> 中文：不靠 glob 扫桶。存档作业每个分区写完打成功标记、登记到 manifest 表；补算按 manifest 读，并记录完成了哪些分区，重跑自动跳过。

**4. Define "feature" in one sentence.**
A feature is a measurable input to a model computed from raw data. For example, "number of emails this contact opened in the last seven days, as of time T."
> 中文：特征就是从原始数据算出来、喂给模型的可量化输入，例如「截至时间 T，该联系人近 7 天打开邮件次数」。

**5. Why Parquet?**
It's columnar, so a query reads only the columns it needs. It compresses well because similar values sit together, and it stores the schema and per-column statistics, so engines can skip whole row groups.
> 中文：列式存储只读需要的列；同列数据放一起压缩好；自带 schema 和列统计，能跳过整块数据。

**6. Would you just query the Parquet in GCS from BigQuery?**
For occasional analysis, an external or BigLake table is fine. For repeated queries I'd load a native table partitioned by date and clustered by tenant and contact. It's faster and cheaper per query, and for dashboards I'd add materialized views.
> 中文：偶尔查用外部表或 BigLake；常查导成原生表（按日期分区、按租户和联系人聚簇），快且便宜；看板再加物化视图。

**7. Why not partition Kafka by tenant ID?**
Because tenant sizes are very uneven. One enterprise tenant would overload a single partition and its consumer. Features are per contact, so contact ID keeps the ordering we need and spreads load evenly.
> 中文：租户大小差太多，大客户会压垮一个分区。特征是按联系人算的，按 contact_id 分既保住所需的顺序，又均匀。

**8. A bug inflated a feature for the last 30 days. Walk me through the fix.**
Let me restate: what to recompute, how long it takes, and how downstream finds out. Stop the bad logic and ship the fix. Backfill only those 30 days, about 6 terabytes or roughly 3.3 hours at 500 megabytes per second, into a new feature version. Validate counts and distributions, flip the version pointer, refresh the latest online values at a limited write rate, and tell the model owners which training sets were affected.
> 中文：先复述三问：重算什么、多久、下游怎么知道。修代码 → 只补这 30 天（约 6 TB，按每秒 500 MB 约 3.3 小时）写成新版本 → 校验条数和分布 → 切换版本指针 → 限速刷新线上最新值 → 通知模型方哪些训练集受影响。
