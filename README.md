<p align="center">
  <img src="assets/icon/icon-128.png" width="112" alt="dsh-download-nexus" />
</p>

<h1 align="center">dsh-download-nexus</h1>

<p align="center">
  <strong>DSH 的统一下载入口：Motrix · Direct · yt-dlp · Hugging Face</strong><br/>
  <sub>给 DeepSeek Harness 的一个下载插件：一个 <code>download</code> 工具按目标自动选引擎，四个引擎共用同一个后台任务运行时；agent 想用 <code>curl -o</code> 偷偷写盘时把它拦下来。</sub>
</p>

<p align="center">
  <img alt="version" src="https://img.shields.io/badge/version-0.7.0-6f5bd6?style=flat-square" />
  <img alt="license" src="https://img.shields.io/badge/license-MIT-3da639?style=flat-square" />
  <img alt="tests" src="https://img.shields.io/badge/tests-575%2F575-36c78e?style=flat-square" />
  <img alt="engines" src="https://img.shields.io/badge/engines-4-66b9f7?style=flat-square" />
  <img alt="platform" src="https://img.shields.io/badge/DeepSeek_Harness-plugin-8b5cf6?style=flat-square" />
</p>

<p align="center">
  <a href="#安装">安装</a> ·
  <a href="#快速使用">快速使用</a> ·
  <a href="#引擎路由">引擎路由</a> ·
  <a href="#下载任务中心">下载任务中心</a> ·
  <a href="#持久化与重载">持久化与重载</a> ·
  <a href="#配置">配置</a> ·
  <a href="#安全边界">安全边界</a> ·
  <a href="#已知限制">已知限制</a> ·
</p>

> English version: [README.en.md](README.en.md)

---

DSH（DeepSeek Harness）的统一下载入口。0.7.0 把 Direct、Motrix、yt-dlp 与 Hugging Face 接入同一个后台任务运行时：所有引擎先返回稳定 `task_ref`，排队期间即可查询与取消，任务状态与恢复信息写入持久化账本，并提供独立的下载任务中心（Operations Center）视图。

![下载任务中心总览](docs/screenshots/overview.png)

![引擎观察与队列](docs/screenshots/cover.png)

## 0.7.0 特性

- **四引擎统一后台任务**：Direct / Motrix / yt-dlp / Hugging Face 共用同一套排队、租约、状态机与错误语义；等待队列期间也能查询、取消。
- **持久化与恢复**：优先使用宿主正式的 `storageDomain` 存储单元（`download_nexus/version=1`），没有合适服务时才退到本地 fallback；重载后按已知原生 ID 对账，缺失即显式标记，不静默重提。
- **独立下载任务中心**：总览、实时任务、历史与诊断三个视图，展示真实进度、字节、速度、ETA、允许动作与错误提示；原有五个配置页签原样保留。
- **下载完整性**：Direct 支持严格 `expected_sha256`，先耐久记录 `verifying`，再对实际打开的文件句柄计算 SHA-256，最后原子公布文件，校验不过不发布、不盲目重试。
- **可靠续传**：断流后在同一 worker 内按有效 URL、可靠 validator（ETag / Last-Modified）与自有 part 身份严格判定是否可 Range 续传，条件不足就安全重启。
- **有界重试**：只对确定的暂时性网络错误与 HTTP 408/429/500/502/503/504 重试，最多 3 次下载尝试（Range 恢复与完整重启共用预算），指数退避 + 有限抖动，尊重 `Retry-After`。
- **执行边界**：逐跳 SSRF / DNS / 出站策略、敏感请求头剥离、保存根与链接检查、体积预算、Watchdog 与 shell 下载守卫全部保留。

## 安装

包以 tarball 形式安装到 DSH profile，运行时不再依赖源码目录。

```bash
npm pack --pack-destination "/absolute/path/to/artifacts"
dsh plugin --help          # 先核对当前正式 CLI 的 profile 与 pnpm 转发选项
```

安装前请核对 CLI 帮助、pnpm add 帮助与目标 profile；首次试装建议使用全新专用 profile。插件不要求另装或升级宿主。

## 快速使用

默认工具名为 `download`、`download_status`、`download_control`、`download_doctor` 与 `motrix_provision`；配置 `toolPrefix` 后统一加前缀。下列 URL、SAVE_DIR、TASK_REF 与 SHA256_64_HEX 请替换为实际值，`save_dir` 必须是允许目录内的绝对路径。

