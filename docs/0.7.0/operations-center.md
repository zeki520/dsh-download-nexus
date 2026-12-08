# 0.7.0 Operations中心合同与验证边界

状态：P3独立Gate PASS，DLP3-R1及FS身份精度缺陷closed。本文按P3冻结实现描述，证据为真实Node/HTTP/FS加受控CLI输出/MDXP/DOM。真GUI、联网CLI和真机Motrix桥未测；P4后续独立245G/33hash确认既有UI/API freeze保持，P5实际包/正式安装和模块harness已完成，整profile实际ledger已观察；真实HTTP/auth/GUI仍未验证，见[安装验收](install-acceptance.md)。

## 管理模型和界面

保留原五配置Tab及0.6.12手动force:true/首次自动缓存行为，新增独立Operations总览、任务/详情与终态历史。未知、加载、空、失败、操作中和人工核对分别展示；历史列表不等于完整迁移日志。

浏览器为认证owner用户级管理。入口正式connection.admit，保留有效peer.principal.kind==='owner'/peer.signal，服务器构造{scope:'owner',peer_id}；浏览器提供的owner/session/principal不是权限依据。Agent仍沿原exec Session隔离。

## HTTP和控制合同

路由/api/dsh-download-nexus/tasks，原只读/status保留；GET只查询任务或刷新健康，不提交下载或执行任务控制。

| 请求 | 输入 | 成功数据 |
|---|---|---|
| GET op=list | engine/status/from/until/cursor/limit | 当前页TaskDTO、完整过滤集total/stats、next_cursor |
| GET op=detail | task_ref | 实际任务与TaskDTO |
| GET op=overview | engine/status/from/until；refresh=1等待一次健康刷新 | counts/transfer/recent_failures/engines/resources |
| POST | JSON仅task_ref/action/confirm；pause/resume/cancel/purge | control结果，purge必须confirm=true |

成功{ok:true,data}，错误仅允许code/message。GET无未知query、除status外无重复query；status可重复/逗号列表。POST无query，application/json、Content-Length和实际stream均限16KiB、fatal UTF-8、JSON plain object和body键白名单。Origin必须匹配可信listener origin且Fetch Metadata为same-origin；缺可信origin失败关闭，不从Origin/Forwarded猜协议。

动作仅按allowed_actions，不从引擎名字或resume_from_break推断。purge沿确认/控制合同，正常卸载不删用户文件/外部Motrix任务。POST响应未知时只发detail GET核对并保持人工锁；自动GET不确认动作，人工GET后才解锁，不重放POST。unmount abort pending POST并清timer/listener，停止新request。

## management与21键DTO

四入口list/status/control/overview均await ready并校验可信owner/nonempty peer_id。overview签名management.overview(filters = {}, { principal, refresh = false, signal } = {})，仅取engine/status/from/until、内部owner='*'；status/control从registry实际record取owner。既有三签名见[引擎合同](engine-contract.md)。

TaskDTO固定task_ref、engine、status、name、progress、bytes_done、bytes_total、speed_bps、eta_sec、save_dir、final_path、files、error、error_code、hint、recovery、created_at、updated_at、finished_at、capabilities、allowed_actions；无owner/nativeId/native_id/url/完整history/原生响应。capabilities含pause/resume/cancel/purge/resume_from_break，allowed_actions仅前四项。snapshot仅存error_code；按码解释与原始错误分开。

## overview来源与过滤

management返回{ok,as_of,counts,transfer,recent_failures,engines,resources}，HTTP再包data。timestamp/as_of为epoch-ms；counts/transfer/recent_failures应用同一engine/status/created_at过滤，engines/resources全局。

| 数据块 | 字段和来源 | 未知/陈旧规则 |
|---|---|---|
| counts | total/active/queued/completed/by_status/by_engine，完整过滤集 | active仅starting/downloading/verifying，与lease独立 |
| transfer | scope=filtered_tasks/source=task_cache；speed_bps及active_tasks/sampled_tasks/unknown_tasks/stale_tasks | 无活动not_applicable/0；全未知not_collected/null；部分partial/全采样complete |
| transfer.as_of | 最早已采样活动速度timestamp | 无样本null；超过5000ms计stale_tasks，complete不保证新鲜 |
| recent_failures | filtered failed，finished_at/updated_at倒序最多5条 | 不是完整错误或迁移历史 |
| engines | keyed motrix/direct/ytdlp/hf，每项health/queue | 全局，不用by_engine数量代替健康 |
| resources | scope=host_process；availability/as_of/memory_bytes/cpu_percent/cpu_availability | Host进程memory，非整机RAM/下载专属 |

runtime仅记真实有限非负metric样本；timestamp/field generation仅内存。Direct未知total/HF活动占位progress为null，未采集speed/ETA为null；yt-dlp缺速率null、真实0/正值保留。resume清旧epoch，按field generation保留ack同毫秒新事件。非ACTIVE speed0只是投影。旧list.stats四键/缺值sum0兼容，缓存速度不当网卡吞吐。

## 健康、队列、memory与关闭

| 数据块 | 字段 | 规则 |
|---|---|---|
| engines.<id>.health | availability/available/as_of/expires_at/stale/refreshing/error_code | available boolean或null；availability not_collected/observed/unavailable |
| engines.<id>.queue | scope/availability/as_of/active/limit/queued/queue_limit/recovery_debt | scope=runtime_all_tasks；计数非负safe integer，否则相应null/整体unavailable |
| recovery_debt | 已知时max(0,active-limit) | 恢复活动可超过新limit，不伪降active；新提交FIFO等待 |
| memory_bytes | rss/heap_total/heap_used/external/array_buffers，bytes | process.memoryUsage，任一无效则五字段null/availability unavailable/as_of null |
| cpu_percent | null | cpu_availability=not_collected |

queue.stats({includeIdle:true})显式取idle容量，旧默认保持。canonical queued不证明未提交或无lease，native waiting已有nativeId仍须原生控制和停止确认。

健康TTL30,000ms、共享single flight、默认观察预算2,000ms；refresh=false按TTL启动probe立即回缓存，true等共享观测后重取统计。单observer取消不取消共享flight；超时有error_code，不增健康自动timer或下载提交。dispose封口/abort probe并join真实child.close；纯迟到probe不后写、不等任意卡住只读查询；任务mutation drain沿P2。

## 分页与验证证据

limit默认50、clamp1..100，created_at DESC/task_ref DESC；from/until接受epoch-ms/ISO8601并按created_at闭区间。opaque cursor绑定owner/过滤集，筛选变化重置、跨页非snapshot；total/stats取完整过滤集，UI只渲染当前页。

P3最终独立overview36/store43/旧回归24全pass；较早server54/UI52经27hash回核保持，本轮未重跑。core sole full431/430pass/0fail/1旧skip。命令/时长/角色、426首RED及两项RED→GREEN见[测试报告](test-report.md)和[阶段记录](phase-ledger.md)。依据为[conductor](../../lib/conductor.mjs)、[runtime](../../lib/runtime.mjs)、[route](../../lib/status-route.mjs)、[UI入口](../../lib/client.js)。

上游只读诊断（本地隔离 QA 产物（未入库）：upstream-diagnosis-20261208/agent4-diagnosis-final.json）的root_cause=undetermined、download因果/截图同request均not_established；1933 noListener/ACP pre_response ECONNREFUSED为另链事件，7/7 hook仅模拟负向对照。本文不证明当前profile/上游健康，也不作绝对因果排除。
