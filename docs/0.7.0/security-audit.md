# 0.7.0 安全审计证据与阶段Gate

状态：Phase1/2/3/4独立Gate均PASS，DLP2-R1/R2、DLP3-R1及file-store身份精度修复closed；P5-SPEC-R1已独立关闭，R09/no-nativeId仍OPEN；release_approved=false。文档delta、sole fresh full、实包/隔离安装与模块harness已记录，整profile实际ledger已观察；真实HTTP/auth/GUI未验证，不构成0.7.0最终“安全通过”声明。审查owner为agent-1，文档汇总由release-finalizer接替已停写agent-3；审查证据来自实际工作区、运行包和固定公开树，不把设计建议当仓库既有硬规范。

## 当前缺口与证据强度

固定版本 MDXP 研究（本地隔离 QA 产物（未入库）：download-nexus-070-mdxp-research/MDXP-IDEMPOTENCY-RESEARCH.md）只核固定Motrix v2.4.3/MDXP0.9.0，实际bridge版本未观测。transport内存cache与HTTP Core持久receipt均存在，但内部requestId≠公开taskId，localToken共享cli:local，严格get/list与公开mapper/events缺精确关联。保留submission_unknown、不重提、不启发式adopt，product diff=0；该行为不冒充R09完整完成。

P5-SPEC-R1 已独立关闭：恢复查询明确 missing 后持久转为 interrupted/needs_confirmation/native_gone，连续两次磁盘重载保持；普通 live 查询及 cancel 路径保持原行为。runtime SHA-256 05b4034ca1bb69ed2fb4c0b11f9491b3710c5f7c9a36713aefad65a02c600560，recovery test SHA-256 fbd29aecefe99708ba28980c8c19c69485786cfce9938d343446fb927ca1f1ba；owner 129/129、独立 3/3 与 6/6 为定向 gate，尚不替代本次 fresh full。

## 升级前独立审查事实

- 本地源码0.6.11与运行0.6.12、公开main不一致。独立审查者对实际运行包、原f151d208和固定公开插件树a4e77d7164b376bc660dba5784a5e87139929a21做内容级核对。
- guard/hook、guard/policy、lib/http、lib/net-policy、lib/paths、engines/proc六项关键保护文件与基线同blob；没有据此推断整个升级后的代码已安全。
- 0.6.12需要保留的行为增量：Motrix download/add提交未知分类、有效nativeId校验；UI手动批量检测force:true，首次自动探测仍可缓存。
- 公开测试208→219的11项已核对为2个Motrix顶层、8个子测试、1个UI；本地Phase0实际只执行208项，不能混写计数。
- 原有/status只读GET。新增/tasks写操作须独立鉴权、严格同源和owner权限；现有admit成功布尔值不够表达跨Session任务管理授权。

## 固定基线的精确定位

以下行号全部来自原f151d208892febaed80fc6cce5f42ad5556a0c9d，不随开发中新文件漂移；为独立审查者已实际读全的证据，而非本次新增漏洞声明。

