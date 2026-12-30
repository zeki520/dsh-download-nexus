<p align="center"><img src="assets/icon/icon-128.png" width="84" alt="Download Nexus"></p>
<h1 align="center">DSH Download Nexus</h1>
<p align="center">在 DeepSeek Harness 里发起下载、查看进度，重启后接着下。</p>
<p align="center"><b>简体中文</b> · <a href="README.en.md">English</a> · <a href="https://github.com/zeki520/dsh-download-nexus/releases/tag/v0.9.0">v0.9.0 发布说明</a> · <a href="LICENSE">MIT</a></p>

你可以把链接交给智能体，也可以在会话的「下载」页粘贴链接。两种方式创建的任务都进入同一个任务中心。关闭会话页面后，只要 DSH 还在运行，后台任务就会继续。

**[下载安装包](https://github.com/zeki520/dsh-download-nexus/releases/download/v0.9.0/dsh-download-nexus-0.9.0.tgz)** · [选择引擎](#选择引擎) · [批量下载](#批量下载) · [断点续传](#断点续传) · [更新记录](CHANGELOG.md)

![下载中心展示下载进度、速度、暂停和待核对任务](assets/overview-090.png)

*界面示例使用模拟任务。每一行只提供当前引擎和任务状态支持的操作。*

## 安装与首次下载

已在 Windows 的 DeepSeek Harness 0.2.2-rc.5 环境验证加载。普通 HTTP(S) 文件可直接使用内置 Direct，无需先安装 Motrix。

1. 下载上方安装包，在文件所在目录打开终端。以下命令使用桌面配置。如果使用其他配置，请替换 `desktop`。
2. 执行安装命令，然后完全退出并重新启动 DSH。

```powershell
dsh plugin --profile desktop add ./dsh-download-nexus-0.9.0.tgz --ignore-scripts
```

3. 进入 **下载 → 下载策略**，确认默认保存目录和允许写入的目录。修改配置后保存并重启。
4. 选择 **下载中心 → 新建下载**，粘贴文件直链。要使用续传和限速，在「高级选项」里选 **Direct**。

也可以直接在会话中说「把这个链接用 Direct 下载到默认下载目录，先告诉我任务编号」。智能体可以用编号继续查询，完成后返回实际文件路径。

> 从旧版升级前，请先让运行中的任务结束，并备份当前配置和任务数据。旧任务没有新版续传缓存。账本写入 aria2 记录后，旧版可能无法读取，请勿直接降级。

## 选择引擎

| 要下载的内容 | 选择 | 行为 |
| --- | --- | --- |
| 普通 HTTP(S) 文件 | 自动 | Motrix 可用时优先使用，否则直接用 Direct。普通直链不会特意启动 Motrix。 |
| 大文件、限速或 SHA-256 校验 | `direct` | 内置下载器。满足条件时并行分段，空闲连接接手慢分段中尚未写入的部分。 |
| 磁力链接、种子、FTP/FTPS | `motrix` | 需要兼容的 Motrix 并开启浏览器桥接。Windows 默认按需启动。 |
| 用独立 aria2c 下载 HTTP(S) 文件 | `aria2` | 需明确选择。每项任务启动一个进程，完成后退出。无需运行 Motrix。 |
| 视频页面 | `ytdlp` | 需要 yt-dlp。可在引擎管理中设置程序路径。 |
| Hugging Face 仓库 | `hf` | 需要 hf CLI，可指定版本和文件匹配规则。 |

**Motrix 启动方式**可选按需启动、随 DSH 启动或仅手动启动。自动启动只使用已安装的兼容程序，不会自动安装软件。如果任务显示「待核对」，请先查看 Motrix 原生列表，避免重复提交。

**独立 aria2** 使用单连接本地中转，由插件负责远端请求和重定向检查。可通过 `DSH_ARIA2C_PATH` 指定 aria2c 的绝对路径，也可放入 PATH。Windows 还会查找 Motrix 安装目录中的 aria2c。该模式不开放 RPC，不处理种子，也不使用 Direct 的分段续传。

<details>
<summary>查看引擎管理界面示例</summary>

![引擎检测、Motrix 启动方式和程序路径](assets/engines-090.png)

</details>

## 批量下载

把多个文件链接交给智能体即可。调用 `download_batch` 时每批支持 **1–20 项**，同时最多提交 3 项。下方是工具参数示例，请替换地址和保存目录。

```json
{
  "save_dir": "D:/Downloads",
  "items": [
    { "url": "https://example.org/manual.pdf", "engine": "direct" },
    { "url": "https://example.org/data.zip", "filename": "dataset.zip" }
  ]
}
```

结果按输入顺序返回。检查每项的 `task_ref` 或错误码，批内相同项会跳过。收到任务编号表示已受理，完成以 `status=completed` 和最终路径为准。部分失败时只处理失败项。

| 默认工具名 | 用途 |
| --- | --- |
| `download` | 提交一个目标。大文件可传 `wait_seconds=0` 立即取得任务编号。 |
| `download_batch` | 使用同一保存目录提交多个独立任务。 |
| `download_status` | 查询任务、进度、最终路径和 `allowed_actions`。 |
| `download_control` | 暂停、恢复、取消。支持删除文件的任务执行 `purge` 时须传 `confirm=true`。 |
| `download_doctor` | 检查引擎、代理和网络策略。 |
| `motrix_provision` | 检测、启动或经明确确认后安装 Motrix。 |

设置 `toolPrefix` 后，工具名统一使用该前缀。宿主所有者可管理全部会话，智能体只能操作所属会话的任务。

## 断点续传

- **手动暂停**后，任务会保留暂停状态。即使重启 DSH，也要点击恢复才会继续。校验或发布文件时无法暂停。
- **运行中重启**时，Direct 会尝试恢复有有效记录的任务。复用分块需要服务器支持 HTTP Range，并且最终地址、文件标识和长度一致。条件不足时可能从头下载。损坏的块不会被合并。
- **自定义请求头**不会保存到重启恢复记录。此类任务重启后需重新创建。过期的签名链接也可能需要更新。
- 缓存与密钥位于当前账户的 `~/.dsh/data/nexus-parts-v1`。请勿分享该目录。清理缓存会丢失续传能力，缓存与最终文件合计可能需要约两倍文件空间。

默认单文件上限 20 GiB。Direct 默认使用最多 4 条连接，并行阈值 8 MiB，全局和单站点连接上限分别为 16 和 6。限速按应用层字节计算，0 表示不限速。可提供最多 3 个备用 HTTPS 地址，需同时提供 `expected_sha256`，切换来源时重新下载整份文件。

## 开发与反馈

使用 Node.js 24 在仓库根目录运行以下命令。独立进程集成测试需要本机可用的 aria2c。

```sh
npm ci --ignore-scripts
npm test
npm pack --ignore-scripts
```

反馈问题时请附 DSH 版本、插件版本、引擎、任务状态和错误码。请移除 Cookie、令牌、签名链接和私人目录。[提交问题](https://github.com/zeki520/dsh-download-nexus/issues)
