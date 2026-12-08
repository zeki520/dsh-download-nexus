# 0.7.0 发行与最终验收记录

状态：0.7.0 已公开发布（发布提交 c5a8751、tag v0.7.0、GitHub release 资产 dsh-download-nexus-0.7.0.tgz；main 随后推进到 c2d8ef9 记录本节发布事实）；release_approved=false 与 spec_remaining_gap=R09/no-nativeId 仍为内部验收口径，不因发布而改变。P0–P4阶段证据保留，P5-SPEC-R1 已独立关闭。R09 已证提交意图、unknown 保留及不重提；无 nativeId 的确定只读查询/绑定仍 OPEN。最终文档 delta、sole fresh full 与实际包/正式CLI安装已完成，模块 harness 通过；整 profile 实际初始化已观察，真实 HTTP/auth/GUI 仍受工具限制。最终证据见文末；不称 final release 或十五项全部完成。

## 权限与责任边界

agent-3 已停写，由 release-finalizer 接替文档、package版本、实际包与正式CLI/profile验收；agent-4只写独立QA harness目录，未运行候选。core源码与测试冻结，reviewer独立；不升级Host/引擎/依赖，不commit/push/tag/publish，不替换活动desktop、不改其配置/文件/任务。后续只收束自建QA资源，保留下载文件与账本。

## 版本与元数据

| 项目 | 当前值与验证 |
|---|---|
| [package.json](../../package.json) | 0.6.11→0.7.0；SHA-256 2b6872bf2c22ed19e7746c8f49b0677b16884df8747f89d7096d07ce807ceb9d |
| 原package | SHA-256 bf91353cf09ea1ed5dbd20d0fd35f15bd59936eb27d83af80e716f9240f9872c；解析后只改version与实际after深比较一致 |
| 其余metadata | name/private/ESM/exports/files/scripts、唯一Schemastery依赖、MIT/repository/homepage/bugs均保留；无新增Host peer或engine约束强迫安装升级 |
| [README](../../README.md) | 当前能力与 R09 OPEN 已校准；接手前历史 SHA-256 b02e22d38468a6680e87b0eec0221e5d4c983986b1917af5347fd6d41e9493de，最终 hash 见冻结收据 |
| [CHANGELOG](../../CHANGELOG.md) | 仅修改0.7.0段；接手前历史 SHA-256 8a1b862491fa20f93a20c7106510bdc9bdd8a4dd0426b8d55700847fed34cc7a，旧CRLF/EOF保持 |

上一轮 CHANGELOG 经完整OPS读取，重建CRLF+EOF的整体SHA精确等于当时文件；移除新增0.7.0段重建原头部后SHA精确等于原2ecbd35beb48fa96aa72401a43cffcb99288e0cfcccb26ee996904d3f6c6726a。初次literal编辑receipt的before/after比较返回false，已由上述完整文件哈希证据纠正，未靠猜测宣称历史保留。

## LICENSE恢复与来源

