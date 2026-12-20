# 系统设计 · 多模态 ML 数据平台
## Step 1 · Requirements
### Beat 1.1 · Clarify users and workload shape
**Say:**
Before I draw anything, I want to pin down who this is for and what shape the work takes. My understanding is that several internal ML teams each bring a dataset and a model, and they want results landed somewhere they can query. Is the work mostly batch, like running a model over an existing corpus, or do new files need results within minutes of landing? And do the teams bring their own model code, or pick from a shared catalog? I'll assume mostly batch, plus an incremental path for new arrivals measured in hours, not seconds. I'll also assume teams bring their own containerized model, and the platform owns everything around it.
**中文讲解：** 开场先问清两件事。第一，是批处理为主，还是要分钟级出结果。第二，模型代码是团队自己带，还是平台提供。我这里假设批处理加小时级增量，模型由团队用容器带进来，平台管模型以外的所有东西。

### Beat 1.2 · Top three functional requirements
**Say:**
Given that, I'd keep three functional requirements. One, ingest and catalog: the platform discovers video, images, audio and structured metadata from file systems, cloud buckets and databases, and gives every asset a stable identity. Two, transform and infer: a team declares preprocessing steps and a model, and the platform runs them over a dataset snapshot, either as a full backfill or incrementally on new assets. Three, deliver: results land in object storage for heavy outputs like embeddings and masks, in a data lake table for analysis, and in a database when a team needs fast lookups by asset. Each output row must say which input, code and model produced it.
**中文讲解：** 功能需求只留三条。第一，摄取并编目，每个 asset 有稳定身份。第二，按团队声明的预处理和模型跑推理，支持全量 backfill 和增量。第三，结果交付到对象存储、数据湖和数据库，每一行都能追到输入、代码和模型版本。

### Beat 1.3 · Explicitly out of scope
**Say:**
Just as important is what I'm leaving out. Model training and hyperparameter search are out. We produce inputs and inference outputs, and training jobs consume them. Online serving with millisecond latency is out, because that's a different system with different failure modes. Labeling tools and human review screens are out. I'm also not building a general feature store, although the lake tables could feed one later. Finally, I won't design the model internals. The platform treats a model as a container with a known input and output contract. If any of these turn out to be in scope, the API layer is where I'd expect to extend first.
**中文讲解：** 明确不做的：训练、毫秒级在线服务、标注工具、通用 feature store、模型内部结构。平台把模型当成一个有输入输出契约的容器。范围先说清楚，后面就不会被拖去讲不相关的东西。

### Beat 1.4 · Non-functional requirements
**Say:**
For non-functional requirements I'll state numbers as assumptions, so correct me if they're off. First, correctness: reruns and backfills must be idempotent, so every asset and model version pair appears exactly once in each sink. Second, throughput: assume a corpus of a few hundred million assets, tens of millions of new ones a day, and a backfill of 100 million videos finishing in about three days, with GPU utilization above 70 percent. Third, quality and lineage: bad inputs are quarantined rather than crashing a run, and every output is traceable. Fourth, cost: never pay twice to decode or infer the same content. Fifth, isolation: one team's job can't starve another, and a new team onboards in about a day.
**中文讲解：** 非功能需求五条，数字都是假设。正确性，重跑和 backfill 幂等。吞吐，几亿 asset，GPU 利用率七成以上。质量和血缘，坏文件隔离不崩。成本，同一内容不重复花钱。隔离，一个团队不能饿死别人，新团队一天上线。后面每条对应一个 deep dive。

### Beat 1.5 · The one estimate that changes the design
**Say:**
I'll skip most of the back-of-envelope math, except one estimate that actually changes the design. Decoding video and resampling audio is CPU work, and it can easily take more wall-clock time than the model itself. If decode runs inside the GPU worker, the GPU sits idle while the CPU unpacks frames, and we pay GPU prices for CPU work. So the rough math says CPU preprocessing and GPU inference should be separate stages that scale independently, with a buffer between them. Everything else, like total storage size, I'd only compute if it forced a choice between formats or regions.
**中文讲解：** 粗算只算一个会改变设计的数。视频解码和音频重采样是 CPU 活，往往比模型本身还慢。放在 GPU worker 里，GPU 就在干等，还按 GPU 的价钱付 CPU 的活。所以 CPU 预处理和 GPU 推理要拆成两段，各自扩容，中间放缓冲。