- lib/conductor.mjs:311等待queue.acquire，:326–345等待engine.submit，:347才registry.issue，:360才处理wait_seconds:0。Direct/HF/yt-dlp的submit等待传输或进程结束，解释queued没有稳定引用及本地引擎即时返回缺口；:497–499 cancel/purge直接registry.remove导致历史丢失。
- engines/hf.mjs:68和engines/ytdlp.mjs:114声明resume:true，但control各:219–221/:272–274抛E_UNSUPPORTED；current-task resume与断点重试语义混淆。Direct control同样unsupported；Motrix存在真实pause/resume/remove。
- lib/session-key.mjs:10–17无匿名bucket；registry/tasks.mjs:mustGetOwned跨Session与不存在均E_NOT_FOUND。guard/hook.mjs:14脚本realpath/roots/1MiB，:67–74异常下载形态fail-closed；guard/policy.mjs:58 shell策略。
- lib/http.mjs:64 socket连接绑定pinnedDNS；:179–195每个redirect重验并跨源剥离敏感header；:218/:230排他落盘；:386随机part且wx；:418失败清理。lib/paths.mjs:180处理realroot/UNC/device/ADS；lib/staging.mjs:38限制link/executable/count/depth，:75 no-follow清理，:167排他move。
- engines/hf.mjs:91清HF_TOKEN等镜像凭据。只有Direct支持声明DNS pinned/verifiable；外部CLI/Motrix不得沿用该标识。
- index.js:70–83 admission后丢弃peer仅返回{ok:true}；lib/status-route.mjs:33只读GET、:37接收same-site/none/missing或same-origin。目前尚无证实的可达跨Session任务读写漏洞；新写路由须另建权限合同。
- lib/status.mjs:108 session_tasks:null是旧测试明确保留契约，不可无通知改变。registry/tasks.mjs内存保存raw URL/task，lib/status.mjs:15 sanitizeUrl仍保留query，engines/proc.mjs错误可能包含stderr尾部；旧数据仅内存，本轮不把它误报成已存在的持久化泄漏。新增账本必须白名单DTO，过滤userinfo/query/hash/header/cookie/token/stderr。
- 实际安装0.6.12 Motrix提交未知分支位于engines/motrix.mjs:118–159，nativeId合法性:205–210；UI唯一差异lib/client.js:1366手动批量检测false→true。实际活动profile cordis.patch.yml:550–551与package.json:38引用0.6.12包。仅记录核对关系，不修改活动profile。

## 正式Host权限模型

固定rc.1/rc.5官方rpc-host.ts:129–136 admission返回{peer}或{rejection:401/403}；正式exact route在:221使用peer.principal.kind==='owner'。Peer具有id/ctx/principal/interactions/signal。任务管理只接受认证且仍有效的owner Peer，保留该Peer事实，不读取臆造roles/scope字段。

Agent工具保持原Session归属；任务路由不接受body/query中的owner或session作为授权依据。POST控制需认证、可信listener origin或已admitted Host重建的严格origin、Fetch Metadata检查、动作与capability权限、16KiB JSON限制。GET保持读取，不执行写动作；purge保留显式确认。精确官方证据与实际宿主版本见host-compatibility.md。

## 不退化安全矩阵

| 保护面 | 必须复核的行为 | 证据状态 |
|---|---|---|
| 网络 | SSRF、重定向逐跳、DNS/私网/回环、header stripping，每次retry/resume仍执行 | 原始基线关系保留；P4新网络/Range/retry独立245G，旧guard/net-policy/paths/staging固定base差异空 |
| 文件 | allowedRoots/realpath/链接/穿越/大小限制、part与final路径身份、原子提交 | P4真实TEMP FS/hash/atomic、BigInt foreign保护与取消/close独立PASS；实包/正式profile待P5 |
| 身份 | 工具Session隔离、owner route、同源/Host、无伪造owner | Phase3 owner HTTP独立54项及旧Session24项PASS；冻结27hash保持 |
| 执行 | Shell下载守卫、进程树只清理自有、timeout/abort等close、Watchdog | Phase1独立PASS；后续阶段保持回归 |
| 持久化 | 无Authorization/Cookie/登录/localToken，version/损坏fail-closed，unknown不重提 | Phase2 R1/R2及P3精确身份修复closed；独立store/snapshot43项与HTTP DTO白名单PASS；最终全局复核仍待 |
| 资源 | queued cancel/FIFO/并发lease一次且实际停止后释放 | Phase1独立PASS，R1–R5全部关闭 |
| 恢复 | 原生任务缺失/响应丢失/PID复用/错part身份均不伪装运行或重复提交 | Phase2恢复/关闭PASS；Phase4 part/validator与真机仍待gate |
| 用户工作 | 既有元数据、十五tracked flclash和全部untracked原样；卸载不删文件 | baseline-audit.md记录保护范围；最终diff待复核 |

## Phase1 首轮独立裁定：needs_revision

2026-12-07候选全量237项没有覆盖下列race和边界；独立审查agent-1已实证两项高优先级问题。该轮核心owner正在修复，当时不作Phase1安全通过声明；最终裁定见下文。

