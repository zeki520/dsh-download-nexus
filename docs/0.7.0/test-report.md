# 0.7.0 测试报告

状态：Phase1/2/3/4为历史独立Gate；P5-SPEC-R1已独立closed，R09/no-nativeId仍OPEN。release_approved=false；spec_remaining_gap=R09/no-nativeId。R09 已证提交意图、unknown 保留及不重提；无 nativeId 的确定只读查询/绑定仍 OPEN。最终575/574pass/0fail/1旧skip、5445.4089ms与实际包/正式安装/模块harness证据已记文末；整profile实际ledger已观察，真实HTTP/auth/GUI未验证；不称final release或十五项全部完成。 最终fresh full由agent-2唯一执行，release-finalizer接替已停写agent-3的文档/发行QA。

## R1后当前定向证据

P5-SPEC-R1 已独立关闭：恢复查询明确 missing 后持久转为 interrupted/needs_confirmation/native_gone，连续两次磁盘重载保持；普通 live 查询及 cancel 路径保持原行为。runtime SHA-256 05b4034ca1bb69ed2fb4c0b11f9491b3710c5f7c9a36713aefad65a02c600560，recovery test SHA-256 fbd29aecefe99708ba28980c8c19c69485786cfce9938d343446fb927ca1f1ba；owner 129/129、独立 3/3 与 6/6 为定向 gate，尚不替代本次 fresh full。

原文171无ID安全只读关联未实现；固定版本 MDXP 研究（本地隔离 QA 产物（未入库）：download-nexus-070-mdxp-research/MDXP-IDEMPOTENCY-RESEARCH.md）仅为固定源码研究，不是真实bridge测试。以下574/573pass/1skip为R1前P4历史，fresh full结果另行追加，不删除历史RED。

## 升级前全量

- npm test → node --test test/**/*.test.mjs，Node v24.22.1。
- 27个测试文件；208 tests、207 pass、0 fail、1 skipped；exit0；5271.4239ms。
- 唯一skip：test/staging.test.mjs:27，removeTreeNoFollow deletes a link, never its target；原因原文 symlink creation is not permitted on this host。
- 定向复核node --test test/staging.test.mjs：8 tests、7pass、0fail、1skip；Windows directory junction用例通过。
- 公开0.6.12/219项另有11增量（2个Motrix顶层+8子测试+1UI），不能替代本地208项的实际结果。

## 阶段结果

| 阶段 | 自动化结果 | 独立审查 | 证据类型 |
|---|---|---|---|
| Phase0 | 208/207pass/0fail/1skip | 已审计交接 | 实际工作区Node测试 |
| Phase1 | 248/247pass/0fail/1旧skip；5301.9016ms；exit0 | PASS，R1–R5关闭；独立10/10与diff check0 | Node child与Motrix模拟transport，非真实下载CLI/真Motrix |
| Phase2 | 337/336pass/0fail/1旧skip；5384.0926ms；exit0 | PASS，DLP2-R1/R2 closed；独立6/6与diff check0 | 真实TEMP FS/Node child与模拟Motrix；整profile仍待测 |
| Phase3 | core sole full431/430pass/0fail/1旧skip；5384.1355ms；exit0 | PASS；最终独立36/43/24项全G，既有server54/UI52与27hash保持，diff0 | 真实Node child/HTTP/FS加受控CLI/MDXP/DOM；真机GUI/桥/联网CLI未测 |
| Phase4 | core sole full574/573pass/0fail/1旧skip；5403.2412ms；exit0 | 独立245/245G，33hash一致、diff0；工具5G另列 | 实际Node/FS/hash/短时loopback与受控transport/TLS/MDXP |
| Phase5 | R1 owner129G，独立3G/6G；fresh full待唯一owner | R1 closed；R09/no-nativeId OPEN；docs delta待 | dryrun/实包/SHA/正式CLI隔离profile分别登记 |

十四新增测试组的逐项映射见acceptance-matrix.md；通过后必须补真实测试路径、命令、tests/pass/fail/skip和关键断言证据，不删除旧用例或弱化断言。

