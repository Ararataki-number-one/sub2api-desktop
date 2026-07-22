import type { RemediationActionId } from "./remediation-policy.js";
import type { FaultLayer } from "./types.js";

export interface SetupFailurePresentation {
  code: string;
  layer: FaultLayer;
  titleZh: string;
  messageZh: string;
  nextStepZh: string;
  retryable: boolean;
  requiresReboot: boolean;
  remediationActionIds: readonly RemediationActionId[];
}

type SetupFailureDefinition = Omit<SetupFailurePresentation, "code" | "retryable" | "requiresReboot"> & {
  retryable: boolean;
  requiresReboot?: boolean;
};

const diagnosticActions = Object.freeze(["run-full-self-check", "export-support-bundle"] as const);
const wslActions = Object.freeze(["repair-wsl", "run-full-self-check", "export-support-bundle"] as const);
const networkActions = Object.freeze(["retest-proxy", "switch-network-mode", "run-full-self-check", "export-support-bundle"] as const);
const dockerActions = Object.freeze(["restart-docker-engine", "run-full-self-check", "export-support-bundle"] as const);
const serviceActions = Object.freeze(["restart-sub2api", "run-full-self-check", "export-support-bundle"] as const);

const definition = (
  layer: FaultLayer,
  titleZh: string,
  messageZh: string,
  nextStepZh: string,
  retryable: boolean,
  remediationActionIds: readonly RemediationActionId[],
  requiresReboot = false,
): SetupFailureDefinition => Object.freeze({
  layer,
  titleZh,
  messageZh,
  nextStepZh,
  retryable,
  requiresReboot,
  remediationActionIds,
});

