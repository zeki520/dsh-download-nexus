# Phase 0 审计与升级前真实基线

记录日：2026-12-07。本文保存升级前观察，后续测试数不覆盖此基线。执行中新增源码不被当作最初用户修改。

## 审计来源与范围

原文 <HOST_HOME>/.dsh/token-optimizer/text2img-originals/t2i-1796647829910-feu1x2.txt 共 454 行，SHA-256 072a7d736e5b04052e1f08bb3a4800f724b449a9e99081c59d5a366b43ad14fa。实际项目 <REPO_ROOT>，原 package.json version=0.6.11，测试脚本 node --test "test/**/*.test.mjs"。

核心开发者 agent-2 负责完整核心/引擎/queue/watchdog/registry/tools/tests 审计和唯一基线；独立审查者 agent-1 负责 guard、Session、status route、UI 与宿主/API风险审查；文档者 agent-3 完整读任务书、核对实际入口/registry/status route、固定 tag 官方持久化及认证契约。根会话合成证据，不重复整库读取或基线测试。

原文要求的审计清单包括 index.js、lib/conductor.mjs、lib/engine-queue.mjs、lib/watchdog.mjs、lib/status.mjs、lib/status-route.mjs、lib/client.js、registry/tasks.mjs、engines/motrix.mjs、engines/direct.mjs、engines/ytdlp.mjs、engines/hf.mjs、tools/index.mjs、guard/**、test/**。实际原生ID后注册、内存registry重载丢失、非Motrix submit阻塞、能力声明不一致、UI以配置为主，分别进入 Phase1/2/3任务。

CodeGraph 状态探测返回 codegraph was not found on PATH，未安装或反复调用；改用已审计 OPS 查读。技能使用 using-agent-skills、dsh-plugin-guide、research、writing-plans、brainstorming、md-format-fixer；不把技能中的非官方 rc3 笔记当实际 rc.5 API 证据。

## 唯一全量基线

| 项目 | 真实结果 |
|---|---|
| 执行者 | agent-2 |
| 工作区 Node | v24.22.1 |
| 命令 | npm test → node --test test/**/*.test.mjs |
| 测试文件数 | 27 |
| tests / pass / fail / skip | 208 / 207 / 0 / 1 |
| exit code | 0 |
| duration | 5271.4239 ms |
| 唯一 skip | test/staging.test.mjs:27，removeTreeNoFollow deletes a link, never its target |
| skip 原因原文 | symlink creation is not permitted on this host |
| 定向复核 | node --test test/staging.test.mjs：8 tests / 7 pass / 0 fail / 1 skip；Windows directory junction 用例通过 |

该 skip 是升级前宿主创建 symlink 权限限制，不是本次删除、跳过或降低断言产生。最终报告须保留这一原因，并单列新增测试结果。

## 运行包与本地源码差异

任务书公开版本 0.6.12/219 项；本地源码 0.6.11/208 项；当前真实运行插件另为 0.6.12，宿主 Node v24.21.0。独立审查者对运行包、公开 main 与 f151d208 原基线做内容核对，已将 Motrix unknown/nativeId 和 UI force:true 差异交各 owner；公开完整插件树固定为 a4e77d7164b376bc660dba5784a5e87139929a21；十一项增量已核对为两个 Motrix 顶层测试、八个子测试和一个 UI 测试，准确构成 208 → 219。不得仅改版本号后宣称与公开基线相同。

## 用户未提交修改保护

package.json 既有元数据改动为 11 增/1 删，包含 LICENSE/MIT/repository/homepage/bugs；最终只协调 version=0.7.0，不覆盖这些字段。此任务不提交、不推送、不安装替换正在运行的 desktop 插件。

2026-12-07 只读 git status --short -- dsh-flclash-vpn 核实以下十五项 tracked modifications，全部属于邻接项目，保持原样:

- dsh-flclash-vpn/README.md
- dsh-flclash-vpn/cordis.patch.yml
- dsh-flclash-vpn/index.js
- dsh-flclash-vpn/lib/autopilot.mjs
- dsh-flclash-vpn/lib/conns.mjs
- dsh-flclash-vpn/lib/flclash.mjs
- dsh-flclash-vpn/lib/gate.mjs
- dsh-flclash-vpn/lib/proxy-inject.mjs
- dsh-flclash-vpn/lib/view.mjs
- dsh-flclash-vpn/lib/win.mjs
- dsh-flclash-vpn/package.json
- dsh-flclash-vpn/scripts/flclash-postclick.ps1
- dsh-flclash-vpn/scripts/flclash-view.ps1
- dsh-flclash-vpn/test/headless-guard.test.mjs
- dsh-flclash-vpn/test/view.test.mjs

同次 status 还显示邻接项目的 untracked CHANGELOG.md、lib/modes.mjs、lib/prefs.mjs、lib/session-mode.mjs、lib/sidecar.mjs、lib/skills-provider.mjs、skills/、test/conns.test.mjs、test/gate.test.mjs、test/hook-routes.test.mjs、test/live-acceptance.mjs、test/modes.test.mjs、test/prefs.test.mjs、test/session-mode.test.mjs、test/sidecar.test.mjs、test/skills.test.mjs。它们同样受保护，不删除、不改写；未读取这些文件内容。

## 证据分类

以上为实际工作区/CLI/运行包探测与固定 tag 源码核对。真实 Motrix 当前 bridge fetch failed，endpoint 文件存在不等于连通。真实 GUI 操作受 WCU_POLICY_DENIED 限制；后续 DOM fixture 仅归模拟。升级后的完整验证仍待逐阶段 gate。
