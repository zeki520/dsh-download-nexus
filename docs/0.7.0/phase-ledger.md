# 0.7.0 阶段结果与关键裁决

本文按实际发生记录，每阶段通过相关测试、差异审查和安全复核才标通过。当前Phase1/2/3/4独立Gate均PASS，DLR-R1–R5、DLP2-R1/R2、DLP3-R1及file-store身份精度缺陷全部关闭；Phase5最终文档delta、唯一full与实际包/隔离CLI安装/模块harness已完成，整profile实际ledger已观察并停止保留；R09/no-nativeId仍OPEN，真实HTTP/auth/GUI未验证，release_approved=false。最终实际结果见文末，历史审查按发生顺序保留。

## 接手后的当前裁决（2026-12-08）

release_approved=false；spec_remaining_gap=R09/no-nativeId。R09 已证提交意图、unknown 保留及不重提；无 nativeId 的确定只读查询/绑定仍 OPEN。其余 review-candidate QA 已获 root 放行，最终 delta 与 sole fresh full handoff 后可打包和隔离安装；不称 final release 或十五项全部完成。

P5-SPEC-R1 已独立关闭：恢复查询明确 missing 后持久转为 interrupted/needs_confirmation/native_gone，连续两次磁盘重载保持；普通 live 查询及 cancel 路径保持原行为。runtime SHA-256 05b4034ca1bb69ed2fb4c0b11f9491b3710c5f7c9a36713aefad65a02c600560，recovery test SHA-256 fbd29aecefe99708ba28980c8c19c69485786cfce9938d343446fb927ca1f1ba；owner 129/129、独立 3/3 与 6/6 为定向 gate，尚不替代本次 fresh full。

固定版本 MDXP 研究（本地隔离 QA 产物（未入库）：download-nexus-070-mdxp-research/MDXP-IDEMPOTENCY-RESEARCH.md）已冻结；只读lookup在所核固定版本无公开确定关联链，保留unknown，product diff=0。release-finalizer接替已inactive且停写的agent-3，仅写docs/发行QA，agent-2仍为sole full owner。上游HTTP2/service未定因，未执行修复。下文P0–P4计数与RED为历史，不改写为R1后full结果。

## 已冻结工程裁决

- 当前原目录协作：<REPO_ROOT>；每个写入范围单一 owner，index.js 等共享组装文件通过串行交接，不覆盖用户修改。
- 原文第452行明确自主选择且无需提问；计划不新增确认停点，不commit、不push、不publish，不升级宿主/引擎。
- ctx.storageDomain 是正式首选。只有初始化时没有合适服务才用独立本地fallback；已有后端损坏、版本不匹配和unknown-state均fail-closed，保留原件和错误，不静默换库。
- 采用single/global单snapshot，宿主没有跨表事务；Windows原子写/持久化保证按实际后端说明记录，不扩大为跨进程exactly-once。
- browser owner通过retained peer.principal.kind==='owner'确认；Agent工具继续Session隔离。admit成功不自动等于任意任务管理权限；POST认证+严格同源+动作权限。
- 可选服务发现用ctx.get('storageDomain')；生命周期用ctx.inject(['storageDomain'],callback)。Inject没有optional数组语法，未注入上下文不直接读service属性。
- 核心agent-2、独立审查agent-1、后续UI agent-4、文档/打包agent-3。Phase gate前不并行改同一写入范围。
- package既有元数据和十五项flclash tracked modifications、全部邻接untracked文件保持；详情在baseline-audit.md。

## 阶段记录

| 阶段 | 状态 | 实际证据 | 下一步 |
|---|---|---|---|
| Phase0 | 审计与唯一基线已交接 | baseline-audit.md；host-compatibility.md；208/207pass/0fail/1skip | 按审查要求核对运行0.6.12差异 |
| Phase1 | PASS，R1–R5全部关闭 | 248/247pass/0fail/1旧skip；独立10/10、diff check0；冻结runtime079156f | 接Phase2，保持回归 |
| Phase2 | PASS，DLP2-R1/R2均closed | core全量337/336pass/0fail/1旧skip；独立R2六路6/6与diff check0 | 保持恢复/关闭回归；真实整profile留Phase5 |
| Phase3 | PASS，DLP3-R1与身份精度修复closed | core sole full431/430pass/0fail/1旧skip；最终独立36/43/24项全G，27hash一致，diff0；既有server54/UI52保持 | 后续Phase4独立实施与Gate，真机证据不外推 |
| Phase4 | PASS，冻结candidate独立245/245G | core sole full574/573pass/1旧skip；33hash一致、旧guard差异空、diff0 | P5文档/metadata freeze与fresh两轴，实包/profile另验 |
| Phase5 | review candidate；release_approved=false | R1独立closed；R09/no-nativeId OPEN；文档delta与sole fresh full待handoff | root已授权后续实际tgz/SHA与隔离profile QA |

