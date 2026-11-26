# Yard、CLI 和桌面 App 共用后端

一台执行主机保留一个常驻 Codex app-server daemon，三个客户端都连接它。配置、认证、会话和 SQLite 由这个后端使用的 `CODEX_HOME` 管理；Yard 自己的调度、推送订阅和网页偏好仍放在 `AGENTS_DATA_DIR`。

下面的接入已用 Linux Codex `0.171.0` 和 Windows App `26.1120.6357.0` 验证。Yard 与 CLI 直接使用 Unix socket，Windows App 使用官方原生 SSH 连接及 `codex app-server proxy` 接入同一个 daemon。App 会将项目识别为远端 Linux，并使用自己的附件上传流程。

## 选定唯一目录

WSL 使用 Linux 用户自己的目录，例如 `/home/alice/.codex`。`.codex-app` 只是自定义目录名；目录的后缀不决定后端版本或是否依赖 App。

```bash
export CODEX_HOME="$HOME/.codex"
export CODEX_SQLITE_HOME="$CODEX_HOME/sqlite"
codex app-server daemon start
codex app-server daemon version
```

`start` 返回 JSON，记录实际 `socketPath`、`cliVersion` 和 `appServerVersion`。CLI 与 daemon 可以分别升级，部署时按实际返回值确认版本。启动进程的环境会被 daemon 保留；更新代理或 PATH 后，需要在空闲窗口重启 daemon 才能生效。

## CLI 和 Yard

CLI 显式指定后端，连接失败时会直接报错：

```bash
codex --remote "unix://$CODEX_HOME/app-server-control/app-server-control.sock"
codex --remote "unix://$CODEX_HOME/app-server-control/app-server-control.sock" resume --all
codex exec --remote "unix://$CODEX_HOME/app-server-control/app-server-control.sock" "你的任务"
```

支持自动附加的 CLI 也可以发现同一 home 的 daemon。需要固定权威后端时，使用显式 `--remote`，避免自动附加失败后的内嵌后端回退。`--no-daemon` 会主动选择独立运行。

Codex `0.171.0` 的独立 `codex review` 命令会拒绝 `--remote`，共享入口应保留该错误。需要在同一后端审查代码时，可在已连接的 TUI 中使用 `/review`。管理命令与用户显式选择的独立运行模式按各自语义执行。

Yard 的 `.env` 使用同一个目录和 socket：

```dotenv
CODEX_HOME=/home/alice/.codex
CODEX_SQLITE_HOME=/home/alice/.codex/sqlite
AGENTS_CODEX_BIN=/home/alice/.local/bin/codex
AGENTS_CODEX_SOCKET=/home/alice/.codex/app-server-control/app-server-control.sock
```

设置 `AGENTS_CODEX_SOCKET` 后，Yard 直接连接该 socket，daemon 的启动由常驻服务或启动脚本负责。启动脚本应显式设置 Linux Node/CLI 所在的 PATH；Windows 的 `wsl --exec` 会使用另一套启动环境。

## Windows 桌面端通过原生 SSH 连接