```text
download(url="https://example.org/file.zip", save_dir="SAVE_DIR", wait_seconds=0)
download_status(task_ref="TASK_REF", wait_seconds=30)
download_control(task_ref="TASK_REF", action="cancel")
download_doctor(verbose=false)
```

- `download` 先返回本插件签发的稳定 `task_ref`，排队期间也可查询和取消；`wait_seconds` 默认为 0，正数只限制本次等待，等待超时不会取消后台任务。
- `download_status` 传 `task_ref` 查询单任务；省略则只列当前 Agent Session 的任务。
- `download_control` 按真实 `allowed_actions` 执行 pause / resume / cancel / purge，`purge` 必须 `confirm=true`。
- `download_doctor` 只读检查引擎、代理、桥接、镜像与包管理器 registry。
- `motrix_provision` 保留既有 Motrix 检测、固定版本部署与恢复流程。

取消（cancel）保留已公布的下载文件；`purge` 是破坏性动作，只对支持该操作的任务开放。CLI 与 Direct 的后台任务可取消，pause / resume 按实际能力显示，底层断点特性不等于用户可调用的 resume。

## 引擎路由

| 目标或参数 | 自动路由及边界 |
|---|---|
| 普通 HTTP(S) 文件 | Motrix 可用时优先 Motrix，否则 Direct；显式 engine 不跨引擎回退 |
| 普通 HTTP(S) 文件 + expected_sha256 | 首次选择 Direct；不先向其他引擎提交 |
| magnet / .torrent | 仅 Motrix；桥接未就绪时报告引擎不可用 |
| 视频页面 | yt-dlp；支持 quality、format、subtitles、playlist |
| Hugging Face 仓库 | hf CLI；支持 repo_type、revision、include，优先只取需要的文件 |
| GitHub release / archive / raw 文件 | 支持文件直链；GitHub 镜像默认关闭，单次显式 `github_mirror=true` |
| GitHub 仓库主页、包管理器资源 | 返回 E_UNSUPPORTED；包管理器仅做只读诊断 |

提交结果未知时保留 `submission_unknown`，不自动重提、不切换引擎；显式引擎失败也不自动改投其他引擎，避免重复下载。FTP 等非 HTTP(S) 传输依赖 Motrix，自带 Direct 不承诺支持。

## 下载任务中心

顶部「下载」入口与插件详情共用页面：原五个配置分类（总览、下载、策略、引擎、安全）保留，另设 Operations 总览、实时任务、历史与诊断三个视图。

- 展示任务状态、真实进度 / 字节 / 速度 / ETA、路径、错误与允许动作；支持引擎、状态、创建时间过滤与有界分页。
- 未知指标显示未知，真实的 0 保留；总速度来自当前任务缓存，带采样时间与陈旧性，不代表网卡带宽。
- 引擎健康、全局队列容量与恢复超额另列；资源为宿主进程 memory，CPU 尚未采集。
- 浏览器端采用正式认证 owner 用户级管理，Agent 工具保持 Session 隔离。
- 任务路由 `/api/dsh-download-nexus/tasks` 对写入执行严格 Origin / Host / Fetch Metadata、动作、确认与 body 检查；POST 响应未知时只用 GET 核对并保留人工锁，不重放动作。

## 持久化与重载

- 账本优先使用宿主正式 `storageDomain`（`download_nexus/version=1` 单快照）；仅在初始化时没有合适服务才选独立本地 fallback。
- 已有后端损坏、版本不匹配或写入结果未知时保留原件并显式报错，不悄悄换库。
- 账本加载、schema 校验与恢复完成前不开放下载；外部提交前先保存意图。
- 重载后只按已知原生 ID 查询、对账，不重新提交；已知 ID 明确缺失时持久标记 `interrupted / needs_confirmation / native_gone`。
- 账本使用白名单，不保存 Authorization、Cookie、浏览器登录信息、Motrix localToken、token、完整带凭据 URL 或原始 stderr。
- 卸载时同步停止 admission，取消排队并通知自有流 / 进程，等待真实 I/O、child.close 与已启动的清理，再保存并关闭 store；不会隐式删除用户文件、账本或外部 Motrix 任务。

## 配置