/** Fixed setup failures that may be shown to a novice or included as metadata. */
export const SETUP_FAILURE_CODEBOOK = Object.freeze({
  "settings-generations-unavailable": definition("desktop", "客户端设置文件已损坏", "主设置和安全备份都无法通过校验，客户端已切换为只读保护状态。", "请先导出维修包；修复或恢复设置文件后重启客户端，客户端不会在此状态下接管 WSL 或部署服务。", false, diagnosticActions),
  "docker-engine-required": definition("docker", "Docker 尚未准备完成", "配置镜像下载网络前，Docker Engine 还没有完成安装。", "请继续或重试自动配置；客户端会先完成 Docker 安装再配置网络。", true, dockerActions),
  "docker-proxy-config-conflict": definition("docker", "发现不属于客户端的 Docker 代理配置", "客户端专用的 Docker 代理配置位置已有其他文件，客户端不会覆盖它。", "请导出维修包，由 AI 核对该文件来源后再处理。", false, diagnosticActions),
  "docker-proxy-config-write-failed": definition("docker", "无法保存 Docker 代理配置", "客户端未能原子写入自己的 Docker 代理配置，原有配置保持不变。", "请检查系统盘空间和 WSL 文件系统状态后重试；如仍失败请导出维修包。", true, dockerActions),
  "docker-proxy-apply-failed": definition("docker", "Docker 代理配置未能生效", "Docker 重新加载代理配置后未通过健康检查，客户端已尝试恢复原配置。", "请运行完整自检并重试；当前 Sub2API 数据不会被删除。", true, dockerActions),
  "docker-proxy-rollback-failed": definition("docker", "Docker 代理配置恢复失败", "自动代理切换失败后，客户端无法确认 Docker 已恢复到原来的网络配置。", "请停止重复配置并导出维修包，由 AI 根据报告核对客户端专属配置。", false, diagnosticActions),
  "setup-runtime-error": definition("desktop", "自动配置暂时无法继续", "客户端没有完成这次自动配置。", "请重新运行自动配置；如果仍失败，请导出维修包。", true, diagnosticActions),
  "setup-component-unavailable": definition("desktop", "自动配置组件未就绪", "客户端的自动配置组件没有正常载入。", "请重启客户端后重试；如果仍失败，请导出维修包。", true, diagnosticActions),
  "setup-operation-busy": definition("desktop", "正在执行其他操作", "客户端正在处理另一项管理操作。", "请等待当前操作结束后再试。", true, diagnosticActions),
  "setup-action-busy": definition("windows-wsl", "Ubuntu 配置仍在运行", "上一次自动配置步骤仍在发行版内执行。为避免同时修改系统，本次操作已安全停止。", "请等待片刻后点击继续配置，并避免同时打开多个客户端；如果反复出现，请导出维修包。", true, diagnosticActions),
  "setup-lock-unavailable": definition("windows-wsl", "Ubuntu 安全配置锁不可用", "客户端无法验证或取得发行版内的安全配置锁，因此没有继续修改系统。", "请不要手动删除锁文件；先运行完整自检并导出维修包，由 AI 核对锁路径和发行版状态。", false, diagnosticActions),
  "setup-safe-mode-blocked": definition("desktop", "安全测试模式已阻止操作", "当前是只读安全测试模式，不能执行自动配置。", "请使用正式客户端重新运行自动配置。", false, diagnosticActions),
  "setup-journal-corrupt": definition("desktop", "自动配置进度记录已损坏", "客户端已隔离损坏的进度记录，并重新检查当前环境。", "请点击继续配置；原有 WSL、容器和数据不会因此被删除。", true, diagnosticActions),
  "setup-journal-busy": definition("desktop", "自动配置正在运行", "另一个客户端进程正在使用自动配置进度。", "请关闭重复打开的客户端窗口，然后重试。", true, diagnosticActions),
  "setup-target-does-not-match-existing-journal": definition("desktop", "配置目标已经改变", "当前选择与上次未完成的自动配置目标不一致。", "请恢复原来的配置目标，或导出维修包后再处理。", false, diagnosticActions),
  "setup-step-limit-exceeded": definition("desktop", "自动配置未能稳定完成", "客户端多次复查后仍无法确认环境已经就绪。", "请运行完整自检并导出维修包。", true, diagnosticActions),
  "setup-step-not-implemented": definition("desktop", "客户端版本不完整", "当前客户端缺少所需的自动配置步骤。", "请安装完整的官方发布包，或导出维修包。", false, diagnosticActions),
  "setup-runtime-integrity-failed": definition("desktop", "安装组件校验失败", "客户端内置的安装组件未通过完整性校验。", "请重新下载客户端发布包，不要继续使用当前文件。", false, diagnosticActions),
  "setup-runtime-digest-invalid": definition("desktop", "安装组件校验信息无效", "客户端无法验证内置安装组件。", "请重新下载客户端发布包。", false, diagnosticActions),
  "setup-runtime-script-invalid": definition("desktop", "安装组件不可用", "客户端内置的安装组件格式不正确。", "请重新下载客户端发布包。", false, diagnosticActions),
  "setup-network-context-provider-required": definition("desktop", "网络配置组件不完整", "客户端没有载入首次安装所需的网络配置组件。", "请重新下载完整客户端，并导出维修包。", false, diagnosticActions),
  "setup-network-context-unavailable": definition("windows-network", "无法建立安装网络", "客户端无法为 WSL 建立经过验证的网络连接。", "请运行完整自检并导出维修包后重试。", true, networkActions),
  "setup-network-mode-persist-failed": definition("desktop", "无法保存安装网络模式", "客户端已经安全切换到 Clash，但没有保存新的网络模式。", "请点击继续配置；客户端会先重新检测当前状态。", true, diagnosticActions),
  "invalid-network-context": definition("desktop", "安装网络参数校验失败", "内置安装组件拒绝了不符合安全规则的网络参数。", "请更新或重新下载客户端，不要手动绕过校验。", false, diagnosticActions),
  "unsupported-windows": definition("windows-wsl", "Windows 版本不受支持", "这台电脑的 Windows 版本或架构不满足自动配置要求。", "请先更新到受支持的 64 位 Windows 版本。", false, wslActions),
  "unsupported-windows-architecture": definition("windows-wsl", "电脑架构不受支持", "当前版本只支持已验证的 64 位 Windows 环境。", "请在受支持的电脑上安装客户端。", false, wslActions),
  "unsupported-architecture": definition("windows-wsl", "电脑架构不受支持", "当前版本只支持已验证的 64 位 Windows 环境。", "请在受支持的电脑上安装客户端。", false, wslActions),
  "firmware-virtualization-disabled": definition("windows-wsl", "硬件虚拟化未开启", "WSL2 需要的 BIOS/UEFI 虚拟化功能没有开启。", "请开启硬件虚拟化后重新启动 Windows，再继续配置。", false, wslActions, true),
  "slat-unavailable": definition("windows-wsl", "电脑不支持所需虚拟化功能", "系统没有检测到 WSL2 所需的二级地址转换能力。", "请确认硬件支持情况，或更换受支持的电脑。", false, wslActions),
  "slat-not-supported": definition("windows-wsl", "电脑不支持所需虚拟化功能", "系统没有检测到 WSL2 所需的二级地址转换能力。", "请确认硬件支持情况，或更换受支持的电脑。", false, wslActions),
  "hypervisor-unavailable": definition("windows-wsl", "Windows 虚拟机平台未运行", "系统暂时不能启动 WSL2 所需的虚拟机平台。", "请完成 Windows 功能配置并重启电脑。", true, wslActions, true),
  "windows-hypervisor-not-running": definition("windows-wsl", "Windows 虚拟机平台未运行", "系统暂时不能启动 WSL2 所需的虚拟机平台。", "请完成 Windows 功能配置并重启电脑。", true, wslActions, true),
  "windows-virtualization-status-unavailable": definition("windows-wsl", "无法确认硬件虚拟化状态", "Windows 没有提供可靠的虚拟化能力检测结果。", "请运行完整自检并确认 BIOS/UEFI 虚拟化设置。", false, diagnosticActions),
  "windows-restart-required": definition("windows-wsl", "需要重启 Windows", "Windows 功能已经配置，但必须重启后才能继续。", "请重启电脑；再次打开客户端后会自动继续。", true, wslActions, true),
  "uac-cancelled": definition("windows-wsl", "管理员授权已取消", "Windows 没有允许客户端完成所需的系统配置。", "请重新运行，并在管理员授权窗口中选择允许。", true, wslActions),
  "windows-action-timeout": definition("windows-wsl", "Windows 配置等待超时", "Windows 没有在限定时间内完成系统配置。", "请确认系统更新没有卡住，然后重试。", true, wslActions),
  "windows-action-failed": definition("windows-wsl", "Windows 配置失败", "Windows 没有完成 WSL 所需的系统配置。", "请运行完整自检，并按检测结果重试。", true, wslActions),
  "windows-policy-blocked": definition("windows-wsl", "Windows 策略阻止了配置", "系统或单位管理策略不允许客户端完成所需配置。", "请联系这台电脑的管理员，并导出维修包。", false, diagnosticActions),
  "wsl-update-failed": definition("windows-wsl", "WSL 更新失败", "Windows 无法完成 WSL 运行时更新。", "请检查网络和 Windows 更新服务后重试。", true, wslActions),
  "wsl-update-timeout": definition("windows-wsl", "WSL 更新超时", "WSL 运行时更新没有在限定时间内完成。", "请检查网络后重试；当前进度会保留。", true, wslActions),
  "wsl-runtime-update-incomplete": definition("windows-wsl", "WSL 更新尚未完成", "更新操作结束后，客户端复查发现 WSL 运行时仍未就绪。", "请检查网络和 Windows 更新状态后重试。", true, wslActions),
  "wsl-runtime-not-ready": definition("windows-wsl", "WSL 运行时未就绪", "Windows 功能已经存在，但 WSL 运行时还不能正常工作。", "请运行 WSL 修复后重试。", true, wslActions),
  "wsl-version-unsupported": definition("windows-wsl", "WSL 版本过旧", "当前 WSL 运行时版本不满足客户端要求。", "请允许客户端更新 WSL 后继续。", true, wslActions),
  "insufficient-system-drive-space": definition("windows-wsl", "Windows 系统盘空间不足", "系统盘没有足够空间安装或更新 WSL。", "请释放系统盘空间后重试。", true, diagnosticActions),
  "insufficient-user-data-space": definition("desktop", "客户端数据盘空间不足", "客户端数据目录所在磁盘没有足够空间。", "请释放磁盘空间后重试。", true, diagnosticActions),
  "system-drive-space-unavailable": definition("windows-wsl", "无法读取系统盘空间", "Windows 没有返回可靠的系统盘剩余空间。", "请运行完整自检后重试。", true, diagnosticActions),
  "system-drive-space-insufficient": definition("windows-wsl", "Windows 系统盘空间不足", "系统盘没有足够空间安装或更新 WSL。", "请释放系统盘空间后重试。", true, diagnosticActions),
  "userdata-drive-space-unavailable": definition("desktop", "无法读取客户端数据盘空间", "Windows 没有返回可靠的客户端数据盘剩余空间。", "请运行完整自检后重试。", true, diagnosticActions),
  "userdata-drive-space-insufficient": definition("desktop", "客户端数据盘空间不足", "客户端数据目录所在磁盘没有足够空间。", "请释放磁盘空间后重试。", true, diagnosticActions),
  "existing-managed-distro-not-owned": definition("windows-wsl", "发现同名的现有 Ubuntu", "客户端不能确认这个同名发行版由自己创建，因此不会接管或修改它。", "请保留现场并导出维修包，由 AI 根据报告给出安全处理方案。", false, diagnosticActions),
  "existing-project-not-managed": definition("desktop", "发现现有项目文件", "目标目录中已有不属于本客户端的内容，客户端已停止以避免覆盖。", "请导出维修包并确认这些文件的来源。", false, diagnosticActions),
  "managed-distro-list-unavailable": definition("windows-wsl", "无法读取 WSL 发行版", "Windows 暂时无法提供可靠的 WSL 发行版列表。", "请运行完整自检后重试。", true, wslActions),
  "managed-distro-registration-ambiguous": definition("windows-wsl", "发现重复的 WSL 注册信息", "同名发行版对应多条注册记录，客户端不会猜测应该使用哪一个。", "请导出维修包，由 AI 根据脱敏证据协助处理。", false, diagnosticActions),
  "managed-distro-registration-missing": definition("windows-wsl", "WSL 注册信息缺失", "发行版名称存在，但 Windows 注册信息不完整。", "请导出维修包后再处理，客户端不会自动接管。", false, diagnosticActions),
  "managed-distro-registration-mismatch": definition("windows-wsl", "WSL 身份校验不一致", "发行版的 Windows 注册身份与客户端记录不一致。", "请导出维修包；客户端不会修改这个发行版。", false, diagnosticActions),
  "managed-distro-registration-unavailable": definition("windows-wsl", "无法核对 WSL 身份", "客户端暂时无法读取可靠的 Windows 注册信息。", "请运行完整自检后重试。", true, wslActions),
  "managed-distro-install-race-detected": definition("windows-wsl", "安装期间出现同名发行版", "自动安装过程中检测到外部创建的同名发行版，客户端已停止。", "请导出维修包并确认发行版来源。", false, diagnosticActions),
  "managed-distro-ownership-marker-conflict": definition("windows-wsl", "Ubuntu 所有权标记冲突", "发行版内的客户端所有权标记属于另一份安装。", "请导出维修包；客户端不会接管或删除它。", false, diagnosticActions),
  "managed-distro-ownership-marker-invalid": definition("windows-wsl", "Ubuntu 所有权标记无效", "发行版内的所有权标记格式不正确。", "请导出维修包；客户端不会继续写入。", false, diagnosticActions),
  "managed-distro-ownership-marker-mismatch": definition("windows-wsl", "Ubuntu 所有权校验不一致", "客户端记录与发行版内的所有权标记不一致。", "请导出维修包；客户端不会继续写入。", false, diagnosticActions),
  "managed-distro-ownership-marker-missing": definition("windows-wsl", "Ubuntu 所有权标记缺失", "客户端无法证明这个发行版由自己创建。", "请导出维修包；客户端不会接管它。", false, diagnosticActions),
  "managed-distro-ownership-check-unavailable": definition("windows-wsl", "暂时无法核对 Ubuntu 所有权", "客户端无法完成发行版身份核对。", "请运行完整自检后重试。", true, wslActions),
  "managed-distro-ownership-marker-write-failed": definition("windows-wsl", "无法写入 Ubuntu 所有权标记", "新发行版已经安装，但安全所有权标记写入失败。", "请导出维修包；客户端会保留现场，不会继续部署。", false, diagnosticActions),
  "managed-distro-ownership-persist-failed": definition("desktop", "无法保存 Ubuntu 所有权", "客户端无法安全保存发行版身份记录。", "请检查客户端数据目录是否可写，然后重试。", true, diagnosticActions),
  "managed-distro-claim-clear-failed": definition("desktop", "无法清理未完成的安装记录", "客户端无法安全清理一次未完成的发行版认领记录。", "请重启客户端并导出维修包。", false, diagnosticActions),
  "managed-distro-install-not-observed": definition("windows-wsl", "没有检测到新安装的 Ubuntu", "Windows 安装操作结束后，客户端仍未发现目标发行版。", "请运行完整自检后重试。", true, wslActions),
  "distro-restart-failed": definition("wsl", "Ubuntu 重新载入失败", "WSL 没有成功重新载入客户端管理的 Ubuntu。", "请运行 WSL 修复后继续。", true, wslActions),
  "linux-user-unavailable": definition("wsl", "Ubuntu 用户初始化失败", "客户端无法确认 Ubuntu 中的普通用户已经就绪。", "请运行完整自检并重试。", true, wslActions),
  "ambiguous-linux-users": definition("wsl", "Ubuntu 用户状态不明确", "发行版中存在多个可能的管理用户，客户端不会自动选择。", "请导出维修包，由 AI 根据脱敏证据协助处理。", false, diagnosticActions),
  "apt-update-failed": definition("windows-network", "Ubuntu 软件源更新失败", "Ubuntu 无法从软件源获取安装信息。", "请检查网络或 Clash 连接后重试。", true, networkActions),
  "base-package-install-failed": definition("wsl", "基础工具安装失败", "Ubuntu 没有完成所需基础工具的安装。", "请检查网络后重试。", true, networkActions),
  "docker-key-download-failed": definition("windows-network", "Docker 校验密钥下载失败", "客户端无法从 Docker 官方站点下载校验密钥。", "请检查网络或 Clash 连接后重试。", true, networkActions),
  "docker-key-fingerprint-mismatch": definition("docker", "Docker 校验密钥不匹配", "下载到的 Docker 校验密钥与客户端预期不一致。", "请停止重试并导出维修包。", false, diagnosticActions),
  "docker-repo-update-failed": definition("windows-network", "Docker 软件源访问失败", "Ubuntu 无法读取 Docker 官方软件源。", "请检查网络或 Clash 连接后重试。", true, networkActions),
  "docker-package-install-failed": definition("docker", "Docker 安装失败", "Docker Engine 安装失败。", "请运行完整自检后重试。", true, dockerActions),
  "docker-start-failed": definition("docker", "Docker 启动失败", "Docker Engine 没有正常启动。", "请运行 Docker 修复后继续。", true, dockerActions),
  "docker-healthcheck-failed": definition("docker", "Docker 自检失败", "Docker Engine 已启动，但还不能正常执行容器操作。", "请运行 Docker 修复后继续。", true, dockerActions),
  "docker-group-missing": definition("docker", "Docker 权限组缺失", "Ubuntu 中没有完成 Docker 用户权限配置。", "请重新运行自动配置。", true, dockerActions),
  "official-network-unreachable": definition("windows-network", "无法访问官方服务", "客户端无法连接 GitHub 或 Docker 官方服务。", "请检查网络或 Clash 连接后重试；当前服务和进度不会被重建。", true, networkActions),
  "network-dns-failed": definition("windows-network", "网络域名解析失败", "当前网络无法解析安装所需的官方域名。", "请检查系统网络或 Clash 后重试。", true, networkActions),
  "network-tcp-failed": definition("windows-network", "网络连接失败", "当前网络无法连接安装所需的官方服务端口。", "请检查系统网络或 Clash 后重试。", true, networkActions),
  "network-tls-failed": definition("windows-network", "安全连接校验失败", "官方服务的 TLS 证书校验没有通过，客户端不会绕过安全检查。", "请检查系统时间、代理或企业网络证书后重试。", true, networkActions),
  "network-proxy-port-unreachable": definition("proxy-network", "Clash 端口不可用", "客户端无法连接配置的 Clash Mixed 端口。", "请启动 Clash 或在客户端设置中更新端口。", true, networkActions),
  "network-proxy-handshake-failed": definition("proxy-network", "Clash 代理连接失败", "本机代理端口可以连接，但没有完成代理握手。", "请确认端口类型是 Mixed，并重新检测。", true, networkActions),
  "network-wsl-topology-unavailable": definition("windows-network", "无法识别 WSL 网络", "客户端暂时无法确认 Windows 与 WSL 之间的安全连接方式。", "请运行完整自检后重试。", true, networkActions),
  "network-wsl-topology-unsupported": definition("windows-network", "WSL 网络模式不受支持", "当前 WSL 网络模式无法使用客户端内置的代理桥。", "请运行完整自检并导出维修包。", true, networkActions),
  "network-wsl-gateway-invalid": definition("windows-network", "WSL 网关校验失败", "客户端无法验证 Windows 与 WSL 之间的网关地址。", "请重新检测网络；客户端不会连接未经验证的地址。", true, networkActions),
  "network-wsl-interface-unverified": definition("windows-network", "WSL 网络接口无法验证", "客户端无法确认代理桥绑定的是本机 WSL 私有接口。", "请重新检测网络；客户端不会放宽绑定范围。", true, networkActions),
  "network-relay-port-in-use": definition("proxy-local", "代理桥端口已被占用", "客户端需要的本机代理桥端口正在被其他程序使用。", "请关闭占用该端口的程序后重试。", true, networkActions),
  "network-relay-start-failed": definition("proxy-local", "代理桥启动失败", "客户端没有成功建立 Windows 到 WSL 的本机代理桥。", "请运行完整自检后重试。", true, networkActions),
  "network-docker-registry-unreachable": definition("windows-network", "无法连接 Docker 官方仓库", "客户端无法访问安装或更新所需的 Docker Registry。", "请检查网络或 Clash 后重试。", true, networkActions),
  "network-github-unreachable": definition("windows-network", "无法连接 GitHub", "客户端无法访问 Sub2API 官方发布来源。", "请检查网络或 Clash 后重试。", true, networkActions),
  "network-dns-unavailable": definition("windows-network", "网络域名解析失败", "当前网络无法解析安装所需的官方域名。", "请检查系统网络或 Clash 后重试。", true, networkActions),
  "network-tcp-unavailable": definition("windows-network", "网络连接失败", "当前网络无法连接安装所需的官方服务端口。", "请检查系统网络或 Clash 后重试。", true, networkActions),
  "network-tls-invalid": definition("windows-network", "安全连接校验失败", "官方服务的 TLS 证书校验没有通过，客户端不会绕过安全检查。", "请检查系统时间、代理或企业网络证书后再处理。", false, diagnosticActions),
  "proxy-port-unavailable": definition("proxy-network", "Clash 端口不可用", "客户端无法连接配置的 Clash Mixed 端口。", "请启动 Clash 或在客户端设置中更新端口。", true, networkActions),
  "sub2api-provision-failed": definition("sub2api-service", "Sub2API 部署失败", "客户端没有完成 Sub2API 服务部署。", "请运行完整自检后重试。", true, serviceActions),
  "environment-inspection-failed": definition("desktop", "环境检查失败", "客户端暂时无法读取完整的系统状态。", "请重新检测；如果仍失败，请导出维修包。", true, diagnosticActions),
} as const satisfies Readonly<Record<string, SetupFailureDefinition>>);