- DLR-R1（高）：候选lib/runtime.mjs:236将Motrix native waiting映射queued后走了本地queue取消分支，未发native RPC，nativeControlCalls=0、lease=1。须区分本地待启动任务与已存在的原生任务，原生取消等真实停止确认后才能结算lease。
- DLR-R2（高）：候选lib/runtime.mjs:140–142接受迟到submit completed覆盖先到cancel，control实际返回completed。须锁定取消因果顺序并阻止迟到回执覆盖已接受取消。
- DLR-R3（核心自审RED）：native-null/disappearance在strict watchdog untrack后未同步runtime异常态/lease，lease=1；须同步收束状态与资源。
- DLR-R4（核心自审RED）：Motrix立即completed回执20B/max10B绕过字节限制；terminal snapshot同样必须执行byte cap检查并回归。
- 暂停确认时序检查通过；这只表示当前fixture对该顺序有证据，不扩大为真实Motrix或全部控制race通过。

行号只对应审查时的候选快照；修复后以实际diff、相关测试、全量和独立复审重新裁定。CLI证据为Node child fixture；Motrix为模拟transport，本轮不声称真实引擎验收。

## Phase1 round2：needs_revision，DLR-R5

第二轮候选npm test为242 tests、241pass、0fail、1既有symlink skip、5261.1261ms，exit0。父会话核对runtime/watchdog为同一候选文件版本，实际定向node --test test/runtime-reliability.test.mjs test/watchdog.test.mjs为26/26pass、1480.3712ms，exit0；仍未形成Phase1通过。

独立最终gate新增DLR-R5（高）：native resume已生效、响应ack丢失时，runtime保留lease却未重挂watchdog。复现投影为{status:interrupted,native:downloading,lease:1,tracked:false}。原生任务仍活动且租约仍占用，但资源/字节/运行时限监控断开。已交核心owner先补RED、修复，再做相关测试、全量和独立复审；该轮唯一新增阻塞为R5，Phase2当时未开始；最终PASS见下文。

验收必须证明：resume可能已生效而ack未知时，lease和watchdog同时保持有效；后续状态确认和限制仍可收束任务，停止确认后才结算lease。页面interrupted不作为停止或退出监控的证明，unknown控制结果不触发自动重提。

独立肯定证据也仅按覆盖范围记录：R4 native冲突隔离中，ownerA native=same下载，ownerB提交相同native且completed超cap时先bindNative冲突，结果{purges:0,a:downloading,b:failed,owner:s:a,lease:1}，未误purge他人任务；R2先cancel后迟到completed带owned.bin时仍为cancelled，并保留final/files元数据。两项纯内存动态验证exit0，无真实RPC/文件写；R1–R4暂未发现新破坏，不等于整阶段通过。

## Phase1 最终独立Gate：PASS

2026-12-07最终裁定PASS，DLR-R1–R5全部关闭，无剩余Phase1阻塞finding；Phase2进入实施，Phase3–5仍未验收。核心全量npm test为248 tests、247pass、0fail、1原symlink权限skip、5301.9016ms，exit0，208→248新增40项（runtime9、proc3、reliability28）。

最终冻结runtime为343行、SHA-256 079156f856dbc3689d5b7311d593dfaad489ba5102effb88a2f302e6f6223518；reliability为299行、8fbe91beeda629f07b61cbde2aa93afdd75abb819554d6637315fb137e0df38e；watchdog为d9b5b983ad2182cae23eaa26be54fc5afb984992bcf326b72ba6ff9e9da9e320。以上是Phase1冻结快照，后续Phase2源码行数/哈希会变化。

R5六项先RED（6/2pass/4fail，exit1）后GREEN。独立审查者实际命令：

```bash
node --test --test-name-pattern="native disappearance|immediate terminal|native Motrix waiting|cancellation accepted|uncertain resume|explicit resume refusal" test/runtime-reliability.test.mjs
```

结果10 tests/10pass/0fail/0skip、116.0779ms、exit0、stdout完整、stderr空；独立CRLF-aware diff check exit0。父会话另实跑R5同pattern六路6/6pass、116.8433ms。覆盖initialpaused/显式pause×完成/超限、六次查询失败仍持lease且resume恒1；明确拒绝两路保持paused并释放slot。修复只在uncertain resume catch重挂strict monitor，不重复resume，不扩大文件删除范围。跨Session零引擎副作用、stable ref/owned alias、foreign native冲突零purge、取消保留final/files证据继续有效。

