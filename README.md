# Sub2API Desktop

Sub2API Desktop 是一个 Windows 一站式客户端，用来管理运行在 WSL + Docker Compose 中的 Sub2API，并把 Sub2API 原网页直接作为客户端主体显示。

它不包含 Codex、聊天或代理编程功能，也不复制 Sub2API 前端。网页来自本机正在运行的 Sub2API，因此服务升级后客户端会自动显示新版原界面。

> [!IMPORTANT]
> Sub2API Desktop 是独立的社区客户端，不是 Sub2API 官方项目，也不代表 Sub2API 上游维护者。客户端问题与发行包问题请在本客户端仓库处理。

> [!WARNING]
> 0.6.3 仍是未签名测试构建。维护者公开仓库是 <https://github.com/Ararataki-number-one/sub2api-desktop>，但桌面更新模块、频道和公钥资源不会打入生产包，因此桌面客户端自更新仍未启用。SHA-256 只能校验文件是否一致，不能替代 Windows Authenticode 发布者签名。

## 分享版快速开始

- 中文快速开始：[docs/QUICK_START_zh-CN.md](docs/QUICK_START_zh-CN.md)
- English quick start: [docs/QUICK_START_en.md](docs/QUICK_START_en.md)
- 新 AI 维修交接：[docs/AI_HANDOFF.md](docs/AI_HANDOFF.md)
- 支持与隐私边界：[SUPPORT.md](SUPPORT.md)、[SECURITY.md](SECURITY.md)
- 第三方项目与许可证：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

分享版不捆绑 Sub2API、WSL、Docker、Docker Desktop、Clash Verge/Clash Verge Rev、CC Switch、容器镜像、账号、API 密钥、代理配置或订阅。0.6.3 的自动配置器会在用户确认 UAC 后，从 Microsoft、Docker 和 Sub2API 的固定官方来源安装受支持的组件；下载内容不塞进客户端安装包，因此体积仍保持较小。

全新 Windows x64 机器只需下载 Release、核对 SHA-256、启动客户端并点击“开始自动配置”。客户端会检查 Windows、WSL 与 Virtual Machine Platform 状态，启用或更新 WSL，安装客户端托管的 Ubuntu 24.04，在 WSL 内安装 Docker Engine、Compose 和基础工具，再部署并验证 Sub2API。需要重启 Windows、重新打开客户端或网络临时中断时，配置 journal 会从最后一个已经验证的步骤继续。已有部署不会被自动接管或覆盖，可在高级设置中继续使用原 WSL 项目。

软件不能绕过被拒绝的 UAC、BIOS/UEFI 中关闭的硬件虚拟化、用户拒绝执行的 Windows 重启、磁盘不足、断网或外部服务宕机。遇到这些外部阻断时，0.6.3 会保留已完成步骤、不破坏已有数据、显示明确的下一步，并允许条件恢复后继续，而不是错误地显示配置成功。

Sub2API 官方上游：<https://github.com/Wei-Shaw/sub2api>。上游采用 GNU LGPL-3.0，许可证见 <https://github.com/Wei-Shaw/sub2api/blob/main/LICENSE> 和 <https://www.gnu.org/licenses/lgpl-3.0.html>。

## 解决的问题

当前部署链路为：

```text
Sub2API 容器
  -> 当前 Docker 网关地址:17897
  -> WSL socat
  -> WSL 127.0.0.1:7897
  -> Windows Clash Verge
  -> 代理出口
```

原来的 `socat` 是临时后台进程，电脑重启、WSL 关闭或执行 `wsl --shutdown` 后会消失。客户端启动时会建立一个无窗口的 WSL 保活会话，自动检查并恢复整条链路，然后打开：

```text
http://127.0.0.1:8080/admin/ops
```

## 默认环境