## Phase1 首轮审查：needs_revision

2026-12-07首轮候选全量237项、236pass、0fail、1既有skip并未形成阶段通过。独立审查agent-1复现两项高优先级问题，核心owner另以新增边界RED测试发现两项问题；该轮在修复中，Phase2当时未开始；最终PASS见下文。

| 来源/编号 | 已复现行为 | 修复验收要求 |
|---|---|---|
| 独立审查 DLR-R1（高） | lib/runtime.mjs:236把Motrix native waiting→queued误判为本地待获取lease，cancel未发RPC；nativeControlCalls=0、lease仍为1 | 区分本地queued与已有nativeId的native waiting；cancel抵达原生任务并等停止确认后单次释放lease |
| 独立审查 DLR-R2（高） | lib/runtime.mjs:140–142在取消先到后仍接受submit迟到completed，control返回completed | 明确取消与迟到回执的因果顺序；已接受cancel不得被迟到completed覆盖 |
| 核心自测 DLR-R3 RED | native disappearance时strict watchdog已untrack，但runtime未同步终态/释放lease，lease仍为1 | 外部消失进入明确异常状态，并完成真实资源结算 |
| 核心自测 DLR-R4 RED | Motrix立即terminal回执bytes=20、maxBytes=10仍直接completed | terminal快照同样执行字节上限检查，不得绕过限制 |

暂停确认时序检查通过仅属于当前fixture覆盖；修复完成仍需相关测试、完整回归及独立复审。上表行号对应本次审查候选，后续改动会漂移，不作为最终源码行号。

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

## Phase2 实施接口与fixture迁移

openTaskStore/Store/ready接口见[恢复合同](persistence-recovery.md)。agent-2写核心，agent-4只写index与entry tests的最小持久化wiring，Operations UI留Phase3。旧test/tools.test.mjs三项同步apply fixture将等价迁移为await就绪；保留原断言，不skip/削弱、不提前注册、不写真实home测试账本。Windows OPS METADATA_UNSUPPORTED/os1307属编辑工具兼容，使用已验证Host literal edit，不改ACL或权限。

## Phase2 存储分片历史needs_revision与DLP2-R1独立关闭

2026-12-07独立审查真实TEMP文件系统复现：lib/task-store.mjs:130–146先序列化/写入/fsync/rename，随后statLedger/regular（:99）才发现超过MAX_LEDGER_BYTES=8MiB。strict合法snapshot含一条HF completed记录、1025个合法8192字符files项，编码后8400355 bytes。save抛E_STORAGE_PATH时旧健康ledger已被替换，close/reopen仍同样报错；原有39/39 GREEN因此只保留为历史候选，未覆盖保存前字节界限。复现exit0、stdout完整、stderr空，是实测磁盘行为，不是fake fs。

候选task-store SHA-256为64ff673a94e97401c63f1271caa92e1bbd802ccbbdc3e758a2f2307c00c3292d，task-snapshot为15ef029057c38eae77f02d7ef2bd94179c355b4d71418f22983d1ac38a58e049；行号仅对应此审查候选。已交core优先RED→GREEN：必须在触碰健康ledger和调用外部Host setter前校验实际UTF-8序列化字节预算；过大保存保留原bytes、同一handle可继续读/保存、close/reopen健康，临时文件与锁按已有合同收束。该时点仍需相关回归与独立复审；Phase2最终裁定见下文。

修复候选追加：core已先RED（ASCII1025×8192、中文350×8192真实FS两项均失败，2/0pass/2fail、230.7547ms、exit1），再在admit和任何IO前执行JSON.stringify与Buffer.byteLength(..., UTF-8)，按同一8MiB预算拒绝。超限E_STORAGE_LIMIT是已知拒值而不隔离handle；原bytes不变、无tmp，随后合法save与close/reopen均健康。三个store/snapshot测试集41/41pass、0fail、0skip、315.5369ms、exit0；新task-store为178行、SHA-256 e992b634e04ea5239af32c7d4eef188eccea7d24d6073b350d65bf803ae5144c。当时DLP2-R1待独立复核，不因core GREEN自动关闭；Phase2整体未PASS。

独立关闭追加：agent-1核对task-store为e992b634e04ea5239af32c7d4eef188eccea7d24d6073b350d65bf803ae5144c，test/task-store-file.test.mjs为155行、ef2588abdf6426a34a095edb8dbe80bf06358d4c303f627d42416ed7b054da9c。实际node --test --test-name-pattern="encoded budget rejects" test/task-store-file.test.mjs结果2/2pass、0fail、0skip、207.7705ms、exit0、stdout完整、stderr空；ASCII与中文真实FS均证明原bytes不变/无tmp/后续有效save、close、reopen正常。DLP2-R1已由独立审查关闭；该时点仅关闭此finding，Phase2最终裁定见下文。