const CODE_PATTERN = /^[a-z][a-z0-9-]{1,63}$/;

function patternDefinition(code: string): SetupFailureDefinition | null {
  if (code.endsWith("-postcondition-failed")) {
    if (code.startsWith("docker-") || code.startsWith("start-and-verify-docker-")) {
      return definition("docker", "Docker 配置尚未生效", "客户端执行了配置，但复查时仍未达到可用状态。", "请运行完整自检后重试。", true, dockerActions);
    }
    if (code.startsWith("verify-network-")) {
      return definition("windows-network", "网络复查未通过", "客户端执行网络配置后仍无法访问所需官方服务。", "请检查网络或 Clash 后重试。", true, networkActions);
    }
    if (code.startsWith("provision-sub2api-") || code.startsWith("verify-services-")) {
      return definition("sub2api-service", "Sub2API 复查未通过", "部署操作结束后，Sub2API 服务仍未达到可用状态。", "请运行完整自检后重试。", true, serviceActions);
    }
    return definition("wsl", "自动配置尚未生效", "客户端执行了当前步骤，但复查时仍未达到所需状态。", "请重新运行自动配置；如果仍失败，请导出维修包。", true, wslActions);
  }
  if (/^managed-distro-(?:ownership|registration|pending|postclaim|postinstall)-/.test(code)) {
    return definition("windows-wsl", "Ubuntu 身份检查失败", "客户端无法安全确认受管 Ubuntu 的身份或所有权。", "请导出维修包；客户端不会接管未知发行版。", false, diagnosticActions);
  }
  if (/^(?:wsl|distro|systemd)-/.test(code)) {
    return definition("wsl", "WSL 配置失败", "客户端没有完成 WSL 或 Ubuntu 的当前配置步骤。", "请运行 WSL 修复后重试。", true, wslActions);
  }
  if (/^(?:docker)-/.test(code)) {
    return definition("docker", "Docker 配置失败", "客户端没有完成 Docker 的当前配置步骤。", "请运行 Docker 修复后重试。", true, dockerActions);
  }
  if (/^(?:network|proxy|github|registry|official-network)-/.test(code)) {
    return definition("windows-network", "网络检查失败", "客户端无法访问自动配置所需的官方服务。", "请检查网络或 Clash 后重试。", true, networkActions);
  }
  return null;
}