在 App 中添加执行主机的 SSH 连接，再选择该主机上的项目目录。App 自己调用官方 `codex app-server proxy`，通过 SSH 标准输入输出传输 WebSocket，与原 daemon 的 Unix socket 相连。无需给 daemon 增加 TCP 监听，也无需运行 Yard 的 WebSocket 转发器。官方功能入口见 [Remote connections](https://learn.chatgpt.com/docs/remote-connections)。

远端登录环境必须使用选定的 Linux `CODEX_HOME`、`CODEX_SQLITE_HOME` 和 CLI 路径。已由常驻服务管理 daemon 时，先启动或复用它，并给 SSH 会话设置 `CODEX_SSH_SKIP_APP_SERVER_BOOT=true`。在上述 App 版本中，这能跳过 App 的独立后台引导，继续使用已有 daemon；升级 App 后复验这个版本相关行为。不要在 Windows 设置全局 `CODEX_APP_SERVER_WS_URL` 或 `CODEX_APP_SERVER_FORCE_CLI`。App 的界面偏好仍留在 Windows 用户目录。

### 同一台 Windows 与 WSL

Windows OpenSSH 的 `ProxyCommand` 可以直接运行 `wsl.exe`，在其标准输入输出上启动标准 OpenSSH 服务。该方式不需要额外 TCP 端口。先在 WSL 安装系统的 `openssh-server` 和 SFTP 支持，保持 `ssh.service`、`ssh.socket` 默认监听服务禁用；准备专用用户密钥、主机密钥、授权公钥和固定的 known-hosts 文件。

Linux 用户的私有配置 `~/.ssh/codex-wsl-sshd.conf` 示例：

```sshconfig
HostKey /home/alice/.ssh/codex-wsl-host-ed25519
AuthorizedKeysFile /home/alice/.ssh/codex-wsl-authorized-keys
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM no
PermitRootLogin no
AllowUsers alice
StrictModes yes
PrintMotd no
LogLevel ERROR
GatewayPorts no
Subsystem sftp internal-sftp
SetEnv CODEX_HOME=/home/alice/.codex CODEX_SQLITE_HOME=/home/alice/.codex/sqlite CODEX_SSH_SKIP_APP_SERVER_BOOT=true
```

`~/.ssh` 使用 `0700`，配置和私钥使用 `0600`。授权文件保存 Windows 专用密钥的公钥。验证配置后，将以下脚本保存到 `~/.local/bin/codex-wsl-ssh-session`，权限 `0700`：

```sh
#!/bin/sh
set -eu
export CODEX_HOME=/home/alice/.codex
export CODEX_SQLITE_HOME=/home/alice/.codex/sqlite
export PATH=/home/alice/.local/bin:/usr/local/bin:/usr/bin:/bin
unset CODEX_CLI_PATH CODEX_EXEC_SERVER_URL CODEX_APP_SERVER_WS_URL
/home/alice/.local/bin/codex app-server daemon start >/dev/null
exec /usr/sbin/sshd -i -e -f /home/alice/.ssh/codex-wsl-sshd.conf
```

Windows `~/.ssh/config` 示例；替换用户名、发行版、密钥路径，并将已核对的 WSL 主机公钥写入专用 known-hosts 文件：

```sshconfig
Host WSL-Shared
    HostName 127.0.0.1
    User alice
    IdentityFile C:/Users/Alice/.ssh/codex_wsl_ed25519
    IdentitiesOnly yes
    HostKeyAlias codex-wsl
    UserKnownHostsFile C:/Users/Alice/.ssh/codex_wsl_known_hosts
    StrictHostKeyChecking yes
    ProxyCommand C:/Windows/System32/wsl.exe -d Ubuntu -- /home/alice/.local/bin/codex-wsl-ssh-session
```

App 选择 `WSL-Shared` 及 `/home/alice/project`。已有 WSL 项目需要改为该 SSH 主机下的项目；保留原项目目录及会话，不搬动权威 home。正常启动使用已注册的 App 入口，从用户已登录的 Windows 桌面启动；Session 0 不能承载桌面窗口。

图片和文件由 App 上传到 Linux `CODEX_HOME/attachments`。该版本的小文件使用官方文件 RPC，超过 10 MiB 的普通文件使用 SFTP，因此 SSH 服务必须提供 `internal-sftp`。无需改写 Windows 附件路径。Windows CLI 则可继续调用 `wsl.exe --distribution Ubuntu --exec <Linux CLI 入口>`，保留工作目录与参数。

### 桌面 MCP 与旧转发入口

Windows App 的桌面 MCP（供智能体调用的桌面工具）需要 SSH 反向端口转发。上述 App 在 WSL mirrored 网络中会尝试绑定与 Windows 本地工具服务相同的端口，可能得到 `Address already in use`，随后回退到没有该桌面工具服务的聊天连接。这个版本限制不会阻断聊天或附件；需要工具时，按[独立插件部署](standalone-plugins.md)和[固定会话工具注册](native-app-tools.md#explicit-registration-for-app-and-yard)使用执行主机的常驻能力宿主，并分别验收。

需要恢复该原生 MCP 通道时，已验证的标准配置修法是将 WSL 的 `networkingMode` 从 `mirrored` 改成 `nat`，保留 `localhostForwarding=true`。NAT 让两侧分别绑定端口，SSH 可以在 Linux 建立实际反向监听。App 的端口随机变化，静态 `ignoredPorts` 列表不适合长期维护。配置、默认值和重启要求见[微软 WSL 配置文档](https://learn.microsoft.com/en-us/windows/wsl/wsl-config)。

该设置影响全部 WSL2 实例，必须安排空闲窗口、备份 `.wslconfig` 后重启 WSL。NAT 下 Linux 访问 Windows `127.0.0.1` 的语义会变化，先检查模型端点、代理和工具宿主的连接方式。切换后实际验收 MCP 认证初始化、模型请求，以及 Linux 本地、Windows localhost 和外部 HTTPS 三层 Yard 访问；必要链路失败时恢复原模式并重启。保留新增会话与数据库。原生桌面 MCP 由 App 托管，独立工具应按上面的部署说明单独验收。

不要通过 `ClearAllForwardings yes` 隐藏该失败：App 还会检查远端反向监听是否建立。保持官方 App 原样，也不要为了这个检查重启共享 daemon。

仓库的 `backend:forward` 与 `--windows-wsl-attachments` 保留给既有部署。早期使用全局 `CODEX_APP_SERVER_WS_URL` 的方式缺少 SSH 远端主机身份，可能把 Linux 项目按 Windows 处理；新部署优先使用上面的原生 SSH 流程。切换后停用旧转发进程并移除其启动项，确认没有消费者后再回收相关配置。

## 切换与验收

迁移前核对所有后端的运行任务，安排空闲窗口，并备份配置、认证、SQLite 和会话文件。共享同一个数据库的旧进程也需要退出。数据库中的 rollout 路径可能指向不同 home，移动目录时需一并迁移路径并核对原本可读的文件。插件还需要保留配置中引用的 marketplace；例如 `.tmp/bundled-marketplaces` 可能保存实际插件目录，应按引用迁移。旧目录先归档，验证完成后再按保留策略清理。

分别检查 Yard `/api/status`、CLI 的显式远端连接，以及 App 日志中的 SSH 主机和初始化结果。用一个临时会话验证三端看到相同 thread ID，App 执行命令得到 Linux 目录与内核，并能读取图片、小文件及超过 10 MiB 的 SFTP 附件。版本相同还需结合实际 socket、daemon PID 和会话结果核对。

模拟 SSH 断线，确认 App 自动重连且 daemon PID 保持；关闭 App 后，确认 Yard、CLI 和独立能力宿主继续工作，再通过正常 App 入口启动复验。App 的显式“重启后台”会影响共享执行主机，应先确认该 daemon 上全部任务空闲。回退只恢复本次连接配置，保留切换后的会话和数据库。涉及 WSL 网络切换时重启会更新 PID，验收三端共用同一个新 daemon。

MCP 配置也随权威 home 统一。插件还需要完成实际安装，并具有对应平台的独立运行时；固定到 App 版本目录的 Node REPL、Computer Use 服务或私有管道仍需迁移。相关要求见[独立插件与 Computer Use](standalone-plugins.md)及[对话工具注册](native-app-tools.md#explicit-registration-for-app-and-yard)。

后端生命周期和 CLI 自动附加机制见 [OpenAI daemon 文档](https://github.com/openai/codex/blob/main/codex-rs/app-server-daemon/README.md)；WSL 通信机制见 [Microsoft 网络文档](https://learn.microsoft.com/en-us/windows/wsl/networking)。