配置草稿通过宿主 settings schema / revision 保存；`cordis.patch.yml` 的 `config` 整段替换，不做深合并。目录示例请替换成实际可用路径。

```yaml
config:
  toolPrefix: ''
  defaultSaveDir: 'C:/Downloads'
  allowedRoots:
    - 'C:/Downloads'
  connections: 16
  maxBytes: 21474836480
  allowExecutable: false
  allowShell: false
  guardFailClosed: true
  allowBrowserCookies: false
  useHfMirror: false
```

`allowedRoots` 经 realpath 校验，拒绝目录穿越、UNC、设备 / ADS 路径与不允许的链接。GitHub / HF 镜像默认关闭或按原配置显式开启，启用时剥离相关凭据；浏览器 cookies 默认关闭；包管理器诊断只读现有 registry，不修改 pip / npm / cargo 全局配置。

## 安全边界

保留逐跳 SSRF / DNS / 出站策略、敏感 header stripping、保存根与链接检查、大小预算、Watchdog、任务归属与 shell 下载守卫；每次 Direct 重试 / 续传继续执行同一策略。Direct 直连复核 socket.remoteAddress，代理及 Motrix / 外部 CLI 的实际目标由其自身连接，不外推 Direct 的连接保证。Motrix 自动部署保留固定版本官方包及 hash 核对、既有安装 / 进程保护与明确确认，不会随 0.7.0 升级引擎或覆盖正在运行的 Motrix。

## 兼容性

- 兼容目标为 DSH 0.2.2-rc.1（依据固定官方 API 源码核实）；0.7.0 的实际开发与验收宿主为 0.2.2-rc.5。
- 插件不要求另装或升级宿主，也不引入新的运行时依赖。

## 验证状态

- 全量测试（`npm test`）：575 例 / 574 通过 / 0 失败 / 1 跳过（升级前既有的宿主 symlink 权限限制），exit 0。
- 阶段独立验收覆盖 P0 基线审计、P1 统一运行时、P2 持久账本与恢复、P3 任务中心、P4 完整性与续传重试；双轴独立审查（标准 / 规格）均已执行。
- 正式 storage / Cordis 模块 smoke、隔离 profile 安装与实际桌面 profile 安装均已留有记录。

## 已知限制

- **无原生 ID 的提交未知场景**：Motrix 提交响应丢失且未取得原生 ID 时，保留 `submission_unknown`，不重提、不按相似任务认领；确定性的只读对账 / 归属绑定尚未实现（内部编号 R09）。
- **真实 Motrix 桥**：本次开发环境未连通 Motrix 桥，相关路径以受控 fixture 与只读协议研究覆盖，未以 fixture 冒充真机通过。
- **上游 stream / service 错误**：曾出现的 HTTP/2 stream failed 与 service temporarily unavailable 已做只读诊断，根因未确定，且未建立与本插件的因果关系，因此没有在此宣称已修复。
- 宿主 rc.1 未实机运行；外网 hf / yt-dlp 下载未纳入本次验收。

## 文档

0.7.0 的设计与验收文档在 [`docs/0.7.0/`](docs/0.7.0)：

- [architecture.md](docs/0.7.0/architecture.md) — 模块边界、引擎接口与运行时结构
- [state-machine.md](docs/0.7.0/state-machine.md) — 任务状态机与允许动作
- [persistence-recovery.md](docs/0.7.0/persistence-recovery.md) — 账本格式、重载恢复与对账规则
- [engine-contract.md](docs/0.7.0/engine-contract.md) — 四引擎统一契约
- [operations-center.md](docs/0.7.0/operations-center.md) — 下载任务中心的数据口径与交互
- [security-audit.md](docs/0.7.0/security-audit.md) — 安全边界审计
- [test-report.md](docs/0.7.0/test-report.md) — 测试与验收证据
- [acceptance-matrix.md](docs/0.7.0/acceptance-matrix.md) — 需求条目与验收状态对照
- [known-limitations.md](docs/0.7.0/known-limitations.md) — 已知限制与后续项
- [host-compatibility.md](docs/0.7.0/host-compatibility.md) — 宿主版本兼容范围
- [release-acceptance.md](docs/0.7.0/release-acceptance.md) — 打包与发布验收记录

## 许可证

MIT，保留既有 repository / homepage / bugs 元数据。完整许可见 [LICENSE](LICENSE)，版本变更见 [CHANGELOG](CHANGELOG.md)。