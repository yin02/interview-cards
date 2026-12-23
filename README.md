# 面试翻翻卡 · Interview flashcards

每场面试准备一套翻翻卡：把一道系统设计题拆成**估算、需求、架构、深挖、追问、定义**几类卡片，正面是问题，背面是中文要点 + 一句英文口述版（Say）。纯静态页面，手机上直接刷。

在线打开：GitHub Pages 首页列出所有卡组。

| 卡组 | 张数 | 内容 |
|---|---|---|
| [multimodal-ml-platform](multimodal-ml-platform/) | 51 | 多模态 ML 数据平台：内容寻址 catalog、snapshot、CPU/GPU 分段、幂等提交、血缘、多团队隔离。题目全文见 [sd.md](multimodal-ml-platform/sd.md)，追问见 [followups.md](multimodal-ml-platform/followups.md) |
| [ai-infra-sd](ai-infra-sd/) | 17 题 | AI infra（a1–a8）和 Agent infra（b1–b9）系统设计：六步讲设计、逐步长出来的架构图、Bad/Good/Great 取舍卡、中英追问自测 |
| [google-recent](google-recent/) | 52 题 | 最近谷歌面试 coding 题的动画讲题页：读题手算、主解逐帧运行、解法对比与复杂度，一题一页（`gNN.html`） |
| [crm-feature-pipeline](crm-feature-pipeline/) | 43 | 每天 200 GB 的 CRM 事件实时特征流水线：Kafka、Apache Beam、增量特征、补算、倾斜。题目全文见 [sd.md](crm-feature-pipeline/sd.md) |

## 说明

- 题目都是**假设场景**，所有数字（数据量、吞吐、耗时）都是面试时口头推算用的假设，不是任何公司的生产数据。
- 系统设计按 HelloInterview 六步写：Requirements → Core Entities → API → Data Flow → High-Level Design → Deep Dives。
- 刷卡记录（会了 / 再来）只存在本机浏览器的 localStorage 里，不上传。

## 加一套新卡组

1. 新建目录 `<deck>/`，放 `index.html`（卡片页）和题目原文。
2. 在根目录 `index.html` 的 `DECKS` 数组和上面的表格里各加一行。
