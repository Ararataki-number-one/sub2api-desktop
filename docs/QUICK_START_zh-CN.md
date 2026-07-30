# Sub2API Desktop 0.6.3 快速开始

> [!IMPORTANT]
> Sub2API Desktop 是独立的社区客户端，不是 Sub2API 官方项目，也不代表 Sub2API 上游维护者。客户端与发行包问题请提交到 <https://github.com/Ararataki-number-one/sub2api-desktop>。

> [!WARNING]
> 0.6.3 是未签名测试构建，Windows 可能显示 SmartScreen“未知发布者”。只从本仓库的 GitHub Releases 下载，并先核对 `SHA256SUMS.txt`。SHA-256 能验证下载文件是否一致，但不能代替 Authenticode 发布者签名。桌面客户端自身自动更新仍未启用。

客户端显示 Sub2API 原网页，不包含 Codex 或聊天功能。它负责准备、启动、更新和检查本机 Sub2API；Sub2API 上游网页更新后，客户端会直接显示新版网页。

## 全新电脑：一个按钮自动配置

适用环境：Windows 10 2004（内部版本 19041）或更高版本、x64 处理器、可用的硬件虚拟化、足够磁盘空间和正常网络。自动配置使用 WSL2 内的官方 Ubuntu 24.04 与 Docker Engine，不安装 Docker Desktop。

