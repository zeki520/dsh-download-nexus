# 0.7.0 隔离安装与实际宿主验收

状态：review candidate 0.7.0 已实际打包、正式CLI安装和 resolver/harness 验证；整 profile 实际初始化/正式 ledger 已观察并停止保留。R1 已独立关闭，R09/no-nativeId 仍 OPEN，release_approved=false。最终实际结果见文末；以下准备期合同保留为历史，不将 HTTP/auth/GUI 未验证写为成功。发行检查见[发行验收](release-acceptance.md)。各阶段证据在[阶段记录](phase-ledger.md)、[测试报告](test-report.md)及[宿主兼容性](host-compatibility.md)分别维护。

## 执行前提

1. Phase1→2→3→4相关测试/独立gate已通过、core源码冻结；完成当前P5文档delta审查与唯一fresh full明确handoff后执行实际包与安装；R09/no-nativeId保留OPEN，release_approved=false。
2. 完整保留用户未提交修改、既有package元数据、邻接flclash修改与全部untracked工作。不得commit/push/publish、升级Host/引擎、覆盖活动desktop插件或删除用户文件/配置/任务。
3. 先确认专用QA OS home、DSH_HOME和profile全未使用，再以仅子进程环境隔离HOME/USERPROFILE/DSH_HOME/DSH_AGENTS_HOME；安装、配置与账本均限定此根。当前建议profile名称download-nexus-070-qa，最终以执行前检查为准。
4. 记录tarball绝对路径、文件大小、SHA-256、源码版本与测试裁定；tarball完成并检查后才执行专用profile安装。包来源保持本地已审查产物，不改依赖或Host版本。

## 已实际核对的CLI能力

2026-12-07本机dsh plugin --help与dsh --help均exit0、stderr为空、输出完整。实际Host版本0.2.2-rc.5；rc.1仅做固定官方源码API兼容核实，尚无rc.1运行验收。

dsh plugin命令把剩余参数原样传给所选profile目录中的pnpm，首次使用会初始化该profile。正式形态为：

```bash
env HOME=QA_OS_HOME USERPROFILE=QA_OS_HOME DSH_HOME=QA_DSH_HOME DSH_AGENTS_HOME=QA_AGENTS_HOME \
  dsh plugin --profile QA_PROFILE add /f/path/to/final-package.tgz --offline --ignore-scripts
```

此处为待执行形态；QA_PROFILE和包路径必须替换成执行前核实的实际值。没有宿主插件管理MCP：父会话目录检索plugin_manager为0项，现有26项均为wincu。不得以编造MCP结果代替上述CLI执行。

CLI的--profile、--patch、--dump-config和--dump-config-schema已核实。--dump-config只验证组合树；--dump-config-schema明确without mounting。两者可记录配置检查，但插件真实apply、service注入和dispose须另行证明。--from-default-profile会替换自定义profile，本次不得针对既有profile使用。

2026-12-07实际dsh web --help另行exit0、stderr空、完整输出：--host仅具体本机IPv4/IPv6，--no-open不打开用户浏览器，--port 0由OS选空闲端口。--public-url只改广告地址、不授信。后续若专用QA profile正式app确认为web，可据此约束本机监听与端口；尚未创建QA profile或启动服务，实际命令以组合树和app能力核对后记录。

## 隔离home与官方初始化边界

静态核实固定官方rc.5源码：apps/cli/src/profile-boot.ts:212–216把home-level cordis.patch.yml应用到每个profile，故仅更换--profile仍会继承home级用户配置。packages/util/home-paths/src/index.ts:125–136明确DSH_HOME优先于默认~/.dsh；:140–152的DSH_AGENTS_HOME独立控制~/.agents。最终QA仅对子进程同时设置DSH_HOME、DSH_AGENTS_HOME、HOME和USERPROFILE到工作区<QA_ARTIFACTS>下全新专用目录；不更改全局环境，不复制用户home的配置、密钥、会话或账本。

安装前先以实际同一Node/Electron runtime输出并断言os.homedir()、resolveDshHome()、resolveAgentsHome()与profile路径全部位于专用QA根。记录只含这些QA路径与版本，不输出环境全集。产品缺storageDomain时openTaskStore仍默认os.homedir()/.dsh/data/download-nexus（当前index.js:69、task-store.mjs:53–54），所以必须同时隔离OS home，不能只设置DSH_HOME或为冒烟改产品默认值。