PASS仅覆盖Phase1。Node child经真实HF/yt adapter+runProc仍是fixture；Motrix实际engine+模拟fetch/MDXP仍非真实桥；真实GUI仍受WCU_POLICY_DENIED限制。237/242是历史候选，不替代此最终裁定。正式存储实现独立smoke见[存储与生命周期实测](formal-storage-smoke.md)，也不等于整宿主/0.7.0安装通过。

## Phase2 存储分片历史needs_revision与DLP2-R1独立关闭

2026-12-07独立审查真实TEMP文件系统复现：lib/task-store.mjs:130–146先序列化/写入/fsync/rename，随后statLedger/regular（:99）才发现超过MAX_LEDGER_BYTES=8MiB。strict合法snapshot含一条HF completed记录、1025个合法8192字符files项，编码后8400355 bytes。save抛E_STORAGE_PATH时旧健康ledger已被替换，close/reopen仍同样报错；原有39/39 GREEN因此只保留为历史候选，未覆盖保存前字节界限。复现exit0、stdout完整、stderr空，是实测磁盘行为，不是fake fs。

候选task-store SHA-256为64ff673a94e97401c63f1271caa92e1bbd802ccbbdc3e758a2f2307c00c3292d，task-snapshot为15ef029057c38eae77f02d7ef2bd94179c355b4d71418f22983d1ac38a58e049；行号仅对应此审查候选。已交core优先RED→GREEN：必须在触碰健康ledger和调用外部Host setter前校验实际UTF-8序列化字节预算；过大保存保留原bytes、同一handle可继续读/保存、close/reopen健康，临时文件与锁按已有合同收束。该时点仍需相关回归与独立复审；Phase2最终裁定见下文。

修复候选追加：core已先RED（ASCII1025×8192、中文350×8192真实FS两项均失败，2/0pass/2fail、230.7547ms、exit1），再在admit和任何IO前执行JSON.stringify与Buffer.byteLength(..., UTF-8)，按同一8MiB预算拒绝。超限E_STORAGE_LIMIT是已知拒值而不隔离handle；原bytes不变、无tmp，随后合法save与close/reopen均健康。三个store/snapshot测试集41/41pass、0fail、0skip、315.5369ms、exit0；新task-store为178行、SHA-256 e992b634e04ea5239af32c7d4eef188eccea7d24d6073b350d65bf803ae5144c。当时DLP2-R1待独立复核，不因core GREEN自动关闭；Phase2整体未PASS。

独立关闭追加：agent-1核对task-store为e992b634e04ea5239af32c7d4eef188eccea7d24d6073b350d65bf803ae5144c，test/task-store-file.test.mjs为155行、ef2588abdf6426a34a095edb8dbe80bf06358d4c303f627d42416ed7b054da9c。实际node --test --test-name-pattern="encoded budget rejects" test/task-store-file.test.mjs结果2/2pass、0fail、0skip、207.7705ms、exit0、stdout完整、stderr空；ASCII与中文真实FS均证明原bytes不变/无tmp/后续有效save、close、reopen正常。DLP2-R1已由独立审查关闭；该时点仅关闭此finding，Phase2最终裁定见下文。

## Phase2 历史独立Gate：needs_revision，DLP2-R2（后续已关闭）

2026-12-07独立审查在冻结runtime SHA-256 fe81fec8c552fb9ec819cacd5a5d35a06c16677705162f155320404574870bc3上复现：status refresh已经进入ingest的overlimit清理且purge gate尚未结束，dispose只join job.promise/controlPromise，遗漏已经开始产生副作用的refresh生命周期。store.close后仍继续native.status、transition与save；实际fixture trace为[read,close,disposed,late,late-save]，exit0，无外部RPC或文件操作。此证据是内存可控调度复现，不写真DSH/Motrix通过或故障。

同根因watchdog补充，合并于DLP2-R2而不另增finding：独立审查在旧watchdog SHA-256 d9b5b983ad2182cae23eaa26be54fc5afb984992bcf326b72ba6ff9e9da9e320中定位:100 purge→:102确认status早于:113 closed检查，lifetime:126→127→132存在同类顺序。纯内存tickNow以gate暂停purge→closeAll→放行，实际trace为[read,closed,late]、exit0、stderr空，无外部RPC/文件。修复范围已明确包含最小watchdog与其测试：等待已经开始的mutation，并阻止close后的native RPC；不是将纯迟到只读查询一律纳入阻塞卸载。

