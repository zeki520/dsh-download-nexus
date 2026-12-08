# 0.7.0 任务状态机

状态：P1运行时、P2恢复/耐久屏障、P3观测/Operations和P4 SHA/Range/retry独立PASS，相关阻塞finding已关闭；P5实际交付分层结果见[安装验收](install-acceptance.md)，R09/no-nativeId仍OPEN。record保留stable task_ref、engine、owner和sequence；revision属于整体snapshot而非每任务字段，nativeId可在启动后补齐。

| 状态 | 进入条件 | 允许的下一状态 | 资源与恢复要求 |
|---|---|---|---|
| queued | 本地FIFO等待资源，或引擎报告Motrix native waiting | starting、downloading、paused、verifying、completed、cancelled、failed、interrupted，按真实来源守卫 | 本地未提交/无nativeId才可只撤queue；已有nativeId需native control与stop确认；lease单独核实 |
| starting | 已获得租约，正在启动执行或外部提交 | downloading、paused、verifying、completed、failed、cancelled、submission_unknown、interrupted | 外部提交前意图耐久；取消与 spawn/RPC 竞态受控 |
| downloading | 引擎证实正在传输或进程真实运行 | paused、verifying、completed、failed、cancelled、interrupted | 仅报告真实可观测进度；取消后等流/进程真实结束 |
| verifying | Direct数据结束，先耐久状态屏障，再实际FD大小/SHA校验 | completed、failed、cancelled、interrupted | abort/hash/close受真实IO屏障；成功no-clobber link前不completed，已成功link保留实际文件metadata |
| paused | 引擎已确认暂停，且能力支持 | downloading、starting、cancelled、failed、interrupted | 不能仅更新本地标签；是否持有 lease 按真实 native 工作状态决策 |
| completed | 执行成功且必要完整性/最终落盘完成 | 无自动迁移 | 终态；租约释放一次；历史清理不默认删文件 |
| failed | 确定失败，有分类错误证据 | 无自动迁移 | 终态；未知提交结果不归此类；重试建立显式受控执行 |
| cancelled | 队列取消或执行确已终止并被 runtime 收束 | 无自动迁移 | 终态；晚到 complete 事件不覆盖；保留用户文件 |
| interrupted | 重载/崩溃后失去可证实的继续执行能力 | 原生对账证实后的相应状态，或显式用户恢复 | 不自动伪装 downloading；PID 存活本身不足以证明身份 |
| submission_unknown | 外部提交可能已发生但响应/ID 无法确认 | 对账证实后的 queued、downloading、paused、completed、failed；人工确认 cancelled/interrupted | 不自动 resubmit、不自动换引擎；零/多匹配保持待确认 |

## queued、原生任务和资源是不同维度

canonical queued既可能表示本地FIFO等待资源，也可能表示Motrix原生waiting。页面状态不是“尚未提交”的证明；必须结合提交事实、nativeId、当前attempt和真实lease记录决定控制路径。

- 只有确认尚未提交且没有nativeId的本地队列项，才可只取消FIFO ticket、不发送原生RPC、不启动adapter。
- nativeId已存在则原生任务已经建立，即使canonical status仍为queued，cancel也必须调用native control，并在真实停止/终态确认后结算lease一次。
- submission_unknown没有nativeId也不等于本地未提交，不得走“直接本地取消并遗忘”的快捷路径；先按对账/人工确认规则保持结果未知。
- lease持有量、watchdog跟踪和页面十态独立统计。不能从queued计数推导“尚未占用”，也不能用untrack代替runtime终态与lease结算。

以上约束已通过Phase1最终独立gate。R5进一步证明：resume可能已生效而ack丢失时必须同时保留lease并重挂strict monitor；明确拒绝仍paused并释放slot。页面interrupted不等于原生已停止。237/242项是历史候选，最终全量为248/247pass/0fail/1旧skip。

## 迁移守卫

同一 task 的事件有序处理。terminal event 和取消竞态通过单一状态机裁定；完成回调仅对当前有效 attempt 生效，旧回调不覆盖后续状态。租约 release 幂等只解决双释放，不允许用幂等掩盖提前释放。

failed 表示可证实错误；submission_unknown 表示结果未知，二者没有自动等价关系。interrupted 是恢复判断，不是历史 running 的别名。paused 必须是引擎确认的事实，Direct/进程 adapter 没有真实暂停时只提供 cancel。

## wait_seconds

所有引擎提交后都有引用。wait_seconds=0 返回当前快照；正数最多等待该秒数或终态，以先到者为准。等待结束不杀下载，不刷新 task_ref；同一 task 后续 download_status 继续查询。等待取消只取消该次等待，除非明确调用 download_control cancel。

## Dispose

停止接纳 → 取消未运行队列项/记录interrupted → 通知本地流与受控进程 → 等待真实request/socket/FD/child.close及已开始mutation → 最终耐久保存 → close store。Direct retry/Range不能早于owned request.close，response.close本身不足；原子link赢得提交后保留final/files/ledger metadata。外部 Motrix 任务保留 nativeId 供重载对账，插件卸载不隐式删除下载文件或远端任务。
