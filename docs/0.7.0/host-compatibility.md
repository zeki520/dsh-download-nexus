# DSH 官方能力与兼容性证据

状态：P0固定契约与安装版rc.5正式storage模块smoke已完成，P1/2/3/4独立PASS。P5候选package=0.7.0，仅版本字段更新，保留既有metadata/dependency，不新增Host peer安装或升级。最终文档 delta 和唯一 fresh full 已通过，实际 tgz/隔离CLI安装及模块 harness 已完成，整 profile 正式 ledger 已观察；HTTP/auth/GUI 按未验证分别记录，不将 fixture 当运行 Host 或上游服务健康结论。

## Motrix固定版本的兼容边界

固定版本 MDXP 研究（本地隔离 QA 产物（未入库）：download-nexus-070-mdxp-research/MDXP-IDEMPOTENCY-RESEARCH.md）核定v2.4.3/MDXP0.9.0的公开get/list仅接受taskId或status/limit/offset；mapper/events不回显key/receipt/client origin。transport缓存与HTTP Core持久receipt是两层事实，内部UUIDv8 requestId≠公开UUIDv7 taskId；localToken身份cli:local由本机调用者共享，非DSH Session。

最小兼容方案保持当前产品：已知nativeId查询恢复（P5-SPEC-R1 missing持久化已独立关闭），无nativeId保留unknown且不重提。未来如补只读lookup，需公开schema/身份绑定/持久映射及真实版本锚点再独立验；本次不升级Host/引擎、不猜API、不replay add。本机bridge运行版本未观测，R09/no-nativeId仍OPEN，release_approved=false。

## 上游运行错误：只读诊断边界

agent-4最终报告（本地隔离 QA 产物（未入库）：upstream-diagnosis-20261208/agent4-diagnosis-final.json）已由父会话与文档owner完整OPS读取，SHA-256 d41190c3b869a93ed7016ddf2322722c84bac60a2653428facf4ece9ca4628c9，as_of=2026-12-08T00:33:39+08:00。root_cause=undetermined，download_plugin_causality和screenshot_same_request_linkage均not_established；候选未安装，运行包仍0.6.12。

报告观测时1933无listener与ACP pre_response ECONNREFUSED是已证实的另链transport事件，未建立截图同request关联。7/7实际已安装hook负向对照只使用模拟下游异常，不是provider/HTTP2端到端因果排除。不写已修复或绝对插件无关，不据此改Host/proxy/config；诊断已停止扩大扫描。

## 实际宿主与基线

原文第 27 行要求 DSH 0.2.2-rc1 兼容并检测实际版本。实际只读命令 dsh --version 返回 0.2.2-rc.5；type -a dsh 解析至 <HOST_INSTALL>/resources/runtime/cli/bin/dsh.cmd。该入口第 4 行通过本机 DeepSeek Harness.exe 加载 app.asar 中的 desktop-host/lib/cli.js，与当前桌面安装同源；未升级宿主。

官方固定 tag 对应 dsh-v0.2.2-rc.1（tree sha 66491b05e3f05ad35bcdd4f6cd7ed26041d9e3db）与 dsh-v0.2.2-rc.5（tree sha 9c2670d3bce5275e0d1610272958121af87787bb）。下列接口以固定 tag 的源码和文档为证据，不采用滚动 main 或非官方 rc3 说明代替。

## 正式插件持久化

官方 [storage hub README](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/storage/storage/README.md) 第 12/28/32 行明确：非 Session 应用状态由 storage hub + backend + storage-domain 提供，消费者使用 ctx.storageDomain；hub 自身只做注册，不执行 IO。SessionPersistence 是 SessionEvent 的事件日志 seam，不能拿来伪造通用下载任务日志。

[storage-domain 入口](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/storage/storage-domain/src/index.ts) 第 103 行公开 async open(spec)，通过路由 backend.kv.open → loadAll → schema.parse 验证后返回 Domain；第 96–99 行说明调用者拥有 close 生命周期。rc.1 同路径入口与 rc.5 读取内容相同，均 238 行；storage hub 入口相同，均 99 行。

