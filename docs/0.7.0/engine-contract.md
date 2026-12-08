# 统一引擎与Runtime接口

状态：Phase1/2/3/4接口按各自冻结快照独立PASS；overview/HTTP/UI、SHA/Range/retry与真实关闭已验收。P5实际包/正式安装与模块harness已完成，整profile初始化/ledger已观察；真实HTTP/auth/GUI及R09缺口不写通过，具体结果见[安装验收](install-acceptance.md)。

## 运行时入口

核心Phase1已冻结[运行时](../../lib/runtime.mjs)接口：

```javascript
createDownloadRuntime({ registry, queue, engines, cfg, watchdog: providedWatchdog } = {})
// returns { submit, status, list, control, dispose, watchdog, view }
submit(request, { owner, waitSeconds = 0, signal } = {}) // Promise<TaskResult>
// request = { engineId, input, meta, prepare? }
status(ref, { owner, waitSeconds = 0, signal } = {}) // Promise<TaskResult>
control(ref, action, { owner, confirm, signal } = {}) // Promise<{ ...TaskResult, action }>
list({ owner, engine, status, from, until, cursor, limit = 50 } = {})
// synchronous { ok, tasks, total, next_cursor, stats }
dispose() // Promise<void>
// TaskResult = { ok, task_ref, engine, timed_out, task, final_path, saved_to }
```

Phase1冻结快照为in-memory，未包含store/recover。Phase2已新增Store/Promise<Store>、conductor.ready及恢复屏障并独立PASS，精确合同见[恢复合同](persistence-recovery.md)。既有engine.submit/status/control/waitFor及conductor/queue/registry seam保留；真实整宿主profile仍待Phase5。

## management服务端合同（Phase3最终冻结）

实际读取conductor.mjs:273–297（SHA-256 bc04507094806e60c121a413a79474d1af5ae3355960b476fcf8d3cf42ddc739）、runtime.mjs:194–220、:442–467（当时SHA-256 fe81fec8c552fb9ec819cacd5a5d35a06c16677705162f155320404574870bc3）。以上为字段校准时实际读取的历史候选定位；R2修复后的最终hash与独立PASS见[阶段记录](phase-ledger.md)。list/status/control沿P2冻结保持，P3新增overview及HTTP/UI观测已独立PASS。P3冻结conductor SHA-256 1c2a1df8855864002696eee2f1a06ee86f02f531c66d9ae5e6bf621be810823a、runtime f724f897b5f82303408f16ff5a5fd844beb8702fa3f9b64495858f31e5ad33fd（P4后的当前hash在下文单列）；精确字段与来源见[Operations合同](operations-center.md)。

```javascript
management.list(filters = {}, { principal } = {})
management.status(ref, { principal, signal, waitSeconds = 0 } = {})
management.control(ref, action, { principal, confirm, signal } = {})
management.overview(filters = {}, { principal, refresh = false, signal } = {})
// 四者均await ready；principal仅由可信服务端构造：
// { scope: 'owner', peer_id: nonemptyString }
```

management本身不调用connection.admit，也不验证浏览器发来的身份。已验收HTTP入口先正式admit并保留有效owner Peer、严格同源，再在服务端构造该内部principal；不得转发body/query中的owner/principal。owner用户级list只白名单提取engine/status/from/until/cursor/limit，内部列全部owner；具体status/control从registry实际record查owner。Agent工具仍以sessionKeyFor校验原Session隔离。

TaskDTO严格为以下21键；DTO不含owner、nativeId/native_id、url、完整history或原始引擎响应：

```text
task_ref, engine, status, name, progress, bytes_done, bytes_total,
speed_bps, eta_sec, save_dir, final_path, files, error, error_code,
hint, recovery, created_at, updated_at, finished_at,
capabilities, allowed_actions
```

capabilities的键为pause/resume/cancel/purge/resume_from_break，按当前state、native存在和真实引擎声明计算。allowed_actions只列可执行的前四项；resume_from_break是底层断点特性，不是可调用的任务resume动作。不要由engine名称硬编码假按钮。

