# 系统设计追问 · 多模态 ML 数据平台

## Q1. During a big backfill, the serving database your design writes to starts slowing down for the teams reading from it. What do you change?
**考点：** 背压该放在哪一层，逐行 upsert 和批量加载的取舍，服务库该不该接 backfill 的量

**Answer:**
First I'd stop making it worse. The commit step for the database sink should have its own concurrency limit and rate limit per tenant, separate from the GPU workers, so I'd lower that limit right away. GPU workers keep running and staging results, because staging is cheap and nothing downstream is waiting on it. The backlog moves into the commit queue instead of into the database's lock and I/O queues.

Then I'd look at how we write. Row-by-row upserts from many workers are the worst pattern for a database under read load: lots of small transactions, index churn and lock contention. For backfills I'd switch the database sink to a bulk path. Load the staged results into a side table with a bulk loader, build indexes there, then merge in large batches during a low-traffic window. If the team's access pattern allows it, swapping a view or table alias is even cheaper. Incremental runs can keep the keyed upsert, since those batches are small.

Longer term, I'd question whether the database should receive backfill volume at all. Most backfills feed analysis or training, which belongs in the lake. The database exists for point lookups by asset. So a team's spec could declare which sinks a backfill writes to, with the default being the lake and the object store only. If they need the database refreshed, the platform loads it from the committed lake table under a rate limit. That also keeps the two sinks consistent, because both come from the same committed data.

**Follow-up:** How do you make sure the lake and the database never disagree about a result?

**Follow-up answer:**
I wouldn't promise they never disagree at every instant. I'd promise they converge, and that any disagreement is detectable. The lake commit is the source of truth, and the database load is derived from that committed snapshot, never from workers directly. Each database row carries the run ID and pipeline version it came from. A reconciliation job compares row counts and a checksum per partition between the lake snapshot and the database, keyed on asset hash and model version. If they differ, the derived load reruns, and because it's a keyed upsert with a version column, rerunning is safe. I'd also expose the last reconciled run per sink in GetRun, so a team knows which version their database reads reflect.

**中文讲解：** 这题先止血再改写法。先单独给数据库 sink 的提交步骤降并发，GPU 照跑，积压留在 staging，不压到数据库上。再改写法：逐行 upsert 是最坏的模式，backfill 换成批量加载到旁表，再分批合并或者切视图。最后反问一句，backfill 本来就不该进服务库，默认只写湖和对象存储，数据库从湖里派生，两边天然一致。丢分点是一上来就说给数据库扩容，没想到背压该放在提交那一层。
**记忆骨架：** 降提交并发 到 批量旁表 到 湖为真源 到 对账收敛

---

## Q2. A team changes their video frame sampling from one frame per second to keyframes only. What gets reprocessed, and how do you decide?
**考点：** 版本化的缓存键和结果键，先估成本再动手，重跑范围是和团队一起定的决策

**Answer:**
The change is to preprocessing, so the preprocessing version in their spec bumps, and that version is the key everything else hangs off. Cached tensors are keyed by content hash plus preprocessing version, so none of the old cache entries match. Results are keyed by asset hash, model version and pipeline version, and the pipeline version includes preprocessing. Mechanically, then, the platform already knows that every asset in that team's datasets needs new preprocessing and new inference. Nothing is overwritten by accident, and the old results stay valid under the old version.

The real question is whether to reprocess everything, and that's a cost and value call I'd make with the team, not alone. I'd run the new spec as a dry run on a sample snapshot, a few thousand videos stratified by length and source. The report shows throughput, a cost estimate for the full corpus, and how outputs differ from the old version on the same assets. If keyframe sampling changes predictions on only a small slice, maybe they backfill the active datasets and leave archived ones on the old version.

Once they decide, the backfill is just a run with the new pipeline version over a chosen snapshot, at backfill priority on spot GPUs. Consumers keep reading the old version until the new one is fully committed, then the team flips their default view. I'd keep both versions queryable side by side for a while, because someone will want to compare them.