[Domain API](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/storage/storage-domain/src/domain.ts) 提供 global.get()/set()、table(name).get()/entries()/size/put()/delete()/deleteMany()/update()、close()。读取同步；写入等待后端耐久成功才更新内存并发事件。具体 schema 结构定义于 [spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/storage/storage-domain/src/spec.ts)：name 匹配 /^[a-z][a-z0-9_]*$/，非负整数 version，single/per-record，tables，非 nullable global schema；defineDomain 验证后返回相同 spec，domainTable 返回 valueSchema 包装。

选择 download_nexus/version=1 的 single/global snapshot，避免跨表事务。JS对象仅parse/safeParse已在已安装rc.5正式Storage/JSON/domain实现中完成defineDomain、open、set/get、close/reopen实测；TS正式声明为ZodType，此为当前运行实现兼容证据，不保证未来实现。setter不执行schema.parse，保存前必须调用方严格校验；不新增zod依赖。若实现使用不同结构，必须同时更新此说明及 contract test。

官方 [domain README](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/storage/storage-domain/README.md) 第 88/89 行：逐域串行写，unknown-state 后隔离读取与写入，关闭重开再判定；第 146/147 行：仅单进程 change 可见性，没有跨表事务。因而不能宣称跨进程实时同步或分布式 exactly-once。

官方 [JSON backend README](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/storage/storage-json/README.md) 第 76 行：临时文件、fsync、原子 rename，POSIX 再 fsync 父目录；第 143 行：无跨进程写锁；第 144 行：Windows rename 无显式 write-through。插件不扩大宿主关于突然掉电的保证。后端 malformed-medium/version-mismatch/unknown-state 错误要显式处理，不能当成“服务不存在”转到另一账本。

## 认证、浏览器权限与 route

官方 [connection README](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/connection/README.md) 明确 Host RPC 需要认证，浏览器使用 authority-bound signed cookie；Host+Origin 信任检查先于 auth。ctx.connection.admit(request) 返回 Peer 或拒绝，Peer.principal 描述身份；ctx.connection.browserPeer 是共享 browser owner principal，不是某个 Agent Session。

因此任务中心采用明确的 owner 用户级管理模型：只允许 authenticated owner 进行本地任务管理；Agent 工具仍保留原 Session 所有权，浏览器传入的 ownerSession 不成为可信凭据。每个新增 POST 控制都必须认证、严格 same-origin/authority、权限校验和白名单 action。只读 GET 不执行 cancel/resume/cleanup。缺服务时返回明确不可用状态并保持 fail-closed。

官方 [webserver README](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/host/webserver/README.md) 明确 route registry 本身不提供鉴权，register 返回 disposer；HTTP/desktop transport 差异不消除 plugin handler 的认证责任。index.js 现有 status route 的 admission 检查不能直接视作写操作权限模型。

## 精确接点与生命周期

[Connection admission 源码](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/connection/src/rpc-host.ts) 第 129–136 行：admit(request) 返回 {peer} 或 {rejection:401/403}。第 94 行 browserPeer 使用 principal:{kind:'owner'}；第 221 行正式 exact route 的 owner 判定是 peer.principal.kind === 'owner'。不得读取不存在的 peer.roles/scope/owner；本插件 authorizer 的 scope:'owner' 仅是本地投影。

[Peer 定义](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/connection/src/peer.ts) 第 26–31 行公开 id、ctx、principal、interactions、signal。认证后仍保留原 Peer，检查其有效生命周期；拒绝 non-owner 或已结束的 scope。rc.1 对应 rpc-host.ts 同为 413 行，admission 与 owner gate 相同。