## Phase2 历史冻结候选：全套GREEN，后续独立Gate需修复

2026-12-07 core唯一全量npm test（node --test "test/**/*.test.mjs"），job bash-31dccf50db4e4be3已collect为completed、exit0：331 tests、330pass、0fail、0cancelled、1原有skip、0todo、5434.962ms。Phase1的248项→331项，新增83项由store/snapshot41、recovery26、entry新增16组成。唯一skip仍是原staging symlink创建环境限制；无新增skip或断言削弱。该次全量GREEN是历史冻结候选证据；后续独立gate发现DLP2-R2并判needs_revision，未形成Phase2 PASS，Phase3仍未开始。

核心定向node --test test/task-recovery.test.mjs test/runtime.test.mjs test/runtime-reliability.test.mjs test/registry.test.mjs test/queue.test.mjs为75/75pass、0fail、0skip、1507.8451ms、exit0；entry实际命令node --test --test-reporter=tap test/entry-integration.test.mjs test/entry-wiring.test.mjs test/tools.test.mjs为22/22pass、0fail、0cancel、0skip、176.5669ms、exit0。entry stdout完整含3条预期故障注入清理警告，stderr空；5项使用真实产品index+core/store，Host工具/route注册边界仍为fixture，不是真DSH profile加载。另11项entry合同、6项旧tools断言保留。CRLF-aware diff check exit0，父会话已OPS stat确认冻结候选关键hash匹配。

冻结源码SHA-256（行数仅对本候选）：runtime497行为fe81fec8c552fb9ec819cacd5a5d35a06c16677705162f155320404574870bc3；conductor380行为bc04507094806e60c121a413a79474d1af5ae3355960b476fcf8d3cf42ddc739；engine-queue152行为267ddf18bf72f08b0d4eaa0038dca690cbde487ce9d5e3bf5a0f83e6e5fafb07；registry201行为f1d0a6a1baaee12b162407484ea3f97a331aa6bf56301121f6262c855b4aa4a7；task-store178行为e992b634e04ea5239af32c7d4eef188eccea7d24d6073b350d65bf803ae5144c。Phase1旧hash继续只作历史证据。

本候选覆盖strict load/ready barrier、白名单disk、正式Host优先且错误不换库、file排他原子/fsync/身份/UTF-8预算、MDXP前持久化prepared/dispatching、未知写/未知ack不重提、owner/native alias恢复、已知Motrix ID对账与watchdog/cap、历史容量adopt、Direct/CLI旧handle interrupted且不claim复用PID、同Promise dispose join load/worker/final save/close、封口后status只读不再IO与queued purge微任务再次检查封口。DLP2-R1已独立关闭，其他恢复及资源路径仍由最终独立gate裁定。

真实边界：temp FS和本地Node child crash为实际执行；crash遗留stale lock后由fixture显式手动清锁再reopen，并非自动崩溃锁回收。Motrix使用实际adapter配模拟transport，不是真桥；HF/yt child不是外部真实CLI下载。真实DSH仅先前已装正式storage模块独立smoke，整profile重载、真实Motrix恢复、GUI视觉仍未验证；见[正式存储实测](formal-storage-smoke.md)与[隔离安装合同](install-acceptance.md)。

## Phase2 历史独立Gate：needs_revision，DLP2-R2（后续已关闭）

2026-12-07独立审查在冻结runtime SHA-256 fe81fec8c552fb9ec819cacd5a5d35a06c16677705162f155320404574870bc3上复现：status refresh已经进入ingest的overlimit清理且purge gate尚未结束，dispose只join job.promise/controlPromise，遗漏已经开始产生副作用的refresh生命周期。store.close后仍继续native.status、transition与save；实际fixture trace为[read,close,disposed,late,late-save]，exit0，无外部RPC或文件操作。此证据是内存可控调度复现，不写真DSH/Motrix通过或故障。

同根因watchdog补充，合并于DLP2-R2而不另增finding：独立审查在旧watchdog SHA-256 d9b5b983ad2182cae23eaa26be54fc5afb984992bcf326b72ba6ff9e9da9e320中定位:100 purge→:102确认status早于:113 closed检查，lifetime:126→127→132存在同类顺序。纯内存tickNow以gate暂停purge→closeAll→放行，实际trace为[read,closed,late]、exit0、stderr空，无外部RPC/文件。修复范围已明确包含最小watchdog与其测试：等待已经开始的mutation，并阻止close后的native RPC；不是将纯迟到只读查询一律纳入阻塞卸载。