## Step 2 · Core Entities
### Beat 2.1 · Core entities
**Say:**
Here are the core entities, names only, and I'll add fields as the design needs them. Asset, a single video, image or audio file, or a structured record. Source, where assets come from. Snapshot, an immutable list of assets at a point in time. Pipeline spec, a team's declared preprocessing, model and sinks. Model version. Run, one execution of a spec over a snapshot. Shard, the unit of work inside a run. Result, one output row per asset and model version. Lineage edge, linking a result to its inputs. And Tenant, the team that owns specs, quotas and costs. Snapshot and Shard will carry most of the correctness story later.
**中文讲解：** 核心实体只报名字：Asset、Source、Snapshot、Pipeline spec、Model version、Run、Shard、Result、Lineage edge、Tenant。这一步只报名字，字段留到后面用的时候再加。Snapshot 和 Shard 这两个最关键，后面的幂等、重跑和 backfill 都靠它们。

## Step 3 · API / System Interface
### Beat 3.1 · Control-plane calls
**Say:**
The system interface is mostly a control plane, because teams don't call it per asset. CreatePipeline takes a spec: sources, preprocessing image, model image and version, sinks, schedule and a team identifier. StartRun takes a pipeline ID, either a snapshot ID or a time range for backfills, and an idempotency key, so a double click or a retried script never launches two runs. GetRun returns status, per-shard progress, quarantined counts and cost so far. GetLineage takes an asset ID or a result row and returns the inputs, code and model behind it. All of this is exposed as a CLI and a small Python SDK, because that's where teams actually live.
**中文讲解：** 接口是控制面，不是按 asset 调用。CreatePipeline 交 spec。StartRun 带 snapshot 或时间范围，还要带 idempotency key，重复点击不会起两次。GetRun 看进度、隔离数和成本。GetLineage 查一行结果从哪来。外面包一层 CLI 和 Python SDK。

### Beat 3.2 · The contract for team code
**Say:**
The second interface is the contract for team code, and honestly it matters more than the control-plane calls. A team ships a container that implements two functions. A setup function loads the model once per worker. A process function takes a batch of decoded inputs and returns a batch of rows matching a declared output schema. The platform owns reading, decoding, batching, retries, writing and lineage. The team's code never touches a sink directly. That boundary is what lets us guarantee idempotency and quality checks for every team, without reviewing every team's code line by line.
**中文讲解：** 更重要的是团队代码的契约。容器里实现两个函数：setup 每个 worker 加载一次模型；process 收一批解码好的输入，返回符合 schema 的一批行。读写、重试、血缘都归平台。团队代码不直接写 sink，平台才能统一保证幂等和质检。

## Step 4 · Data Flow
### Beat 4.1 · One asset, end to end
**Say:**
Let me walk one asset through the system. A new audio file lands in a bucket, and a notification puts an event on a queue. The catalog records it with a content hash as its identity. When a run starts, the planner freezes a snapshot and splits it into shards. A CPU stage decodes and resamples each shard and writes preprocessed tensors to a cache. GPU workers pick up shards, run the model, and write results to a staging area. A quality gate validates the staged results. Then a commit step publishes them atomically to the lake, the object store and the database, records lineage, and notifies the team.
**中文讲解：** 走一遍一个文件：落桶，事件进队列；catalog 用内容哈希记身份；起 run 时冻结 snapshot 切 shard；CPU 段解码重采样写缓存；GPU 段推理写 staging；质检门过一遍；最后原子提交到三个 sink，记血缘，通知团队。

## Step 5 · High-Level Design
### Beat 5.1 · Discovering assets from sources
**Say:**
Starting with the first requirement, ingest and catalog. The bad option is letting each team write its own copy scripts, which gives us no shared identity and no visibility. A good option is a scheduled scanner that lists each bucket and directory and diffs against what we've seen, but listing hundreds of millions of objects is slow and expensive. The great option combines both. Buckets emit object-change notifications to Pub/Sub, a managed message queue, so new files arrive in near real time. A nightly reconciliation scan catches anything the notifications missed. File systems get a scanner, and databases use change data capture, or CDC, so we read deltas instead of full tables.
**中文讲解：** 摄取三档。差的：每个团队自己写拷贝脚本，没有统一身份。好的：定时 list 做 diff，但几亿对象 list 又慢又贵。最好：桶的事件通知进 Pub/Sub 做实时，夜间对账扫描补漏；文件系统用扫描器，数据库用 CDC 只读增量。