当时DLP2-R1保持独立closed，新DLP2-R2为HIGH open，Phase2判needs_revision，Phase3尚未开始。331/330pass/1原有skip只保留为历史候选；后续R2修复与最终PASS见下文。

已交核心owner RED→GREEN：dispose须join已开始的mutating refresh/cleanup并在真实清理结束后才close store；保留旧的纯只读迟到查询可忽略策略，不为等待无副作用的卡住读取而阻塞卸载。验收要求停止后的native RPC/transition/save为零、无unhandledRejection，purge与lease结算各一次；需相关回归、唯一全量与独立复审后再裁定。

## Phase2 最终安全裁定：PASS，R1/R2 closed

2026-12-07独立审查agent-1判PASS并获lead正式采纳。R1保存前UTF-8预算保护保持closed；R2已关闭：runtime在mutation前登记并coalesce清理，dispose同步封口后join workers/control、watchdog drain与cleanup，再final save/store.close；readNative迟到成功/失败均有closed guard，背景observe保有catch。watchdog在两路control返回后先检查closed再发确认RPC，closeAll复用同一drain Promise。

独立实际R2定向命令及最终三份冻结hash见[最终阶段证据](phase-ledger.md)：6/6pass、0fail、0cancelled、0skip、358.0708ms，前台exit0、stdout完整、stderr空；CRLF-aware diff check exit0、双输出空，测试前后hash一致。六路验证close后零RPC/save、无unhandledRejection、purge一次/真实lease release一次；纯迟到只读status不join卡住查询、不触发清理或后写，未确认外部stop时不虚假释放slot。

core实测全量337/336pass/0fail/1既有skip、5384.0926ms/exit0为独立执行角色明确的回归证据，不冒称agent-1或文档owner重跑。Phase2通过不替代Phase3 route/Session/Origin/API、Phase4下载可靠性和最终全局安全审查，更不构成真Motrix、GUI或整宿主profile通过。

## Phase3 最终独立安全与真实性Gate：PASS

2026-12-08，agent-1 readonly复核PASS，lead采纳；当前P3冻结candidate无新阻塞项，DLP3-R1与file-store身份精度修复均closed。此结论只涵盖本阶段owner route、Operations、观测真实性及必要store修复；不外推Phase4下载可靠性、最终全局安全或整个0.7.0。

### 发现与关闭证据

- **DLP3-R1：缺失速率伪装为真实0。** 实际parseYtdlpProgress→实际createYtdlpEngine受控CLI输出→runtime→overview，旧missing分支投影0/complete/sampled1。标准RED为79/78pass/1fail、3806.9987ms、exit1。仅缺失分支0→null后，独立36/36pass、3883.6731ms证明missing=null/not_collected/sampled0/unknown1/as_of=null，真实0与2048保留complete；原33断言逆向hash精确恢复，未削弱。
- **file-store身份精度：Number相邻inode碰撞。** core首轮426/424pass/1fail/1原skip、5417.1748ms/exit1保留。directory与ledger各一条2^60/2^60+1受控身份、真实foreign文件字节的确定性RED为2/0pass/2fail、107.5847ms/exit1；旧Number漏检覆盖。修复所有lstat/FileHandle.stat使用EXACT_STAT{bigint:true}，sameIdentity强制精确bigint dev/ino，nlink===1n、读前后size/mtimeNs、lock/temp ownUnlink一致；snapshot/state数字schema不变。独立store/snapshot43/43pass、417.572ms，FOREIGN-EXACT-KEEP和无tmp保持，旧rename/链接/锁/预算/无fallback回归全部保留。

两条最终独立命令及24/24旧P1/P2/R5/drain/foreign Session回归（388.3963ms）均前台exit0、0fail/skip/cancel/todo、双输出完整且stderr空；命令见[测试报告](test-report.md)。27项OPS hash测试后allMatch=true，包含10core、registry/proc/watchdog/snapshot/state及12API/UI文件；独立CRLF-aware diff check为exit0、双输出空。