当时DLP2-R1保持独立closed，新DLP2-R2为HIGH open，Phase2判needs_revision，Phase3尚未开始。331/330pass/1原有skip只保留为历史候选；后续R2修复与最终PASS见下文。

已交核心owner RED→GREEN：dispose须join已开始的mutating refresh/cleanup并在真实清理结束后才close store；保留旧的纯只读迟到查询可忽略策略，不为等待无副作用的卡住读取而阻塞卸载。验收要求停止后的native RPC/transition/save为零、无unhandledRejection，purge与lease结算各一次；需相关回归、唯一全量与独立复审后再裁定。

## Phase2 最终独立Gate：PASS（DLP2-R1/R2 closed）

2026-12-07独立审查agent-1判定Phase2 PASS，lead已正式采纳；DLP2-R2关闭，DLP2-R1保持closed。以下覆盖产品store/recovery、entry就绪屏障及资源收束，不扩大为Phase3–5或0.7.0整体完成。

core唯一全量实际前台执行npm test → node --test "test/**/*.test.mjs"：337 tests、336pass、0fail、0cancelled、1原symlink环境skip、0todo、5384.0926ms，exit0、stdout完整（truncated:false）、stderr空，无后台job。331项仅为上文历史候选；新增R2六路后337项。core另实际执行关联集合107/107pass、0fail、0skip、1603.4799ms、exit0，CRLF-aware diff check exit0。文档owner与独立审查者均未重复执行full。

agent-1完整OPS读取下表三份冻结文件，测试前后SHA-256均保持一致；独立实际命令：

```bash
node --test --test-name-pattern="dispose joins status-triggered|dispose joins watchdog purge|watchdog close drains started|dispose ignores an outstanding pure status read" test/task-recovery.test.mjs
```

结果6 tests、6pass、0fail、0cancelled、0skip、358.0708ms；实际前台exit0、stdout完整、stderr空。独立CRLF-aware diff check exit0、双输出空，全程只读。

| Phase2最终冻结文件 | 行数 | SHA-256 |
|---|---|---|
| [runtime](../../lib/runtime.mjs) | 512 | f4488e80a626d01864d7427a675a263e380846fe0e016a61421bd9c1039e4881 |
| [watchdog](../../lib/watchdog.mjs) | 236 | cb633d47342df4778a2a65ecca4cd541caa917dc07ab86297a4a5ae5ce516490 |
| [task-recovery测试](../../test/task-recovery.test.mjs) | 477 | 6f77fe2e3e5a6385a4870f795f5911665bf7ee772f5f8b9040434a679e29aebe |

store仍为e992b634e04ea5239af32c7d4eef188eccea7d24d6073b350d65bf803ae5144c，conductor仍为bc04507094806e60c121a413a79474d1af5ae3355960b476fcf8d3cf42ddc739。这些hash与行数只描述Phase2验收快照，后续Phase3变更另冻结。

已核实机制：runtime在mutation dispatch前登记coalesced cleanup与Set；dispose先同步封口，再join workers/control、watchdog drain及cleanup，最后save/close。watchdog closeAll返回同一drain Promise，limit/lifetime control返回后closed guard先于确认RPC。六路证明store.close之后零RPC/save、无unhandledRejection、purge一次且真实lease release一次；未确认外部停止时不虚假释放。纯只读status迟到成功/失败均忽略，不join卡住读取、不触发清理或后写。

Phase2通过后Phase3进入实施：core owner补可信overview/queue/health/资源seam，UI owner负责独立Operations与鉴权路由，agent-1只读独立审查；本段保留启动时分工，最终P3结果见下文。真实Motrix桥、实际GUI、整宿主profile及最终全局security/Session/API审查仍待各自实证；不将TEMP文件系统、Node child或模拟transport扩大为真机完成。

## Phase3 overview冻结合同与core实施计划（历史计划，结果见下文）

本节保留实施前冻结合同与agent-2执行顺序；对应项目已按下文真实RED/GREEN、hash及独立Gate验收。Phase2 PASS与上文337项结果仍仅属于Phase2快照，不用后续结果覆盖历史。

### 已冻结合同要点

