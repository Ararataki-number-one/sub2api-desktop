# Sub2API Desktop 快速开始

> [!IMPORTANT]
> Sub2API Desktop 是独立的社区客户端，不是 Sub2API 官方项目，也不代表 Sub2API 上游维护者。问题与发行包请在本客户端仓库处理，不要向 Sub2API 上游请求本客户端支持。

> [!WARNING]
> 0.5.0 是未签名测试构建。目前没有维护者自有的公开 GitHub Release 仓库，桌面更新模块和频道资源未打入生产包，桌面客户端自更新仍未启用。Windows 可能显示 SmartScreen，SHA-256 也不能替代 Authenticode 发布者签名。

客户端管理并显示本机 Sub2API 部署，也可以在 WSL2 与 Docker Engine 已准备好后，从经过 SHA-256 验证的 Sub2API 官方模板创建新部署。0.5.0 会检测环境缺项并按固定白名单提供逐步辅助，但安装包不包含 Sub2API、WSL、Docker、Clash Verge/Clash Verge Rev、CC Switch、`socat` 或容器镜像，也不会替你创建 API 密钥或代理订阅。

## 路径一：已有 Sub2API 部署

这是最短路径。开始前确认：

- Windows 已安装 WSL，目标发行版可以正常进入。
- WSL 中可以运行 `docker info` 和 `docker compose version`。
- Compose 项目已经存在，默认目录是 `~/sub2api-deploy`。
- Compose 至少包含名为 `sub2api` 的服务；默认还使用 `postgres` 和 `redis`。
- Sub2API 已映射本机端口 `8080`。
- 需要代理时，Windows 已安装 Clash Verge 或 Clash Verge Rev，Mixed 端口可用；默认端口是 `7897`，且 WSL 已安装 `socat`。可直连的环境不需要这两项。

操作步骤：

1. 从本仓库的 GitHub Releases 页面下载 `Setup` 安装包或 `Portable` 便携包。日常使用建议选择 `Setup`。
2. 使用 Release 同时提供的 `SHA256SUMS.txt` 校验文件：

   ```powershell
   Get-FileHash .\Sub2API-Desktop-Setup-*.exe -Algorithm SHA256
   ```

3. 当前公开测试包没有 Authenticode 代码签名，Windows 可能显示 SmartScreen。只有在下载来源和 SHA-256 都核对无误后，才考虑在“更多信息”中继续运行；受管设备应遵循组织策略。
4. 启动 Sub2API Desktop。若你的环境不是默认值，打开“控制中心 > 设置”，修改 WSL 发行版、项目目录、Clash 路径和端口。
5. 客户端会安全恢复已有容器和代理中转。工具栏显示服务可用后，原 Sub2API 网页会成为窗口主体。
6. 若提示容器缺失或代理配置不匹配，在“运行状态”中检查详情，再明确点击“启动 / 恢复链路”。该操作不会执行 `docker compose down` 或删除数据卷。

本机 API 地址应优先使用：

```text
http://127.0.0.1:8080
```

某些 Windows 环境会让 `localhost` 优先解析到不可用的 IPv6 回环地址。遇到本机连接超时时，请使用 `127.0.0.1`。

## 路径二：全新 Windows 机器

客户端保持轻量，不捆绑系统运行时。首次设置会检测 WSL2、Linux 发行版、基础工具、Docker、Compose v2、磁盘空间和代理依赖；缺项时只提供固定的官方链接或可见安装步骤。全新机器按以下顺序准备：

1. 按 Microsoft 文档安装 WSL，并安装一个 Linux 发行版：

   ```powershell
   wsl --list --online
   wsl --install -d <DistributionName>
   ```

   重启 Windows 后完成发行版的首次初始化。客户端设置中的发行版名称必须与 `wsl --list --quiet` 完全一致。

2. 按 Docker 官方文档在该 WSL 发行版中安装 Docker Engine。0.5.0 仅支持 WSL 内的 Docker Engine，不支持或测试 Docker Desktop 后端。确认当前用户可以执行：

   ```bash
   docker info
   docker compose version
   ```

3. 安装并启动 Sub2API Desktop，在首次设置中选择发行版、项目目录与网络模式。
4. 项目目录不存在时，选择“从官方模板创建部署”。客户端会下载并校验已验证的 `Wei-Shaw/sub2api v0.1.162` Compose 与环境模板，生成随机数据库、管理员、JWT 与 TOTP 密钥，再用独立 override 锁定内置策略批准的 `weishaw/sub2api:<version>@sha256:<index-digest>` 后创建容器。非空目录不会被覆盖。
5. 直连环境无需额外网络组件。需要代理时，在 Windows 安装并配置 Clash Verge/Clash Verge Rev，并在 WSL 安装 `socat`。Ubuntu/Debian 可以在客户端确认后运行固定的软件包步骤，也可以手动执行：

   ```bash
   sudo apt update
   sudo apt install -y socat
   ```