- WSL 发行版：全新安装由客户端托管 `Ubuntu-24.04`；旧设置迁移后继续使用原发行版，可在高级设置中修改
- 项目目录：`~/sub2api-deploy`
- Compose 文件：自动识别 `docker-compose.yml`、`docker-compose.yaml`、`compose.yml` 或 `compose.yaml`
- Sub2API 服务：`sub2api`
- PostgreSQL 服务：`postgres`
- Redis 服务：`redis`
- Clash Mixed 端口：`7897`
- WSL 中转端口：`17897`
- 镜像：官方 Compose 模板仍声明 `weishaw/sub2api:latest`，但客户端新建和更新时会用独立 override 锁定已验证的 `weishaw/sub2api:<version>@sha256:<index-digest>`

这些值都可以在“控制中心 > 设置”修改。

## 一键自动配置与环境检测

0.6.3 面向全新电脑的默认模式是客户端托管的 Ubuntu 24.04。首次设置统一检测 Windows 版本与架构、WSL/Virtual Machine Platform、待重启状态、托管发行版、systemd、基础工具、Docker Engine 与 daemon、Docker Compose v2、网络、磁盘、项目结构，以及 PostgreSQL、Redis 和 Sub2API 服务。一个按钮会按固定顺序完成可自动完成的步骤：

1. 请求 UAC 后启用或更新 WSL，并安装官方 Ubuntu 24.04；若 Windows 要求重启，保存进度并等待重启。
2. 使用内置且经过 SHA-256 校验的固定脚本，在 WSL 内启用 systemd、安装基础工具、Docker 官方仓库、Docker Engine 与 Compose，并验证 daemon。
3. 从客户端批准并校验过的 Sub2API 官方模板创建新项目，生成随机密钥、固定镜像版本与 digest，再启动 PostgreSQL、Redis 和 Sub2API。
4. 打开 Sub2API 原网页，等待用户完成唯一不能代办的业务步骤：添加至少一个自己有权使用的账号。
5. 重新只读验证环境、容器、管理页和账号池，全部通过后才标记“可以使用”。

每一步都先检查真实后置条件，因此 UAC、重启、关闭客户端或临时断网后可以安全重试。安装中点击关闭时，客户端会先完成当前固定步骤、复查真实状态并原子保存进度，再自动退出；下次打开从已验证位置继续。WSL 内的变更动作另有非阻塞排他锁，异常终止后也不会与下一次重试并发执行。配置 journal 不保存命令输出、密码或用户路径；非空项目目录不会被覆盖。自动配置只接受内置 action ID、固定软件包和固定 URL，网页渲染层、外部 AI 和错误报告都不能传入任意 shell 命令。

客户端仅支持安装在托管 WSL2 发行版内的 Docker Engine，不安装、不接管也不依赖 Docker Desktop。首次配置默认优先直连；若官方站点直连探测失败，但 Windows 本机配置的 Clash Mixed 端口可达，客户端会自动切换并保存为 Clash 模式。切换代理国家只会复测网络，不会重建容器。

首次安装使用 Clash 时，WSL mirrored 网络通过 Windows `127.0.0.1` 访问 Mixed 端口；WSL NAT 网络只在经过验证的本机 WSL/Hyper-V 私网接口上建立临时桥，桥的另一端固定连接 Windows `127.0.0.1`。`apt` 和 `curl` 仅在当前安装进程中使用显式临时代理，direct 模式会清除继承的代理。端口不可达、DNS/TCP/TLS、Docker Registry 或 GitHub 校验失败时，配置会返回稳定错误码、保留 journal 并安全暂停；客户端不会绑定 `0.0.0.0`、跳过 TLS 校验或自动安装自定义 CA。

## 启动流程

首次运行先进入一键自动配置；配置完成后的每次启动才执行安全自动恢复并显示 Sub2API 原网页。不需要另外打开或保留 Ubuntu/WSL 终端窗口；客户端打开期间会通过隐藏管道会话保持 WSL 运行。日常安全自动恢复只会唤醒 WSL、启动 Docker、恢复 Clash 与 `socat`，并启动 Compose 项目中已经存在的 PostgreSQL、Redis 和 Sub2API 容器；它不会创建或重新创建容器，也不会写入 Compose override。