- 新增management.overview(filters={}, {principal,refresh=false,signal}={})；沿用management的可信owner principal校验，HTTP鉴权与严格同源仍由entry/route负责，Agent工具Session隔离保持。
- 保持TaskDTO现有21键与旧list/stats兼容。overview按既有过滤语义复用任务集合，counts、transfer、recent_failures为filtered视图；engines健康、queue容量及恢复债务、Host进程真实memory为global视图，两种口径应明示。
- availability、未知null及as_of明示。Host进程memory不写成整机RAM或下载专属内存；缓存任务速度不写成实时网卡带宽。Direct未知total以及HF活动回调中的占位progress=0投影null；runtime仅保存非持久化的真实metric样本。
- engine健康缓存TTL为30s；共享probe单飞，观察预算2s；refresh与signal按冻结合同处理，不新增自动timer。观察者abort、预算到期及共享probe生命周期均需测试，避免迟到结果或观察者退出引入错误状态。
- 卸载须join已启动真实probe child直至close，再完成资源/存储收束；纯probe迟到结果不回写，不扩大为等待任意卡住的纯只读查询。延续Phase2关闭屏障和未知外部状态不虚假释放资源的约束。
- queue.stats(includeIdle)为opt-in扩展，旧默认输出保持；仅按需增加engine probe hooks。此分片只补可信overview与必要观测seam，不进入Phase4下载、Range、重试或完整性改造。
- 完整exact overview schema由lead冻结后经agent-2直发agent-4/agent-1；本节记录合同语义，最终接口文档须按候选schema和实测核对，不自行补字段。

### core实施顺序与验收检查点

以下为已实际完成的agent-2执行顺序，证据见下文。core文件由agent-2单一owner写入，agent-4负责UI/route，agent-1负责独立审查，agent-3只维护文档。

- [x] **1. 先建立overview RED合同。** 新建test/overview.test.mjs，覆盖auth、filters、未知metric、缓存采样、queue恢复债务、健康TTL/单飞/超时、observer abort及dispose等待真实probe child.close。计划命令node --test test/overview.test.mjs；先记录有效RED，随后保留断言验GREEN，不使用skip或削弱断言。
- [x] **2. 扩展runtime观测投影。** 修改lib/runtime.mjs，保持21键DTO，以非持久化真实样本支撑metric，并复用list过滤生成summary；验收Direct未知total/HF占位0为null、filtered统计正确、旧list/stats及Session行为不变。
- [x] **3. 实现conductor overview与关闭屏障。** 修改lib/conductor.mjs，接入可信principal、有界健康缓存和真实Host进程memory；验收30s TTL、单飞、2s观察预算、abort、refresh与卸载时序，已启动真实child须close，纯迟到probe不得后写。
- [x] **4. 最小扩展queue与probe hooks。** 修改lib/engine-queue.mjs的stats(includeIdle)及必要engine probe hooks；验收旧默认不变、idle可显式包含、容量与adopt恢复债务真实可解释，测量不得产生下载提交或Phase4改造。
- [x] **5. 定向GREEN、schema/hash冻结及UI合流。** core提供实际命令、exitCode、完整性标记、结果计数、文件hash与完整schema；相关集合GREEN后交UI与独立审查。UI合流后由core唯一执行npm test；Phase3最终通过仍需相关测试、全量、diff检查及独立gate。

计划内合同已由最终P3 Gate验收；具体命令、原始失败和冻结源码在下文列出。真实Host/GUI和模拟transport继续按证据类型分别记录。

## Phase3 最终结果与独立Gate：PASS

2026-12-08，agent-1对最终冻结candidate给出readonly PASS，lead正式采纳；DLP3-R1和file-store身份精度缺陷均closed，当前P3无剩余阻塞finding。通过范围是overview、owner HTTP与Operations及必要的store精度修复；只放行后续Phase4独立实施与Gate，不代表Phase4通过、最终全局安全、安装或整个0.7.0完成。

### 历史RED与修复顺序

- 最初overview合同RED为20 tests、0pass、20fail、0skip、136.6347ms、exit1；随后原33例合同保持，最终新增parser三路后共36例。
- P3首轮唯一integrated npm test为426 tests、424pass、1fail、1原有skip、0cancel、0todo、5417.1748ms、前台exit1；stdout完整、stderr空。失败为旧changed directory identity用例的Missing expected rejection，不能记成环境skip或最终GREEN。
- 精度缺陷确定性RED：node --test --test-name-pattern="identity above Number precision" test/task-store-file.test.mjs；2 tests、0pass、2fail、0skip、107.5847ms、前台exit1。受控directory/ledger inode分别为2^60与2^60+1，Number碰撞使旧实现漏检并覆盖真实磁盘foreign bytes。
- DLP3-R1 parser RED：node --test test/overview.test.mjs test/task-store.test.mjs test/task-store-file.test.mjs test/task-snapshot.test.mjs；79 tests、78pass、1fail、0skip、3806.9987ms、前台exit1。实际parser→createYtdlpEngine受控CLI输出→runtime→overview缺速率一路错误成为0/complete/sampled1；期望null/not_collected/sampled0/unknown1/as_of=null。真实0与正速率两路已通过。
- 最小生产修复为yt-dlp缺速率分支0→null；store所有lstat与FileHandle.stat使用EXACT_STAT{bigint:true}，sameIdentity精确比较bigint dev/ino，nlink为1n、读前后使用mtimeNs。BigInt只用于FS metadata，不改变snapshot/schema数字。旧fsImpl转发options并断言身份确实变化；foreign bytes、rename unknown与原断言保留。

