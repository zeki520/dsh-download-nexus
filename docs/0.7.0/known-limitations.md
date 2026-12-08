# 已知限制与后续验证

状态：当前环境事实与尚未完成项，随阶段Gate更新；功能实现前不写成已交付。

| 项目 | 当前事实/限制 | 处理及验收边界 |
|---|---|---|
| 版本上下文 | 原始源码0.6.11、P5候选package0.7.0、运行plugin0.6.12；本地Node v24.22.1、Host Node v24.21.0；DSH实际rc.5、兼容基线rc1 | 保留0.6.12真实修复并分开记录；不升级Host |
| CodeGraph | CLI不在PATH，status报错 | 停止重复调用，不安装；使用OPS只读定位 |
| asar读取 | Standalone OPS返回ARCHIVE_MEMBER_UNSUPPORTED | 不绕过；固定官方rc1/rc5源码核实契约，最终用实际CLI/profile证明加载 |
| Motrix | 当前bridge fetch failed；旧endpoint发现不代表连通 | 真实Motrix标not-run，保留MDXP与对账测试；不读/输出localToken，不升级/替换引擎 |
| GUI可视验收 | 当前Host URL被WCU_POLICY_DENIED阻止 | 不换域名/桌面绕过；DOM/视觉fixture明确模拟，实际GUI标未验证 |
| 实际HTTP/auth | 自建QA整profile已启动，但web_fetch在发送前报SSRF blocked: 127.0.0.1 is a private address | 精确记tool-limited/not-run，未换hostname/shell/通道重放，不把配置/注册fixture当实际认证通过 |
| 初次offline安装 | ERR_PNPM_NO_OFFLINE_META，effects确认无candidate/lock/deps；原失败保留 | root授权同registry解析既有依赖，已审zero-tail online分支同tgz/ignore-scripts后exit0；仅QA依赖，无Host/engine升级 |
| Windows symlink | host不允许创建symlink | 继承基线唯一skip并保留原因；directory junction测试通过 |
| 正式store | 已安装0.7.0与实际rc.5 Cordis/storage模块 harness 5checks通过，两轮新Context磁盘重载/ready/dispose/记录保留；整profile实际创建正式ledger | tools/routes/connection仅fixture；整profile初始化/ledger不等于真实HTTP/auth或优雅卸载验收，global.set不做schema.parse仍由产品保存前校验 |
| JSON耐久边界 | 官方无跨进程锁；Windows rename无显式write-through | 单live writer、串行single snapshot；不宣称断电/多进程exactly-once |
| 进程恢复 | 旧句柄/控制器不跨重载；PID可复用 | 无可信身份则interrupted，不伪造downloading或接管无关进程 |
| unknown提交 / R09 | 无nativeId确定只读查找/绑定仍 OPEN；固定v2.4.3/MDXP0.9.0公开get/list与mapper无key关联 | 保留submission_unknown，不重提、不按相似任务认领；见固定版本 MDXP 研究（本地隔离 QA 产物（未入库）：download-nexus-070-mdxp-research/MDXP-IDEMPOTENCY-RESEARCH.md），不外推所有版本 |
| management边界 | list/status/control/overview均await ready并校验可信owner/peer_id；21键DTO不含owner/native/url/history | 正式admit保留有效owner Peer、严格同源及服务端构造principal已Phase3独立PASS；Agent仍Session隔离 |
| 指标真实性 | runtime按field记录真实样本；Direct未知total/HF活动占位progress与未采集speed/ETA为null；yt-dlp缺速率null、真实0保留 | overview区分complete/partial/not_collected/not_applicable和stale计数，速度来自task_cache；非ACTIVE speed0不代表测速 |
| stats口径 | 旧list.stats保持四键；overview counts/transfer/recent_failures基于完整过滤集、失败最多5 | 引擎健康与全局资源另列；缓存速度不是网卡带宽，近期失败不是完整错误或迁移历史 |
| 资源投影 | Phase3已提供全局engine health、queue容量/recovery_debt与Host进程memory及as_of | CPU为null/not_collected；memory非整机RAM或下载专属，历史无完整迁移日志；详见[Operations合同](operations-center.md) |
| 分页一致性 | limit默认50、clamp1..100，游标绑定owner及过滤；按created_at筛选 | 跨页非快照；筛选变化重置游标，不把当前页当全集 |
| 错误重载 | snapshot仅持久化error_code，不保raw error message；DTO error/hint可空 | 可标明按code解释并给建议，不伪造原始错误文本 |
| 本地store身份 | 所有lstat/handle.stat用bigint，精确dev/ino、nlink与mtimeNs；两条高位inode碰撞回归独立PASS | 受控metadata投影加真实磁盘foreign字节，不夸称真实卷恰好分配相邻高位inode；schema数字不变 |
| 上游运行错误 | 只读诊断报告（本地隔离 QA 产物（未入库）：upstream-diagnosis-20261208/agent4-diagnosis-final.json）的root_cause=undetermined；download因果和截图同request linkage均not_established | 观测时1933无listener/ACP pre_response ECONNREFUSED为另链事件；7/7 hook仅负向模拟，不写已修复或插件无关的绝对结论 |
| Direct校验范围 | expected_sha256只支持Direct普通HTTP(S)单文件；其他显式engine/target在submit前E_UNSUPPORTED | 严格64hex/null/空非法E_TARGET；hash不符E_HASH_MISMATCH，不开放其他engine checksum |
| 续传范围 | P4只在当前worker内经URL/query、validator、encoding、part身份和206长度核实后恢复 | 不跨reload复用part，不开放Direct用户pause/resume/purge；resume_from_break不是操作按钮 |
| 重试预算 | 3总attempt含首次，Range恢复/重启共用；单等5s/累计15s，Retry-After honor-or-exit | 仅确定临时Direct错误；永久/取消与Motrix unknown不自动retry/换engine |
| 原子发布 | 自有FD hash后sync和no-clobber link，缺原子能力E_ATOMIC_COMMIT | 不回落覆盖写；已成功link保留真实final metadata，正式卷断电保证不扩大 |
| 交付状态 | review candidate；P5-SPEC-R1 closed；最终575tests/574pass/0fail/1旧skip；实际包/正式安装/模块harness通过，整profile初始化已观察并停止保留 | release_approved=false；spec_remaining_gap=R09/no-nativeId；真实HTTP/auth/GUI/桥/外网下载/rc.1运行与fullprofile优雅卸载未验证，不称十五项全部完成；详见[发行验收](release-acceptance.md) |

后续改进只在原文范围内列验证缺口；不把多进程实时同步、跨表事务或其他未要求高级功能加入本次交付范围。