1. 检查 Clash `7897` 端口；未运行时尝试启动 Clash Verge。
2. 启动或连接设置中选择的 WSL 发行版。
3. 检查 WSL Docker 服务和 Compose 项目。
4. 读取当前 `sub2api` Docker 网关。
5. Clash 模式下检查 WSL 到代理的 HTTPS 可达性，并尽力读取出口国家用于显示。
6. 通过 WSL 用户级 systemd 恢复并持续托管绑定在 Docker 网关上的 `socat` 中转。
7. 确认容器代理、服务健康接口和网络出口可达；国家信息不可用不会阻断服务。
8. 显示 Sub2API 原网页。

如果 WSL 被其他程序关闭，客户端会重新建立隐藏会话并再次执行上述安全恢复。关闭客户端时只释放客户端自己的隐藏会话，不会调用 `wsl --shutdown`，也不会终止其他 WSL 终端或任务。

“启动客户端时自动恢复 Sub2API”在新安装中默认开启，可在“控制中心 > 设置”关闭。若已有容器的代理地址与当前 Docker 网关不一致，安全自动恢复会原样启动容器并显示降级警告，绝不会自动执行 `docker compose up` 或 `--force-recreate`。此时需要在控制中心明确点击“启动 / 恢复链路”，确认后才能按客户端托管配置重新创建 `sub2api` 应用容器。若必需的已有容器缺失，自动恢复会停止并提示手动处理，不会自行创建资源。

客户端还会从 Windows 侧检查设置中的本机服务地址。其 `/health` 返回 200 后才报告服务就绪；看到原网页并且工具栏显示服务可用后，再启动依赖该 API 的程序。

客户端每两分钟执行一次只读健康巡检。切换 Clash 到日本、美国或其他可用节点时，本机 Mixed 端口和 Docker 网关没有变化，因此不会重建容器；出口国家只更新显示。只有连续三次确认服务或网络不可用时，客户端才执行安全自动恢复，并且该恢复仍不会因为国家变化重建容器。用户明确点击“停止应用”后，健康巡检不会把它自动拉起。

## 空白页面恢复

0.6.3 会区分两类看起来相似的问题：

- 顶部工具栏仍在，只有下面的 Sub2API 原网页空白：通常是原网页没有完成渲染、网页渲染进程异常或本地网页缓存问题。
- 连顶部工具栏也不见了，整个窗口空白：通常是客户端自己的界面渲染异常，不代表 WSL、Docker 或 Sub2API 已经损坏。

客户端会在不读取网页正文的前提下检查页面是否真正渲染。没有明确网络、进程或页面加载错误时，0.6.3 会让网页在可运行的预热视图中连续等待至少 30 秒，避免慢启动的 Vue 前端在即将挂载时被刷新打断。确认仍为空白后，才按“前端路由轻推、单次忽略缓存刷新、用同一持久会话重建网页视图”的顺序限次恢复；自动恢复不再清理 HTTP Cache、CacheStorage 或 Service Worker。Cookie、localStorage 和 IndexedDB 不会被清除，因此登录和网页数据会保留。页面恢复只处理显示层，不会重启 WSL、Docker、PostgreSQL、Redis 或 Sub2API，也不会修改账号和数据库。

0.6.3 还会识别原网页 `#app` 是否已经产生前端元素；一旦挂载成功就立即显示，不依赖最终 `load` 事件，也不被预热视图的零尺寸几何信息误判。客户端不再无条件挡住由 Chromium 按各页面自身适用 CSP 判定可以加载的外部 HTTPS 资源；Clash 模式下这些资源走当前 Mixed 端口，本机 Sub2API 请求仍保持直连。切换网络模式或端口只会重配网页连接并重新加载，不会清除登录、重建容器或修改数据库。