两项修复后core定向实际183/183pass、0fail/skip/cancel/todo、3963.0962ms、前台exit0，stdout完整、stderr空；命令见[测试报告](test-report.md)。随后唯一fresh integrated npm test为431 tests、430pass、0fail、1既有symlink skip、0cancel、0todo、5384.1355ms、前台exit0，stdout.truncated=false、stderr空。full由agent-2执行，agent-1与文档owner没有重复full；426首RED始终保留。

### 独立复核与不同集合口径

agent-1最终实际执行overview 36/36pass（3883.6731ms）、store/snapshot 43/43pass（417.572ms）、旧P1/P2/R5/drain/Session指定pattern 24/24pass（388.3963ms）；三命令均前台exit0、0fail/skip/cancel/todo、stdout/stderr完整且stderr空，完整命令见[测试报告](test-report.md)。独立git -c core.whitespace=trailing-space,space-before-tab,cr-at-eol diff --check -- dsh-download-nexus在workspace cwd为exit0、双输出空。

较早server owner65/65pass（198.5237ms）与独立54/54pass（150.5319ms）属于不同测试集合；独立server仅四个test文件，不含entry-integration或overview，不相加或冒称重跑65。较早UI owner同五文件52/52pass（173.3242ms），独立52/52pass（177.2825ms）。最终27项OPS hash全匹配，维持既有server/UI独立slice效力，不冒称刚重跑；12个API/UI文件包含在该次回核。

独立逆向核对：将yt-dlp唯一缺失分支null还原0，精确得到旧SHA 7add4e6cb920f7151a0d08e8a2329fc21ef48f8dba2be8697a16eed6469a07c0；overview移除新import与末尾三例并恢复EOF空行，精确得到旧SHA a493f1c98c0fb39c526cd9eec7210f34a7ad06dc6c31eba4c82ab8e7423b721b，证明原33例断言未弱化。

### 最终冻结哈希

| Phase3 core与必要精度修复文件 | 行数 | SHA-256 |
|---|---|---|
| [lib/conductor.mjs](../../lib/conductor.mjs) | 503 | 1c2a1df8855864002696eee2f1a06ee86f02f531c66d9ae5e6bf621be810823a |
| [lib/runtime.mjs](../../lib/runtime.mjs) | 563 | f724f897b5f82303408f16ff5a5fd844beb8702fa3f9b64495858f31e5ad33fd |
| [lib/engine-queue.mjs](../../lib/engine-queue.mjs) | 153 | ec643379704c0e2b5da71091f46d21d3f1dbf0b45f55531cfa1e0a3023fd6e70 |
| [engines/motrix.mjs](../../engines/motrix.mjs) | 303 | 73609cccfdd72c2b2db951c0729bfe525016364995d2466dd454931139b8291f |
| [engines/direct.mjs](../../engines/direct.mjs) | 110 | 0308278a42f3d36fb45e7266c32d5f7d71e77b71fca04c83dbd994ea8bb6ba60 |
| [engines/ytdlp.mjs](../../engines/ytdlp.mjs) | 286 | 12d3dd4b69e71e03b8485f0bf24f9ba9fc3053320db994f2d5dc98917c9580a1 |
| [engines/hf.mjs](../../engines/hf.mjs) | 228 | c07ca6b11503a17d5fe0d12c3194fe635beb77109297dcf0560179cbd936cf6e |
| [test/overview.test.mjs](../../test/overview.test.mjs) | 559 | da5bf701e97d78d6a06e844c5bab1432fba6e92ddc2bced8b210e84a76264116 |
| [lib/task-store.mjs](../../lib/task-store.mjs) | 179 | 5d77b376bfaeb9c072cbe8bd1d98fd861c792c37dfb35d79bdea2cdbde15cf26 |
| [test/task-store-file.test.mjs](../../test/task-store-file.test.mjs) | 190 | 7a871041c028c0d8e781b25837e5ccfcc2744836e8f1c7048003f37032d4a4ec |

UI入口为[lib/client.js](../../lib/client.js)，SHA-256 01a800c737e8d29132d329f732010f0daf79b4cb5e02d01d1ef654539590fb22；[status-route](../../lib/status-route.mjs)为e3d06cf8caa1b096350ce94cd007b208a4c3768d2e9e152707c823183d88ceb3。该route最后差异严格还原仅为EOF少一个newline；server语义沿用已审查冻结候选。上文Phase2旧hash仅描述历史快照。

