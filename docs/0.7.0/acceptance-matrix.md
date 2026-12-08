# 0.7.0 需求与验收矩阵

状态：P1/2/3/4独立PASS，DLR-R1–R5、DLP2-R1/R2、DLP3-R1及身份精度缺陷closed；P5-SPEC-R1 已独立关闭；release_approved=false；spec_remaining_gap=R09/no-nativeId。R09 已证提交意图、unknown 保留及不重提；无 nativeId 的确定只读查询/绑定仍 OPEN。最终文档 delta 与 sole fresh full 已通过；实际包/SHA、正式CLI安装和模块harness已完成，整profile实际创建正式ledger并已停止保留。真实HTTP/auth/GUI未验证；不称final release或十五项全部完成。原文为 454 行任务书，SHA-256 072a7d736e5b04052e1f08bb3a4800f724b449a9e99081c59d5a366b43ad14fa。每项完成时需补实际命令、测试文件/用例、结果、证据类型和限制。

| ID / 原文行 | 必须交付的行为 | 实施任务 | 验收方法与当前证据 |
|---|---|---|---|
| R01 / 27、33–66 | 兼容rc1、识别实际宿主、审计后先全量并保留用户改动 | P0-01/02/03 | 审计起点0.6.11、DSH rc.5；208 tests/207 pass/0 fail/1 skip，Phase0证据 |
| R02 / 80–85 | 四引擎即时task_ref、后台执行、wait统一、随时查询 | P1-01/03/04/05/06 | Phase1 PASS；runtime9/proc3/reliability28新增40项，最终248/247pass/1旧skip；证据边界见测试报告 |
| R03 / 87–93 | Direct可取消流、yt-dlp/HF受控进程、Motrix MDXP、能力真实 | P1-03/04/05/06 | Phase1 PASS；实际HF/yt adapter经Node child fixture，Motrix engine+模拟MDXP；不等于真CLI/真桥 |
| R04 / 95–118 | 十态迁移、unknown不误失败、取消不误完成、租约只正确释放一次 | P1-01/02/06 | Phase1 PASS；R1–R5关闭、独立10/10，native waiting/late completion/消失/cap/uncertain resume覆盖 |
| R05 / 120–135 | FIFO/并发、queued可查可取消、nativeId后补、旧task_ref兼容 | P1-01/02 | Phase1 PASS；FIFO、stable ref/owned alias、跨Session零引擎副作用 |
| R06 / 145–150 | 正式store优先、版本/原子/有界清理/重载恢复 | P2-01/02/04 | Phase2 PASS；core全量337/336pass/1旧skip、独立R2六路6/6；最终已安装模块两轮磁盘重载、整profile初始化/正式ledger已观察；完整优雅reload/HTTPauth未验证 |
| R07 / 154–159 | Motrix重连、native任务对账、缺失异常/待确认 | P2-03/04 | P5-SPEC-R1 closed：恢复 missing 持久 interrupted/needs_confirmation/native_gone，双重载与独立3G/6G；真实Motrix未验证 |
| R08 / 161–165 | 本地流/进程真相，不伪装下载 | P1-03/04/05、P2-04 | Phase1 exit/spawn/cleanup与Phase2 reload恢复已PASS；Node child fixture及真实CLI分列 |
| R09 / 167–173 | 提交前意图、丢响应unknown、安全对账、绝不自动重复 | P2-03/04 | 部分完成：intent/unknown/零重提已证；原文171的无nativeId确定只读查找/绑定仍 OPEN，固定版本结论见固定版本 MDXP 研究（本地隔离 QA 产物（未入库）：download-nexus-070-mdxp-research/MDXP-IDEMPOTENCY-RESEARCH.md） |
| R10 / 175–179 | 账本无凭据、保留Session隔离 | P2-02、P3-01 | P2账本白名单/恢复隔离与P3 owner HTTP/21键DTO/旧Session回归PASS；最终全局续核 |
| R11 / 185–203 | 独立任务UI保留配置、总览与真实资源数据 | P3-02 | P3 PASS；overview36/UI52项，过滤统计与全局queue/Host memory分口径；真GUI未测 |
| R12 / 205–226 | 九项任务字段、真实能力控制按钮 | P3-02/03 | P3 PASS；21键DTO/真实allowed_actions/未知metrics及POST人工锁，DOM/hooks/fetch fixture |
| R13 / 228–241 | 完成/失败/取消历史、错误详情建议、engine/state/time过滤分页 | P3-03 | P3 PASS；有界页、engine/state/created_at筛选及终态历史；不暴露完整迁移日志 |
| R14 / 243–259 | 现有tokens、浅深色、宽度、键盘a11y、克制动画 | P3-04 | P3独立52项DOM/contrast/键盘和原五TabPASS；真GUI受工具策略限制未测 |
| R15 / 261–263 | DSH认证+严格同源+权限，明确browser owner管理模型 | P3-01 | P3 server独立54项PASS；live owner Peer、Origin/Host/Fetch Metadata、真实16KiB/fatal UTF8及Session；27hash保持 |
| R16 / 271–276 | SHA256/用户expected hash/落盘前完整性/原子提交 | P4-01 | P4独立PASS；实际FD hash/strict输入/零submit、durable verifying、cancel/atomic winner，integrity27与Direct81 |
| R17 / 278–289 | Direct Range/validators/parts/identity/正确降级 | P4-02 | P4独立PASS；Direct81覆盖URL/query/ETag/LM/encoding、206/200/416、BigInt part/foreign及长度 |
| R18 / 291–300 | 有限退避/Retry-After/错误分类，unknown不retry或换engine | P4-03 | P4独立PASS；policy30、Direct81与旧恢复69，3attempt/RA预算/永久错误/取消零GET、真实request.close |
| R19 / 306–322 | 全部现有网络/路径/归属/认证/guard/限制/watchdog不退化 | 每Phase gate、P5-01 | P1–P4已验；P4历史574/573pass/1旧skip与独立245G保留；P5最终575/574pass/0fail/1旧skip、postfull43hash一致，固定保护关系保持 |
| R20 / 326–339 | 原文十四新增测试组全部覆盖 | P1至P5 | 下表逐组登记实际测试文件与结果 |
| R21 / 341、349–366 | 真行为断言、模块seam/DI、不重写、不无谓依赖/升级/删除/推送 | 每Phase gate | 仅version=0.7.0，旧metadata/依赖/断言保留；原7项release guards在最终full覆盖；文档delta两轴PASS，actual52file包无QA/cache/账本；source/metadata未漂移 |
| R22 / 374–406 | 严格阶段顺序，每阶段测试/差异/安全/结果后进入下个 | 全部 | 阶段记录，未通过不标完成 |
| R23 / 416–430 | 十五项最终产物，tarball/hash/实际安装/限制 | P5-01/02/03 | 下列登记已补actualtgz/SHA/正式安装和分层限制；R09与真实环境未验证项保持OPEN |
| R24 / 432–440 | 自动/模拟/真实Motrix/真实DSH/未完成严格区分 | 所有报告 | Evidence标签明确；不将fixture截图称真GUI |