## Phase1历史：首轮定向结果

开发者首轮命令 node --test test/runtime.test.mjs test/proc-runtime.test.mjs test/conductor.test.mjs test/conductor-limits.test.mjs test/registry.test.mjs：36 tests、36 pass、0 fail、exit0、1258.8974ms。旧断言全部保留。该结果尚未独立审查，不代替Phase1最终全量与gate；strict watchdog、Motrix0.6.12 unknown保护与真实CLI集成仍在补齐。

Windows修改工具曾返回METADATA_UNSUPPORTED/1307，改用Host literal edit正常完成，未改ACL/owner；该文件编辑问题不等于代码测试失败或实现通过。

## Phase1 首轮全量候选与审查结果

首轮候选全量237 tests、236pass、0fail、1既有skip、5343.0348ms，exit0；stderr为空，stdout完整。新增29项：test/runtime.test.mjs 9、test/proc-runtime.test.mjs 3、test/runtime-reliability.test.mjs 17。strict+原watchdog/Motrix定向23/23，runtime+reliability+conductor/limits定向41/41。

此237项只是历史候选：其后独立审查返回needs_revision，复现DLR-R1（native waiting→queued导致cancel不RPC/lease保留）与DLR-R2（迟到submit completed覆盖先到cancel）；核心新边界RED又发现DLR-R3（native-null后untrack未同步state/release）与DLR-R4（立即completed回执绕过byte cap）。该轮仍在修复，未通过Phase1 gate；后续最终裁定与248项结果见下文。

证据类型必须区分：CLI覆盖是真实Node子进程fixture经实际HF/yt-dlp adapter/runProc，未执行真实下载CLI；Motrix覆盖是实际engine配模拟fetch/本地MDXP，并非真Motrix。Direct/http尚未新增改动，沿用既有signal+AbortController。暂停确认时序通过只记该fixture覆盖。

## Phase1历史round2：needs_revision，DLR-R5

第二轮候选npm test为242 tests、241pass、0fail、1既有symlink skip、5261.1261ms，exit0。父会话核对runtime/watchdog为同一候选文件版本，实际定向node --test test/runtime-reliability.test.mjs test/watchdog.test.mjs为26/26pass、1480.3712ms，exit0；仍未形成Phase1通过。

独立最终gate新增DLR-R5（高）：native resume已生效、响应ack丢失时，runtime保留lease却未重挂watchdog。复现投影为{status:interrupted,native:downloading,lease:1,tracked:false}。原生任务仍活动且租约仍占用，但资源/字节/运行时限监控断开。已交核心owner先补RED、修复，再做相关测试、全量和独立复审；该轮唯一新增阻塞为R5，Phase2当时未开始；最终修复与PASS见下文。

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

## Phase2 测试fixture兼容

旧tools.test三项同步apply假设与持久化ready门禁冲突。已授权唯一entry owner等价async迁移及必要服务隔离，保留全部断言、无skip/削弱，测试不写真实home账本。正式存储smoke的首版错误断言、定位与最终exit0结果完整见[存储实测](formal-storage-smoke.md)；它独立于产品node:test计数，不把248加上smoke行为数。

## Phase2 历史分片结果（当时未验收）

core实际运行node --test test/task-store.test.mjs test/task-store-file.test.mjs test/task-snapshot.test.mjs：39 tests、39pass、0fail、0skip、286.8364ms，exit0。覆盖task-state/task-snapshot/task-store三新模块；父会话已交独立readonly预审，runtime/registry/conductor整合仍在实施。正式Host setter前strict parse且坏save不变原值、provider存在错误不fallback、file排他锁/fsync/atomic、坏JSON/version保原件、rename已生效但ack丢失隔离均属本slice候选证据。

Windows身份一项因为真实live-lock阻止目录rename（EPERM），使用注入lstat inode与真实foreign文件；junction/hardlink其他验证是真实文件系统。未新增skip，仍明确区分注入身份与真实目录置换。正式存储smoke单独执行，不计入node:test数量。

