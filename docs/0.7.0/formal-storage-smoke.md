# 已安装rc.5正式存储与Cordis生命周期smoke

状态：2026-12-07实际执行通过；证据类型为“安装版正式模块直接调用”。本次没有启动整DSH profile、安装0.7.0、改宿主或触碰desktop数据；不等于整宿主加载或最终兼容验收。

## 正式模块与执行环境

本机dsh CLI为0.2.2-rc.5。使用既有DeepSeek Harness.exe的Electron Node模式，实际输出Node v24.21.0、Electron44.7.0，直接import其app.asar内的@deepseek-ai/cordis、dsh-storage、dsh-storage-json、dsh-storage-domain四个已安装正式包。四个导入均成功，未抽取/复制/替换安装源码、未安装依赖。

导入探针（本地隔离 QA 产物（未入库）：download-nexus-070-storage-import-20261207.mjs）与正式存储smoke（本地隔离 QA 产物（未入库）：download-nexus-070-storage-smoke-20261207.mjs）仅保存在工作区临时目录。由正式JSON backend创建的数据根为<WORKSPACE>/<QA_ARTIFACTS>/download-nexus-070-formal-storage-20261207，与desktop及用户账本隔离；实际快照（本地隔离 QA 产物（未入库）：download-nexus-070-formal-storage-20261207/download_nexus.json）经OPS完整回读，含version1、global.schema_version1和一条cancelled诊断记录，无凭据。

```bash
ELECTRON_RUN_AS_NODE=1 '<HOST_INSTALL>/DeepSeek Harness.exe' <QA_ARTIFACTS>/download-nexus-070-storage-smoke-20261207.mjs
```

工作目录<WORKSPACE>；最终exit0，stdout完整、stderr空、未超时。探针文件SHA-256 0b641397ea74e3b32071313142bb1f26e2a529b37ddbd3e08bc8e8f413400a20；实际JSON最终SHA-256 11b2513bc5d02217cc8b526bd813f844d283b9c053eb22374c900ffd4698bcb0。

## 实际验证行为

| 检查 | 实际实现与结果 | 证据边界 |
|---|---|---|
| 提供者装配 | new Context，ctx.plugin(Storage)、JSON backend和domain plugin均await就绪，ctx.get(storageDomain)得到真实facility | 是正式Cordis和存储实现；不是完整DSH profile |
| JS schema | 对象仅parse与safeParse两个成员，经正式defineDomain与open成功 | TS声明ZodType；当前rc.5运行实现兼容此最小结构，不宣称所有未来版本兼容 |
| 读写与重开 | 单域download_nexus/version1/layout single/tables{}，global.set/get、close、同facility reopen后读回相同快照 | 真实JSON耐久API；不是模拟get/set |
| 读取schema | 正式defineDomain接受最小schema与有效initial；open读取已保存global时用parse | 实测装配有效spec；探针未另做defineDomain接受null的拒值断言 |
| 写入schema | 正式global.set不调用schema.parse；parseCalls计数保持不变，set(null)实际成功 | 调用方必须严格parse后save；不能把TS类型当运行时写校验 |
| 异步生命周期 | ctx.inject返回thenable；await consumer.dispose等待真实async effect，close后同名域可重新open | trace consumer-start→consumer-ready→cleanup-start→cleanup-end |

## 首次RED和校验边界

首版新探针错误假设global.set(null)应reject，实际返回AssertionError [ERR_ASSERTION]: Missing expected rejection.，exit1。OPS读取临时JSON确认global已为null。不是Host损坏或产品测试失败：官方[domain.ts](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/storage/storage-domain/src/domain.ts)214–218行的setter只enqueue→unit.setGlobal(value)→globalValue=value→emit，不调用schema.parse。

核实根因后，仅修改新探针：显式验证setter接受opaque值及计数不增，验证调用方schema.parse(null)抛错，再经parse写回有效快照，close/reopen一致。未修改任何旧产品测试。Store.save必须先严格parseTaskSnapshot并复制白名单，再进入串行global.set；core已补显式回归，产品Phase2后续获独立PASS；该阶段裁定见[阶段记录](phase-ledger.md)，本页正式模块smoke仍不等于整宿主profile挂载。

## 检查标签与断言一致性

父审查指出初版输出标签defineDomain rejects null through safeParse超过了实际断言；探针实际仅调用有效initial的defineDomain，以及caller schema.parse(null)。已将标签精确改为minimal parse/safeParse schema and valid initial accepted by defineDomain，重新实际执行exit0、stderr空，七项checks与trace全部通过；上方SHA-256为更正后探针。没有增补未执行的reject检查或改写Host实现。

## 精确生命周期证据

正式[registry.ts](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/vendor/cordis/src/registry.ts)176行：inject(...):Fiber & PromiseLike<Fiber>；330–335行wrapper.then代理fiber.await()。正式[Fiber实现](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/vendor/cordis/src/fiber.ts)194行dispose:()=>Promise<void>；421–423行effect返回disposer，async effect的disposer本身也可await；433–447行是同一effect内部逆序/串行清理。

首次activation也走同一收集路径：Fiber._reload在681–691行等一轮Promise后await this._execute(this._runner)；构造的runner在254–265行返回runtime.callback(this.ctx,config)结果，_execute在365–380行收集直接disposer或Promise.then(safeCollect)。

重要区别：Fiber._unload在712–730行先等待依赖者卸载，再用Promise.all启动不同effect的cleanup。不能靠不同ctx.effect的注册顺序保证runtime stop→save→store.close；有依赖的清理必须放一个async disposer或共享conductor.dispose的同一Promise。正式domain入口96–99行规定consumer拥有handle.close；facility卸载兜底closeAll。

## 后续未验证项

产品openTaskStore/conductor.ready已通过Phase2 fixture gate，P4增量也已独立PASS；实际候选与正式Host整profile装配、专用profile安装、route/auth、完整重载和真实UI仍按[隔离安装验收](install-acceptance.md)执行。Motrix bridge fetch failed、GUI WCU_POLICY_DENIED仍保留为真机限制；本smoke不补齐这两项。
