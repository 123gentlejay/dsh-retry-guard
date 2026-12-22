# DSH Retry Guard · 断网重试

网络已经恢复，DSH 却还要等几分钟才重试？这个非官方 Host 插件会缩短特定网络错误后的本地倒计时。**只调整等待，不增加重试次数，也不缩短单次请求的超时时间。**

适用范围：DSH Desktop **0.3.0-rc.4**、`dsh-plugin-subscriptions` **0.11.1** 的 `codex` 路由、普通重试模式。其他路由不处理。插件按已验证的宿主版本精确声明兼容性。

## 什么时候适合用

以同一步连续遇到可识别的连接故障为例，使用订阅插件默认参数，将随机抖动固定在中点：

| 离线模拟 | 每次重试前等待（秒） | 累计 |
| --- | --- | ---: |
| 原策略 | 1、2、4、8、16、32、64、128、256、512 | 17 分 03 秒 |
| 默认设置 | 1、2、4、8、10、10、10、10、10、10 | 1 分 15 秒 |

这只是退避时间，不含请求耗时，也不是成功率测试。适合经常短时断网、恢复后想尽快继续的人。**如果网络经常中断数分钟，保留原策略可能更合适**，否则重试次数可能在网络恢复前用完。每次实际发出的请求仍可能消耗额度。

## 安装与停用

1. 从本项目下载源码 ZIP 并解压到固定位置，或解开安装包使用其中的 `package` 目录。无需构建或安装依赖。
2. 在 DSH 的「插件 → 添加插件」中选择含 `package.json` 的本地目录，或请 DSH 助手用插件管理器安装该绝对目录。确认包名是 **`@123gentlejay/dsh-retry-guard`**，不要安装不带作者前缀的同名包。避免同时启用其他修改相同重试事件的插件。
3. 在插件列表确认「Retry Guard · 断网重试」已启用。按宿主提示决定是否重启。保留本地目录，安装可能使用链接。
4. 在插件列表禁用或卸载即可恢复原策略。已经开始的倒计时不会被取消。

## 可选配置

默认无需配置。如希望保留更长的恢复窗口，可在当前 DSH 配置档的 `cordis.patch.yml` 中为现有条目覆盖配置（不是再次插入插件）：

```yaml
- id: gentlejay-retry-guard
  config:
    maxLocalDelayMs: 20000
```

单位为毫秒，允许 10000–60000 的整数，默认 10000。错误值会拒绝加载；删除该覆盖项恢复默认。修改后重新加载配置或重启 DSH。

这里的数值是**长等待的替换值**，不是所有倒计时的硬上限。只有下一次原生退避在计入随机抖动后最短也达到设置值时才替换，以免把短等待拉长。例如设置 15000 时，16 秒基准的原生等待可能短至 12.8 秒，因此这一轮仍保留原策略。

## 判断和隐私边界

- 只处理无 HTTP 状态、无提供方等待提示的 `TRANSPORT`。精确匹配适配器的 `codex API request failed`，或单独的 `ECONNRESET`、`ECONNREFUSED`、`EAI_AGAIN`、`ENETUNREACH`、`EHOSTUNREACH`。适配器统一的请求失败提示不能区分所有底层原因，例如 TLS 故障；它不是断网诊断。
- 不覆盖 429、认证失败、明确的账号偏好或冷却提示、未知文本、其他错误类型或服务端指定的等待。只读取当前会话最近至多 16 条事件来核对重试链，无法确认时保留原策略。
- 不发起网络请求、不操作账号、不写入单独日志、不采集遥测。宿主仍会记录重试事件：插件临时借用 `providerRetryAfterMs` 传达本地等待值，日志里的该数值**不一定来自服务器**。原错误对象和重试策略不被改写。

## 离线测试

在源码根目录使用 Node.js 24 运行 `node --test test/guard.test.js`。集成测试使用真实 DSH 重试执行器、模拟会话和虚拟计时器，不需要登录。以下命令仅用于具有 DSH 运行时环境变量的 PowerShell 终端，在单独进程中运行：

```powershell
$env:ELECTRON_RUN_AS_NODE='1'
& $env:DSH_NODE_EXECUTABLE (Resolve-Path test/host.cjs).Path 2>&1 | Out-String
```

`DSH_NODE_EXECUTABLE` 指向 Desktop 的 Electron 可执行文件，`DSH_INSTALL_DIR` 指向安装中的 `@deepseek-ai/dsh` 包目录。普通 Node 不能直接读取 Desktop 的应用归档。

## English quick start

An independent DSH Host plugin for the `codex` route in normal mode. Tested with DSH Desktop 0.3.0-rc.4 and `dsh-plugin-subscriptions` 0.11.1. Extract the archive and install the directory containing `package.json` via **Plugins → Add plugin**. Keep it in place. Verify the scoped name `@123gentlejay/dsh-retry-guard`.

Recognized transport failures get shorter long waits, not extra attempts. The default replacement is 10 seconds; `maxLocalDelayMs` accepts integers from 10000 to 60000. The host still handles cancellation, HTTP errors and explicit wait hints. A long outage may exhaust the budget sooner. The host can record a local hint as `providerRetryAfterMs`. Disable the plugin to restore native behavior for future waits.

MIT © 2026 123gentlejay. Not affiliated with or endorsed by DeepSeek or OpenAI.