[LICENSE](../../LICENSE)原本被files声明但文件缺失；经项目根与常见变体路径逐一stat确认后，lead批准从权威既有文本恢复。固定公开树[原始MIT文本](https://raw.githubusercontent.com/zeki520/dsh-download-nexus/a4e77d7164b376bc660dba5784a5e87139929a21/LICENSE)与main当时返回相同完整文本，保留Copyright (c) 2026 zeki520、21行/1064B，SHA-256 d366e554d29b609ee844dc3a107c6affec691cfac8dbe4efc2c76ac8507ba871。没有自创版权归属或更换许可。

## 已执行发行检查

以下为接手前历史发行检查，cwd为<REPO_ROOT>，runner为agent-3；release-finalizer 不重复core full或独立P4 runner。

```bash
node --test --test-reporter=tap test/release-guards.test.mjs
```

7tests/7pass/0fail/0skip/0cancel/0todo，98.1504ms；foreground exit0、timedOut=false、stdout完整、stderr完整且空。原7断言未改，覆盖README/config无个人路径、files卫生、dirty归属、overlay和输出换行；这不替代实际Host安装或全局fresh review。

```bash
npm pack --dry-run --json --ignore-scripts --offline --cache <QA_ARTIFACTS>/download-nexus-070-pack-cache --userconfig <QA_ARTIFACTS>/download-nexus-070-pack-user.npmrc --globalconfig <QA_ARTIFACTS>/download-nexus-070-pack-global.npmrc
```

实际foreground exit0、timedOut=false、stdout完整、stderr完整且空。当前0.7.0 dry-run为52files、533414B unpacked、186340B estimated packed；LICENSE=1064B。P2状态/存储模块、P4三新模块、四引擎、client入口和guard均在清单；test/fixtures、隔离QA目录、profiles/cache、用户ledger或凭据文件名匹配为0。结构化清单（本地隔离 QA 产物（未入库）：download-nexus-070-pack-dryrun-final-metadata-20261208.json）按实际返回逐项转录并校验52项尺寸和。

较早0.6.11 preflight先51files/185715B estimated/537040B unpacked且缺LICENSE；恢复后52files/186370B estimated/538104B unpacked。当前大小变化包含README重写和新changelog，不把不同metadata清单当同一产物。三轮均dry-run、无实际tgz；npm返回的filename/shasum/integrity不作真实包路径或SHA-256。

本仓库docs不加入files清单；十五交付物的文档作为源码工作区的配套材料，在[需求与交付矩阵](acceptance-matrix.md)逐项链接，不扩大npm runtime包。root与README/changelog仅用已有运行文件，不打入QA脚本/测试缓存。

## P4历史源码Gate与当时证据层级

P4 core唯一full574/573pass/0fail/1原有symlink skip、5403.2412ms；独立147+29+69=245/245pass以及33份测试后hash、旧保护文件固定base差异空。工具schema独立5G与旧server54/UI52是不同slice，未冒充重跑。原426 RED、helper/transport/adapter及precision/parser/close各轮RED→GREEN保留于[测试报告](test-report.md)和[阶段记录](phase-ledger.md)。

实际Node child/FS/hash/短时loopback、受控TLS/MDXP/CLI输出/DOM与已安装正式storage模块smoke分别标注。真实Motrix桥、外网hf/yt-dlp、Host GUI当时未测；最终QA已观察候选整profile实际初始化和正式ledger，HTTP/auth仍未验证（见文末）。rc.1仅固定源码兼容核实，本机运行rc.5。上游HTTP2/service错误仍未定因，不标插件已修复或绝对无关。

## 准备期 Gate 与交付登记（历史状态，最终结果见文末）

| Gate | 必须验收 | 当前状态 |
|---|---|---|
| 全局Standards review | fresh轴与本次docs delta分开裁定 | 原R1修复已静态PASS；最终delta待root收齐 |
| 全局Spec review | 原454行需求、14测试组、15交付物与证据限制 | R1 PASS；R09/no-nativeId仍 OPEN，不要求whole Spec PASS作为候选QA前提 |
| 实际tarball | 最终delta与sole fresh full明确handoff后npm pack，核对实际包 | 未执行 |
| SHA-256 | 对实际tgz文件计算并写交付校验文件；与安装输入相同 | 未执行 |
| 正式CLI隔离安装 | 全新home/profile、四home路径断言、offline本地包安装与解析版本 | 未执行 |
| 实际Host apply/store/auth/dispose | 使用实际rc.5整profile，ready前不注册、formal store/重载/owner路由/关闭留证 | 未执行 |
| QA停止与保留核对 | 仅停止本次自建资源，保留账本/下载文件；活动desktop前后不改 | 未执行 |
| 十五交付物最终核对 | 填真实产物路径/命令/exit/边界，补测试/安全/compat/install报告 | 待最终执行 |

正式安装顺序与官方来源见[隔离安装合同](install-acceptance.md)，限制见[已知限制](known-limitations.md)。P4 PASS和当前dryrun/7G只放行下一步review，不作为整个0.7.0最终验收。

## Metadata/docs完整回读

上一轮21/21文件经OPS分页完整读取，含18份Markdown、package、LICENSE与52项dryrun JSON；所有观测SHA均可按实际LF或CRLF/EOF精确重建，0读取错误。18份Markdown的当前内容表格列数/空行、标题、列表、围栏与尾随空白共0问题；CHANGELOG只校验新增0.7.0段，旧历史不改字节。manifest的52项尺寸和=533414B，dry_run=true且actual_tarball_created=false。当时git diff --check及stale-status核对随freeze交接。当前增量结果与实际安装按新收据记录。

## 当前恢复与Spec缺口

P5-SPEC-R1 已独立关闭：恢复查询明确 missing 后持久转为 interrupted/needs_confirmation/native_gone，连续两次磁盘重载保持；普通 live 查询及 cancel 路径保持原行为。runtime SHA-256 05b4034ca1bb69ed2fb4c0b11f9491b3710c5f7c9a36713aefad65a02c600560，recovery test SHA-256 fbd29aecefe99708ba28980c8c19c69485786cfce9938d343446fb927ca1f1ba；owner 129/129、独立 3/3 与 6/6 为定向 gate，最终 sole fresh full 575/574pass/1旧skip另见文末。

固定版本 MDXP 研究（本地隔离 QA 产物（未入库）：download-nexus-070-mdxp-research/MDXP-IDEMPOTENCY-RESEARCH.md）（SHA-256 cb971b139d3ae3f7d6f2dc76378ae16cb9bb773b14f716cfec57726bbff933c1）区分 transport 内存cache与HTTP Core持久receipt；内部requestId不等于公开taskId、localToken共享cli:local、公开严格get/list及mapper/events无关联。当前不实现猜测lookup，保持unknown，product diff=0；实际bridge版本未观测。上游HTTP2/service的root_cause仍undetermined，插件因果not_established，未执行修复。

## 最终 review candidate 实际交付（2026-12-08）

root 收齐最终 Standards/Spec 文档 delta PASS、R1 独立关闭与 agent-2 唯一 fresh full 后明确放行实际 QA。最终 full 为 575 tests / 574 pass / 0 fail / 1 原有 symlink skip / 0 cancelled / 0 todo，5445.4089ms，foreground exit 0；测试后 43/43 SHA 一致。原 P4 的 574/573 是修复前历史，不替代本次结果。归属收据（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/final-gates-attributed.json）记录命令、环境与执行角色；release-finalizer 未重复 full。

实际打包命令（cwd：<REPO_ROOT>）：

```bash
npm pack --json --ignore-scripts --offline --pack-destination <QA_ARTIFACTS>/download-nexus-070-release-20261208 --cache <QA_ARTIFACTS>/download-nexus-070-pack-cache --userconfig <QA_ARTIFACTS>/download-nexus-070-pack-user.npmrc --globalconfig <QA_ARTIFACTS>/download-nexus-070-pack-global.npmrc
```

foreground exit 0、stdout 完整、stderr 空。实际 0.7.0 tgz（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/dsh-download-nexus-0.7.0.tgz） 为 187040B，unpacked 534703B、52 files（此为 QA 阶段包；README 双语化后重新打包的公开发布包见文末「公开发布记录」，191385B、unpacked 549953B、53 files、SHA-256 11dba7bdd0206516e58ce080c647dc4188fc00b6117912f5e0b6ec29c26686b7）；实际 tar -tzf 清单与 npm 的 52 项逐项相同，含原 MIT LICENSE，不含 docs/test/QA/cache/账本。SHA-256：172cdb19e6ac8a55dd7feda4ff7530b2eee62a88bbeba49d293f43fea6220498，见 SHA256SUMS（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/SHA256SUMS）。实际安装和停止后复核均使用此包，未重包。pack 的 shasum 为 0ded73697bd29359fae892667919bfaf38d8837c；lockfile 的 sha512 integrity 与 pack 相同。pack 原始收据（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/npm-pack-observed.json）及清单/home收据（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/package-and-home-observed.json）保留完整命令与输出。

| 实际 gate | 结果 | 证据边界 |
|---|---|---|
| 正式 CLI 安装 | online 固定分支 exit 0，pnpm 11.28.5，candidate 0.7.0 | 同 QA profile / 同 tgz / --ignore-scripts；仅既有 Schemastery 3.19.0、cosmokit 1.9.0、standard-schema/spec 1.1.0；无 Host/engine 安装或升级 |
| 隔离及 resolver | exit 0，Host rc.5 / Node v24.21.0 / Electron 44.7.0 | 正式 home resolver 与四 home、AppData/tmp 都在 QA 根；installed entry SHA f0707e2fdf7fb05fd7a1ba07b17af255416692d0100bd0344e3cdaa6e484b3e8 |
| 已安装模块 harness | exit 0，5 checks | 真实 Cordis/storageDomain/JSON、两轮磁盘重载、候选 ready/dispose、终态记录保留；tools/route/connection 为显式 fixture，无真实 HTTP/auth |
| 整 profile | 自有受管 job 启动并输出 127.0.0.1:56378；实际创建 download_nexus 正式账本 | package bundle 声明、installed identity 与实际存储文件共同证实候选加载/初始化；未据此宣称真实 route/auth 或全部 ready 行为通过 |
| HTTP / auth / GUI | 未验证，工具受限 | web_fetch 在发送前报 SSRF blocked: 127.0.0.1 is a private address；既有 GUI WCU_POLICY_DENIED；未换 hostname/shell/通道重放 |
| QA 收束 | 唯一 own job bash-eb013c86fb0c415e 已 killed 并 collect；56378 无监听；active_owned_jobs=[] | managed stop 的 exit 1 是主动终止，不是产品运行失败或优雅 dispose 证据；模块 harness 单独 await 真实 dispose |
| 保留核对 | profile、包、两份账本均保留，未创建下载引擎任务 | 实际整 profile ledger 197B / SHA a76d0f6fdd8eb6033f8fa4d783f28ba1a5d168d747a4bf4ecd95885d99dafcf1；harness ledger 1314B / SHA 134307f3b5a118ac3889a6aaac191b04d4080bd69773088470a29206178ab426 |

首次 offline 安装 exit 1：ERR_PNPM_NO_OFFLINE_META，缺 @deepseek-ai/schemastery 元数据；effects 核对为 dependencies={}、无 candidate entry/lockfile，未导入候选。root 随后授权同 registry 获取已声明依赖，固定 zero-tail online 分支仅移除 --offline，经 agent-1 独立复审 PASS 后成功；原失败（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/cli-install-observed.json）、effects（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/install-effects-observed.json）和成功收据（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/cli-install-online-observed.json）分别保留，没有覆盖历史。

正式安装的完整命令、profile、模块 smoke 和整 profile 限制见[安装验收](install-acceptance.md)。cleanup 收据（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/cleanup-observed.json）及最终进程观察（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/final-process-observed.json）记录停止与保留；原桌面 56141 listener 仍存在。该轮 QA 执行未对活动 desktop 安装/移除、写配置、控制任务。随后（2026-12-08 13:09）按用户明确要求，已在活动 desktop profile 实际安装同一 7.0 tgz：exit 0，依赖仅 dsh-download-nexus 0.6.12→0.7.0，cordis.patch.yml 与 dsh.profile.bundles 未变，配置/锁文件/补丁均留有回滚副本；宿主重启后真机界面已确认，见[安装验收](install-acceptance.md)。真实 Motrix、外网 hf/yt-dlp 下载、rc.1 运行、完整 profile auth/优雅卸载仍未验证；GUI 已有真机截图证据。

agent-1 独立 actual-slice 裁定为 partial（指定切片 PASS），0 新增 issue：实际 tgz/SHA/52项清单、实装 entry/runtime 与包及工作区匹配，三份成功收据 exit 0/完整；独立 formal-home 实调成立。188行 harness 只支持真实 Cordis/storage 两轮预置终态加载、dispose/reopen，tools/routes/connection 为 fixture，同进程 home 模块未跑；不外推真实 HTTP/auth/完整 profile 生命周期。未重复 full/pack/install，无 HTTP 或 Host 变更。本角色随后对全部 52 个实际安装文件与工作区逐项 OPS SHA/尺寸复核，52/52 allMatch，见最终身份核对（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/final-installed-source-hashes.json）。

交付裁定仍为 review candidate；release_approved=false；spec_remaining_gap=R09/no-nativeId。十五项交付登记中 tarball 与 SHA 已有实际产物，安装项按上表分层完成，不能称十五项功能全部完成。已于 2026-12-08 按用户明确要求完成公开发布，发布记录见文末。上游 HTTP2/service root_cause=undetermined、插件因果 not_established，未执行修复。

## 公开发布记录（2026-12-08）

按用户明确要求，0.7.0 已发布到公开仓库与 GitHub release；发布不改运行时语义，仅补齐 README 双语化、截图与发布包元数据。

| 项 | 实际值 |
|---|---|
| 仓库 | https://github.com/zeki520/dsh-download-nexus；发布提交 c5a8751f5644a48ecb21a2c05b5653ec830d5d3c（66 files changed, 8375 insertions(+), 882 deletions(-)），本发布记录提交 c2d8ef925180ed88c0cfcea1e08f6790c6742549 为其后继 main |
| 标签 | v0.7.0（annotated，peeled = c5a8751） |
| Release | https://github.com/zeki520/dsh-download-nexus/releases/tag/v0.7.0，非 draft、非 prerelease；资产 dsh-download-nexus-0.7.0.tgz = 191385B，digest sha256:11dba7bdd0206516e58ce080c647dc4188fc00b6117912f5e0b6ec29c26686b7 |
| 发布包 | 53 files，unpacked 549953B；含 README.md（中文主页）、README.en.md、CHANGELOG.md、LICENSE；不含 docs/test/QA/账本 |
| 代码一致性 | 解包后 11 个关键代码文件（index.js、lib/client.js、lib/runtime.mjs、lib/conductor.mjs、lib/task-store.mjs、lib/status-route.mjs、tools/index.mjs、engines/{direct,motrix,ytdlp,hf}.mjs）与工作区逐项 SHA-256 相同 |
| README | 中文为主页 + 英文版 README.en.md，互相链接；docs/0.7.0/ 15 份设计与验收文档随仓库公开 |
| 截图 | docs/screenshots/{cover,overview}.png 与根目录 screenshots.json 随仓库公开 |
| 市场收录 | 已向 awesome-dsh-plugin/awesome-dsh-plugin 提交 PR #21759（条目 tarball 指向 v0.7.0 资产，描述同步到 0.7.0） |

发布期未改动运行时语义、宿主版本、引擎版本或依赖集合；R09/no-nativeId 与 release_approved=false 属内部验收口径，不因公开发布而撤销。