6. 新部署的管理员密码保存在项目 `.env` 中，可在 WSL 执行 `grep '^ADMIN_PASSWORD=' ~/sub2api-deploy/.env` 查看。不要公开或上传该文件。
7. 可选：安装 CC Switch。客户端只会把 Sub2API 网页发出的 `ccswitch:` 链接交给系统中已经注册该协议的应用；客户端不安装或更新 CC Switch。

环境辅助不会静默修改系统。客户端只允许打开固定白名单中的 Microsoft、Docker 与 Clash 官方 HTTPS 页面，或为 Ubuntu/Debian 生成固定包名的可见 `apt-get` 步骤；执行前会显示管理员权限和重启要求，不接受任意 URL、命令或软件包，也不读取或保存 `sudo` 密码。

## 常见状态

- `找不到 Sub2API 项目或 Compose 文件`：检查 WSL 发行版和项目目录。
- `未找到已有容器`：先确认 Compose 部署完整，再明确执行“启动 / 恢复链路”。
- `Clash 端口未监听`：启动 Clash，检查 Mixed 端口和客户端中的 Clash 路径。
- `代理中转未运行`：确认 WSL 已安装 `socat`，再查看控制中心日志。
- `WSL 服务正常，但 Windows 本机地址不可达`：检查端口 `8080` 的发布方式，并使用 `127.0.0.1`。
- Docker 显示 `unhealthy` 但网页可打开：先查看健康检查的实际输出；代理环境变量可能让旧探针产生假阴性。

## 节点切换与统一诊断

Clash 的 Mixed 端口保持不变时，可以直接切换到台湾、日本、美国或其他可用节点。客户端以独立 HTTPS 探测判断网络是否可达，国家码只用于显示；国家查询失败或国家发生变化都不会触发容器重建。客户端每两分钟只读巡检一次，连续三次失败后才尝试安全恢复。

统一诊断提供快速和完整两种模式。快速模式检查本机运行链路与账号池聚合状态，适合日常排障；完整模式额外验证官方 Release、Docker 镜像和本地镜像锁的一致性。检查按依赖顺序运行，前置能力缺失时会跳过无意义的后续探测，并标出主要故障层。

发生管理、更新、诊断或网页加载错误时，客户端会自动生成脱敏 Markdown 诊断报告并只保留最近 10 份。错误卡点击“导出报告”后，可把 Downloads 中生成的文件直接上传到新的 AI 对话。所有检测都在本机完成；客户端不收集或上传账号详情、聊天内容和原始日志。报告仅包含脱敏设置、预检、状态与退出码、脱敏管理事件、网络探测、镜像锁/验证候选、账号状态聚合计数、5 分钟聚合指标和缺失证据；不包含错误正文、请求或响应正文、聊天记录、账号详情/API 密钥或原始容器日志。

## 更新

“更新”页区分 Sub2API 服务更新与桌面客户端版本状态：

- `检查并更新 Sub2API`：先把 GitHub 最新稳定 tag/commit 与同版本 Docker tag 的 OCI index、唯一 `linux/amd64` manifest、config digest 及 OCI version/revision/source 严格绑定。只有候选完整一致且版本更高时才允许确认；确认后拉取并复验固定的 `tag@sha256:<index-digest>`，备份 PostgreSQL 与配置，再只切换 `sub2api` 应用容器。正在进行的 API 请求可能短暂中断。
- `Sub2API Desktop 自身更新`：0.5.0 不显示检查或下载入口，也不打包未接入的更新模块、频道和公钥资源。获取后续客户端版本时，需要从维护者确认过的发布页手动下载并核对 SHA-256；这仍不能替代 Authenticode 发布者签名。

每周维护报告会解析 GitHub 最新稳定 Release 的精确 tag/commit SHA，并通过 Docker registry manifest inspection 记录当前 digest。报告明确是 `metadata-only`：不会拉取镜像层、运行容器或修改部署。GitHub tag/模板变化或检查失败会触发维护 issue；Docker digest 仅供维护者人工对比，单独变化不会自动告警，也不等于客户端已经更新。

新版可恢复备份包含 `sub2api.dump`、`metadata.tsv`、`SHA256SUMS`、Compose/环境配置，并在本机保留 `sub2api-desktop-backup:<备份ID>` 镜像标签。只有文件校验、PostgreSQL 归档校验和本机镜像都通过时才显示为可恢复。旧版 `sub2api.sql` 备份仅展示，固定为不可恢复；不要把它理解为客户端可以直接恢复的备份。

发布和更新源维护要求见 [PUBLISHING.md](PUBLISHING.md)。第三方项目与许可证说明见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。

## 上游链接

- Sub2API 官方上游：<https://github.com/Wei-Shaw/sub2api>
- Sub2API LGPL-3.0 许可证：<https://github.com/Wei-Shaw/sub2api/blob/main/LICENSE>
- GNU LGPL-3.0：<https://www.gnu.org/licenses/lgpl-3.0.html>
- Microsoft WSL：<https://learn.microsoft.com/windows/wsl/install>
- Docker Engine：<https://docs.docker.com/engine/install/>
- Clash Verge Rev：<https://github.com/clash-verge-rev/clash-verge-rev>
- CC Switch：<https://github.com/farion1231/cc-switch>