证据范围为实际Node child/HTTP/FS加受控CLI输出、MDXP及DOM/hooks/fetch/clock fixture。HF真实adapter经实际Node夹具生成7B并由真实staging扫描/移动/stat确认7B；并非真实hf或yt-dlp联网下载。真实GUI仍WCU_POLICY_DENIED、真机Motrix桥和联网CLI未测。上游HTTP2/stream/service错误另行零停机只读诊断，暂无与download的因果结论。

## Phase 4 冻结执行合同（已独立验收）

P4 三 gate 细案已落到[Direct 可靠性计划](../superpowers/plans/2026-12-08-direct-reliability.md)：自有 part/hash/原子发布 → representation/Range → 有限 retry/durable verifying/关闭屏障。core 单写生产源码与 core 测试；工具 schema 为 agent-4 已分派 slice；文档由 agent-3 维护，agent-1 独立 gate。

本节保留当时的计划与候选冻结合同；P4最终独立证据已到齐并在下文一次归档。集中GREEN或core full单独不构成PASS，当前裁定依据同freeze独立245G与33hash。P5已放行metadata/docs准备，实际pack/隔离安装继续等待全局fresh两轴；QA harness不抢先执行候选。

## Phase4 最终独立Gate：PASS

2026-12-08，agent-1 readonly独立复核PASS，lead正式采纳并放行P5；当前冻结candidate无新增确认阻塞项。core产品/测试继续冻结，P5只改获批metadata、文档和交付证据。P4通过不代表全局fresh review、实际tgz、整profile或真机引擎已经验收。

历史helper25 RED→25G、transport48 RED→105G、adapter22新增RED（70tests/48G/22F）→127G，已从原始恢复日志核对；原交接未逐字记录这三轮shell命令，报告保留runner归属和确切计数/时长，不由文件名编造命令。原7边界RED、LM兼容RED及加强request.close组合RED均保留，详见[测试报告](test-report.md)。response-close新增两路是组合runner中的子测试，不存在独立tests2 RED/GREEN汇总。

core最终集中19/19pass、358.9191ms；sole fresh npm test为574tests/573pass/0fail/1原有symlink skip/0cancel/0todo、5403.2412ms、foreground exit0、stdout完整、stderr空，测试后12份P4 freeze hash保持。文档owner及独立审查者未重复full。

独立agent-1实际147/147pass（1160.949ms）、29/29pass（358.7735ms）、69/69pass（1517.6201ms），合计245/245、全0fail/skip/cancel/todo，foreground exit0/timedOut=false、stdout完整、stderr空。工具schema较早独立5/5另列，不合并成上述245；此前server54/UI52未重跑，以33项测试后OPS stat allMatch=true维持效力。33项为12P4与21份P2/P3保护文件，完整命令见[测试报告](test-report.md)。

独立whole-project CRLF-aware diff check为exit0、双输出空；guard/hook、guard/policy、net-policy、paths、staging相对固定base f151d208892febaed80fc6cce5f42ad5556a0c9d的git diff --name-only输出空。HTTP与Direct修改限定获批可靠性路径；没有因此宣称所有代码同blob。job_list为空。

### P4冻结文件SHA-256

| 冻结文件 | 行数 | SHA-256 |
|---|---|---|
| [lib/http.mjs](../../lib/http.mjs) | 484 | 3e654c93ec4f44f8503c66c40d4160926d39cb4b6107bf9d58f0df53e9aa6e89 |
| [lib/direct-part.mjs](../../lib/direct-part.mjs) | 119 | d8b0ea726aba9e0481229762c2099c48e92fef1b1a23f4d0473805b0f2040006 |
| [lib/integrity.mjs](../../lib/integrity.mjs) | 36 | 512bd3baabf6dad4d0e5bec8bba63649243854a9fc1b53d28aeba4281dda86da |
| [lib/retry-policy.mjs](../../lib/retry-policy.mjs) | 43 | b7383534be4fde5a77d7a3d4ab16d79901bdd1e476dfcbc1487024a4c835804e |
| [engines/direct.mjs](../../engines/direct.mjs) | 113 | 61761843859284551bc907c1cebbb6093aa9f22b49ede74fe58c5c44f10bc140 |
| [lib/conductor.mjs](../../lib/conductor.mjs) | 511 | 3f9e245f62ea6a81e5844e6b2fa4f355bcd9570e50a2e4c981926baa2cb7aa6d |
| [lib/runtime.mjs](../../lib/runtime.mjs) | 573 | 6fa808f2ad510a1c4c27a9cc4177a1fb1f0149a93c741ed98010db922494f2d0 |
| [test/direct-reliability.test.mjs](../../test/direct-reliability.test.mjs) | 541 | ed02b94782396b0fbb48273e1d1b06948393749f5df9426547e7539dc0bb973b |
| [test/integrity.test.mjs](../../test/integrity.test.mjs) | 224 | b85fd824d9727e891b68b72b18e9cb732280274b4cf4bf7716ee2c04f428cb06 |
| [test/retry-policy.test.mjs](../../test/retry-policy.test.mjs) | 81 | 627d7b797d38f1471595fe7d1586a75458e110b5fa96ae12090091b9dcdd2a85 |
| [tools/index.mjs](../../tools/index.mjs) | 392 | 37fd3a781564536a56c5f610ba2b1f045b03fa7013bed401d50f14056cf3ca81 |
| [test/tool-integrity.test.mjs](../../test/tool-integrity.test.mjs) | 73 | e20ddc32a2d4bbab431b238793ede6d0ca231d416cff72d09850134c222ddeb2 |