未观测数值为null，非ACTIVE speed=0/eta=null是投影约定，不代表测速。runtime按field记录真实样本和generation；Direct未知total/HF活动占位progress为null，未采集speed/ETA为null；yt-dlp缺速率null，真实0/正值保留。resume清旧epoch并保留ack期间同毫秒新事件。error/hint可空，snapshot仅存error_code；按错误码解释不能伪装原始错误。


## 必须统一的外部语义

- download先注册稳定task_ref并使queued可查、可取消，随后后台获取FIFO lease与执行。引擎nativeId启动后补，不改变插件引用；旧engine:nativeId保留兼容解析。
- wait_seconds=0立即返回当前快照；正数只控制本次等待时间，超时不取消后台任务。所有引擎共享该语义。
- status以统一十态和真实metrics输出；不可观测的bytes/total/speed/ETA显示未知，不编造百分比或完成路径。
- control仅接本插件返回且归属有效的task_ref。capabilities与state共同决定pause/resume/cancel/cleanup是否允许；purge保留既有显式确认条件。
- dispose关闭admission、收束队列、abort本地执行并等真实close、排空最终store。正常卸载不删用户文件或外部Motrix任务。

## cancel与native waiting控制路径

canonical queued有两种来源：本地FIFO等待和Motrix native waiting。control不得仅用status==='queued'判定“未开始”；是否提交、nativeId和真实lease属于独立运行事实。

| 任务事实 | cancel必经路径 | 资源结算 |
|---|---|---|
| 确认未提交、无nativeId的本地FIFO项 | 取消queue ticket；不spawn、不提交、不发native RPC | 仅结算本地等待项；已取得资源按实际attempt归还 |
| 已有nativeId的Motrix waiting，即使canonical queued | 调用原生control，保留控制attempt并确认原生停止/终态 | stop确认后release一次；不得只改本地标签 |
| submission_unknown、结果未确认且nativeId缺失 | 保留unknown并按对账/明确人工处理规则推进 | 无nativeId本身不是“未提交”的证明，不自动重提/遗忘 |

DLR-R1对应漏发原生cancel；DLR-R2要求先接受的取消不被迟到completed覆盖；DLR-R3要求native-null后watchdog untrack与runtime状态/lease一致收束；DLR-R4要求立即completed回执仍过字节上限检查。lease统计与页面状态独立，UI资源面板取真实queue/runtime计数。R1–R5现已全部关闭；R5 uncertain resume响应未知后重挂strict monitor，明确拒绝保持原paused语义。

## 四引擎执行事实

| 引擎 | 保留的执行机制 | 运行时必须观察的结束点 | 能力原则 |
|---|---|---|---|
| Direct | 原生HTTP/stream和既有SSRF/path策略 | request/stream关闭及完整性finalization | 真实cancel；pause/resume仅实现可靠part协议后声明 |
| yt-dlp | 注入spawn的受控CLI进程 | child.close，不能仅kill请求返回 | 真实cancel；无真实暂停则不显示pause/resume |
| HF | 注入spawn的受控hf CLI进程 | child.close，保留repo/revision/include | 真实cancel；未知进度如实保留 |
| Motrix | 现有MDXP transport和鉴权 | native状态、原生ID及对账证据 | 依bridge真实capability；unknown不重发 |

进程seam当前新增onSpawn(child)供runtime拥有句柄；abort/timeout须等真实child.close后reject，防止并发lease在进程仍写盘时提前释放。Windows进程树终止只作用于本插件拥有的进程，测试与真机结果分别记录。

## list冻结契约（Phase1）

所有timestamps为epoch-ms number；from/until接受epoch-ms或ISO8601，对created_at闭区间过滤。status接收canonical单值或数组。limit默认50，归一化clamp1..100；按created_at DESC/task_ref DESC排序。不透明next_cursor绑定owner/engine/status集合/from/until，过滤条件变化必须重置；调用方不解析或自造cursor。total和stats基于本次完整过滤集合，不只当前页。跨页不是快照隔离，期间任务新增/状态变化会反映在后续请求中。

