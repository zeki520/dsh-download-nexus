# Direct 下载可靠性实施计划（P4）

状态：P0–P4已通过；本文件保留P4冻结实施合同，验收项已按独立147+29+69=245G、33hash与core sole full574归档。完整历史/命令/限制见[阶段记录](../../0.7.0/phase-ledger.md)与[测试报告](../../0.7.0/test-report.md)。P5 fresh两轴及实际包/安装仍另验。每个子任务估计 30–60 分钟，另计独立复核与既有回归时间。

**Goal:** 为 Direct 普通 URL 增加 SHA-256、同一 worker 内的可靠 Range 恢复与有限重试，保留真实取消、资源关闭、任务隔离与完成路径。

**Architecture:** 在现有 [HTTP worker](../../../lib/http.mjs) 深化 Direct 路径；[Direct adapter](../../../engines/direct.mjs) 转发校验和阶段回调，[conductor](../../../lib/conductor.mjs) 执行输入与引擎边界，[runtime](../../../lib/runtime.mjs) 持久化 verifying 并守住取消与 lease。新增小模块分别管理 hash、自有 part 身份与重试策略；requestJson/probe 默认行为沿用既有实现。

**Tech Stack:** JavaScript ESM、Node 内置 fs/crypto/http、node:test、实际临时文件与短时 loopback HTTP；沿用现有 Schemastery 和 DSH rc.5，不增加依赖。

**Spec:** 原始规格第 267–300 行，来源与 SHA-256 见[基线审计](../../0.7.0/baseline-audit.md)。原文包括“文件最终落盘前执行必要的完整性检查。”“服务器不支持可靠续传时必须正确降级。”“对未知提交状态禁止自动重试。”及“不允许通过自动切换引擎造成重复下载。”

**Global Constraints:** core 单独写生产源码和 core 测试；agent-4 仅写已分派的工具 schema/fixture 与独立 QA harness；agent-3 单独写文档、后续版本与包；agent-1 独立审查。保留原断言、旧 skip 与用户修改；不升级 Host/引擎/依赖，不 commit/push/publish，不改运行 profile。ledger schema_version=1 和公开 21-key DTO 保持现有边界；凭据、完整 URL、validator、输入与校验值不新增落盘字段。

## 冻结接口与支持范围

- 工具输入 expected_sha256 仅用于 Direct 普通 URL。严格 64 位十六进制，不 trim；空串、null 和格式错误返回 E_TARGET。合法 hash 配显式非 Direct 或非普通 URL 返回 E_UNSUPPORTED，实际 engine submit 为零；auto 普通 URL 携带 hash 时先选 Direct。
- [integrity](../../../lib/integrity.mjs)：normalizeExpectedSha256(value)；verifySha256({ fileHandle, expectedSha256, signal } = {})。未提供为内部空值，合法值规范为小写；hash 按 fd 读取并响应取消。
- [direct-part](../../../lib/direct-part.mjs)：openDirectPart({ saveDir, filename, fsImpl = fsp } = {})，返回 path、size、verifyIdentity、write、reset、hash、publish、close。随机自有 part 仅供当前 worker；身份与 representation 信息保留在内存。
- [retry-policy](../../../lib/retry-policy.mjs)：nextRetryDelay({ error, attempt, waitedMs = 0, now = Date.now, random = Math.random } = {})；abortableSleep(delayMs, { signal } = {})。最多 3 个下载 attempt（含首次，恢复/重启共用预算）；redirect hop 沿用原网络策略上限。
- Direct 内部可同 worker 恢复，用户 pause/resume 与跨 reload part 复用不随本阶段开放。Motrix 未知提交保持原恢复流程；其他引擎的用户 checksum 与通用重试保留为后续范围。

## Gate 1：自有 part、完整性与原子发布

### [x] P4-G1-A：输入边界与 hash（30–45 分钟）

修改[conductor](../../../lib/conductor.mjs)、[integrity](../../../lib/integrity.mjs)及[工具 schema](../../../tools/index.mjs)已分派字段；用[integrity 测试](../../../test/integrity.test.mjs)与[工具 fixture](../../../test/tool-integrity.test.mjs)先记录 RED 再实现。

- [x] 验收：大小写规范化、缺省、空/null/非 64hex、正确/错误 hash 与 hash 中取消均有结果；工具 fixture 只证明 schema/转发，真实 conductor 零 submit 另在 Gate 3 集成断言。
- [x] 验收：hash 失败独立为 E_HASH_MISMATCH；无任何已公布 final 路径，也不触发自动重试。

### [x] P4-G1-B：文件身份与 no-clobber 发布（45–60 分钟）

实现[direct-part](../../../lib/direct-part.mjs)并接入[HTTP worker](../../../lib/http.mjs)。目录链、命名 part 与打开 fd 用 BigInt dev/ino 校对；同时检查 size、mtime/ctime 和链接数。

- [x] 验收：替换目录/part、symlink/hardlink、Number 精度以上身份、同 inode 但元数据/内容已变时保留 foreign bytes；清理仅移除仍为自身且未变化的 part。
- [x] 验收：hash 完成后安全 sync，再用原子无覆盖发布；现有 final 保留，竞争使用可用名称。缺少原子能力返回 E_ATOMIC_COMMIT，不回落覆盖写。
- [x] 验收：取消与原子提交竞争有唯一事实结果；提交已成功时保留真实路径，已确认 cancelled 的任务没有晚到 completed。

```bash
node --test test/integrity.test.mjs test/tool-integrity.test.mjs
```

## Gate 2：representation 与同 worker Range 恢复