export function resolveSetupFailure(
  value: unknown,
  overrides: { retryable?: boolean; requiresReboot?: boolean } = {},
): SetupFailurePresentation {
  const candidate = typeof value === "string" && CODE_PATTERN.test(value) ? value : "setup-runtime-error";
  const exact = SETUP_FAILURE_CODEBOOK[candidate as keyof typeof SETUP_FAILURE_CODEBOOK];
  const patterned = exact ? null : patternDefinition(candidate);
  const selected = exact ?? patterned ?? SETUP_FAILURE_CODEBOOK["setup-runtime-error"];
  const code = exact || patterned ? candidate : "setup-runtime-error";
  return Object.freeze({
    code,
    layer: selected.layer,
    titleZh: selected.titleZh,
    messageZh: selected.messageZh,
    nextStepZh: selected.nextStepZh,
    retryable: overrides.retryable ?? selected.retryable,
    requiresReboot: overrides.requiresReboot ?? selected.requiresReboot ?? false,
    remediationActionIds: selected.remediationActionIds,
  });
}

/** Extracts only a known, metadata-safe code. Error messages are never propagated. */
export function setupFailureFromError(error: unknown): SetupFailurePresentation {
  const objectCode = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined;
  const exactMessage = error instanceof Error && CODE_PATTERN.test(error.message) ? error.message : undefined;
  return resolveSetupFailure(objectCode ?? exactMessage ?? "setup-runtime-error");
}