**Follow-up:** What if the team forgets to bump the version and just ships a new container?

**Follow-up answer:**
That's the failure I'd design against, because people will forget. The pipeline version shouldn't be a field humans type. The control plane should derive it from the container image digest plus the spec contents, so any change to the image produces a new version automatically. Even if a team pushes a new image under the same tag, the digest still changes. I'd also have the dry run compare a handful of outputs against the last committed results for the same assets. If outputs changed but the spec claims nothing did, the run is blocked with a clear message.

**中文讲解：** 抓住一句话：版本号是所有东西挂靠的键。改了抽帧就是改了预处理版本，缓存键和结果键都跟着变，旧结果在旧版本下依然有效，不会被误覆盖。真正要回答的是重不重跑，这是成本和价值的决策，要和团队一起定：先在分层样本上 dry run，看全量成本和输出差多少，再决定全量还是只跑活跃数据集。追问的关键是版本号不能靠人填，要从镜像 digest 和 spec 自动算出来。
**记忆骨架：** 版本是键 到 样本 dry run 到 和团队定范围 到 并存再切换

---

## Q3. A data owner asks you to delete a set of source recordings, and everything derived from them, everywhere. How does your design support that?
**考点：** 用血缘做删除传播，删除本身也要幂等可重跑，还要能证明删干净了

**Answer:**
This is where lineage stops being a debugging aid and becomes a requirement. I'd start by turning the request into a list of asset identities. Because the catalog keys assets by content hash and records every path where that content was seen, I can resolve the request to hashes and find copies the owner may not know about. Then the lineage store answers the real question: which cached tensors, result rows, object outputs and database rows were derived from those hashes, across every team and pipeline version.

Deletion itself runs as a platform job with the same discipline as any run. It produces a manifest of everything to delete, a dry-run report the owner or a privacy reviewer can check, and then idempotent deletes per sink. Lake tables need a delete plus snapshot expiry, because a table format like Iceberg keeps old snapshots that still reference the data. Object outputs are removed by key, database rows by asset key, and cached tensors are purged. Each step is recorded, so if the job fails halfway, rerunning it only finishes what's left.

Two things I'd watch. First, derived data that already left the platform, like a training set a team exported, isn't something my job can delete. The report has to name those downstream consumers so the owner can follow up. Second, I'd add a tombstone in the catalog. If the same content reappears in a source bucket, ingestion skips it instead of quietly reprocessing data that was supposed to be gone.

**Follow-up:** How would you prove to the requester that the deletion is complete?

**Follow-up answer:**
I'd give them evidence, not a statement. After the deletion job, a verification pass queries every sink for each hash in the manifest and expects zero matches, including time-travel queries against lake snapshots that should have expired. The output is a report listing each hash, each sink checked and the result, stored with the request ID. I'd run the same verification again after the next snapshot expiry and cache lifecycle cycle, because some storage layers delete asynchronously. If anything still matches, the request stays open and the job reruns.

**中文讲解：** 删除请求是血缘真正变成刚需的地方。先把请求解析成内容哈希，catalog 能找出同一内容的所有副本。再用血缘找出所有派生物：缓存、湖表、对象存储、数据库。删除本身也当成一个 run：先出清单和 dry run 报告，再按 sink 幂等删除，湖表还要过期旧快照。最容易丢分的两点：已经导出到平台外的数据删不到，要点名下游；要在 catalog 里留 tombstone，防止同一内容再次被摄取。
**记忆骨架：** 解析成哈希 到 血缘找派生 到 幂等删除 到 墓碑加读回验证

---

## Q4. Walk me through exactly what happens when a GPU node is preempted halfway through a shard.
**考点：** 租约和超时，半截输出怎么处理，怎么区分抢占和一直失败的毒 shard