### [x] P4-G2-A：实体绑定与可靠 validator（30–60 分钟）

在[HTTP worker](../../../lib/http.mjs)以包含 query 的最终 effective URL 绑定 representation；只把可靠 strong ETag 用作首选 validator。完全没有 ETag 时，初始 Last-Modified 与 Date 至少相差 60 秒才采用 LM。

- [x] 验收：同 ETag 跨 URL/query 仍重新下载；weak、空或 malformed ETag 不借 LM 取得续传资格。LM 重连只接受相同 LM 且完全无 ETag；无需 Date 逐字重复。
- [x] 验收：Accept-Ranges、已知 total、identity encoding 与单一 representation 条件明确；压缩、多段 range、无可靠 validator 或调用者自带 Range/If-Range 时不自动拼接。

### [x] P4-G2-B：206 严格校验与受限重启（45–60 分钟）

使用[Direct reliability 测试](../../../test/direct-reliability.test.mjs)覆盖 206、200、416、validator 变化、断流与真实 part。

- [x] 验收：追加前实际 part 身份与长度匹配；206 的 offset、range 长度、total、可选 Content-Length 与实际 body 相符，累计字节与大小上限不越界。hash 重算包含完整最终内容。
- [x] 验收：200 忽略 Range、416 或表示变化在同一个 3-attempt 总预算内清零/安全重启；不追加错误表示，不另开无限重启计数。每跳保留 SSRF、重定向与敏感 header 规则。

```bash
node --test test/direct-reliability.test.mjs test/http.test.mjs
```

## Gate 3：有限重试、durable verifying 与关闭屏障

### [x] P4-G3-A：有界退避和 Retry-After（30–45 分钟）

实现[retry-policy](../../../lib/retry-policy.mjs)，注入 now/random/sleep；[policy 测试](../../../test/retry-policy.test.mjs)不依赖真实长等待。

- [x] 验收：仅暂时性网络错误和 HTTP 408/429/500/502/503/504 自动重试；TLS、权限、缺失资源、hash、文件身份、协议和取消均停止自动尝试。submission_unknown 不重提、不换 engine。
- [x] 验收：250ms 指数退避加有限抖动，单次等待最多 5 秒、累计最多 15 秒。合法 Retry-After 秒数/HTTP 日期是等待下限；超过预算即停止，不截短。非法值不当作合法服务端延时。
- [x] 验收：取消等待清除 timer/listener，之后新增 GET 为零；总 attempt 上限同时约束正常 retry、Range 恢复与表示重启。

### [x] P4-G3-B：runtime/adapter 集成和真实资源退出（45–60 分钟）

串联[Direct adapter](../../../engines/direct.mjs)、[runtime](../../../lib/runtime.mjs)与[conductor](../../../lib/conductor.mjs)。阶段回调必须 await durable verifying 和取消检查，再开始 hash/原子发布。

- [x] 验收：真实 conductor 证明不支持 checksum 的 engine/target 为零 submit；21-key DTO、schema 1、Session 隔离与未知提交恢复不变，新增敏感或 representation 字段为零。
- [x] 验收：status 中可观察到 verifying；hash/close/取消闸门可控；取消/dispose 等实际 fd、response、request/socket close 后再结算 worker/lease。response.close 早于 request.close 时不提前 retry 或退出。
- [x] 验收：取消、watchdog、保存失败、dispose、原子提交竞态无双释放、晚写 ledger、未处理 rejection 或虚假完成。requestJson/probe 的旧行为及旧网络测试保持。

```bash
node --test test/retry-policy.test.mjs test/direct-reliability.test.mjs test/integrity.test.mjs test/conductor.test.mjs test/conductor-limits.test.mjs test/runtime.test.mjs test/runtime-reliability.test.mjs test/task-recovery.test.mjs test/queue.test.mjs test/watchdog.test.mjs test/tool-integrity.test.mjs test/http.test.mjs
```

## 独立复核与阶段完成证据

**Review Focus:** effective URL/query 和同 ETag 跨资源；weak/malformed/缺失 ETag 与 LM 强度；206/encoding/body 长度；同 inode foreign bytes；Retry-After 超预算与取消零新 GET；durable verifying 先于 hash；原子 winner 与 response/request 实际 close；DTO/ledger 无扩张和无 secrets。

- [x] core 保留每条有效 RED→GREEN、集中定向命令和完整 stdout/stderr/exit/skip 口径；冻结上述生产文件、三组 core 测试与两份工具 slice hash。
- [x] core 对冻结候选唯一运行 npm test，并复核测试后 hash；已有失败需新增定点修复和 fresh full，旧 skip 原因保留。
- [x] agent-1 在同一冻结候选做独立代码/差异/安全复核与定向测试；core sole full、旧 server/UI slice 和本次独立结果分别归属。
- [x] 独立 gate 通过后，agent-3 一次更新[测试报告](../../0.7.0/test-report.md)、[安全审查](../../0.7.0/security-audit.md)、[能力合同](../../0.7.0/engine-contract.md)与[已知限制](../../0.7.0/known-limitations.md)。P4 PASS 才放行 P5 版本、实际 pack 与隔离安装；真实 Motrix、联网 CLI、GUI 结果单独登记。

本计划检查项已有阶段Gate证据；早期三轮handoff未逐字记录命令，只按原始日志归档计数/时长，不编造shell。P4只放行P5 metadata/docs准备，实际pack/安装仍等fresh两轴。已有 Node/FS/loopback/transport fixture 证据按其层级记录。上游 HTTP2/service 故障仍为独立未定因事件。
