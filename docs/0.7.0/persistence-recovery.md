# 任务持久化与恢复设计

状态：P2/P3/P4 阶段证据保留；P5-SPEC-R1 已独立关闭。release_approved=false；spec_remaining_gap=R09/no-nativeId。R09 已证提交意图、unknown 保留及不重提；无 nativeId 的确定只读查询/绑定仍 OPEN。最终文档delta与sole fresh full已通过；实际包/正式安装和已安装模块两轮磁盘重载、ready/dispose/终态保留5checks已完成，整profile正式ledger已观察并停止保留；真实HTTP/auth/GUI未验证，结果见[安装验收](install-acceptance.md)，不称final release或十五项全部完成。

## P3必要增量：本地FS身份精度

所有lstat/FileHandle.stat使用EXACT_STAT{bigint:true}，sameIdentity精确bigint dev/ino、nlink===1n，读前后size/mtimeNs及lock/temp ownUnlink一致。BigInt仅用于FS metadata，snapshot/schema数字和正式host协议不变。directory/ledger两条2^60/2^60+1碰撞RED→GREEN用受控身份投影及真实foreign字节；旧Number覆盖不作环境skip。

最终store SHA-256 5d77b376bfaeb9c072cbe8bd1d98fd861c792c37dfb35d79bdea2cdbde15cf26，独立store/snapshot43/43pass、417.572ms、exit0；foreign bytes/无tmp、旧锁/链接/unknown rename/预预算保留。旧e992b634仅为P2快照，完整证据见[测试报告](test-report.md)。

## 恢复既有活动任务的资源计数（Phase2已验收）

lead授权core窄扩lib/engine-queue.mjs及对应queue测试，增加adopt(engineId)恢复既有租约。原因：历史已在Motrix运行的任务数可能高于本次concurrency；若恢复使用普通acquire，会等待现存任务让位而ready又阻止状态/控制，造成启动死锁。仅在恢复核实owner与native ID后，对确有资源占用的现存任务adopt一次；不启动新任务或重提RPC。

恢复期间允许显式超过limit，capacity/stats保留实际超限事实。普通submit继续FIFO和原concurrency限制，活动数降到limit以下才派发。重复reconcile不重复adopt，终态/原生消失/取消/失败/dispose只释放一次且没有遗留占位；paused/unknown按真实原生资源证据及严格监控规则判断，页面状态不代替资源事实。Phase2自动化与独立gate已覆盖ready不死锁、逐条只adopt一次、超限无新任务偷跑及清理路径；实际Motrix桥恢复仍未验证。依据任务书第 145–179 行，正式宿主持久化优先、版本化、原子写入、有边界清理、按引擎恢复且不保存凭据。

## Store seam

core冻结lib/task-store.mjs的async openTaskStore({storageDomain,directory,homeDir,fsImpl,now}={})→Store。Store={backend:host或file,async load():Snapshot,async save(snapshot):void,async close():void}；spec由factory唯一创建，index不重造。provider非null/undefined只走host.open，错误不fallback；缺provider才file，显式directory优先，默认homeDir/.dsh/data/download-nexus，single-writer锁。没有正式profile数据根API证据时不猜ctx属性。

createConductor仍为sync factory，新增store（Store或Promise<Store>）与ready:Promise<void>。await store→load/严格schema→restore/reconcile→persist后ready才resolve，Agent各入口及management全await ready；无store仅legacy memory seam，生产必须store。load完成前不接纳下载；外部提交意图与终态等待save成功，进度可合并但不能覆盖新状态。

入口先ctx.get发现，已存在则required inject子fiber内openTaskStore→createConductor→await ready→检查disposed→只注册一次；provider重挂不跨库热迁移。dispose调用当刻同步停止admission，返回同一Promise，等待open/load、真实stop、final save、close。不同effect cleanup可能并发，依赖清理链放同一async disposer。

首选 ctx.storageDomain.open(spec)，使用 download_nexus/version=1/single/global 单快照；await global.set(snapshot) 是耐久屏障，global.get()读取内存，open会校验已保存快照，close排空串行写。正式setter不调用schema.parse；Store.save必须先parseTaskSnapshot复制白名单再写，不能依赖Host写校验。仅parse/safeParse的JS schema已经安装版正式实现smoke验证，具体见[实测报告](formal-storage-smoke.md)。单快照避免官方无多表事务造成的 intent/nativeId/state 分裂。宿主缺合适服务时才启用本地 store；后端报错不切库。

Snapshot 包含 schema_version、revision、更新时间和有限 records。每条记录只保存稳定 task_ref、插件 taskId、engine/nativeId、owner Session、状态/时间、脱敏展示名/路径、非敏感进度/错误分类及有限恢复元数据；schema_version=1不新增checksum/expected hash、validator或完整URL字段。字段采用白名单；不拷贝整个 input/headers/env/child argv 或 transport response。