若工具栏仍在，可使用页面上的“恢复页面（保留登录）”或工具栏刷新入口。若整个窗口空白，按 `Alt` 显示应用菜单，再选择“恢复 Sub2API 页面（保留登录）”或“重新加载客户端界面”。自动恢复次数用尽后不会无限刷新；恢复卡仍提供重新只读检测、导出 AI 维修包和打开维修包目录。Sub2API 服务确实不可用、网络中断、系统或显卡驱动异常时，显示层恢复可能无法解决，需按自检结果处理。

## 控制中心

工具栏右侧提供五个入口：

- 刷新：恢复或刷新 Sub2API 原网页，保留登录和网页数据。
- 运行状态：查看 WSL、Docker、容器、中转、出口和健康状态。
- 自检：运行快速/完整检查、对话失败自检并导出 AI 维修包。
- 更新：检查官方 Sub2API 发行版，并在确认后备份和更新服务。
- 设置：修改发行版、目录、端口、页面地址和 Clash 路径。

主要操作：

- `启动 / 恢复链路`：明确执行链路恢复；正常状态下不会重建容器，代理地址变化时会提示并按托管配置重新创建应用容器。
- `重启应用`：只重启 `sub2api`，不停止 PostgreSQL、Redis 或 Docker 网络。
- `修复健康检查`：使用客户端独立 Compose override，只重新创建 `sub2api`。
- `停止应用`：只停止 `sub2api`；数据库和 Redis 保持运行。
- `备份并更新`：先备份数据库与配置，再拉取最新镜像并只重建 `sub2api`。

0.6.3 提供统一诊断的两种深度：快速检测用于日常确认桌面进程、WSL、Docker、Compose、PostgreSQL、Redis、Sub2API、本机端口、代理链路和账号池聚合状态；完整检测在此基础上增加官方 Release、Docker 镜像与本地镜像锁的一致性检查。诊断按依赖顺序运行，前置能力缺失时会跳过无意义的后续探测，并给出最可能的故障层和允许的恢复方式。

“对话失败自检”不会发送真实或付费模型请求。它结合最近一次仅元数据的 `/responses` 观察、服务健康、账号池聚合计数、代理探测和 5 分钟请求质量，区分 Windows/WSL、Docker/Compose、PostgreSQL、Redis、Sub2API、本地凭据或请求配置、账号池、代理网络和上游供应商故障。HTTP 503 本身不会触发 WSL、Docker 或容器重启；本地链路健康时，账号或上游异常只报告原因。

新安装默认开启只绑定 `127.0.0.1:18080` 的对话观察入口。用户从 Sub2API 原网页点击经过完整安全验证的 Codex `ccswitch:` 导入链接时，如果观察入口正在监听，客户端会在交给 CC Switch 前仅在内存中把 API endpoint 从服务端口 `8080` 改到观察端口；管理主页与用量查询仍指向 `8080`，客户端不读取或修改 CC Switch 私有存储。旧 Codex 配置需要从原网页重新导入一次才能自动接线。继续直连 `127.0.0.1:8080` 时，自检仍可使用聚合证据判断最可能原因，但会明确标记缺失的单次请求证据。观察入口流式转发请求，不缓存提示词或回复正文，只记录状态类别、耗时/大小桶和经过 HMAC 处理的请求标识。

所有检测都在本机完成。客户端不收集或上传账号详情、聊天内容和原始日志；账号检查只保留聚合计数，导出的脱敏报告也不包含这些内容。

客户端从不执行：

```text
docker compose down
docker compose down -v
```

## 更新与备份

Sub2API 更新前会创建：

```text
~/sub2api-deploy/backups/YYYYMMDD-HHMMSS-PID/
  metadata.tsv
  SHA256SUMS
  docker-compose.yml
  .env
  desktop-compose.override.yml
  image-before-update.txt
  sub2api.dump
```