**Answer:**
Say a worker has leased a shard and is halfway through it when the node disappears. Nobody notifies anyone directly. The worker simply stops renewing its lease. The lease has a timeout of a minute or two, and once it expires, the run state database moves the shard from leased back to pending and increments its attempt count. Another worker picks it up. That's the whole recovery path, and it's the same path as a worker crash or an OOMKill. One recovery mechanism that gets exercised all the time is more trustworthy than a special case.

What about the half-written output? The first worker was writing to a staging path derived from the shard ID and attempt number. The new attempt writes to its own path, and only the attempt that finishes and marks the shard staged is the one the commit step reads. Partial files from the dead attempt are ignored, then cleaned up by a lifecycle rule. Nothing reached a final sink, because only the commit step writes there, and it only reads staged shards.

The thing to guard against is a shard that keeps failing for reasons that aren't preemption, like a decoder crash on one malformed video. So attempt counts are capped. After the cap, the shard is split in half and both halves are retried, which isolates the bad asset in a few rounds. That asset goes to quarantine with its error, and the rest of the shard commits normally.

**Follow-up:** How do you tell the difference between a preemption and a real failure in your metrics?

**Follow-up answer:**
I'd record the reason on every attempt rather than inferring it later. When a lease expires, the run state service checks the node's status through the Kubernetes API. A preempted or deleted node is tagged as infrastructure, while a pod that exited with an error, or with exit code 137 from an OOMKill, is tagged as a workload failure. Then I chart them separately. Preemptions on spot nodes are an expected cost, and I'd only alert if they push run completion past its target. Workload failures concentrated on one pipeline version or one source point to a code or data problem, and those go to the owning team. Mixing the two hides real bugs under normal spot churn.

**中文讲解：** 用一个具体的 shard 走一遍最好拿分。节点没了，worker 不再续租，租约到期，shard 回到 pending，次数加一，别的 worker 接手。这条路和 crash、OOMKill 是同一条，一个天天被用的恢复机制比特殊分支可靠。半截输出写在按 shard 和 attempt 区分的 staging 路径，提交只读完成的那一次。最后要说毒 shard：次数封顶后二分重试，几轮就能把坏文件隔离出去，其余照常提交。丢分点是只说重试，不说半截输出去哪了。
**记忆骨架：** 不续租 到 租约到期回队列 到 只认完成的那次 到 封顶后二分隔离

---

## Q5. You want to change the shared commit logic that every team's pipeline uses. How do you test and roll it out without breaking anyone?
**考点：** 平台自身变更的发布纪律，回放金样本，真实数据上的 shadow diff，按租户灰度

**Answer:**
I treat the platform's own code like a model release: nothing ships on unit tests alone. The commit logic touches every sink and every team, so the first gate is a replay suite. I keep frozen snapshots with known outcomes: a clean run, a run with quarantined assets, a rerun after a partial failure, and a backfill that overlaps existing results. Each has expected row counts and keys per sink. The new code has to reproduce those exactly, and the rerun cases have to show that counts don't change on a second run.

The second gate is a shadow run on real data. I run the new commit logic against a real team's staged output, point it at a scratch copy of the sinks, and diff the result against what the current code committed. Row counts, key sets and per-partition checksums should match. Every difference is either a bug or an intended change, and I want to know which before any team sees it.

Then the rollout goes tenant by tenant. The control plane pins each pipeline to a platform version, so I move my own test pipelines first, then a team that agreed to go early, then everyone else. Each step waits for a full daily cycle and a clean reconciliation, and rollback is a pin change rather than a redeploy.

**Follow-up:** What do you do if a team refuses to move off the old platform version?

**Follow-up answer:**
First I'd find out why, because a refusal usually means my change broke something they depend on, or they don't trust it yet. A real incompatibility is a bug in my rollout, and I'd fix it or add a compatibility path. If it's trust, I'd show them the shadow diff on their own data, which tends to convince people more than a design doc does. I'd also give old versions a published support window, announced in the changelog, so nobody is surprised. Near the end of the window I'd offer to do the migration for them on a branch and hand it back for review. Leaving a version pinned forever means maintaining two platforms, which a small team can't afford.