## 十四测试组登记

| 原文序号 | 测试组 | 负责人阶段 | 当前状态 |
|---|---|---|---|
| 1 | 四引擎统一任务接口 | Phase1核心 | Phase1 PASS，fixture证据 |
| 2 | 异步任务生命周期 | Phase1核心 | Phase1 PASS |
| 3 | 排队中取消 | Phase1核心 | Phase1 PASS，区分native waiting |
| 4 | 任务并发与租约释放 | Phase1核心 | Phase1 PASS，R1–R5覆盖 |
| 5 | 子进程异常退出 | Phase1核心 | Phase1 PASS，真实Node child fixture |
| 6 | 插件重载恢复 | Phase2核心 | Phase2 PASS；最终已安装模块两轮磁盘重载、整profile初始化/正式ledger已观察；完整优雅reload/HTTPauth未验证 |
| 7 | 持久化数据损坏恢复 | Phase2核心 | Phase2 PASS，真实TEMP FS；损坏保原件、不静默换库 |
| 8 | Session隔离回归 | Phase1/2/3 | P1/2/3 PASS；最终旧回归24项和owner HTTP独立54项，命令见测试报告 |
| 9 | 未知提交状态对账 | Phase2核心 | 已知nativeId/unknown保留及零重提为模拟覆盖；无nativeId确定只读关联仍 OPEN；真实Motrix未验证 |
| 10 | 能力声明与实际操作 | Phase1/3 | P1/3 PASS；UI52项覆盖allowed_actions及操作/未知分支，27hash保持 |
| 11 | 敏感信息不入账本 | Phase2/3 | P2白名单/secret与P3 HTTP DTO allowlist PASS；store/snapshot43项；最终全局另列 |
| 12 | UI实时状态与错误分支 | Phase3 UI | 独立52/52PASS，DOM/hooks/fetch/clock及静态门禁；真GUI未测 |
| 13 | Windows子进程清理 | Phase1/5 | Phase1 Node child fixture PASS；实际CLI留Phase5 |
| 14 | 完整性与断点续传 | Phase4可靠性 | P4独立147G（Direct81+integrity27+policy30+runtime9）；同worker恢复，不外推跨reload |