### Beat 5.2 · Asset catalog and snapshots
**Say:**
Every discovered asset goes into an asset catalog. The bad choice is copying all raw media into a platform bucket. It doubles storage and creates a second source of truth. Good is referencing files in place by path. But paths change and files get overwritten, so the great choice references in place and keys each asset by a content hash, with path, size, media type, duration and source as metadata. On top of the catalog, a run never reads whatever happens to be in the bucket right now. It reads a snapshot manifest, an immutable list of asset IDs and hashes, stored in a table format like Iceberg. That makes every run reproducible.
**中文讲解：** catalog 三档。差的：把原始媒体全拷一份，存储翻倍还多一个真相源。好的：按路径引用。最好：原地引用加内容哈希做主键。run 只读冻结的 snapshot manifest，不读桶里当前有什么，所以每次运行都能复现。

### Beat 5.3 · Control plane and orchestration
**Say:**
For the second requirement, transform and infer, I need something that turns a spec into running work. Bad is one long script per team that does everything and restarts from zero on failure. Good is a hand-written Airflow DAG per team, but then every team's DAG drifts, and the platform team ends up maintaining dozens of them. Great is a control plane that takes the declarative spec and generates the workflow, on Airflow or Argo, from a shared template. The orchestrator handles scheduling and dependencies. Per-shard state lives in a run state database, not in the orchestrator, because a big backfill has hundreds of thousands of shards and orchestrators aren't built for that.
**中文讲解：** 编排三档。差的：一个团队一个大脚本，失败从头来。好的：每个团队手写 Airflow DAG，但会各自漂移。最好：控制面拿声明式 spec 从模板生成 workflow。shard 级状态放在单独的 run state DB，因为几十万个 shard，orchestrator 扛不住。

### Beat 5.4 · CPU preprocessing stage
**Say:**
Next is preprocessing, which is CPU heavy. Bad is decoding inside the GPU worker, for the reason I gave earlier. Good is a Spark job that decodes, samples video frames, resamples audio to one rate, and joins in the structured metadata, since Spark SQL is strong at those joins. Great keeps that Spark stage but writes its output as preprocessed shards to a cache in GCS, the cloud object store, keyed by content hash and preprocessing version. Beam on Dataflow is a fair alternative here, especially for a streaming path.
**中文讲解：** 预处理三档。差的：在 GPU worker 里解码。好的：Spark 解码、抽帧、统一采样率、join 结构化元数据。最好：同样用 Spark，但结果按内容哈希加预处理版本写进缓存。

### Beat 5.5 · GPU inference workers
**Say:**
Now inference. The bad version loads the model per item. Good is Spark with GPU executors and a pandas UDF, which works but ties GPU scaling to Spark's executor lifecycle. Great is a dedicated GPU worker pool on GKE, the managed Kubernetes service. The orchestrator pushes shard tasks onto a work queue. Workers lease a shard, load the model once from the model registry, batch the inputs, and write results. GPUs then scale on queue depth, independently of CPU.
**中文讲解：** 推理三档。差的：每条数据加载一次模型。好的：Spark 带 GPU executor。最好：GKE 上独立 GPU 池，从队列领 shard，按队列深度单独扩容。

### Beat 5.6 · Incremental path for new arrivals
**Say:**
One more choice inside the second requirement is how new arrivals get processed. Bad is a separate streaming system with its own code path, because then batch and incremental results drift apart. Good is a streaming job on Dataflow or Spark Structured Streaming, which gives low latency but adds checkpoint and watermark complexity we don't need for an hours-level target. Great is reusing the batch path on small snapshots. Every hour, or once enough new assets accumulate, the planner freezes a delta snapshot from the catalog and launches a normal run. One code path, one set of guarantees, and freshness is simply how often we cut snapshots.
**中文讲解：** 增量也有三档。差的：单独一套流式系统，批和增量结果会漂移。好的：流式作业，延迟低，但 checkpoint 和 watermark 的复杂度是小时级目标用不上的。最好：复用批处理，每小时冻结一个增量 snapshot 跑普通 run。一条代码路径，新鲜度就是切 snapshot 的频率。

