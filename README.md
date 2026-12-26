# DSH Retry Guard · 断网重试

网络已经恢复，DSH 却还要等几分钟才重试？这个非官方 Host 插件会缩短特定网络错误后的本地倒计时。**只调整等待，不增加重试次数，也不缩短单次请求的超时时间。**

适用范围：DSH Desktop **0.3.0-rc.4 / rc.5**，仅处理普通重试模式的 `codex` 路由。沿用按 `dsh-plugin-subscriptions` **0.11.1** 适配的错误格式和策略。v0.2.0 在 rc.5 上用真实宿主重试执行器离线验证，未连接模型服务。保留 rc.4 支持，本次未在 rc.4 重测。插件不核验路由来源，其他提供同名路由的版本也可能命中。

**v0.2.0 新增可选本机诊断，默认关闭。** 可以区分 ACP 连接故障和熔断通知。诊断只观察已安排的重试，不改变 HTTP 502、503 或服务端指定的等待。

## 什么时候适合用

以同一步连续遇到可识别的连接故障为例，使用订阅插件默认参数，将随机抖动固定在中点：

| 离线模拟 | 每次重试前等待（秒） | 累计 |
| --- | --- | ---: |
| 原策略 | 1、2、4、8、16、32、64、128、256、512 | 17 分 03 秒 |
| 默认设置 | 1、2、4、8、10、10、10、10、10、10 | 1 分 15 秒 |

这只是退避时间，不含请求耗时，也不是成功率测试。适合经常短时断网、恢复后想尽快继续的人。**如果网络经常中断数分钟，保留原策略可能更合适**，否则重试次数可能在网络恢复前用完。每次实际发出的请求仍可能消耗额度。

## 安装与停用

1. 从本项目下载源码 ZIP 并解压到固定位置，或解开安装包使用其中的 `package` 目录。无需构建或安装依赖。
2. 打开 DSH「插件 → 添加插件」，在包名框粘贴含 `package.json` 的目录的**绝对路径**，点击安装。请用路径，不要输入包名。核对解析结果是 **`@123gentlejay/dsh-retry-guard`**；不带作者前缀的同名包是另一个项目。避免同时启用其他修改相同重试事件的插件。
3. 安装完成点「立即启用」，直接关闭对话框会保持停用。按宿主提示决定是否重启。确认「Retry Guard · 断网重试」开关已打开且没有「未运行」标记。启用后自动生效，无独立操作按钮。保留本地目录，安装可能使用链接。
4. 在插件列表禁用或卸载即可恢复原策略。已经开始的倒计时不会被取消。

## 可选配置

默认无需配置。如希望保留更长的恢复窗口，可在当前 DSH 配置档的 `cordis.patch.yml`（不是解压目录中的同名文件）中覆盖设置。若同一 `id` 已存在，将 `config` 合入该项，保留已有的 `disabled` 等字段：

```yaml
- id: gentlejay-retry-guard
  config:
    maxLocalDelayMs: 20000
    diagnostics: false
```

单位为毫秒，允许 10000–60000 的整数，默认 10000。错误值会拒绝加载。恢复默认或卸载后清理时，只移除自己添加的配置，保留原有开关设置。修改后重新加载配置或重启 DSH。

这里的数值是**长等待的替换值**，不是所有倒计时的硬上限。只有下一次原生退避在计入随机抖动后最短也达到设置值时才替换，以免把短等待拉长。例如设置 15000 时，16 秒基准的原生等待可能短至 12.8 秒，因此这一轮仍保留原策略。

### 怎么看 ACP 故障

把上例中的 `diagnostics` 改为 `true` 并重载。只想开诊断时可以省略 `maxLocalDelayMs`。首次匹配后查看 `%LOCALAPPDATA%\dsh-retry-guard\events.jsonl`；没有 `LOCALAPPDATA` 时位于用户主目录的 `.dsh-retry-guard/events.jsonl`。没有文件不代表插件没有加载。

- `transport`：识别到传输错误。`proxy`：识别到指向 `chatgpt.com` 的 ACP 连接故障，包括部分账号池包装的 502/503。`circuit`：503 熔断通知，保留计数但不加一。
- `time` 为 Unix 毫秒，`retry` 为宿主重试序号，`delayMs` 为计划等待毫秒数（取整），`failures` 为同一连续重试链中的故障数。例如 `proxy → circuit → proxy` 计数为 **1 → 1 → 2**。换链或序号中断重新计数。只记录匹配的重试，不记录未安排重试的最终错误或恢复结果。
- 日志不含原始错误、账号、提示词、会话 ID 或节点信息。当前和上一份日志各限 128 KiB，队列最多 128 条，存储异常或队列满时可能丢记录。关闭诊断不会删除旧日志，可退出 DSH 后自行删除。日志不是完整的请求审计记录。

## 判断和隐私边界

- 只缩短无 HTTP 状态、无提供方等待提示的 `TRANSPORT` 长等待。精确匹配适配器的 `codex API request failed`，或单独的 `ECONNRESET`、`ECONNREFUSED`、`EAI_AGAIN`、`ENETUNREACH`、`EHOSTUNREACH`。适配器统一的请求失败提示不能区分所有底层原因，例如 TLS 故障；它不是断网诊断。
- 不覆盖 429、认证失败、明确的账号偏好或冷却提示、未知文本、其他错误类型或服务端指定的等待。只读取当前会话最近至多 16 条事件来核对重试链，无法确认时保留原策略。
- 不发起网络请求、不操作账号、默认不写单独日志、不采集遥测。宿主仍会记录重试事件：插件临时借用 `providerRetryAfterMs` 传达本地等待值，日志里的该数值**不一定来自服务器**。原错误对象和重试策略不被改写。

## 离线测试

在源码根目录使用 Node.js 24 运行 `npm test`。集成测试使用真实 DSH 重试执行器、模拟会话和虚拟计时器，不需要登录。以下命令仅用于具有 DSH 运行时环境变量的 PowerShell 终端，在单独进程中运行：

```powershell
$env:ELECTRON_RUN_AS_NODE='1'
& $env:DSH_NODE_EXECUTABLE (Resolve-Path test/host.cjs).Path 2>&1 | Out-String
```

`DSH_NODE_EXECUTABLE` 指向 Desktop 的 Electron 可执行文件，`DSH_INSTALL_DIR` 指向安装中的 `@deepseek-ai/dsh` 包目录。普通 Node 不能直接读取 Desktop 的应用归档。

## English quick start

An independent DSH Host plugin for the `codex` route in normal mode. Tested offline with the DSH Desktop 0.3.0-rc.5 retry executor and simulated events based on `dsh-plugin-subscriptions` 0.11.1. The adapter version is not checked at runtime. Extract the archive, open **Plugins → Add plugin**, and paste the absolute path of the directory containing `package.json` into the package field. Verify `@123gentlejay/dsh-retry-guard`, install and select **Enable now**. Keep the directory in place.

Set `diagnostics: true` to log recognized retries locally (off by default). ACP circuit notices do not increment the failure count. Diagnostics never change HTTP waits. Logs rotate at 128 KiB with one backup and contain only timestamps, event kinds and numeric counters or delays.

Recognized transport failures get shorter long waits, not extra attempts. The default replacement is 10 seconds; `maxLocalDelayMs` accepts integers from 10000 to 60000. The host still handles cancellation, HTTP errors and explicit wait hints. A long outage may exhaust the budget sooner. The host can record a local hint as `providerRetryAfterMs`. Disable the plugin to restore native behavior for future waits.

MIT © 2026 123gentlejay. Not affiliated with or endorsed by DeepSeek or OpenAI.