### owner HTTP与UI安全边界

既有server独立54/54pass、150.5319ms及UI独立52/52pass、177.2825ms由最终hash回核确认未漂移，本轮未冒称重跑。server owner65项属于不同命令集合。HTTP必须保留正式admit所得、仍有效的owner Peer并由服务器构造内部principal；Agent继续用原exec Session。POST严格listener origin/Host与same-origin Fetch Metadata、16KiB真实流预算、fatal UTF-8、JSON和动作白名单、purge confirm=true；浏览器提供的owner/session/principal不构成权限。GET只查询任务/健康，不转为任务控制。

21键DTO不增owner/nativeId/url/history/原生响应；错误码解释和raw错误分开。unknown POST仅发detail GET核对并保留人工锁，不自动重放；卸载abort pending request并清timer/listener。健康probe共享单飞、30s TTL、2s观察预算，单观察者取消不取消共享flight；dispose等待已启动真实probe child.close，迟到纯读取不后写。

core sole fresh full为431/430pass/0fail/1旧skip、5384.1355ms/exit0，core定向183/183pass、3963.0962ms；均由core执行，非独立审查者或文档owner重跑。来源和freeze hash见[阶段记录](phase-ledger.md)。

证据为实际Node/HTTP/FS加受控CLI输出/MDXP/DOM fixture。真实GUI因WCU_POLICY_DENIED未跑、真机Motrix桥与真实联网CLI未跑；当前上游HTTP2/stream/service错误另行零停机诊断，暂无与download的因果结论。

## Phase4 独立安全与资源真实性Gate：PASS

agent-1对冻结candidate完整只读审查7份production与3份新增core test，工具2文件slice既有独立5G保持；独立147+29+69=245/245G，0fail/skip/cancel/todo，全部foreground exit0、timedOut=false、stdout完整、stderr空。lead采纳进入P5；最终fresh-context两轴与实包/隔离profile仍待后续。命令、各轮RED和角色见[测试报告](test-report.md)。

- 严格SHA输入与unsupported引擎/目标均在adapter submit前失败；auto普通URL携hash首次Direct。durable verifying屏障可await且取消先检查，hash来自实际FD。无匹配hash/长度不公布final，E_HASH_MISMATCH不重试；atomic link成功则保留真实文件与metadata。
- part与目录链采用BigInt dev/ino、size、mtime/ctime和nlink身份；同inode外来改写仍保护foreign字节。先sync后无覆盖link，缺原子能力报E_ATOMIC_COMMIT，不回落覆盖写；清理仅移除仍为自身的未变化part。
- Range绑定含query的有效URL；同ETag跨资源不追加。优先strong ETag，weak/空/畸形ETag不借LM续传；完全无ETag时初始LM/Date证明至少60s，重连同LM且无任何ETag，无需重复Date。206偏移/total/长度/实际body/identity编码和part长度均验证；200/416/表示变化共用3attempt预算重启。
- 临时错误白名单、3总attempt、5s单等/15s累计与Retry-After honor-or-exit；永久TLS/权限/hash/身份/协议/取消不盲重试，取消sleep后零新GET。Motrix submission_unknown不重复提交、不自动换引擎。
- 受控req/res/TLS时序证明response.close不代替request.close；retry及cancel/dispose等待所有owned request/socket/FD真实close后才worker/lease结算，最终store.close不早于已启动mutation。原7边界RED、LM兼容RED和加强后的组合RED均保留；两新增close用例不虚构独立tests2 runner。
- 21键DTO、ledger schema_version=1、secret白名单和CLI真实能力保持；effective URL/query、validator、checksum输入仅内存，不新增敏感字段落盘。旧Session/unknown恢复与安全网络回归仍保持。

测试后33份OPS stat allMatch=true（12P4+21P2/P3保护）。guard/hook、guard/policy、net-policy、paths、staging相对base f151d208892febaed80fc6cce5f42ad5556a0c9d无差异；whole-project CRLF-aware diff check exit0、双输出空。core sole full574/573pass/0fail/1旧skip5403.2412ms归属agent-2，非审查者执行。