证据包含真实TEMP FS/hash、短时loopback、Node child及受控req/res/TLS、MDXP、CLI输出/DOM fixture。真实Motrix桥、外网hf/yt-dlp、Host GUI未运行；正式storage模块直接调用仍不等于整profile。上游stream/service只读诊断仍未定因，不宣称已修复或插件绝对无关。

## 当前真实环境观察

运行plugin0.6.12/Host Node v24.21.0保持；原始本地source0.6.11、P5候选package0.7.0/test Node v24.22.1分别记录。Motrix bridge当前fetch failed；旧endpoint发现不当作连通成功。Direct、yt-dlp2026.10.26、HF CLI doctor可用不等于本次新runtime已真实验收。

六份首轮设计文档已执行md-format-fixer规则检查：232/43/30/47/40/73行，表格空行/列数、围栏、标题空行均0问题。后续更新继续检查；不写已安装技能的fix-log以免越出授权写入范围。

## P5 review candidate 最终执行（2026-12-08）

P5-SPEC-R1 由独立审查关闭：recovery missing 持久 interrupted/needs_confirmation/native_gone，连续两次磁盘重载保持；最终 runtime SHA-256 05b4034ca1bb69ed2fb4c0b11f9491b3710c5f7c9a36713aefad65a02c600560、recovery test SHA-256 fbd29aecefe99708ba28980c8c19c69485786cfce9938d343446fb927ca1f1ba。原文171的 R09/no-nativeId 安全只读查找/绑定仍 OPEN，固定版本研究未发现公开确定 lookup；unknown保留/零重提不冒充该缺口完成。root 明确允许完成其余候选QA，release_approved=false。

release-finalizer 接替已停写 agent-3，批量校准11份文档并完整OPS回读/md-format/diff后freeze；final-standards 和 final-spec 文档 delta 均 PASS，无新增候选阻塞。agent-2 唯一 fresh npm test 为575tests/574pass/0fail/1原symlinkskip/0cancel/todo、5445.4089ms，foregroundexit0、stdout45600characters完整、stderr空；postfull43/43hash一致，原7 release guards在该full覆盖。README/CHANGELOG/package/source/test随后保持冻结，未重复full或重包。

root 明确handoff后实际npm pack一次，52files/187040B/unpacked534703B；SHA-256 172cdb19e6ac8a55dd7feda4ff7530b2eee62a88bbeba49d293f43fea6220498。实际tar清单逐项相同，docs/test/QA/账本未打入包。README 双语化与截图整理后重新打包的公开发布包为 191385B/53files/unpacked549953B、SHA-256 11dba7bdd0206516e58ce080c647dc4188fc00b6117912f5e0b6ec29c26686b7，与本 QA 阶段包不同，属发布期实际资产。先offline正式CLI因ERR_PNPM_NO_OFFLINE_META exit1，effects核对无candidate/lock/deps后，root授权同registry下载现有依赖；固定zero-tail runner只移除offline，经agent-1独立PASS才执行，online安装exit0。最终runner SHA-2562056e45af1e50aabf34799bd4a1cb613addb27be2af8003de06bc28c9768dcf6。

正式resolver和已审frozen harness各exit0。真实已安装candidate+Cordis/storage两轮磁盘重载、ready/dispose、终态保留5checks；tools/routes/connection明确fixture。独立正式CLI整profile在127.0.0.1:56378启动，实际创建候选正式download_nexus ledger，安装与实际存储均有记录。web_fetch在发送前被私网SSRF限制，真实HTTP/auth未验证，不换通道重放；GUI/Motrix/外网下载未跑。仅自有job bash-eb013c86fb0c415e被managed stop并collect为killed，56378无监听、原56141listener仍在、两ledger和包/profile保留。stop非优雅fullprofile dispose证据；后者未验证，模块harness另有await dispose证据。

全部实际命令、收据、artifact与边界见[发行验收](release-acceptance.md)、[隔离安装验收](install-acceptance.md)及[需求矩阵](acceptance-matrix.md)。上游HTTP2/service root_cause仍undetermined，插件因果not_established，未执行修复。不标final release或十五项全部完成。