`sub2api.dump` 是经过 `pg_restore --list` 校验的 PostgreSQL custom-format 归档；`metadata.tsv` 记录备份 ID、数据库、Compose 文件和镜像 ID，`SHA256SUMS` 覆盖恢复所需文件。创建备份时还会在本机保留镜像标签 `sub2api-desktop-backup:<备份ID>`。只有归档、元数据、逐文件 SHA-256 和对应本机镜像全部通过验证时，客户端才会把该备份标记为 `restorable=true` 并允许显式恢复。

旧版本生成的 `sub2api.sql` 目录仍会显示，便于人工导出或迁移，但始终为 `restorable=false`；客户端不会把旧 SQL 文件当作可直接恢复的备份。

客户端先解析 GitHub 最新稳定 Release 的精确 tag 与 commit，再检查同版本 `weishaw/sub2api:<version>` 的 OCI index。只有 index 中存在唯一 `linux/amd64` manifest，且 config digest、OCI version、revision 和 source 分别与 Docker registry、GitHub 版本、commit 和官方仓库完全一致时，才会生成固定候选：

```text
weishaw/sub2api:<version>@sha256:<index-digest>
```

用户确认后，客户端只拉取该固定引用并在本机再次核对 RepoDigest、config digest 和 OCI 标签；候选保持一致且 PostgreSQL/配置备份通过完整性验证后，才写入镜像锁并以 `--pull never --no-deps --force-recreate sub2api` 只切换应用容器。它不跟随 `latest`，也不会在更新中重建 PostgreSQL、Redis、网络或数据卷。如果新镜像未通过健康、网络或管理页检查，客户端会尝试使用已保留的本机镜像恢复应用容器。数据库归档恢复是单独的显式操作：执行前会再次验证清单、元数据、归档和镜像；恢复会替换当前 PostgreSQL 数据库并重新创建 `sub2api`，因此必须由用户选择具体备份并确认。

上游检查会分别记录 GitHub 最新稳定 Release 的精确 tag、tag 对象和 commit SHA，以及 Docker registry 当前返回的 manifest digest。每周工作流生成的 JSON 明确标记为 `metadata-only` 和 `changesApplied=false`：它不拉取镜像层、不运行容器，也不修改本机部署。GitHub tag/模板发生变化或任一检查失败时会创建维护 issue；Docker digest 报告只作为人工对比证据，digest 单独变化不会自动告警或更新 Sub2API。实际切换始终必须由用户在客户端中明确确认。

源码保留未来桌面更新频道所需的 Ed25519 清单验证、SHA-256 下载校验和维护工具，清单格式见 `update-manifest.example.json`。0.6.3 已有公开源码与 Release 仓库，但生产包仍排除未启用的更新模块、频道和公钥资源，发布流程也不生成客户端更新清单，因此桌面客户端自身不会自动更新。未来必须先配置受保护的签名密钥、稳定频道与 Authenticode 发布身份，再发布一个需要手动安装的引导版本；此后的版本才能安全启用自更新。Sub2API 服务更新不受此限制，继续使用 GitHub Release、镜像版本、revision 和 digest 的严格一致性验证。

## 配置隔离

Windows 客户端设置：

```text
%APPDATA%\Sub2API Desktop\settings.json
%APPDATA%\Sub2API Desktop\settings.json.bak
%APPDATA%\Sub2API Desktop\diagnostics\
```

设置采用同目录双代原子保存。主文件校验失败时客户端可从 `.bak` 恢复；两代都无法验证时，界面会明确进入只读保护，自检和维修包导出仍可用，但自动配置、保存设置、启停、恢复、清理和更新全部锁定，避免用默认值误接管 WSL 或容器。维修包只记录完整性状态，不写入本机绝对路径。

托管 Ubuntu 的 Docker daemon 代理只管理 `/etc/systemd/system/docker.service.d/90-sub2api-desktop-proxy.conf`，且首行必须是 `# SUB2API_DESKTOP_DOCKER_PROXY_V1`。节点、Mixed 端口或 WSL 网关变化后，客户端会在变更操作前重新核验这份专属配置；缺少标记或发现外部同名文件时会停止并导出稳定错误码，绝不覆盖或删除他人配置。