正式base bundle在packages/bundle/base/cordis.patch.yml:175–190声明storage、storage-json（root=dshHomePath('storages')）和storage-domain（backend=json）。但:12–13明确row顺序不代表加载顺序，服务可用性才驱动激活。QA应优先确认实际storageDomain可用、root处于QA home，然后挂载候选；若无服务，所有OS/home路径也须先通过隔离断言，fallback同样落于QA根。记录最终backend和ledger解析路径，不凭base列表推断已成功注入。

官方packages/boot/app-boot/src/profile.ts:198–216的initProfile只新建空dependencies、bundle列表、空用户patch与pnpm设置（hoisted、autoInstallPeers:false）；packages/boot/plugin-manager/src/operations.ts:597–608随后把指定pnpm参数交给该新profile。自定义profile默认只选dsh-base（packages/util/official-bundles/src/bundles.ts:44–45）；需要web时可仅对已证明不存在的全新QA目标选官方web模板，或在该新manifest内精确设置既有安装携带的web bundle，不能对已有profile使用模板替换。

实际Desktop CLI在apps/desktop-host/src/cli.ts:21–33使用安装携带的immutable runtime及pnpm；profile.ts:640–656中官方bundle优先解析于该安装。首次初始化不包含另装/升级Host步骤，但最终仍须检查实际pnpm命令、profile锁文件和解析版本。禁止update、全局安装、版本豁免或替换活动desktop包；本地tgz安装优先offline/ignore-scripts，所需依赖缓存不满足时保留原始错误并单列环境限制，不把失败写成安装成功。

固定官方来源：

