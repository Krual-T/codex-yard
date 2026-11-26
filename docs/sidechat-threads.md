# Summary 中的侧边对话

在 React 工作区的本机或 SSH 对话中打开“新建标签页 → 侧边聊天”，先创建本地草稿，首次发送时才创建并保存子对话；关闭空草稿不会留下 Summary 记录。草稿继承父对话的宿主、目录与设置，附件沿用该宿主的上传路径。右上角 Summary 沿用原生 `Side chats` 区块与列表样式，文案跟随界面语言；没有侧边对话时不显示区块。固定参考界面保留上游创建时机。

点击列表项会打开或聚焦右侧的原生侧边标签页，父对话保留在主区域。关闭面板会保留消息和运行中的任务。刷新网页或重启 Yard 与 App Server 后，也能从父对话的 Summary 重新打开。

同一个父对话只保留一个未发送的侧聊草稿，退出动画中重新打开也复用它。首条消息等待发送结果时可以继续输入文字；发送完成后，后续草稿随子对话一起保留。首次发送遭到明确拒绝时，保留输入和附件并复用已经确认的子对话重试；关闭后可从 Summary 打开该子对话继续编辑。

已经确认子对话、但发送结果未知时，输入和投递锁随子对话保存，关闭、切换父对话或刷新后继续等待匹配的规范消息回执。创建本身结果未知时，会说明消息尚未发送；检查 Side chats 后，可点“Retry creating side chat”恢复输入和附件。这个按钮只恢复编辑，下一次发送才会再创建。放大面板后可用主对话标签返回，保留两边各自的输入和消息状态。

空白侧边对话先显示原生 `Side chat` / `Side chat {index}` 默认名。React 工作区首次发送时，立即把消息首行（最多 240 个字符）保存为初始标题；只发附件时使用第一个附件名。这个步骤会替换 fork 继承的父标题，首发失败后的重试保留已有名称。随后模型可以根据话题自主改名，采用 `图标 任务短句`，省略独立项目字段和分隔符；用户指定名称时优先采用。主对话保留自己的标题格式。右侧标签和父对话 Summary 显示 App Server 保存的同一份子对话标题。尚无标题、或上一版只保存了默认名称时，使用原生标签的内容标题或消息预览。已有历史和名称不做批量改写。

本机侧边对话复用 Yard 常驻工具宿主的 `codex_app.set_thread_title`。智能体省略 `threadId` 即可给当前侧边对话改名，标题保存到 App Server，右侧标签与父对话的 Summary 同步更新。React工作区与固定参考界面的创建入口使用同一段子对话指令，明确允许在主题清楚后自主命名，遵循用户命名约定，并优先采用用户指定的名称；已经打开的侧边对话也可以直接要求它改名。关闭面板或重启后，常驻工具与保存的标题继续有效。SSH 侧边对话使用执行主机已有的工具配置，Yard 不会在远端自动安装工具。

## 后端与兼容边界

本机或 SSH **实际连接的 App Server 必须为 CLI 0.169.1 或更新版本**。宿主已启用 `experimentalApi`，通过原生接口保存关系：

```json
{"method":"thread/fork","params":{"threadId":"parent-id","attachToSource":true,"ephemeral":false,"excludeTurns":true}}
```

响应中的 `thread.attachedToThreadId` 是目录归属；`forkedFromId` 记录派生来源。普通 `thread/list` 不返回附属子项，显示 Summary 时使用：

```json
{"method":"thread/list","params":{"attachedToThreadId":"parent-id","limit":50,"sortKey":"created_at","sortDirection":"asc"}}
```

创建入口沿用固定参考 App 的完整侧聊身份说明，再附加 Yard 的保存和命名约定。CLI `0.169.1` 与 `0.172.0` 实测会从父历史恢复开发者消息，fork 参数中的指令没有进入模型请求。因此，宿主在附属 fork 成功后、返回创建结果前，调用原生 `thread/inject_items`，按顺序写入开发者说明和用户角色的父历史边界。边界沿用本地官方 TUI 源码的文本，明确继承内容只作参考、当前任务从边界后开始；注入内容进入模型历史，不显示成用户发送的消息。

这个步骤同时覆盖 React 与固定参考界面、本机与 SSH 宿主。注入失败时，子对话已经创建，宿主返回现有的“创建结果未知”状态，保留草稿并提示先检查 Side chats，避免自动重复 fork。既有子对话不会自动补写上下文。

列表按创建时间排列，每页 50 条，可见 Summary 按页补齐当前对话的子项，沿用原生列表的折叠与展开。多个视图共享请求，初始侧栏不扫描父项。浏览器只维护当前页面的列表、分页和通知投影，关系与历史均以 App Server 为准。恢复当前子对话时读取原始协议中的归属，避免固定旧界面的解码器丢弃新字段后把子项插入顶层。重新打开保存的子对话复用原生侧边标签页的加载、恢复和关闭流程，不再创建新 fork。

该实验接口要求父对话已经持久化、使用分页历史并保存在目标主机。旧后端会在创建前显示升级提示；连接 SSH 不会自动升级远端 CLI。已有临时侧边对话与云端侧边对话沿用原有生命周期，本次没有提供已有对话的迁移或拖动换父目录。`parentThreadId` 属于子智能体的派生关系，目录使用 `attachedToThreadId`。

## 验证

```sh
npm run typecheck
npm test
flock /tmp/agents-workbench-heavy.lock node scripts/verify-ui-parity.ts
flock /tmp/agents-workbench-heavy.lock npm run test:sidechat:cli
flock /tmp/agents-workbench-heavy.lock npm run test:sidechat:cli -- --source-workspace
```

`verify-ui-parity.ts` 使用一次性协议夹具覆盖首条消息交接、会话级 Summary、全宽主标签与焦点、右栏动效、空侧聊创建时机、消息替换继承的父标题、首发失败重试保留用户改名、等待期间继续输入、未知结果关闭/刷新恢复及显式恢复编辑。

独立验证脚本使用真实 CLI、一次性的 `CODEX_HOME`、本地 Responses 测试服务和 Chromium，无需个人账号或外部模型。它检查实际模型请求中的完整侧聊身份和父历史边界，覆盖首轮、关闭重开、嵌套子聊和后端重启；React 模式还在模型改名前检查首条消息标题与 Summary 同步。它同时覆盖英文界面、空区块隐藏、原生列表去重、模型发出改名工具调用且保留父标题、Summary 按需查询、右侧打开且父对话保持、刷新、窄屏、嵌套子项关闭后改名与完成，以及 Yard 和 App Server 重启后的消息恢复和再次改名。脚本化响应验证协议与生命周期，真实模型遵循指令的体验仍需在使用中检查。

`--source-workspace` 验证当前React工作区，默认模式验证固定参考界面。`AGENTS_TEST_CODEX_BIN`、`AGENTS_TEST_CHROMIUM` 可选择独立依赖；固定界面离线验收时，`AGENTS_TEST_CONFIGURATION_SNAPSHOT` 应提供包含工作区标签能力的匿名配置快照。证据写入忽略目录 `.local/sidechat-threads/`，`AGENTS_SIDECHAT_EVIDENCE` 可调整输出位置。`AGENTS_TEST_MASKED_APP` 用于验收时确认被隔离的 App 安装目录为空。

布局变更另外执行 `test:sidebar-toggle:ui` 与 `scripts/verify-conversation-history-cli.ts`，使用同一个重型浏览器锁。固定界面为 `26.1013.40934`；自有适配位于 `sidechat-thread-renderer.ts`、`sidechat-thread-view.ts` 与 `browser-sidechat-threads.ts`，上游 vendor 原文件保持原样。