### Beat 5.7 · Staging, quality gate and delivery
**Say:**
Third requirement, delivery. The bad option lets workers write straight into final tables, so a half-finished run is visible and a retry duplicates rows. Good is overwriting a whole partition at the end of a run, which is idempotent but coarse, and awkward for a database sink. Great is stage, validate, commit. Workers write to a staging path keyed by run and shard. A quality gate checks the staged output. Then one commit step publishes per sink: an atomic snapshot commit or a MERGE into the BigQuery or Iceberg lake table, a manifest pointer swap for heavy outputs in the results bucket, and keyed upserts into the serving database.
**中文讲解：** 交付三档。差的：worker 直接写终表，半截结果可见，重试会重复。好的：整分区覆盖，幂等但太粗，数据库不好做。最好：先写 staging，过质检门，再按 sink 提交：湖表用原子快照或 MERGE，对象存储换 manifest 指针，数据库按键 upsert。

### Beat 5.8 · Lineage and completion events
**Say:**
The last piece of delivery is telling people what happened. Every committed result carries the asset hash, snapshot ID, preprocessing version, model version and pipeline version. The commit step also writes lineage edges into a lineage store, so GetLineage is a lookup, not an investigation. Once the commit succeeds, the platform publishes a completion event with the run ID and row counts. Downstream teams subscribe to that instead of polling tables or guessing when data is ready. At this point all three functional requirements are covered end to end, and the deep dives are about making it correct, fast, cheap and safely shared.
**中文讲解：** 交付最后一步是告诉别人发生了什么。每行结果带资产哈希、snapshot、预处理版本、模型版本。提交时写血缘边，查血缘变成一次查询。提交成功发完成事件，下游订阅，不用轮询，也不用猜数据好没好。

## Step 6 · Deep Dives
### Beat 6.1 · Correctness: deterministic work units
**Say:**
The first deep dive maps to correctness. Exactly-once delivery across a queue, GPUs and three sinks isn't something I'd rely on. I'd aim for at-least-once execution with idempotent effects. That starts with deterministic work units. A shard ID is a hash of the snapshot ID, the shard's asset range and the pipeline version. Rerunning the same run produces the same shard IDs, and therefore the same staging paths. A worker that dies mid-shard just loses its lease, and the next worker overwrites the same staging path. Duplicate attempts can't produce duplicate rows, because there's nothing for them to append to.
**中文讲解：** 第一个 deep dive 对应正确性。跨队列、GPU 和三个 sink 的 exactly-once 不靠谱，目标是至少一次执行加幂等效果。shard ID 由 snapshot、资产范围和 pipeline 版本哈希出来，重跑得到同样的 ID 和同样的 staging 路径，重复执行没有地方追加。

### Beat 6.2 · Correctness: idempotent commits per sink
**Say:**
Then each sink gets an idempotent commit. In the lake, results are keyed by asset hash, model version and pipeline version, and the commit is a MERGE on that key, or an Iceberg snapshot that replaces the run's partition. In the database, it's an upsert on the same key with a version column, so a stale writer can't overwrite a newer result. In the object store, the run writes to its own prefix and a manifest pointer flips at the end. The run state database tracks each shard as pending, leased, staged or committed, and only the commit step moves a shard to committed.
**中文讲解：** 每个 sink 都要幂等提交。湖表按资产哈希加模型版本加 pipeline 版本做 MERGE；数据库按同一个键 upsert，带版本列防止旧写覆盖新写；对象存储写自己的前缀，最后换指针。shard 状态机记在 run state DB，只有提交步骤能把它标成 committed。

### Beat 6.3 · Correctness: backfills and recovery
**Say:**
Backfills are just runs over an older snapshot at lower priority, so they reuse every guarantee above. Before launching one, the planner diffs the snapshot against existing results and skips any asset and model version pair that's already committed. That makes a backfill resumable for free. Recovery after an outage is a single command: restart the run, and only shards not yet committed get scheduled again. This is the same idea applied at a larger scale.
**中文讲解：** backfill 就是在旧 snapshot 上跑一个低优先级 run，复用上面所有保证。起之前先 diff，已提交的跳过，所以天然可续跑。故障恢复一条命令，只重排没提交的 shard。