entry新11项先RED（0pass/11fail）后GREEN。首轮两route fixture漏接inject callback返回disposer，经固定官方rc.5 Fiber语义补齐fixture，全部原断言保留。旧tools.test三fixture只作async+隔离内存provider等价迁移，另6项既有断言保留。最终命令node --test --test-reporter=tap test/entry-wiring.test.mjs test/tools.test.mjs：17 tests、17pass、0fail、0skip、0cancel、134.1948ms，exit0、stderr空。node --check index.js及git -c core.whitespace=cr-at-eol diff --check -- index.js test/tools.test.mjs test/entry-wiring.test.mjs均exit0、双空；未修改换行或Git设置。

entry候选SHA-256：index.js为80c4e16db9385379994fcf390f808eb3c633185a6945778f5fa1dfcd861e5f32；test/entry-wiring.test.mjs为f3f74cc73f3ec16cb509f3fe72f2ef1096ea7637ec3ada5aee76b2236c5465f8；test/tools.test.mjs为83344a2f0537dc776e857bf262139302b2e5810e581c16cb4a90f73072160798。父会话已OPSstat核对。

17项仅entry contract fixture，未代替真实core ready/dispose整合；entry owner正在补生产装配load→注册、失败保原件、dispose join的小量整合测试，不复制核心恢复矩阵。39与17不相加为完整suite结果；最终全量由core统一执行，该时点命令、数量和独立gate尚待登记；最终结果与Phase2 PASS见下文。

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

## Phase2 最终结果与独立Gate：PASS

2026-12-07，lead正式采纳agent-1独立PASS，DLP2-R1/R2均closed。core实际前台npm test → node --test "test/**/*.test.mjs"：337 tests、336pass、0fail、0cancelled、1原symlink环境skip、0todo、5384.0926ms，exit0；stdout完整（truncated:false）、stderr空，无后台job。331项保留为历史候选，R2新增六路；关联集合107/107pass、0fail、0skip、1603.4799ms、exit0，core diff check exit0。以上是core执行证据，文档owner和agent-1没有重复full。

agent-1独立实际执行：

```bash
node --test --test-name-pattern="dispose joins status-triggered|dispose joins watchdog purge|watchdog close drains started|dispose ignores an outstanding pure status read" test/task-recovery.test.mjs
```

结果6 tests、6pass、0fail、0cancelled、0skip、358.0708ms，前台exit0、stdout完整、stderr空；独立CRLF-aware diff check exit0、双输出空。完整读取runtime512行、watchdog236行及recovery测试477行，测试前后与[Phase2最终冻结hash](phase-ledger.md)一致，全程只读。

六路覆盖status触发清理、watchdog limit/lifetime drain、pure read迟到value/error：store.close之后零RPC/save、无unhandled、purge一次/真实lease release一次；pure read不阻塞dispose，也不清理或后写。Phase2 PASS仅覆盖本阶段，真实Motrix桥、GUI、整宿主profile与后续全局审查仍待验证；Phase3已正式进入实施。

## Phase3 最终测试与独立Gate：PASS

2026-12-08，agent-1 readonly gate PASS并由lead采纳；DLP3-R1及file-store身份精度缺陷均关闭。P3只放行后续Phase4独立实施与Gate；Phase4当前TDD实施中，Phase4/5与整个0.7.0尚未验收。以下按执行角色和先后顺序保留原始计数，不将full、分片和独立集合相加。

### 必须保留的RED

| 发生顺序与执行者 | 实际结果 | 发现及证据边界 |
|---|---|---|
| core初始overview合同 | 20tests/0pass/20fail/0skip；136.6347ms；exit1 | 有效TDD RED，生产改动随后进行 |
| core首轮integrated npm test | 426tests/424pass/1fail/1原skip/0cancel/0todo；5417.1748ms；exit1 | changed directory identity的Missing expected rejection，stdout完整stderr空 |
| core精度确定性RED | 2tests/0pass/2fail/0skip；107.5847ms；exit1 | directory与ledger的2^60/2^60+1 inode受控投影，真实foreign磁盘字节被旧实现覆盖 |
| core实际parser链RED | 79tests/78pass/1fail/0skip；3806.9987ms；exit1 | 唯一missing speed成为0/complete/sampled1，应为null/not_collected/sampled0/unknown1；真实0与正值已G |