**中文讲解：** 平台自己的代码要当成模型发布来对待。第一道是回放：一组冻结的 snapshot，包括干净运行、有隔离、半途失败后重跑、和已有结果重叠的 backfill，每个都有期望的行数和键，重跑行数不许变。第二道是在真实数据上 shadow，写到临时 sink，再和现有结果做 diff。第三道按租户灰度，回滚就是改版本 pin。
**记忆骨架：** 回放金样本 到 真实数据 shadow diff 到 按租户灰度 到 改 pin 回滚

---

## Q6. Some videos in the corpus are two hours long and most are thirty seconds. How does your design handle that spread?
**考点：** 工作单元按时长而不是按条数切，超长视频按片段并行再聚合，边界效应

**Answer:**
If shards hold a fixed number of assets, a shard with a few two-hour videos takes far longer than its neighbors, and the run finishes only when the slowest shard does. So for video I'd size work by duration, not by count. The planner already has duration in the catalog, so it can pack shards to roughly equal total seconds. One shard might hold hundreds of short clips, another a single long video.

For very long videos I'd go further and split them into segments, for example ten-minute windows aligned to keyframes, so FFmpeg can seek without decoding from the start. Each segment becomes its own work unit, with an ID derived from the asset hash and the time range. Segments run in parallel on different workers. When the model's output needs whole-video context, an aggregation step combines segment results into one per-video result. If the model only produces per-frame or per-window outputs, no aggregation is needed, and results are keyed by asset and time range.

Two details matter. Segment boundaries can cut through an event, so I'd overlap windows slightly and dedupe during aggregation, or ask the team whether boundary effects matter for their model. And memory scales with resolution as well as length, so a 4K video needs smaller batches than a 720p one of the same duration. Sizing batches by GPU memory rather than item count handles that without special cases.

**Follow-up:** How would you verify that the segmented results match what a single pass over the whole video would produce?

**Follow-up answer:**
I'd build that check into the onboarding dry run for any team that uses segmentation. Pick a sample of long videos, run them once as a single pass and once segmented, and compare outputs per frame or per window. For per-frame models the outputs should be identical apart from floating-point noise, so I'd compare with a small tolerance. For models with temporal context, I'd expect differences near boundaries and measure how far they extend, which tells me how much overlap the windows need. If the differences reach beyond the overlap, the model really needs whole-video context, and that pipeline should use longer segments or a single pass with a bigger memory budget. The comparison goes into the dry-run report, so the team signs off on it.

**中文讲解：** 长短视频混在一起，按条数切 shard 会被最长的那个拖死。答法分两层：第一层按时长打包 shard，catalog 里本来就有时长；第二层把超长视频按关键帧对齐切成十分钟片段，每段一个工作单元，ID 由资产哈希加时间范围组成，并行跑完再聚合。细节分：边界要重叠再去重；显存跟分辨率也有关，batch 按显存定。追问用单次和分段对比来验证。
**记忆骨架：** 按时长打包 到 关键帧切段 到 段级并行再聚合 到 重叠加显存定批

---

## Q7. A team wants to roll out a new model version and compare it against the current one before switching consumers. How does the platform support that?
**考点：** 新旧模型结果并存，对比看切片，切换和回退只是改指针

**Answer:**
Because results are keyed by asset hash and model version, the platform can hold both versions side by side without any special feature. The team registers the new model version in their spec, and we run it over a comparison snapshot. That snapshot should be stratified across sources, media types and duration buckets, plus a slice of known hard cases the team cares about. The old version's results for those assets are already committed, so there's no need to rerun the old model.

Then the platform produces a comparison table in the lake, joining old and new results on asset hash. For a classifier that means the agreement rate, confusion between the two versions, and which slices changed most. For embeddings it means similarity between old and new vectors, and whether retrieval still finds the same neighbors. The platform owns the mechanics, but the team owns the judgement of what counts as better, since they know their model.