证据是受控transport/TLS/MDXP与实际Node/FS/hash/loopback；正式模块smoke、真实profile、真实Motrix、联网CLI、GUI分层记录。上游HTTP2/service故障根因和插件因果均未建立，不写已修复或绝对无关。

## 各阶段裁定

| 阶段 | 当前安全裁定 | 通过所需证据 |
|---|---|---|
| Phase0 | 审计已交接 | 基线、固定源码及风险已记录 |
| Phase1 | PASS，R1–R5全部关闭 | 固定快照、全量248/247pass/1旧skip、独立10/10与diff check0 |
| Phase2 | PASS，DLP2-R1/R2 closed | core全量337/336pass/1旧skip；独立6/6、hash前后一致、diff check0 |
| Phase3 | PASS，DLP3-R1及精确身份缺陷closed | 最终独立36/43/24项、既有server54/UI52、27hash一致及独立diff0；core full单列 |
| Phase4 | PASS，独立245/245G | 同freeze33hash、固定base保护差异空、独立diff0；core full单列 |
| Phase5 | review candidate；文档delta/最终full与实际包/CLI安装/模块harness通过，R09仍OPEN | 575/574pass/1旧skip与43hash；实际52file包；整profile正式ledger已观察；真实HTTP/auth/GUI及完整profile优雅卸载未验证 |

真实Motrix当前bridge fetch failed；真实GUI被工具策略阻止。这两项不以模拟代替真机通过，后续结果按实际证据追加。

## P5 最终候选安全与真实性核对（2026-12-08）

P5-SPEC-R1 已由独立审查关闭；已知 nativeId missing 的恢复状态持久化与双重载有定向证据。R09/no-nativeId 的确定只读查找/绑定仍 OPEN，release_approved=false；unknown保留/零重提与该未实现能力分列。final-standards/final-spec 对11文档delta均PASS，无新增候选阻塞，不冒作whole Spec完成。

agent-2唯一fresh full为575tests/574pass/0fail/1原有skip，5445.4089ms，foregroundexit0/fullstdout/stderrempty；postfull43/43 SHA一致。原网络/路径/Session/guard固定保护关系与历史独立gate保留，release-finalizer没有修改source/test或重复full。实际npm包52files/187040B/unpacked534703B，逐项tar清单一致，不含测试/QA/cache/ledger；SHA-256 172cdb19e6ac8a55dd7feda4ff7530b2eee62a88bbeba49d293f43fea6220498，安装同包不重包。

固定runner的任意argv尾部HIGH已由agent-1独立关闭；非smoke全局零尾参，smoke只接64hex SHA，所有profile/tgz/程序路径固定。online增量仅移除offline，经反向exact hash恢复旧PASS版本验证，最终60行/3580B SHA2056e45af1e50aabf34799bd4a1cb613addb27be2af8003de06bc28c9768dcf6。env-i与四home/AppData/tmp/cache全在QA；不复制用户凭据、无脚本执行、无Host/engine升级、无全局registry改动。offline失败原样保留，effects核实后才按root授权解析既有依赖；成功安装仅candidate+Schemastery及两项传递依赖。

正式resolver/harness各exit0；harness用实际candidate/Cordis/storage，5checks验证两轮磁盘重载及真实dispose/记录保留，其tools/routes/auth明确fixture。真实CLI整profile启动并创建正式download_nexus ledger，但HTTP检查由web_fetch在发送前报SSRF blocked: 127.0.0.1 is a private address；未更换hostname/shell/通道重放。故真实HTTP/auth/GUI均不写PASS，未追加模拟请求充数；新QA连接token仅存本地收据，不打印或加入产品账本。

仅自有job bash-eb013c86fb0c415e被停止且collect为killed，裸exit1是主动终止；56378无listener，原desktop56141listener仍存在；两份ledger及同tgz停止后SHA保持，未删除下载/账本/profile，未创建引擎任务。真实fullprofile优雅卸载仍未验证，不能由managed stop推定；模块harnessdispose有独立证据。对活动desktop无安装/删除/写配置/任务控制，但未做其用户文件额外前后快照。完整命令/原始结果见[安装验收](install-acceptance.md)与[发行验收](release-acceptance.md)。上游HTTP2/service未定因且插件因果not_established，未执行修复。