精度RED命令：

```bash
node --test --test-name-pattern="identity above Number precision" test/task-store-file.test.mjs
```

parser链RED命令：

```bash
node --test test/overview.test.mjs test/task-store.test.mjs test/task-store-file.test.mjs test/task-snapshot.test.mjs
```

### core修复后定向与唯一fresh full

```bash
node --test test/overview.test.mjs test/runtime.test.mjs test/runtime-reliability.test.mjs test/task-recovery.test.mjs test/registry.test.mjs test/queue.test.mjs test/watchdog.test.mjs test/proc-runtime.test.mjs test/conductor.test.mjs test/motrix.test.mjs test/task-store.test.mjs test/task-store-file.test.mjs test/task-snapshot.test.mjs
```

core实际183tests/183pass/0fail/0skip/0cancel/0todo、3963.0962ms、前台exit0，stdout完整、stderr空。随后core唯一fresh npm test → node --test "test/**/*.test.mjs"：431tests/430pass/0fail/1既有skip/0cancel/0todo、5384.1355ms、前台exit0、stdout.truncated=false、stderr空；CRLF-aware全项目diff check为0。唯一skip仍为升级前symlink创建权限，未新增skip或削弱旧断言。文档owner与独立审查者均未重复full。

### agent-1最终独立实际命令

工作目录均为<REPO_ROOT>。

```bash
node --test --test-reporter=tap test/overview.test.mjs
```

36tests/36pass/0fail/0skip/0cancel/0todo，3883.6731ms。实际parser→实际createYtdlpEngine的受控CLI输出→runtime→overview，missing为null/not_collected/sampled0/unknown1/as_of=null；实测0与2048均complete/sampled1/unknown0，DTO仍21键且progress=10。原33例shared flight、observer cancel、TTL、默认2s deadline、真实child.close、metrics/filter/scope/queue/health/auth均保留。

```bash
node --test --test-reporter=tap test/task-store.test.mjs test/task-store-file.test.mjs test/task-snapshot.test.mjs
```

43tests/43pass/0fail/0skip/0cancel/0todo，417.572ms。两条精度碰撞均拒绝保存、FOREIGN-EXACT-KEEP保持、无tmp；覆盖旧changed identity、single writer/close own lock、junction/hardlink、fsync先于rename、unknown rename前后保留整件、ASCII/UTF8预预算、schema/host错误不fallback。身份元数据受控投影，文件字节和路径操作为真实TEMP FS。

```bash
node --test --test-reporter=tap --test-name-pattern='native disappearance|immediate terminal|native Motrix waiting|cancellation accepted|uncertain resume|explicit resume refusal|restored completed|dispose joins|watchdog close drains|dispose ignores|post-dispose status|control queued|foreign ref|only this session|same ref from another|listFor only' test/runtime-reliability.test.mjs test/task-recovery.test.mjs test/conductor.test.mjs test/registry.test.mjs
```

24tests/24pass/0fail/0skip/0cancel/0todo，388.3963ms。旧P1/P2/R5/drain、foreign Session、queued control等回归保持。以上三命令均foreground exit0、stdout/stderr未截断且stderr空。独立完整读取四个修复文件、最终27项OPS stat allMatch=true；原33断言逆向hash还原、源码hash及独立diff证据见[阶段记录](phase-ledger.md)。

### 已有server/UI独立slice效力保持（本次最终gate未重跑）

```bash
node --test --test-reporter=tap test/tasks-http.test.mjs test/tasks-route.test.mjs test/entry-wiring.test.mjs test/tool-operations.test.mjs
```

