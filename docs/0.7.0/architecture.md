# 0.7.0 架构设计与边界

状态：P1运行时、P2恢复、P3 Operations/owner HTTP及P4 Direct可靠性独立PASS；P5最终文档delta/full、实际包/正式安装及模块harness已完成，整profile实际初始化/ledger已观察；真实HTTP/auth/GUI未验证，R09/no-nativeId仍OPEN，分层结果见[安装验收](install-acceptance.md)。原始目标为“一个统一入口、四个引擎、一个任务运行时、一套安全体系、一个持久化任务账本、一个完整的可视化下载控制中心”（任务书第 448 行）。

## 现状与深化位置

升级前本地版本为 0.6.11。index.js 装配 conductor、工具、guard 和只读 status route；registry/tasks.mjs 是内存 Map，issue(engineId,nativeId,meta,owner) 要到 nativeId 已有后才发引用；重载丢失。保留这些模块的职责，避免再建平行 conductor 或平行安全策略。

统一入口由 conductor 做参数/路径/目标校验、分类与引擎选择；runtime 管理所有 task 的 admission、FIFO lease、状态、后台执行、控制、等待、恢复与关闭。Adapter 只处理各引擎执行与可证实能力；store 只处理脱敏快照的 load/save/close。工具和 UI 都消费同一份经过权限筛选的状态投影。

## 执行顺序与提交点

1. 参数与目标校验通过，运行时已加载账本；注册稳定 task_ref 和 owner，queued 状态先可见。
2. 将意图耐久保存后才允许外部引擎提交；队列按原有 FIFO 和并发上限授予租约。
3. queued → starting，Adapter 获取 AbortSignal/进度回调，启动 HTTP、进程或 Motrix MDXP；补充 nativeId，不更换 task_ref。
4. 实际执行报告状态与进度；整体snapshot保留monotonic revision、record保留sequence，进度更新可合并，提交意图和终态必须等待耐久屏障。
5. Direct 等文件产物进入 verifying，完整性合格后原子公布最终路径；真实结束后才终态并释放 lease 一次。
6. 工具 wait_seconds 仅限制本次等待；wait=0 立即返回，不表示后台任务结束。查询超时不取消任务。

## 边界和不变量

- Owner 是原 Agent Session 的稳定归属，不取浏览器客户端提交的 Session 字符串。工具按 owner 隔离，未识别身份 fail-closed。
- 浏览器控制中心采用显式 authenticated owner 用户级管理模型；鉴权、严格同源、动作权限逐项通过才写入。浏览器 owner 不冒充任意 Agent Session。
- Motrix submission_unknown 保留未知事实并继续占用符合实际工作状态的资源；对账之前没有重试、降级或重复提交。
- 生命周期拥有 HTTP stream/AbortController、进程树句柄和 queue lease；close/dispose 等待资源真正结束，不根据“已发送取消”提前释放。
- 清理历史只处理本插件允许清理的终态账本记录，不默认删除用户文件、配置或外部 Motrix 任务。
- Store 只接收白名单 snapshot；URL、错误、路径和参数均须脱敏与边界检查，认证数据始终只在内存或宿主管理服务中使用。

## 恢复和存储

正式首选为 ctx.storageDomain（固定 tag 的证据见 host-compatibility.md）。single 布局、download_nexus 域/version=1、global snapshot 一次写入，避免宿主不支持的多表事务。域内串行写由宿主提供；插件仍负责保存前严格schema校验、快照版本、脱敏、bounded prune、错误呈现和恢复决策。正式global.set是opaque setter，不执行schema.parse，不能省略caller校验。

仅宿主无合适服务时使用独立本地原子 store；存储错误、版本不匹配与未知写入结果不触发静默降级。缺乏可靠实体/进程身份时记录 interrupted，不把历史 running 直接恢复成 downloading。Motrix 只查询已记录 nativeId 并进行证据对账。

## UI 与可靠性

P3保留原五Tab配置中心，新增独立Operations总览、任务/详情与终态历史；令牌、浅深色、响应式和键盘语义经DOM/静态门禁独立PASS，真实GUI另列未验证。management保留21键DTO并新增overview，HTTP正式admit后保留live owner Peer并服务端构造principal，Agent继续Session隔离。精确合同见[Operations中心](operations-center.md)。

旧list.stats四键兼容保留。新overview将完整过滤集counts/transfer/recent_failures与全局health、queue/recovery_debt、Host进程memory分开，标明availability/as_of与陈旧样本；CPU仍null/not_collected，不假装整机或下载专属资源。Direct未知total/HF占位及yt-dlp缺速率为null，真实0保留；30s健康TTL、共享probe、2s预算及dispose等真实child.close已验收。动作取allowed_actions，未知POST仅GET核对并保持人工锁；分页有界，跨页非snapshot，完整迁移日志不暴露。

P4已独立验收Direct普通HTTP(S)文件的严格expected SHA-256、durable verifying→实际FD hash→原子无覆盖link、当前worker内Range及3attempt有界退避/Retry-After。representation含有效URL/query与可靠ETag或强度已证实LM，identity编码和206长度必须一致；200/416/变化仅预算内清零重启。response.close不代替request/socket.close，cancel/dispose等所有owned资源真实结束后结算lease；link已成功则保留真实文件metadata。21键DTO/schema1不扩张，不支持checksum的engine/target零submit。继续沿相同SSRF/路径/大小/Watchdog/Session与unknown合同，P5实际安装和真实GUI仍另验。

## 验证口径

Phase 0 唯一全量基线为 208 tests / 207 pass / 0 fail / 1 skip。原文公开 219 项不作为本地通过数。自动化、进程/HTTP/DOM 模拟、真实 DSH、真实 Motrix 和未验证项目在最终报告分开记录；本设计不提前承诺后续 Phase 完成。