WSL 客户端托管文件：

```text
~/.local/share/sub2api-desktop/
  compose.override.yml
  relay.pid
  relay.log
  operation-journal.tsv

~/.config/systemd/user/
  sub2api-desktop-relay.service
```

客户端不会直接改写现有 `docker-compose.yml`。健康检查修复、稳定主机名和代理环境变量都通过独立 override 合并。

管理、自动配置、Sub2API 更新、统一诊断、对话或原网页加载失败时，会在 `diagnostics` 目录自动保留最近 10 份报告。错误卡或对话自检卡中的“导出 AI 维修包”会自动复验报告，并在 Downloads 创建一个可直接上传的 `Sub2API-Desktop-Support-<时间戳>.zip`。ZIP 内只有三份 v4 支持文件：`snapshot.json` 是唯一权威结构化输入，`report.md` 是给人和 AI 阅读的说明，`manifest.json` 保存两个载荷文件的 SHA-256。导出后客户端会在资源管理器中选中 ZIP，不需要手动压缩，也不需要附带本次或任何旧聊天。

v4 支持包记录故障层、代码、置信度、缺失证据、setup journal、只读自检、允许的固定维修 action ID，以及客户端公开仓库、精确版本、commit、tag、Release URL 和源码 URL。它固定为 `privacyLevel=metadata-only`，排除错误正文、请求/响应正文、聊天记录、提示词、回复、Token、Cookie、密码、连接串、登录会话、账号/邮件/用户 ID、原始请求 ID、用户目录和原始容器日志；请求 ID 最多以不可逆哈希出现。新 AI 应先读 `snapshot.json`，只能建议包内列出的固定维修动作，不能让客户端执行 AI 生成的 shell 命令。详见 [docs/AI_HANDOFF.md](docs/AI_HANDOFF.md) 与 [SUPPORT.md](SUPPORT.md)。

## 添加 OpenAI 账号

客户端显示的是 Sub2API 原网页，账号添加流程保持不变。当前部署中应保留 Sub2API“代理管理”里的 `WSL-Clash`，添加 OpenAI 账号时先选择该代理，再生成新的授权链接。已经兑换失败或显示在截图中的旧授权码不能重复使用。

Sub2API 的 API 密钥页可以通过 `ccswitch:` 协议把配置导入已安装的 CC-Switch。客户端只放行这个明确的自定义协议，其余未知协议仍会被拦截。当前 Windows 环境中 `localhost:8080` 会优先走不可用的 IPv6 回环地址，因此客户端在交给 CC-Switch 前会把导入链接内的 `homepage`、`endpoint` 和用量脚本地址规范为 `127.0.0.1`。安装 0.1.1 或更高版本后需要重新点击一次“导入到 CCS”，再重启使用该配置的程序。

## 开发与维护

项目刻意拆成三个小层次：

```text
resources/sub2api-manager.sh  WSL、Docker、socat、备份和更新
electron/                     Windows 生命周期、原网页视图和安全 IPC
src/                          54px 控制条与本地控制中心
```