较早agent-1独立54tests/54pass/0fail/0cancelled/0skipped/0todo、150.5319ms、foreground exit0，双路输出完整、stderr空。仅该四文件，不含entry-integration或overview；与owner65/65pass、198.5237ms是不同集合，不将65归给独立审查者，也不合计。

```bash
node --test --test-reporter=tap test/client-operations.test.mjs test/client-render-smoke.test.mjs test/client-ui.test.mjs test/client-ui-v2.test.mjs test/client-contrast.test.mjs
```

较早agent-1独立52tests/52pass/0fail/0cancelled/0skipped/0todo、177.2825ms、foreground exit0，双路输出完整、stderr空。agent-4同五文件owner结果为52/52pass、173.3242ms。12个API/UI冻结文件纳入最终27hash回核且一致，保持既有slice PASS；不冒称本轮再次执行这两组命令。

server覆盖正式owner Peer/admit生命周期、strict Origin+Host+Fetch Metadata、fatal UTF-8、16KiB实际stream body、动作/confirm、21键DTO白名单及原exec Session转发。UI保留原五Tab及0.6.12手动force:true/自动缓存修复；纯内存额外复现POST timeout仅1POST+1detail GET，人工核对前保持lock、人工GET解锁；pending POST卸载后abort且零新request/timer/listener。UI证据为DOM/hooks/fetch/clock与静态检查，未启动真实GUI/Profile。

### 当前验证边界

实际Node child/HTTP/FS与受控CLI输出、MDXP、DOM fixture分开记录；HF实际adapter经Node夹具写7B并由真实staging扫描/移动/stat确认7B，不等于真实hf/yt-dlp联网下载。真机Motrix桥、联网CLI及GUI仍未验证；已安装正式storage模块smoke不等于整profile。上游HTTP2/stream/service错误另行零停机诊断，当前无因果结论，P3测试不作为该运行问题的根因证明。

## Phase4 完整性、Range和有限重试：独立PASS

P4由agent-2实现并唯一执行core full，agent-1独立readonly审查，agent-3只汇总文档。lead已正式采纳PASS进入P5，当前不是实包/整profile通过声明。以下历史与最终runner均按归属记录。

### 原始早期RED→GREEN（原交接未逐字保留命令）

根会话从原始消息恢复历史日志（本地隔离 QA 产物（未入库）：download-nexus-070-p4-history-20261208.txt），本页已OPS读取原始收据第3/36/40行，SHA-256 774f2d410004ad8967c760dfa7020ed093e9ddd34e0e7925517d20376e1377f0。它不是据摘要重构的日志；三条原交接确有计数/时长/exit，但没有逐字shell命令，因此关联文件不伪装成原执行命令。

| core历史runner / 关联测试 | 有效RED | 后续GREEN | 原交接证据边界 |
|---|---|---|---|
| helper，test/integrity.test.mjs | 25tests/0pass/25fail，88.9282ms，exit1；明确函数缺失 | 25/25pass、0fail/0skip，156.6641ms，exit0 | 真实TEMP FS/hash/atomic link/foreign身份；无完整命令字符串 |
| Direct transport矩阵，test/direct-reliability.test.mjs | 48/0pass/48fail，131.9006ms，exit1 | 连同helpers/retry共105/105pass、0fail/0skip，400.1086ms，exit0 | 缺transport注入时真实http/https.request被fixture阻断，0socket |
| adapter/conductor/runtime集成，关联上述Direct及integrity/retry测试 | 70tests/48pass/22fail，1977.5188ms，exit1；新增22路 | Direct70+integrity27+retry30=127/127pass、0fail/0skip，509.0904ms，exit0 | 实际Direct adapter→HTTP→真实FS、durable verifying/FD close/lease/store；受控transport |

上述GREEN均core报告foreground exit0、stdout完整、stderr空；不把较早helper/transport片段当独立gate或真实外网下载。

### 续接后的精确命令、失败与修复

所有cwd为<REPO_ROOT>。以下均core实际runner，stdout完整、stderr空，计数包含子测试，未新增skip。