Authorization、Cookie、浏览器登录信息、Motrix localToken、HF/GitHub token、带凭据 URL 与错误中夹带的机密都不写盘。Signed URL 的 query/userinfo 应脱敏或不保存；需要重认证的恢复任务应显式等待调用者，不能恢复凭据。

## 本地 fallback 与损坏

本地 store 必须选择明确的插件私有目录，不回落 process.cwd() 散落文件；符合 allowedRoots/realpath/非 symlink 策略。创建 temp 后 fsync 并原子 rename；写链串行，Windows 的持久化保证如实记录。只支持单 live writer 或明确排他策略，不宣称多进程协调。

读取 JSON/schema/version 失败保留原件，不删除旧记录或悄悄建立空账本重新下载。未知耐久结果要停止依赖该快照，关闭/重开检查已保存状态；既有 active 数据不按旧内存重放。错误在诊断/UI 展示，未经确认不 resubmit。

Bounded prune 只处理符合 TTL 和条数上限的历史终态，保护 active、paused、submission_unknown 和待对账记录。历史 cleanup 与文件 purge 是不同语义，后者遵循既有显式确认条件；卸载无隐式文件清理。

## Motrix intent 与重载

1. 生成稳定插件引用，写 durable intent；没有该屏障不发送 MDXP。
2. 发送一次；明确未发送的错误可按既有策略分类，可能已发送但无结果写 submission_unknown。
3. 收到 nativeId 后写入同条记录，不改 task_ref；后续查询只使用记录归属校验后的 nativeId。
4. 重载重连并查询已记录 nativeId，对账状态和进度。恢复查询明确 missing 时持久标 interrupted/needs_confirmation/native_gone；两次重载不复活，不当作新任务提交。
5. unknown 没有 nativeId 时，本候选没有已实现且经证实的只读查找/绑定路径。保留 unknown，不按名称、URL、路径或相近时间认领；R09/no-nativeId 仍 OPEN。
6. 任意 unknown 阶段禁止自动重试、Direct fallback 或自动换引擎，测试断言提交次数不增加。

## 固定版本的来源与兼容边界

固定版本 MDXP 研究（本地隔离 QA 产物（未入库）：download-nexus-070-mdxp-research/MDXP-IDEMPOTENCY-RESEARCH.md）完整说明 Motrix v2.4.3（6ca7b0deb40f48d9edd70e57e56019e8dc3aaafd）与锁定 @motrix/mdxp 0.9.0（1861aeaac9f2a23b80bc8126b66ded3433d30d84）。transport Map 是内存首快照 cache；HTTP Core 的 createRequestId/fingerprint 是另一层持久 receipt，两者不能混写。内部 SHA-256 派生 UUIDv8 requestId 不等于公开 UUIDv7 taskId；localToken 调用者 identity 为共享 cli:local，不是 DSH Session。严格 task/get 只收 taskId，task/list 只收 status/limit/offset；当前 mapper/events 无 key 或来源关联回显。

当前最小兼容方案是保持已知 nativeId 的查询恢复、持久 unknown 与零重提，product diff=0。未来只读关联方案须有公开方法/schema、transport 身份绑定、持久 key→公开 taskId 映射及真实版本证据后再实现；不猜 API、不回放 download/add、不升级引擎。本机 bridge 运行版本本次未观测，以上只限固定源码版本。

P5-SPEC-R1 已独立关闭：恢复查询明确 missing 后持久转为 interrupted/needs_confirmation/native_gone，连续两次磁盘重载保持；普通 live 查询及 cancel 路径保持原行为。runtime SHA-256 05b4034ca1bb69ed2fb4c0b11f9491b3710c5f7c9a36713aefad65a02c600560，recovery test SHA-256 fbd29aecefe99708ba28980c8c19c69485786cfce9938d343446fb927ca1f1ba；owner 129/129、独立 3/3 与 6/6 为定向 gate，尚不替代本次 fresh full。

## Direct、yt-dlp、HF

Direct的HTTP流、controller和representation只在当前worker内；P4可用匹配URL/query、validator、identity与可信part恢复同worker断流，不持久化part续传元数据。重载后旧downloading不证明网络仍运行，当前实现不跨reload复用part，恢复为interrupted。durable verifying先于实际FD hash，真实关闭与final metadata遵守原子commit事实。

yt-dlp/HF 持有受控进程句柄；关闭时终止本插件拥有的进程树并等待 exit/close。记录 PID 仅供诊断，PID 复用或缺少出生/执行身份时不据此接管进程，不把进程已退出的任务标为 downloading。外部用户进程和文件保持原样。

## 关闭顺序与验收

停止admission、收束queued、本地abort/进程树cleanup，等待真实执行终止及已经开始的workers/control、watchdog drain和mutating cleanup，最后save、store.close。mutation在dispatch前登记/coalesce；纯只读status迟到成功/失败均忽略，不阻塞卸载、不产生后写。Motrix 外部执行保留用于下次对账。测试包含 queue 授予/取消、save/RPC、cancel/exit、verify/complete 的竞态；store corruption/version/secret/prune/reload 逐项覆盖，并单列实际 Host API 调用证据。