旧list.stats保留by_status/by_engine/speed_bps/recent_failures四键和缺值按0的sum兼容；by_engine含历史数量，近期失败最多5项。P3 overview另提供过滤集counts/transfer/recent_failures与全局engine health、queue/recovery_debt、Host进程memory，明示task_cache、availability/as_of与陈旧样本。CPU仍null/not_collected，完整history不暴露，缓存速度不当网卡带宽。精确schema、30s TTL、2s预算、共享probe及child.close屏障见[Operations合同](operations-center.md)。

## P4 Direct可靠性合同（已独立验收）

公开download新增可选expected_sha256，仅普通HTTP(S)单文件Direct；严格64hex、允许大小写、不trim，空/null/非法为E_TARGET；显式其他engine或非支持target为E_UNSUPPORTED，实际submit为零。auto普通文件带hash先选Direct；省略保持旧路由。

内部normalizeExpectedSha256(value)将合法值规范为小写；verifySha256({ fileHandle, expectedSha256, signal } = {})读取实际FD、响应abort，返回sha256/bytes。openDirectPart({ saveDir, filename, fsImpl = fsp } = {})管理自有part的verifyIdentity/write/reset/hash/publish/close；Dir/FD/命名part身份使用BigInt，sync后原子link，不覆盖已有final。onPhase的verifying必须await runtime耐久保存与取消检查，之后才hash/公布；hash失败独立E_HASH_MISMATCH。link已成功后保留路径及metadata。

Range只在同一worker内复用随机自有part，绑定含query的有效URL、可靠validator、identity编码、Accept-Ranges和已知total。强ETag优先；完全无ETag时仅初始LM/Date间隔至少60s可用，重连同LM且无任意ETag，不要求重复Date。206严格校验offset/total/响应长度/实际body；200/416/表示变化只在共同预算内清零重启。caller Range/If-Range保持，不自动追加。

nextRetryDelay({ error, attempt, waitedMs = 0, now = Date.now, random = Math.random } = {})和abortableSleep(delayMs, { signal } = {})提供有界策略：含首次最多3下载attempt，重启/续传共用预算；250ms指数退避加有限抖动，单等≤5000ms、累计≤15000ms，合法Retry-After为下限且超预算即退出。临时网络和408/429/500/502/503/504可重试；永久TLS/权限/hash/身份/协议/取消停止。redirect hop仍沿旧网络限制。

Direct task.pause/resume/purge保持false，runtime提供真实cancel；resume_from_break=true仅指上述当前worker内部恢复，不是用户resume或跨reload恢复。CLI无真实pause/resume，Motrix按原生能力。schema_version=1和21-key DTO不扩张，校验输入、effective URL/query、validators及新hash字段不落账本。

P4当前conductor SHA-256 3f9e245f62ea6a81e5844e6b2fa4f355bcd9570e50a2e4c981926baa2cb7aa6d，runtime 6fa808f2ad510a1c4c27a9cc4177a1fb1f0149a93c741ed98010db922494f2d0。所有owned response/request/socket/FD真正close后才retry/结算lease，response.close不能替代request.close；完整freeze见[阶段记录](phase-ledger.md)。

## 已验收范围与后续Gate

Phase1全量248/247pass/0fail/1旧skip，独立10/10与差异检查通过。CLI task.resume=false；resume_from_break仅是底层特性，不代表task resume能力。Phase2 store/recover/readiness屏障及mutation drain已独立PASS；P3新增接口/UI独立PASS：core sole full431/430pass/0fail/1旧skip，独立36/43/24项与既有server54/UI52效力保持，详见[测试报告](test-report.md)；P4独立245/245G、core sole full574/573pass/1旧skip及33hash一致；P5实际交付仍待验收。四引擎接口/生命周期/queue cancel/lease/进程退出/Session/capability/Windows测试逐项对应acceptance-matrix.md。