```bash
node --test --test-name-pattern='same-inode|native pre-header|Last-Modified representation gaining|native idle timeout|proxy TLS handshake' test/direct-reliability.test.mjs
```

原7边界有效RED：7tests/0pass/7fail/0skip/0cancel/0todo，131.4036ms，foreground exit1。

```bash
node --test --test-name-pattern='same-inode|Last-Modified representation gaining' test/direct-reliability.test.mjs
```

最先关闭same-inode与LM新增ETag两路：2/2pass、0fail/skip/cancel/todo，123.0938ms，foreground exit0。same-inode额外核实foreign.size=12n与mtimeNs=1735689600000000000n，foreign字节保留。

```bash
node --test --test-name-pattern='Last-Modified' test/direct-reliability.test.mjs
```

中间兼容RED保留：9tests/8pass/1fail，216.9739ms，exit1；旧test:105“Last-Modified is usable only without any ETag and with same-response Date at least 60 seconds later”失败。首版entityMatches错误要求206重复Date；修正为初始200证明LM强度，重连相同LM且完全没有任意ETag，不要求重复Date，旧断言保留。

```bash
node --test --test-name-pattern='native response close alone|native pre-header|native idle timeout|proxy TLS handshake' test/direct-reliability.test.mjs
```

加强资源时序后的有效组合RED：7tests/0pass/7fail，185.4954ms，exit1。新增retry/cancel两路子测试分别16.4356ms/5.23ms，因worker先于held request.close结束触发true!==false；这是组合runner内的两项，不存在独立tests2 RED/GREEN runner。

更早只等setImmediate的开发记录曾13/13pass、252.1913ms（pattern为Last-Modified或native response close alone），当时错误实现仍在；该次是假阳性，不作为有效RED或修复证明。随后加强观察窗口才得到上述有效组合RED，没有删除旧断言。

```bash
node --test --test-name-pattern='same-inode|native pre-header|Last-Modified|native idle timeout|proxy TLS handshake|native response close alone' test/direct-reliability.test.mjs
```

最终集中GREEN：19/19pass、0fail/skip/cancel/todo，358.9191ms，foreground exit0；新增retry/cancel子测试66.1458ms/56.0768ms。覆盖原7边界、LM旧/新规则和response.close早于request.close时不提前retry/退出。

### core唯一fresh全量

```bash
npm test
```

实际展开node --test "test/**/*.test.mjs"；574tests/573pass/0fail/1原有skip/0cancel/0todo，5403.2412ms，foreground exit0/timedOut=false，stdout完整、stderr空；测试后12份P4 freeze hash保持。唯一skip仍为升级前symlink creation is not permitted on this host。此全量由agent-2执行，agent-1与文档owner未重复；P5 metadata-only更新及后续发布门禁另记[发行验收](release-acceptance.md)。

### agent-1独立实际最终命令

```bash
node --test --test-reporter=tap test/direct-reliability.test.mjs test/integrity.test.mjs test/retry-policy.test.mjs test/runtime.test.mjs
```

147tests/147pass，1160.949ms；Direct81+integrity27+retry30+旧runtime9，实际conductor/runtime/Direct与受控网络、真实TEMP FS/hash，不是只有工具stub。

```bash
node --test --test-reporter=tap test/http.test.mjs test/conductor.test.mjs test/conductor-limits.test.mjs
```

29/29pass，358.7735ms；实际短时loopback、旧headers/redirect/socket/path/limits/Session规则。

```bash
node --test --test-reporter=tap test/runtime-reliability.test.mjs test/task-recovery.test.mjs test/registry.test.mjs
```

69/69pass，1517.6201ms；R1–R5、实际Node child.close、8种MDXP ambiguous ack、unknown零重复/零fallback、durable intent/recovery、cleanup/store-close、foreign Session与alias。