Switching consumers is a pointer change, not a data move. Each team's published view resolves to a default model version, so promotion flips that default once the new version is fully backfilled, and rollback flips it back.

**Follow-up:** The comparison looks better overall but worse on one slice. What do you recommend?

**Follow-up answer:**
I'd treat that as the team's decision and make sure it's an informed one. First I'd check that the slice is big enough to be real and not a few noisy assets, and whether the old model was actually right there or just wrong in a different way. If the regression is real and the slice matters, the options are shipping with that slice routed to the old version, holding the release until the team fixes the slice, or shipping and accepting it with a documented reason. What I wouldn't do is let the overall number hide it. The comparison report should list slice regressions at the top, because averages are exactly where regressions get lost.

**中文讲解：** 这题的关键是结果按资产哈希加模型版本做键，新旧版本天然可以并存。在分层的对比 snapshot 上只跑新模型，旧结果已经有了。平台出对比表：分类看一致率和混淆，embedding 看相似度和近邻是否还一样。平台管机制，好坏由团队判断。切换就是改默认版本的指针，回退再改回来。
**记忆骨架：** 按版本并存 到 分层对比 snapshot 到 对比表看切片 到 改指针切换

---

## Q8. Our team is small. If you joined and were the only engineer on this for a quarter, what would you build first?
**考点：** 取舍顺序和独立 ownership，先做防止静默错数的部分，再做提速的部分

**Answer:**
I'd build the pieces that prevent silent wrong data first, and leave the pieces that only make things faster for later. In the first few weeks I'd want the content-hashed catalog with snapshot manifests, and the stage, validate, commit path with keyed writes. Those two give reproducible runs and safe reruns, and every later feature depends on them. I'd wire one real team's pipeline through it end to end, even if preprocessing and inference are still a simple Spark job, because a design that hasn't carried real data hasn't been tested.

Next I'd add the run state database with shard leases, the reconciliation check and the quarantine table. That's when on-call gets quieter, because a failure becomes a resumable run with a clear count of what was skipped and why. Around the same time I'd write the dry-run command and the first runbook, since onboarding the second team is the real test of whether this is a platform or just my pipeline.

The separate GPU worker pool, Kueue quotas, spot nodes and the preprocessing cache would come last in the quarter, driven by measurements. If the first teams' GPUs are already busy enough, I'd postpone that work. I'd also be explicit with my manager about what's deferred and why, so the trade-off is visible rather than discovered later. On a small team, I think the job is to make the right thing boring and the wrong thing loud before making anything fast.

**Follow-up:** How would you know at the end of the quarter whether it worked?

**Follow-up answer:**
I'd agree on a few measures with my manager at the start, so the review isn't a matter of opinion. The number of teams onboarded and how long each onboarding took, ideally trending toward a day without my help. The number of incidents caused by duplicate or missing data, which should head toward zero once reconciliation is enforced. Manual recovery steps per failure, which should shrink because restarting a run handles most of it. And GPU utilization and cost per thousand assets, measured even if I haven't optimized them yet, so the next quarter starts from a baseline. If onboarding still needs me in the loop every time, that tells me the tooling, not the teams, is what to fix next.

**中文讲解：** 一个人一个季度，先做防止静默错数的部分，再做提速的部分。第一步：内容哈希 catalog 加 snapshot，和 staging 质检提交这条路，再拉一个真实团队端到端跑通。第二步：shard 租约、对账、隔离表、dry run 和 runbook，第二个团队能自己上线才算平台。GPU 池、配额、缓存放最后，由测量驱动。要主动跟经理说清楚推迟了什么。丢分点是上来先讲 GPU 优化，正确性的地基还没打就去提速。
**记忆骨架：** 先防错数 到 一个团队跑通 到 对账加自助上线 到 测量驱动提速

---