### Beat 6.4 · Throughput: keeping GPUs fed
**Say:**
The second deep dive maps to throughput and GPU utilization above 70 percent. The rule is that the GPU should never wait for data. Workers prefetch the next batch from the preprocessed cache while the current batch runs, so I/O overlaps compute. Batches are sized by GPU memory, not by a fixed count, and for audio and video I sort inputs by duration so padding doesn't waste most of a batch. Mixed precision and a compiled model help where the team's model allows it. I'd also watch CPU threads inside each worker. Too many decoder or math-library threads per process oversubscribe the cores and quietly starve the GPU.
**中文讲解：** 第二个 deep dive 对应吞吐，GPU 利用率七成以上。核心是 GPU 不等数据：预取下一批，让 IO 和计算重叠；按显存定 batch；音视频按时长排序减少 padding；能用混合精度就用。还要限每个进程的线程数，线程超发会悄悄饿死 GPU。

### Beat 6.5 · Throughput: scaling and preemption
**Say:**
For scale, GPU workers autoscale on queue depth and on the age of the oldest pending shard, not on CPU usage, which says nothing about GPU work. Backfills can run on spot or preemptible GPU nodes, because shard leases make preemption cheap. A lost node just means its shards return to the queue. Shards should be sized to finish in a few minutes, so a preemption wastes little work and stragglers don't hold up the run. The metrics I'd put on the dashboard are items per second per GPU, GPU utilization, queue age, and time from shard lease to commit. Together those four tell me which stage is the bottleneck.
**中文讲解：** 扩容看队列深度和最老 shard 的等待时间，不看 CPU。backfill 可以用 spot GPU，因为有租约，节点被抢只是 shard 回到队列。shard 切到几分钟能跑完，抢占损失小，也没有拖尾。面板四个指标：每卡吞吐、GPU 利用率、队列年龄、领取到提交的时长。

### Beat 6.6 · Quality: checks at every boundary
**Say:**
The third deep dive maps to data quality and lineage. Checks run at three boundaries. At ingest, I check that files decode, that durations and resolutions are sane, and that audio sample rates match what the model expects. A sample-rate mismatch doesn't crash anything. It just silently degrades embeddings, which is the worst kind of failure. At the gate, I check the schema, null rates, and the prediction distribution against the previous run. A model that suddenly predicts one class for everything is a failure, even if every row is valid. Bad inputs go to a quarantine table with the reason attached, so one corrupt file never fails a whole shard.
**中文讲解：** 第三个对应质量和血缘。三道关：摄取时查能不能解码、时长分辨率是否合理、采样率对不对，采样率错了不会崩，只会悄悄把 embedding 搞坏。质检门查 schema、空值率、预测分布和上一次比。坏文件进隔离表带原因，一个坏文件不拖垮整个 shard。

### Beat 6.7 · Quality: reconciliation and lineage in incidents
**Say:**
Quality also means accounting for every asset. At the end of each run the gate reconciles counts: assets in the snapshot must equal results committed plus assets quarantined. If that doesn't hold, the run doesn't commit, because silent loss is worse than a loud failure. Lineage is what makes incidents cheap. Say a team finds that one preprocessing version had a bug. One query over the lineage store lists every result it touched, across all three sinks. A targeted rerun with the fixed version replaces exactly those rows, and the commit keys guarantee nothing is duplicated. Without lineage, the safe answer would be rerunning everything.
**中文讲解：** 质量还要账能对上：snapshot 里的数量等于提交的加隔离的，对不上就不提交，静默丢数据比大声失败更糟。血缘让事故变便宜：查出坏的预处理版本，一次查询列出所有受影响的结果，定点重跑，提交键保证不重复。