以上三命令合计245/245pass，全部foreground exit0、timedOut=false、stdout完整、stderr空且完整、0fail/skip/cancel/todo。较早test/tool-integrity.test.mjs工具slice独立5/5pass、79.1644ms、exit0；此处不重构未逐字留存的shell选项；它只证明schema/转发，不替代真实core链，亦不合计入245。

测试后33份OPS stat completed/allMatch=true，为12份P4 freeze及21份P2/P3保护文件；旧server54/UI52未冒称重跑。旧guard/hook、guard/policy、net-policy、paths、staging相对固定base无diff；whole-project CRLF-aware diff check exit0/双输出空，job_list=[]。freeze SHA见[阶段记录](phase-ledger.md)。

证据边界为真实Node child/FS/hash/短时HTTP和受控req/res/TLS、MDXP、CLI输出/DOM；未运行真实Motrix桥、外网hf/yt-dlp、Host GUI。P4 PASS不填补P5实际包、正式profile、rc.1运行或上游错误因果。

## 文档验证

首轮6份设计文档按md-format-fixer执行表格前空行/列数、围栏、标题前后空行检查，0问题。补齐至12份后以3批OPS完整读取重新校验：12/12文件完整、pending=0、上述格式问题0项。后续补齐隔离安装合同、正式存储实测后，当前13份文档均逐文件完整回读，表格空行/列数、围栏与标题校验0项格式问题；计划内相对实测链接已修正。该检查仅说明Markdown可正常解析，不替代代码/引擎/真机测试。

## 当前真实环境

根会话现有download_doctor在运行0.6.12/Host Node v24.21.0上执行：Direct、yt-dlp2026.10.26、HF CLI可用；Motrix bridge fetch failed，发现旧endpoint不能算connected成功。当前未有真实Motrix下载/恢复通过记录。真实GUI工具策略阻止访问，DOM fixture不写成真GUI截图。

## P5 唯一最终 full 与实际候选 QA（2026-12-08）

agent-2 在 <REPO_ROOT> 实际执行 npm test，展开 node --test "test/**/*.test.mjs"；环境 Node v24.22.1 / npm 11.19.1 / win32 x64，Node 位于 <NODE_HOME>/node.exe。结果 575 tests、574 pass、0 fail、1 skip、0 cancelled、0 todo，5445.4089ms；foreground/completed/exitCode=0/signal=null/timedOut=false/aborted=false。stdout 45600 characters、完整，stderr 完整且空。唯一 skip 为 removeTreeNoFollow deletes a link, never its target / symlink creation is not permitted on this host；没有添加新 skip。

测试后 43/43 文件 SHA allMatch=true；原 7 个无条件 release-guards 已在本次 full 覆盖，其测试文件 SHA-256 8af5ae8d4fdb2e72235b4f590296ba714e23622e682cf25b18ea8ceffb02e0e3。agent-2 的 whole-project CRLF-aware diff check exit 0、双输出空。执行与 posthash 已由 lead 核对；release-finalizer 与独立审查者未重复 full。归属收据（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/final-gates-attributed.json）记录该核心执行报告，不冒作本角色原始 test stdout。历史 P4 574/573pass/1skip 和各轮 RED/GREEN 保留原归属。

最终文档 delta Standards/Spec PASS，R1 closed；R09/no-nativeId 仍 OPEN。随后同一实际 tgz 经正式 CLI 安装、metadata resolver 和已审正式模块 harness 各 exit 0；harness 为 5 checks，真实 Cordis/storage 两轮磁盘重载和 dispose/记录保留，tool/route/connection 明确 fixture。整 profile 实际启用候选并创建正式 download_nexus ledger，自己的受管 job 已停止；真实 HTTP/auth 被 web_fetch 的 SSRF 私网限制在发送前拦下，GUI 仍受 WCU_POLICY_DENIED 限制。命令、包 SHA、收据与分层裁定见[安装验收](install-acceptance.md)及[发行验收](release-acceptance.md)。未提交真实 Motrix 或外网 hf/yt-dlp 下载任务，未把 profile 主动停止 exit 1 写成测试失败或优雅 dispose 通过。