[WebServer 公开接点](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/host/webserver/src/index.ts) 第 405–436 行：port 为实际 listen 端口；host 是 bind IP；protocol 来自 TLS 配置；getOrigin():string 公开真实 listener origin，在 bind 前会抛错。rc.1 相同。严格同源可用 new URL(webServer.getOrigin()).origin；若支持同一 listener 的别名，则先通过 admission 验证 Host，再按可信 webServer.protocol 与已验证 Host 重建 origin，不信任 Forwarded/X-Forwarded-Proto，也不从攻击者 Origin 推测可信 scheme。

[Cordis 服务发现](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/vendor/cordis/src/reflect.ts) 第 10–19 行：ctx.get('storageDomain') 公开允许不声明 inject 的可选读取，默认 strict 仅返回 active provider，缺服务为 undefined。直接 ctx.storageDomain 在未 inject 的 fiber 会抛 without inject。[生命周期注入](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/vendor/cordis/src/registry.ts) 第 165–176/300–301 行：ctx.inject(['storageDomain'], async scoped => ...) 等服务存在后执行，依赖变化时卸载并重跑，返回可 await 的 Fiber。Inject 对象形式是服务名到 intercept config，所有键都是 required，没有 {optional:[...]} 语法。rc.5 相同。

实现应在可选发现后明确选择 store；使用已挂载服务时在 inject 子 fiber 内打开 domain 并注册 close disposer。初始化时无服务选择 fallback 后不跨库热切换，晚到 provider 留待受控 reload 重新选；已选后端错误不按缺服务处理。Domain load 完成才开放 admission，最后 save 和 close 完成后才允许依赖卸载。

正式安装模块和async inject/dispose的实际证据、首版错误断言与根因见[存储实测](formal-storage-smoke.md)。官方Fiber卸载不同effect时用Promise.all，不能靠多个effect的注册顺序保证save→close；有依赖清理应合并一个async disposer。

## 真实运行插件探测（升级前）

根会话实际调用现有 download_doctor({verbose:false})：运行中的插件为 0.6.12，宿主 Node v24.21.0、Windows；工作区源码 0.6.11、测试 Node v24.22.1。三个版本上下文分开记录。

Direct available=true，yt-dlp 2026.10.26 available=true，HF CLI 可用且 mirror off；Motrix engines.available=false，detail 为“连不上桥 fetch failed”。doctor 末尾 motrix.connected=true 只代表旧 endpoint 发现，不代表已建立可用 bridge。实际 Motrix 提交/查询/恢复尚未验证通过；不读取或输出 localToken。

独立审查者已将运行包 0.6.12、公开 main 与原 f151d208 基线做内容核对。guard/hook、guard/policy、lib/http、lib/net-policy、lib/paths、engines/proc 关键防护文件与基线同 blob；必须保留的 0.6.12 差异包括 Motrix download/add 的未知提交分类与有效 nativeId 校验，以及 UI 手动批量检测 force:true、首次自动可缓存。对应核心/UI owner 已接收移植要求；公开完整插件树固定为 a4e77d7164b376bc660dba5784a5e87139929a21；新增十一项已核对为两个 Motrix 顶层测试、八个子测试和一个 UI 测试，准确构成 208 → 219，不能把本地 208 写成公开 219。

## 已知观察限制

Standalone OPS 对 <HOST_INSTALL>/resources/app.asar/dsh/package.json 返回 ARCHIVE_MEMBER_UNSUPPORTED，未绕过改用未审计文件 IO；固定 tag 上游源码补充契约证据。dsh-codegraph status 返回 codegraph 未在 PATH，按工具语义停止继续 CodeGraph，使用 OPS 查读，不安装 CLI。

当前 GUI http://127.0.0.1:56141 的浏览器操作被宿主工具策略 WCU_POLICY_DENIED 阻止（this address belongs to the DSH host）。不更换 hostname、不切 desktop 绕过；最终把真实 CLI/profile 加载与 DOM/UI fixture 验证分开，未取得真实 GUI 视觉证据即标未验证。

## 正式CLI与隔离安装边界