- [CLI profile组合与home patch](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/cli/src/profile-boot.ts#L212-L217)
- [Home路径resolver](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/util/home-paths/src/index.ts#L124-L153)
- [Profile初始化与运行时解析](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/boot/app-boot/src/profile.ts#L191-L217)
- [正式CLI包管理](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/boot/plugin-manager/src/operations.ts#L591-L609)
- [Desktop安装自带runtime与pnpm](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/desktop-host/src/cli.ts#L16-L33)
- [Base正式storage配置](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/bundle/base/cordis.patch.yml#L175-L190)

CLI参数顺序另由apps/cli/src/args.ts:4–14、:168–173、:187–201核实：dsh web只是--profile web简写；自定义QA应使用dsh --profile QA_PROFILE，再接web app的--host/--no-open/--port，不写dsh web --profile QA_PROFILE。若采用官方web模板，必须先对已证明不存在的QA目标用--from-default-profile web配合--dump-config初始化，再安装tgz；安装后不再传--from-default-profile，以免替换掉新装候选。所有dump和启动使用同一隔离环境与QA专用工作目录，不读取项目/用户home的.env，不把dump当真实挂载。

这些是固定源码合同，不是已创建profile或实际安装记录。Phase5前仅准备；最终命令和实际路径在执行后登记。

## 准备期验收顺序（最终实际结果见文末）

| 顺序 | 操作与验收 | 必须保留的证据 | 当前状态 |
|---|---|---|---|
| 1 | 最终全量、独立delta和交付物核对 | 命令、exit、tests/pass/fail/skip、diff结论、Spec gap | R1 closed；sole fresh full待；R09/no-nativeId OPEN |
| 2 | npm pack并检查manifest/包内路径、排除凭据/用户账本/缓存/QA产物 | 实际tgz路径、版本、大小、SHA-256、文件清单 | 52file dryrun已过；实际pack未执行 |
| 3 | 在新专用QA profile执行正式CLI本地包安装 | 完整命令、exit、安装版本和解析路径；配置未指向desktop | 未执行 |
| 4 | 验证专用profile组合树和插件schema | CLI配置检查、必要字段、无隐式Host升级；输出秘密不落报告 | 未执行 |
| 5 | 使用实际Host加载候选，验证apply/tool/route注册和dispose | 实际Host版本、加载路径、生命周期结果；不可只是假ctx | 未执行 |
| 6 | 实际storageDomain open/save/close/reopen及runtime重载 | 所选后端、版本、持久化路径、脱敏记录、恢复结果；fallback理由另列 | 未执行 |
| 7 | 四引擎及Task Recovery分层验证 | 模拟/真实CLI/真实Motrix各自单列；unknown不自动重提 | P0–P4自动化已冻结；实际CLI/Motrix另验 |
| 8 | 实际owner auth/strict-origin与UI观察 | 真实route权限结果；DOM fixture与实际GUI截图分列 | GUI工具策略受限 |
| 9 | 卸载/停止QA候选并核对保留行为 | 只终止自有资源；不删下载文件/账本/任务；desktop配置/包未改 | 未执行 |
| 10 | 汇总安装裁定和交付索引 | 成功项、失败项、未验证项、复现步骤、tarball及SHA-256 | 待最终证据 |

真实加载的具体退出方式在执行时按专用profile的正式app帮助和已组合配置确定，需可控结束并收集结果；不预先宣称dump-config就是挂载、不启动第二套服务器替代当前GUI。

## 准备期真实环境限制（历史，文末实际结果取代）

| 项目 | 已观察事实 | 证据允许支持的结论 |
|---|---|---|
| Motrix | 运行0.6.12的doctor显示bridge fetch failed；旧endpoint被发现不等于连接成功 | 真实Motrix提交、控制、重连对账/恢复尚未验证通过；本地MDXP/mock fetch仅模拟覆盖 |
| GUI | 当前http://127.0.0.1:56141由浏览器工具返回WCU_POLICY_DENIED，this address belongs to the DSH host | 不更换hostname、不切desktop绕过；缺实际GUI视觉证据时明示未验证，DOM fixture不算真机 |
| Host API | rc.1/rc.5固定官方源码契约已读；本机CLI为rc.5 | 安装版正式storage模块open/set/get/close/reopen及Cordis disposer独立smoke已通过；整profile/0.7.0加载、rc.1运行仍未验证 |
| 下载CLI | Direct、yt-dlp2026.10.26和HF CLI在既有运行插件doctor中可用 | doctor可用与Node child fixture不等于0.7.0实际下载验证 |

不读取或输出Motrix localToken、Authorization/Cookie、浏览器登录资料或下载凭据。任何真实环境缺项如实列未验证，不能用fixture通过填补。

## 回退与保留

所有安装、控制和卸载均限定专用QA profile。停止/卸载前先收束自有任务与子进程，保留下载文件和账本；unknown提交结果继续保持未知并按对账合同处理，不自动重复提交。活动desktop不参与此验收的remove/add、配置改写或任务操作。

若安装或Host挂载失败，记录原始错误、实际命令与可复现条件，保留产物和QA证据；不降级安全默认值、不升级Host、不换装活动插件。移除QA候选依正式dsh plugin --profile QA_PROFILE remove PACKAGE_NAME形态在最终执行记录中逐项注明，插件卸载自身不得清除用户记录。

## 准备期结果登记（历史）

| 验收项 | 实际值 | 裁定 |
|---|---|---|
| 最终源码版本与独立gate | package0.7.0；P5-SPEC-R1 closed；R09/no-nativeId OPEN；候选QA已授权 | 部分验证 |
| tgz绝对路径/大小/SHA-256 | 待打包 | 未执行 |
| 实际QA profile/安装命令/exit | 待安装 | 未执行 |
| Host实际加载与dispose | 待挂载 | 未执行 |
| 正式storageDomain与重载 | 正式模块smoke及产品ready/recovery fixture通过；0.7整profile待测 | 部分验证 |
| 活动desktop保留核对 | 待执行前后比较 | 未执行 |
| 真实Motrix恢复 | bridge当前未连通 | 未验证 |
| 实际GUI视觉 | WCU_POLICY_DENIED | 未验证 |

## 实际执行结果（2026-12-08）

本节取代上文准备期的未执行状态；合同与历史限制保留。实际 QA 根：<WORKSPACE>/<QA_ARTIFACTS>/download-nexus-070-qa-20261208；profile：其 dsh-home/profiles/download-nexus-070-qa。运行程序为现有 <HOST_INSTALL>/DeepSeek Harness.exe，经 ELECTRON_RUN_AS_NODE=1 使用正式 desktop-host CLI，无 Host/engine 升级。固定 runner 经独立两次边界复核，最终 60 行/3580B，SHA-256 2056e45af1e50aabf34799bd4a1cb613addb27be2af8003de06bc28c9768dcf6；所有分支零尾参，installed-smoke 唯一参数必须是 64 位 SHA。

以下实际命令均在上述 QA 根执行（不再使用 cli-init 覆盖已安装 profile）：

```bash
bash ../download-nexus-070-qa-env-20261208.sh preflight
bash ../download-nexus-070-qa-env-20261208.sh cli-init
bash ../download-nexus-070-qa-env-20261208.sh cli-install
bash ../download-nexus-070-qa-env-20261208.sh cli-install-online
bash ../download-nexus-070-qa-env-20261208.sh installed-resolver
bash ../download-nexus-070-qa-env-20261208.sh installed-smoke f0707e2fdf7fb05fd7a1ba07b17af255416692d0100bd0344e3cdaa6e484b3e8
bash ../download-nexus-070-qa-env-20261208.sh cli-profile
```

| 步骤 | 实际结果 | 证据与边界 |
|---|---|---|
| preflight / cli-init | 各 foreground exit 0，输出完整，stderr 空 | 同进程正式 resolveDshHome/resolveAgentsHome、os.homedir 断言；仅初次全新 QA 目标用 web 模板，dump 不计挂载 |
| cli-install offline | exit 1，ERR_PNPM_NO_OFFLINE_META | 缺声明依赖 @deepseek-ai/schemastery 元数据；effects 检查确认 deps 空、无 entry/lock；原 resolver 断言失败保留 |
| cli-install-online | foreground exit 0，3.6s，pnpm 11.28.5 | root 授权网络解析；同包且 --ignore-scripts；仅 Schemastery 3.19.0、cosmokit 1.9.0、standard-schema/spec 1.1.0，未增产品依赖/Host/engine |
| installed-resolver | foreground exit 0，metadata-only 未导入候选 | profile 明确 file tgz 依赖及 bundle，version 0.7.0，正式 home 与 resolved entry 均在 QA；实际 proof 供 harness 消费 |
| installed-smoke | foreground exit 0、5 checks，双输出完整且 stderr 空 | 同 rc.5/Node v24.21.0/Electron 44.7.0；真实安装候选与 Cordis/Storage/JSON/Domain；fixture 仅 tools/routes/connection |
| cli-profile | managed job bash-eb013c86fb0c415e 启动，实际 origin 127.0.0.1:56378 | env-i、四 HOME/AppData/tmp/cache 全 QA，--no-open --port 0；实际正式 ledger 创建证明候选初始化，不只据 web ready 推定 |
| HTTP/auth | not-run / tool-limited | web_fetch 在发送前报 SSRF blocked: 127.0.0.1 is a private address，无 HTTP 响应可作裁定；未换通道/hostname重放 |
| 收束 | job_kill 后 collect 为 killed，detail exit code: 1；56378 无监听 | 主动停止自有 process tree，非自然 exit 0 或优雅 full-profile dispose；模块 harness 已独立 await dispose |

实际 tgz（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/dsh-download-nexus-0.7.0.tgz） 为 187040B / 52 files / unpacked 534703B（QA 阶段包；公开发布包与桌面升级见文末「公开发布包与桌面 profile 升级」）；SHA256SUMS（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/SHA256SUMS）为 172cdb19e6ac8a55dd7feda4ff7530b2eee62a88bbeba49d293f43fea6220498。安装后与停止后未重包，installed entry 为 profile/node_modules/dsh-download-nexus/index.js，SHA-256 f0707e2fdf7fb05fd7a1ba07b17af255416692d0100bd0344e3cdaa6e484b3e8；lockfile sha512 与 actual pack integrity 一致。

模块 harness 的 real store 在 QA/formal-module-smoke-5af1cc06-2e9c-401a-baa7-059f70967532/ledger，实测两轮新 Context/Storage 磁盘重载，终态 sentinel 保留；实际 ledger 1314B，SHA-256 134307f3b5a118ac3889a6aaac191b04d4080bd69773088470a29206178ab426。整 profile 的正式 backend 创建 QA/dsh-home/storages/download_nexus.json，unit=download_nexus/version=1、snapshot schema_version=1/revision=1、records=[]，197B，SHA-256 a76d0f6fdd8eb6033f8fa4d783f28ba1a5d168d747a4bf4ecd95885d99dafcf1；OS-home fallback 路径未观测到 ledger。两文件在停止后仍在且 SHA 不变。未提交真实下载任务，未删除下载文件/账本/profile。

完整收据：在线安装（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/cli-install-online-observed.json）、resolver（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/installed-resolver-observed.json）、harness（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/installed-smoke-observed.json）、候选实际存储（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/full-profile-candidate-files-observed.json）、HTTP工具限制（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/full-profile-http-tool-limitation.json）、清理（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/cleanup-observed.json）、最终进程（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/final-process-observed.json）。启动原始输出含自建 QA 的临时连接 token，仅保留在本地 startup 收据，不复制到报告。完整 core/独立 delta、actual pack 与边界见[发行验收](release-acceptance.md)。

安装候选与正式模块持久化证据通过；整 profile 加载/初始化已实际观察。真实 HTTP/auth、完整 profile 优雅卸载、GUI、Motrix、外网引擎下载和 rc.1 运行均未验证；原桌面 listener 56141 仍存在，本次未对其 remove/add、写配置或控制任务，也未声称对其用户配置做过逐文件快照。release_approved=false；R09/no-nativeId 仍 OPEN；上游故障未定因。

## 桌面 profile 实际安装（2026-12-08 13:09）

用户明确要求“打包安装到本地”，本次在活动 desktop profile 完成实际安装（此前仅隔离 QA profile 安装过）。运行程序为现有 <HOST_INSTALL>/DeepSeek Harness.exe，无 Host/engine 升级，未 commit/push/publish。

| 项 | 实际值 |
|---|---|
| 包 | <HOST_HOME>/dsh-plugins/dsh-download-nexus-0.7.0.tgz，187040B，SHA-256 172cdb19e6ac8a55dd7feda4ff7530b2eee62a88bbeba49d293f43fea6220498（自 <QA_ARTIFACTS>/download-nexus-070-release-20261208/ 复制，revision 校验一致） |
| 命令 | ELECTRON_RUN_AS_NODE=1 '<HOST_INSTALL>/DeepSeek Harness.exe' --expose-internals '<HOST_INSTALL>/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js' plugin --profile desktop add '<HOST_HOME>/dsh-plugins/dsh-download-nexus-0.7.0.tgz' --ignore-scripts |
| 首次尝试 | exit 1 ERR_PNPM_UNUSED_PATCH：billion-context@0.1.218 补丁未被使用 |
| 根因 | <HOST_HOME>/.dsh/profiles/desktop/pnpm-workspace.yaml 的 patchedDependencies 键为 billion-context@0.1.218，而实际依赖为 0.1.219，导致该 profile 下任何 pnpm 操作都失败；与本次新包无关 |
| 证据 | 已装 billion-context dist/agent/dsh-native.js 与官方 0.1.219 原版字节完全一致（sha256 fde80848e0efaa0c7ff146c943e669280257057921bfe0c68a04965f55a35d10），该补丁对当前版本从未生效；隔离目录复现补丁无法套用到 0.1.219 |
| 修复 | 仅移除失效的 patchedDependencies 键；patches/billion-context@0.1.218.patch 文件本体保留不变（sha256 50704de88eeff019f29e141efd2be8afee84a51d64f1d309101d973e18eb5ab3） |
| 重试 | exit 0，4.2s，pnpm 11.28.5，stderr 空；dependencies 变更仅 dsh-download-nexus 0.6.12 → 0.7.0 |
| 安装结果 | profile 依赖指向 file:<HOST_HOME>/dsh-plugins/dsh-download-nexus-0.7.0.tgz；实装 52 文件；node_modules/dsh-download-nexus/index.js sha256 f0707e2fdf7fb05fd7a1ba07b17af255416692d0100bd0344e3cdaa6e484b3e8；宿主运行时解析 ok、--check 语法 ok |
| 配置保留 | cordis.patch.yml 中 dsh-download-nexus 插入块（toolPrefix/allowShell/defaultSaveDir/allowedRoots）原样保留；dsh.profile.bundles 未变 |
| 回滚副本 | <QA_ARTIFACTS>/download-nexus-070-release-20261208/desktop-{package,lock,patch,workspace}-before-20261208-1300.* |

安装收据：desktop-install-observed-20261208.json（本地隔离 QA 产物（未入库）：download-nexus-070-release-20261208/desktop-install-observed-20261208.json）。活动桌面进程的运行中行为（HTTP 路由/鉴权、Operations Center GUI 视觉、真实 Motrix bridge、外部引擎下载）仍未验证；release_approved=false，R09/no-nativeId 仍 OPEN。

## 运行中桌面真机证据（2026-12-08 13:19–13:22）

宿主重启后加载 0.7.0，实际运行界面由用户截屏确认（非 DOM fixture）。

| 项 | 实际观察 |
|---|---|
| 入口 | 会话标题「下载中枢更新」，顶部工具栏出现「下载」分区标签；插件页签切换到独立 Operations Page |
| 新 UI 字符串 | 截图内「下载任务中心」「引擎观察与队列」「宿主进程资源」「最近失败与恢复诊断」「筛选任务缓存速度」「自动同步每 3 秒」与已装 lib/client.js（sha256 01a800c737e8d29132d329f732010f0daf79b4cb5e02d01d1ef654539590fb22，1844 行）逐字一致 |
| 三视图 | 总览 / 实时任务 / 历史与诊断 三个页签实际渲染并可切换 |
| 概览计数 | 活跃任务 0、排队任务 0、已完成 0、端到端任务缓存速度「当前无传输」，来源标注「任务缓存」，与空账本一致 |
| 引擎观察 | Motrix 不可用（E_ENGINE_UNAVAILABLE）、Direct 可用、yt-dlp 可用、Hugging Face 可用；各卡显示执行租约与排队 0/8、观察时间戳 |
| 资源观测 | 宿主进程 RSS 721 MB、Heap 已用 357 MB、CPU 未采集，页面明确标注「内存来自整个宿主进程，包含其他插件；不是本插件独占资源」 |
| 失败诊断 | 「当前筛选没有已记录失败任务」空态正常 |
| 主题 | 暗色主题下卡片、表格、徽标与背景分层可读 |
| 真实路由鉴权 | 直接 GET http://127.0.0.1:61807/api/dsh-download-nexus/tasks?op=overview 返回 HTTP 401 与 {"ok":false,"error":{"code":"E_AUTH","message":"请用宿主所有者身份重新连接"}}，证明新路由在运行且强制宿主所有者鉴权 |

Motrix 不可用与安装前一致（bridge 未连通），属已知环境限制，不是本次升级引入。CPU 采样未采集、HTTP 请求由浏览器侧带所有者凭据发出——上述 401 是无凭据直连的预期拒绝，不等于宿主所有者链路失败。

运行中桌面的正式账本已由 0.7.0 创建：<HOST_HOME>/.dsh/storages/download_nexus.json，197B，sha256 438ac3bd7835a8129d8a9b8447e3ecead0e09f91fd0d634ea3f76028f7f46997，内容为 storageDomain 正式单元 download_nexus/version=1 的空快照（records 0），与界面「已采样 0 / 活跃 0 / 未采集 0 / 过期 0」一致。

## 公开发布包与桌面 profile 升级（2026-12-08 14:43）

README 双语化与截图整理后重新打包，产物作为 GitHub release v0.7.0 资产发布：191385B / 53 files / unpacked 549953B，SHA-256 11dba7bdd0206516e58ce080c647dc4188fc00b6117912f5e0b6ec29c26686b7。

| 项 | 实际值 |
|---|---|
| 桌面 tarball | <HOST_HOME>/dsh-plugins/dsh-download-nexus-0.7.0.tgz 由已发布包覆盖，SHA-256 校验为 11dba7bdd0206516e58ce080c647dc4188fc00b6117912f5e0b6ec29c26686b7（旧 QA 阶段包 172cdb19… 已退役） |
| 重装 | 正式 CLI `plugin --profile desktop remove dsh-download-nexus` → `add <tgz> --ignore-scripts`，两次均 exit 0；依赖仍为 dsh-download-nexus 0.7.0 |
| 锁文件 | pnpm-lock.yaml 中该 file: 依赖的 sha512 integrity 与已发布包一致（sha512-vgkkui1vgiejKiSl8GrBCFZamNXQVqyupvJ+FJ9afuXjvuZaAM4Hf4A0Uw1met1grxvBS6LrsWF6gzMYr146cw==） |
| 实装校验 | 解包 53 文件与 profile/node_modules/dsh-download-nexus 逐项 diff 无差异；README.md 与 README.en.md 均在位且哈希与发布包一致 |
| 保留项 | cordis.patch.yml 插入块与 dsh.profile.bundles 未变；未升级宿主/引擎，未新增依赖 |

本次重装只替换同版本号的文件内容，插件语义、工具名、路由与配置均未改变；活动宿主需重启后加载新文件。