## 十五项交付登记

| 原文序号 | 交付物 | 计划路径/位置 | 当前状态 |
|---|---|---|---|
| 1 | 升级源码 | [entry](../../index.js)、[runtime](../../lib/runtime.mjs)、[engines](../../engines/)、[tools](../../tools/index.mjs)、[tests](../../test/) | P0–P4冻结与R1closed；P5最终575/574pass/1旧skip及43hash；R09/no-nativeId仍OPEN |
| 2 | 架构文档 | [architecture](architecture.md) | P1–P4按当前freeze对齐 |
| 3 | 统一引擎接口 | [engine-contract](engine-contract.md)、[operations-center](operations-center.md) | 当前签名/21键DTO与P4边界对齐 |
| 4 | 状态机 | [state-machine](state-machine.md) | durable verifying/真实close/atomic winner与schema层级已对齐 |
| 5 | 持久化恢复 | [persistence-recovery](persistence-recovery.md) | 已安装candidate正式模块两轮磁盘重载/ready/dispose/终态保留5checks；整profile正式ledger已观察；R09/no-nativeId仍OPEN |
| 6 | 任务UI | [client](../../lib/client.js)、[Operations合同](operations-center.md) | P3独立52G，P4后freeze保持；真GUI未测 |
| 7 | 测试报告 | [test-report](test-report.md) | 历史RED/P4与独立245归属保留，最终575/574pass/1旧skip、5445.4089ms及actualQA已追加 |
| 8 | 安全报告 | [security-audit](security-audit.md) | 文档delta两轴PASS；原argv HIGH独立关闭；final43hash/actual包/隔离与保留核对完成；真实auth未验证 |
| 9 | 兼容性报告 | [host-compatibility](host-compatibility.md)、[formal-storage-smoke](formal-storage-smoke.md) | rc.5已安装0.7.0正式模块smoke与整profile初始化/ledger已观察；rc.1运行和真实HTTP/auth/GUI未验证 |
| 10 | CHANGELOG | [CHANGELOG](../../CHANGELOG.md) | 仅增0.7.0；旧内容字节hash精确还原 |
| 11 | README | [README](../../README.md) | 0.7.0能力/安装/限制更新，既有release guards7G |
| 12 | 可安装tarball | 实际0.7.0 tgz（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/dsh-download-nexus-0.7.0.tgz）、[发行验收](release-acceptance.md) | QA阶段包 actual187040B/52files/unpacked534703B，tar清单逐项相同；正式CLI同包安装exit0；公开发布包 191385B/53files/unpacked549953B（SHA-256 11dba7bdd0206516e58ce080c647dc4188fc00b6117912f5e0b6ec29c26686b7），已作为 GitHub release v0.7.0 资产 |
| 13 | SHA256 | 实际SHA256SUMS（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/SHA256SUMS） | QA阶段包 172cdb19e6ac8a55dd7feda4ff7530b2eee62a88bbeba49d293f43fea6220498，安装及停止后同identity；公开发布包 11dba7bdd0206516e58ce080c647dc4188fc00b6117912f5e0b6ec29c26686b7 |
| 14 | 实际安装验收 | [install-acceptance](install-acceptance.md) | 正式CLI/resolver/harness均exit0，整profile实际ledger已观察且已停止保留；HTTP/auth/GUI及优雅fullprofile卸载未验证，不合并称整项全PASS |
| 15 | 已知限制后续计划 | [known-limitations](known-limitations.md)、[发行验收](release-acceptance.md) | R09 OPEN、HTTP/GUI工具限制、桥/外网/rc.1/优雅fullprofile卸载未验证、上游undetermined已更新；release_approved=false |

## 格式与自检

本组文档按 md-format-fixer 检查表格空行、列数、围栏配对、标题/列表空行及歧义列名。格式修订记录仅在本项目授权范围保留，不写入已安装技能目录。