构建要求 Node.js `>=22.13 <25` 和固定的 `pnpm@11.9.0`：

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test:ci
pnpm build
pnpm dist
pnpm dist:share
```

`pnpm test:ci` 运行单元、静态安全契约，以及使用隔离配置的首次启动和 12 秒延迟前端挂载流程；后两者只使用临时用户目录与本地假服务，不会启动或修改 WSL、Docker、Clash、正式 Sub2API 和现有容器。`pnpm dist:share` 会自动对打包应用运行 `test:packaged:safe`，也可按 `docs/PUBLISHING.md` 单独重跑统一验证脚本。会接触真实 WSL 部署的测试必须显式设置 `SUB2API_TEST_ALLOW_RUNTIME=1`、发行版和项目目录。

`pnpm dist` 生成 Setup 和 Portable；`pnpm dist:share` 还会生成一个干净的版本目录、包含 AI handoff/支持/安全文档的便携分享 ZIP、签名状态与逐文件 SHA-256，并统一运行打包后安全启动、ASAR 隐私白名单及 ZIP 内外哈希复验。发行包输出到 `release`。

## 分享与发布

公开分发以 <https://github.com/Ararataki-number-one/sub2api-desktop/releases> 为准。每个 Release 至少应提供 Setup 安装包、Portable 便携包、包含便携版、快速开始、AI handoff、支持与安全文档的 Share ZIP、`SHA256SUMS.txt`、`BUILD-INFO.txt`、第三方声明和明确的版本说明。标签工作流要求 annotated tag 的 commit 等于检出 HEAD 且可从 `origin/main` 到达；它先以开发来源信息完成测试，测试通过后才写入精确 commit/tag/Release 地址、打包并复验。只读构建 job 用一天期、无二次压缩的临时 artifact 传递 Setup、Share ZIP、校验清单和小型文档；发布 job 先确认远端 tag object 自构建后没有被移动，再从 Share ZIP 恢复并复验完全相同的 Portable 字节。最后由 `release` environment 的写权限 job 创建不可覆盖的未签名 prerelease 草稿，维护者复核后才能公开。维护流程、更新清单限制和回滚要求见 [docs/PUBLISHING.md](docs/PUBLISHING.md)。

当前本地发行包没有 Authenticode 代码签名。Windows SmartScreen 可能阻止或警告未知发布者；只有在 Release 来源和 SHA-256 均核对无误后才应继续运行，受管设备应遵循组织策略。未签名包不得静默执行或宣称已获得 Windows 信任。

面向普通用户的公开版本应使用受信任的 Authenticode 证书或可信 Windows 签名服务，并对应用程序、Setup 和 Portable 产物使用 SHA-256 与可信时间戳。签名后必须重新生成校验和，再从 GitHub draft Release 下载并复验签名与哈希。

源码中的未来更新器只允许同一 GitHub 仓库内从 `releases/latest/download` 到版本化资产，再到 GitHub 官方对象存储的受控 HTTPS 跳转；其他跨站或降级跳转会被拒绝。0.6.3 发布工作流不会打包该模块，也不会生成或发布客户端更新清单。未来启用桌面自更新时，必须使用受保护的 Ed25519 私钥生成签名清单，并把匹配的可信公钥随引导版本发布。

## 安全说明

- Sub2API 网页视图只允许导航到本机服务；外部 OAuth 链接交给系统默认浏览器，`ccswitch:` 只交给 Windows 已注册的 CC-Switch。
- 本地渲染进程启用沙箱和上下文隔离，不具备 Node.js 文件系统权限。
- WSL 项目路径和端口作为独立参数传给 Bash，不拼接到动态 shell 命令。
- 日志会遮盖 Bearer、OAuth code 和常见 API Key 形式。
- 中转只绑定 Docker 网关地址，不监听 `0.0.0.0`。
- 桌面自更新当前未启用，生产包不包含未接入的更新模块和频道资源；未来稳定频道的更新清单必须通过 Ed25519 签名验证，更新包必须通过 SHA-256 校验。
- 当前本地发行包没有 Authenticode 证书，Windows 可能显示 SmartScreen 提示。

## 自动恢复验证矩阵

发行前应在真实 WSL 环境依次验证：关闭 WSL 后启动客户端、容器运行且代理匹配、容器运行但代理不匹配、容器停止且代理不匹配、必需容器缺失。后两种不匹配场景必须保持原容器 ID 不变；缺失容器场景必须失败且不得产生新容器。还应确认关闭自动恢复后，客户端启动只执行状态检查。

如果已有容器配置了 Docker `restart` 策略，Docker daemon 启动时可能先于客户端恢复 `socat` 自动拉起容器。客户端不会为消除这个短暂窗口而修改现有 restart policy；恢复完成后会重新检查中转、容器代理和健康接口。