### Beat 6.8 · Cost: never pay twice
**Say:**
The fourth deep dive maps to cost, and the rule is never pay twice for the same content. Because assets are keyed by content hash, a file copied into three buckets is decoded and inferred once. Because the preprocessing cache is keyed by hash and preprocessing version, a team trying a new model reuses decoded tensors instead of decoding video again. Because the planner skips committed pairs, reruns cost only what failed. Beyond that, backfills go on spot GPUs, the cache gets a lifecycle rule so old versions expire, and every resource carries a team label, so GetRun can show cost per run and per team.
**中文讲解：** 第四个对应成本，原则是同一内容不付两次钱。内容哈希去重，同一文件只算一次；缓存按哈希加预处理版本，换模型不用重新解码；已提交的跳过，重跑只付失败的部分。再加 spot GPU、缓存生命周期、按团队打标签算成本。

### Beat 6.9 · Isolation: namespaces, quotas and priority
**Say:**
The fifth deep dive maps to multi-team isolation. Each team gets its own Kubernetes namespace, service account and bucket permissions, so one team can't read another team's media or results. GPU capacity is shared through a queueing layer like Kueue, with a guaranteed quota per team and borrowing when others are idle. Incremental runs get a higher priority class than backfills, so a big backfill can't push a team's daily data past its freshness target. Resource limits on every container mean one team's memory leak becomes an OOMKilled pod in their namespace, not a node-wide outage for everyone.
**中文讲解：** 第五个对应多团队隔离。每个团队独立 namespace、service account 和桶权限。GPU 用 Kueue 这类排队层，保底配额，别人空闲时可以借。增量 run 优先级高于 backfill。每个容器设 limit，内存泄漏只杀掉自己的 pod。

### Beat 6.10 · Isolation: onboarding in a day
**Say:**
Onboarding is the other half of that requirement, and it's where a platform team either scales or becomes a bottleneck. A new team runs one CLI command that scaffolds a spec and a container from a template. Before any real run, a dry run executes the spec on a small sample snapshot and reports throughput, output schema, quarantine reasons and a cost estimate for the full dataset. The team reviews that report, not my calendar. Every failure message points to a runbook section. If teams keep hitting the same question, that's a signal to fix the tool rather than answer it again.
**中文讲解：** 隔离的另一半是上线。新团队一条 CLI 命令从模板生成 spec 和容器。真跑之前先在小样本上 dry run，报吞吐、schema、隔离原因和全量成本估算。报错都指向 runbook。同一个问题被问三次，就该改工具，而不是再回答一次。

## Final design
### Beat F.1 · Final design recap
**Say:**
To recap the final design. Sources feed scanners, CDC and Pub/Sub notifications into a content-addressed asset catalog, and runs read frozen snapshot manifests. A control plane turns declarative specs into workflows, with shard state in its own database. Spark handles CPU decode and metadata joins into a hashed cache. A GKE GPU pool pulls shards from a queue and loads each model once. Everything is staged, checked at a quality gate, and committed idempotently to the results bucket, the BigQuery or Iceberg lake, and a serving database, with lineage and completion events. Kueue quotas and namespaces keep teams isolated, and content hashing keeps costs from repeating.
**中文讲解：** 最终设计一口气说完：来源进扫描器、CDC 和 Pub/Sub，进内容寻址的 catalog，run 读冻结的 snapshot。控制面生成 workflow，shard 状态单独存。Spark 做 CPU 解码，GKE GPU 池领 shard 推理。先 staging，过质检门，幂等提交到三个 sink，带血缘和完成事件。

### Beat F.2 · Senior versus mid-level bar
**Say:**
On what's expected at each level. A mid-level candidate should cover the three functional requirements with a sensible pipeline: ingest, preprocess, infer, write. They should know to load the model once, partition outputs, and add retries. A senior candidate drives the scope, separates CPU from GPU because of the decode cost, and designs idempotency into shard IDs and commit keys rather than bolting it on. They also treat reconciliation, lineage and quarantine as first-class, think about cost per team, and design onboarding so the platform team isn't a ticket queue. The difference shows up mostly in the deep dives, and in naming trade-offs before being asked.
**中文讲解：** 中级候选人要把三条功能需求串成合理管线，知道模型只加载一次、输出分区、加重试。高级候选人主导范围，因为解码成本拆开 CPU 和 GPU，把幂等设计进 shard ID 和提交键，把对账、血缘、隔离当一等公民，还会想成本和自助上线。差距主要在 deep dive。