1. 从 [GitHub Releases](https://github.com/Ararataki-number-one/sub2api-desktop/releases) 下载 `Sub2API-Desktop-Setup-0.6.3-x64.exe`。日常使用建议选 Setup；不想安装时可选 Portable。
2. 在下载目录核对 SHA-256：

   ```powershell
   Get-FileHash .\Sub2API-Desktop-Setup-0.6.3-x64.exe -Algorithm SHA256
   ```

   结果应与同一 Release 的 `SHA256SUMS.txt` 完全一致。
3. 打开客户端，点击“开始自动配置”。客户端会依次完成：检查电脑、准备 WSL、安装 Ubuntu 24.04、在 WSL 内安装 Docker Engine 与 Compose、部署 PostgreSQL/Redis/Sub2API，并验证本机网页。
4. Windows 弹出管理员确认时选择允许。若界面要求重启 Windows，请正常重启并再次打开客户端；它会从最后一个已经验证的步骤继续，不需要重新配置。
5. 看到 Sub2API 原管理网页后，使用你自己的合法账号登录或添加至少一个可用上游账号。这是客户端不能代替用户完成的业务授权步骤，客户端不会读取或保存账号密码。
6. 回到客户端继续自动配置。环境、容器、管理页和账号池全部通过后，状态才会变成“可以使用”。以后只打开 Sub2API Desktop 即可保持 WSL 与服务运行，不需要另外保留 WSL 终端窗口。

自动配置只执行随版本发布的固定 action ID、固定软件包和固定官方 URL。脚本运行前会校验 SHA-256，配置进度以原子 journal 保存。安装中点击关闭时，客户端会等当前固定步骤完成、复查并保存后自动退出；重新打开会从已验证位置继续。WSL 变更动作还有排他锁，因此异常退出、WSL 重启或短暂断网也不会让两次安装并发，更不会覆盖已有项目或删除 Docker 数据。

### 软件无法替你绕过的条件

没有任何客户端能保证在所有外部条件下安装成功。以下情况需要用户先完成界面给出的唯一下一步：

- 拒绝 UAC：重新开始该步骤并允许管理员操作。
- BIOS/UEFI 关闭虚拟化：按电脑厂商说明开启虚拟化后再继续。
- Windows 要求重启：完成重启并重新打开客户端。
- 磁盘不足：清理空间后重试。
- Microsoft、Docker、GitHub、代理或上游暂时不可达：恢复网络或等待外部服务恢复后重试。
- 没有可用上游账号、账号限流或额度不足：在 Sub2API 原网页处理账号池。

遇到这些情况时，客户端不会假装成功，也不会破坏已完成步骤；错误卡会显示阻断位置、可重试状态和下一步。

首次安装默认优先直连。若官方站点直连失败且 Windows 本机配置的 Clash Mixed 端口可达，客户端会自动保存并改用 Clash：mirrored WSL 使用 loopback，NAT WSL 只在经过验证的本机 WSL/Hyper-V 私网接口上建立临时桥，桥接目标固定为 Windows `127.0.0.1`。`apt`/`curl` 仅使用当前安装步骤的显式临时代理；端口不可达或 DNS、TCP、TLS、Docker Registry、GitHub 校验失败时会以稳定错误码暂停并保留进度，不会跳过 TLS 校验。

客户端用 `settings.json` 与 `settings.json.bak` 两代原子保存设置。主文件损坏时会自动使用有效备份；两代都损坏时只允许自检和导出维修包，不会用默认设置去启动、修改或恢复 WSL/容器。托管 Ubuntu 的 Docker 代理只修改带 `# SUB2API_DESKTOP_DOCKER_PROXY_V1` 标记的 `90-sub2api-desktop-proxy.conf`，节点、端口或 WSL 网关变化后会重新核验；同名文件不属于客户端时绝不覆盖。

## 已有 WSL / Sub2API 部署

从旧版本升级时，设置会迁移到 `existing-wsl` 模式。客户端不会自动接管已有发行版、非空项目或数据库，也不会把它替换成托管 Ubuntu 24.04。

1. 打开“控制中心 > 设置”，确认 WSL 发行版、项目目录、本机服务地址和网络模式。
2. 默认项目目录是 `~/sub2api-deploy`，默认本机服务地址是 `http://127.0.0.1:8080/admin/ops`。
3. 运行“快速自检”，确认 Docker、PostgreSQL、Redis、Sub2API 和本机端口。
4. 只有在状态卡明确提示时才执行“启动 / 恢复链路”。客户端不会运行 `docker compose down`、`down -v` 或删除数据卷。

非空目录不会被自动配置器覆盖。如果目录属于其他项目，客户端会停止并报告 `existing-project-not-managed`，由用户在高级设置中选择正确项目。

## Codex / CC Switch 地址

Sub2API 直接 API 地址是：

```text
http://127.0.0.1:8080
```

0.6.0 的新安装默认还开启一个只绑定本机的对话观察入口：

```text
http://127.0.0.1:18080
```

它把请求流式转发到 Sub2API，不缓存提示词或回复正文。保持客户端运行，在 Sub2API 原网页的 API 密钥页点击 Codex 的“导入到 CCS”即可：客户端先完整验证 `ccswitch:` 链接及其来源，确认观察入口确实在监听后，只在内存中把 Codex API endpoint 自动改为 `127.0.0.1:18080` 再交给 CC Switch。管理主页和用量查询仍使用 `8080`，API Key 不变；客户端不会读取或修改 CC Switch 私有存储。观察端口可在客户端高级设置中修改。

0.6.0 以前导入的 Codex 配置仍指向 `8080`，升级后需要保持观察入口开启，并从 Sub2API 原网页重新导入一次。继续使用 `127.0.0.1:8080` 也能正常调用 Sub2API；此时客户端只能结合健康检查与聚合指标判断“最可能原因”，无法取得那一次请求的精确状态类别，并会在报告中标记证据缺失。旧设置迁移时观察入口默认关闭，避免静默改变现有 CC Switch 行为；先在设置中开启，再重新导入。

## 对话失败时怎么看原因

Codex 出现 400、401、403、404、405、413、422、429、500、503、超时或无法连接时：

1. 保持客户端打开，进入“自检”。
2. 点击“对话失败自检”。该检测不会发送真实或付费模型请求。
3. 查看结果卡。客户端会把主要原因分到 Windows/WSL、Docker/Compose、PostgreSQL、Redis、Sub2API 本机服务、API 凭据/请求地址、账号池、代理网络、上游供应商或“证据不足”。
4. 只执行卡片提供的固定维修动作。HTTP 503 不等于 WSL 或 Docker 损坏；如果本机服务健康而账号池或上游指标异常，客户端不会自动重启运行环境。

完整自检会额外验证官方 GitHub Release、Docker 镜像标签/摘要/OCI revision 和本机镜像锁；快速自检适合日常检查。诊断只读调用聚合接口，不会发送模型请求。

## 导出给新 AI 的维修包

完成对话失败自检后，点击“导出 AI 维修包”。客户端会复验维修包并在 Downloads 创建一个 `Sub2API-Desktop-Support-<时间戳>.zip`，然后在资源管理器中选中它。ZIP 内只有：

```text
snapshot.json   唯一权威的结构化故障快照
report.md       给用户和 AI 阅读的说明
manifest.json   两个载荷文件的 SHA-256 清单
```

直接把这个 ZIP 上传到新的 AI 对话，并让 AI 先读取 `snapshot.json`；报告内已经写明 GitHub 仓库地址。不需要手动压缩，也不需要提供本次聊天或任何旧聊天记录。新 AI 可以从精确客户端 commit/tag、setup journal、故障代码、置信度、缺失证据和允许的固定 action ID 判断下一步；报告本身不能执行 shell 命令，也不能让 AI 绕过客户端确认。

维修包固定为 `privacyLevel=metadata-only`，不包含聊天记录、提示词、回复正文、API Key、Token、Cookie、密码、连接串、登录会话、账号详情、邮件、用户 ID、原始错误正文、原始请求 ID、用户目录或原始容器日志。请求 ID 最多以不可逆哈希出现。上传前仍建议查看 `report.md`；不要额外上传含密钥的截图或 `.env`。

详细 AI 交接规则见 [AI_HANDOFF.md](https://github.com/Ararataki-number-one/sub2api-desktop/blob/main/docs/AI_HANDOFF.md)，支持说明见 [SUPPORT.md](https://github.com/Ararataki-number-one/sub2api-desktop/blob/main/SUPPORT.md)，隐私边界见 [SECURITY.md](https://github.com/Ararataki-number-one/sub2api-desktop/blob/main/SECURITY.md)。Share ZIP 也包含这三份文件的本地副本。

## 页面空白时怎么恢复

先看顶部工具栏是否还在：

- 工具栏仍在，只有下面的 Sub2API 网页空白：使用页面上的“恢复页面（保留登录）”或工具栏刷新。客户端也会在确认网页没有真正渲染后自动限次恢复。
- 整个窗口都是空白，连工具栏也没有：按一次 `Alt` 显示应用菜单，然后选择“重新加载客户端界面”；也可以从菜单选择“恢复 Sub2API 页面（保留登录）”。

没有明确加载错误时，0.6.3 会先给网页至少 30 秒不中断的前端挂载时间。确认仍然空白后，恢复会依次尝试前端路由轻推、单次忽略缓存刷新，最后用同一登录会话重建网页视图；自动恢复不再清理 HTTP Cache、CacheStorage 或 Service Worker。它不会清除 Cookie、localStorage 或 IndexedDB，不会退出登录，也不会修改账号、数据库或配置。页面恢复不会重启 WSL、Docker、PostgreSQL、Redis 或 Sub2API。

0.6.3 会在可运行的预热视图中等待 Vue 管理页挂载；只要 `#app` 已产生前端元素，就立即显示，即使可选资源仍在加载。由 Chromium 按各页面自身适用 CSP 判定可以加载的外部 HTTPS 资源不再被无条件拦截；Clash 模式下它们走设置中的 Mixed 端口，本机 Sub2API 请求仍保持直连。修改网络模式或端口只会重新加载网页会话，不会清除登录、重建容器或修改数据库。

如果自动和手动恢复都没有成功，使用恢复卡中的“重新只读检测”与“导出 AI 维修包”。Sub2API 服务不可用、断网、系统或显卡驱动故障仍可能需要按自检结果另行处理，因此页面恢复不能保证解决所有空白情况。

## 代理节点

默认直连不需要 Clash。需要代理时，在 Windows 安装并运行 Clash Verge/Clash Verge Rev，然后在客户端高级设置中选择 Clash 模式并填写 Mixed 端口。客户端会在 WSL 内准备 `socat` 中转。

Mixed 端口不变时，可以切换台湾、日本、美国或其他可用节点。国家只用于显示；国家变化或查询失败不会重建容器。Mixed 端口变化时，修改设置并重新检测。客户端不会自动创建代理订阅，也不能保证第三方节点可用。

## Sub2API 更新与备份

“检查并更新 Sub2API”只接受已验证候选：官方稳定 GitHub tag/commit、同版本 Docker tag、唯一 `linux/amd64` manifest、config digest 和 OCI version/revision/source 必须全部一致。客户端不跟随 `latest`。

确认更新后，客户端先拉取并复验固定 `tag@sha256:<digest>`，再创建 PostgreSQL 与配置快照，最后只切换 `sub2api` 应用容器。PostgreSQL、Redis、网络和数据卷保持不变。备份失败不会停止当前服务；切换失败会恢复旧镜像锁并尝试启动旧容器。数据库恢复始终需要用户选择安全快照并再次确认。

桌面客户端自身自动更新仍关闭。获取新版本时，从本仓库 GitHub Releases 手动下载并核对 `SHA256SUMS.txt` 与 `BUILD-INFO.txt`；后者应写明公开仓库、精确 commit、tag、Release URL 和源码 URL。

## 上游链接

- Sub2API 官方上游：<https://github.com/Wei-Shaw/sub2api>
- Sub2API LGPL-3.0 许可证：<https://github.com/Wei-Shaw/sub2api/blob/main/LICENSE>
- Microsoft WSL：<https://learn.microsoft.com/windows/wsl/install>
- Docker Engine：<https://docs.docker.com/engine/install/>
- Clash Verge Rev：<https://github.com/clash-verge-rev/clash-verge-rev>
- CC Switch：<https://github.com/farion1231/cc-switch>