2026-12-07再次实际执行dsh plugin --help和dsh --help：均exit0、stderr为空、输出完整。正式安装形态为dsh plugin --profile <name> <pnpm-args...>；剩余参数原样透传pnpm，首次使用会初始化该profile。--profile选中$DSH_HOME/profiles下的具名profile；--patch支持额外overlay；--dump-config打印组合树并退出；--dump-config-schema明确without mounting，配置/Schema检查不等于插件已真实挂载。

父会话MCP工具目录检索plugin_manager为matched0，全部26项属于wincu；本会话没有可用的宿主插件管理MCP入口。后续使用实际CLI，不编造install_bundle或remove_bundle工具调用。只对新建专用QA profile安装候选包，保留desktop当前配置、插件、任务和用户文件；不升级Host，不对活动desktop remove/add，不复用已有自定义profile做--from-default-profile替换。

具体待办与证据分级见[隔离安装验收](install-acceptance.md)。真实Motrix未连通和WCU_POLICY_DENIED两项观察限制继续保留；CLI安装/挂载、API调用、模拟引擎和真实GUI分别裁定。

## 兼容验收待办

- [x] 实际 CLI 版本与入口路径证据。
- [x] rc.1/rc.5 正式持久化入口核实。
- [x] browser owner/Agent Session 与 route 认证职责核实。
- [x] 0.7.0 同一 actual tarball 在专用 profile 正式CLI安装；整 profile 创建候选实际正式 ledger。
- [x] 已安装rc.5正式storage模块与仅parse/safeParse schema的open/set/get/close/reopen独立smoke。
- [x] 0.7.0 已安装候选的实际 Store adapter、ready/dispose 及两轮磁盘重载（正式模块 harness；整 profile 仅观察实际初始化/ledger）。
- [ ] 实际宿主 route 注册/认证生命周期。
- [ ] 真实 Motrix 对账与 UI 视觉结果，依环境证据填写。

## 最终候选实际兼容验证（2026-12-08）

同一 actual 0.7.0 tgz（QA 阶段包，SHA-256 172cdb19e6ac8a55dd7feda4ff7530b2eee62a88bbeba49d293f43fea6220498）通过正式安装版 CLI 的新隔离 profile 安装，exit 0；公开发布包 SHA-256 11dba7bdd0206516e58ce080c647dc4188fc00b6117912f5e0b6ec29c26686b7 内容等价（代码文件逐项一致），宿主版本要求不变。Host 0.2.2-rc.5 / Node v24.21.0 / Electron 44.7.0；正式 home resolver、os.homedir、HOME/USERPROFILE/DSH_HOME/DSH_AGENTS_HOME、AppData/tmp/cache 均限制于 QA 根，未复制用户配置或凭据。仅解析已有 Schemastery 声明范围及其两项传递依赖，没有安装/升级 Host 或引擎。

installed-resolver 与 frozen installed-smoke 各 foreground exit 0、完整输出且 stderr 空。后者用实际安装的 candidate/Cordis/Storage/JSON/Domain，5 checks 覆盖两轮磁盘重载、ready/dispose 及终态记录保留；其 tools/routes/connection 为显式 fixture，未测试真实 HTTP/auth。整 CLI profile 在 127.0.0.1:56378 启动并实际创建 QA/dsh-home/storages/download_nexus.json（197B / schema_version=1 / revision=1 / records=[]）；installed bundle 与该真实文件提供候选初始化证据。

web_fetch 对该 QA origin 在发送前报 SSRF blocked: 127.0.0.1 is a private address，真实 HTTP/auth 继续未验证；没有换 hostname/shell/通道重放。自有 managed job 已停止并 collect，56378 无监听；QA profile、两份 ledger、包均保留，原 desktop 56141 listener 仍在。没有把主动停止 exit 1 当作产品故障或优雅 full-profile dispose，通过的 dispose 属于模块 harness。实际命令和收据见[安装验收](install-acceptance.md)与[发行验收](release-acceptance.md)。rc.1 运行、GUI、真实 Motrix 和外网引擎下载仍未验证；R09/no-nativeId OPEN、release_approved=false，原上游错误因果仍未建立。
