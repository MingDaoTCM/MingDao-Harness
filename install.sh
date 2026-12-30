#!/usr/bin/env bash
# MingDao-Harness 一键安装脚本（三平台通用：Gitee / GitCode / GitHub 内容一致）
# 用法：
#   1) 在仓库目录内：bash install.sh                       —— 就地安装
#   2) 先下载再运行（**推荐**）：
#        curl -fsSL <本平台 tag 的 raw install.sh> -o install.sh && bash install.sh <gitee|gitcode|github>
#      （例：https://raw.githubusercontent.com/MingDaoTCM/MingDao-Harness/v0.13.2/install.sh）
#      —— 自动从指定平台（失败时依次兜底其余平台）获取**该发布 tag** 的源码到 ~/.mingdao/repo 后安装
#      v0.13.2（审计 M-05）：源码默认钉在发布 tag（MINGDAO_DEFAULT_VERSION 见下文），不再取可变的 main；
#        可用 MINGDAO_VERSION=<已发布 tag> 覆盖（如预发验证）。脚本自身也应尽量从 tag raw URL 获取。
#      ⚠ 不要把本脚本直接管进 bash（`curl … | bash`）：curl 失败时右侧读到 EOF 会**以 0 退出**，
#        终端什么都不打印，用户会以为装好了（README「为什么不是 curl | bash」有完整说明）。
#        若确实这样调用了，脚本会在下面检测并明确拒绝（见 STDIN 检查）。
# 功能：检查/自动安装 Node.js（官方源 → Gitee 镜像）→ 安装 mingdao 命令（npm link，或用户目录软链）
set -euo pipefail

# F-M8（v0.6.8）：检测"被管进 bash"的调用方式（stdin 不是终端且不是我们自己的脚本文件）。
# 这类调用在 curl 失败时会静默以 0 退出——与其让用户以为装好了，不如明确拒绝并给正确命令。
if [ ! -t 0 ] && [ "${MINGDAO_INSTALL_ALLOW_PIPE:-}" != "1" ]; then
  echo "[MingDao] 请改用：curl -fsSL <install.sh 地址> -o install.sh && bash install.sh <gitee|gitcode|github>" >&2
  echo "[MingDao] 原因：管道形式下 curl 失败会静默以 0 退出，你会以为装好了。（确需管道调用请设 MINGDAO_INSTALL_ALLOW_PIPE=1）" >&2
  exit 2
fi

GREEN='\033[32m'; YELLOW='\033[33m'; RED='\033[31m'; NC='\033[0m'
info(){ echo -e "${GREEN}[MingDao]${NC} $*"; }
warn(){ echo -e "${YELLOW}[警告]${NC} $*"; }
die(){ echo -e "${RED}[错误]${NC} $*" >&2; exit 1; }

# Windows 环境（Git Bash / MSYS）应改用 PowerShell 安装器
case "$(uname -s 2>/dev/null)" in
  MINGW*|MSYS*|CYGWIN*)
    warn "检测到 Windows 环境，请改用 Windows 安装器："
    echo "    双击 install.bat，或运行："
    echo "    powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1"
    exit 0
    ;;
esac

# 参数：可选的平台名（gitee|gitcode|github）+ --offline（v0.6.0 C4：内网/air-gap 安装）
# 离线模式的两条硬要求：①源码必须已在本地（解压后的离线包内）②不装 Node、不碰 npm。
OFFLINE=0
PLATFORM=""
for _a in "$@"; do
  case "$_a" in
    --offline) OFFLINE=1 ;;
    gitee|gitcode|github) PLATFORM="$_a" ;;
  esac
done
[ "${MINGDAO_OFFLINE:-}" = "1" ] && OFFLINE=1

# 各平台 git 克隆地址与源码包下载地址（|分隔：平台|git|tarball）；%TAG% 在 url_for 里替换为 MINGDAO_VERSION。
# v0.13.2（审计 M-05 / 报告3）：这里**不再出现 main**——克隆用 --branch <tag>，源码包取 tag 归档 URL。
REPO_URLS="
gitee|https://gitee.com/MingDaoTCM/MingDao-harness.git|https://gitee.com/MingDaoTCM/MingDao-harness/repository/archive/%TAG%.tar.gz
gitcode|https://gitcode.com/MingDaoTCM/MingDao-Harness.git|https://gitcode.com/MingDaoTCM/MingDao-Harness/-/archive/%TAG%/MingDao-Harness-%TAG%.tar.gz
github|https://github.com/MingDaoTCM/MingDao-Harness.git|https://github.com/MingDaoTCM/MingDao-Harness/archive/refs/tags/%TAG%.tar.gz
"

url_for(){ printf '%s\n' "$REPO_URLS" | grep "^$1|" | cut -d'|' -f"$2" | sed "s/%TAG%/${MINGDAO_VERSION}/g"; }
is_repo(){ [ -f "$1/package.json" ] && [ -f "$1/src/cli.js" ]; }
REPO_MODE="local"   # local（仓库内就地）| git（克隆）| tarball（源码包，无 .git）

# 获取仓库到 ~/.mingdao/repo（git 优先，没有 git 时下载源码包）——只取钉定的发布 tag。
fetch_repo(){
  local dir="$HOME/.mingdao/repo"
  local tag="$MINGDAO_VERSION"
  if [ -d "$dir/.git" ]; then
    info "检测到已有仓库，切换到固定发布 tag ${tag}…"
    # v0.13.2（审计 M-05）：旧行为是 `git pull --ff-only`，即永远跟着远端默认分支（main）走。
    # 现在只浅取该 tag 的提交再 detached checkout；取不到/切不动就**中止**，绝不继续用未钉版本的旧树。
    if git -C "$dir" fetch --depth 1 --quiet origin "$tag" >/dev/null 2>&1 \
       && git -C "$dir" checkout --quiet --detach FETCH_HEAD >/dev/null 2>&1; then
      REPO_MODE="git"; cd "$dir"
      info "已切换到发布 tag ${tag}（$(git -C "$dir" rev-parse --short HEAD 2>/dev/null || echo '?')）"
      return 0
    fi
    die "已有仓库 ${dir} 无法切换到固定发布 tag ${tag}（本地有未提交改动，或该 tag 不存在/未同步）。已中止安装，不安装未钉版本的源码。可手动处理该仓库后重跑，或删除 ${dir} 让脚本重新获取；也可显式设 MINGDAO_VERSION=<已发布 tag>。"
  fi
  for p in ${PLATFORM:-} gitee gitcode github; do
    local git_url tgz
    git_url="$(url_for "$p" 2)"; tgz="$(url_for "$p" 3)"
    if command -v git >/dev/null 2>&1 && git clone --depth 1 --branch "$tag" --quiet "$git_url" "$dir" 2>/dev/null; then
      REPO_MODE="git"; cd "$dir"; info "已从 $p 克隆仓库（git，tag ${tag}）"; return 0
    fi
    rm -rf "$dir"
    if curl -fsSL -m 120 "$tgz" -o "$TMP_TGZ" 2>/dev/null; then
      mkdir -p "$dir"
      if tar -xzf "$TMP_TGZ" -C "$dir" --strip-components=1 2>/dev/null; then
        rm -f "$TMP_TGZ"
        REPO_MODE="tarball"; cd "$dir"
        info "已从 $p 下载发布 tag ${tag} 的源码包（无 .git；升级请重新运行本安装脚本）"
        return 0
      fi
      rm -rf "$dir"
    fi
    rm -f "$TMP_TGZ"
  done
  die "无法获取发布 tag ${tag} 的源码（git 与源码包下载均失败；该 tag 可能尚未发布/未同步到镜像，或 MINGDAO_VERSION 写错）。请核对后重跑，或手动克隆该 tag 的仓库后在其目录内运行 bash install.sh。"
}

# 定位安装源：仓库目录内 → 就地；否则（curl|bash）→ 自动获取仓库。
# 注意：curl | bash 管道执行时 BASH_SOURCE 未绑定，需给默认值（set -u 下否则报错）。
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-}")" && pwd)"

# ---------- 0. 安装源版本钉定（v0.13.2，审计 M-05 / 报告3） ----------
# 旧行为：自动获取仓库时 clone / 下载**可变的 main**，业务源码没有版本/摘要约束
# （nvm 安装器已有 SHA-256 校验，见下文 1b；这里补的是业务源码这一半）。
# 现在：默认只安装**发布 tag**，三平台的 git ref 与源码包 URL 都取该 tag：
#   · 优先级：显式 MINGDAO_VERSION > 本仓库 package.json 的版本（vX.Y.Z，就地安装/开发）> 内置发布 tag。
#   · 覆盖：MINGDAO_VERSION=v0.13.1 bash install.sh github（仅用于已发布 tag / 预发验证）。
#   · ⚠ 每次版本 bump（package.json）都要同步下面的 MINGDAO_DEFAULT_VERSION；
#       独立运行（curl 下载到 /tmp 的 install.sh）时没有 package.json，只能靠这个常量定 tag。
#   · 未做边界：tag 名不是内容摘要——同名 tag 被强推或镜像返回不同内容时无法发现；
#       还没有「官方 sha256 / 签名清单」可校验源码包（见 docs/INSTALL-SUPPLY-CHAIN.md 的边界）。
MINGDAO_DEFAULT_VERSION="v0.14.1"
if [ -z "${MINGDAO_VERSION:-}" ]; then
  _pkg_ver="$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$SCRIPT_DIR/package.json" 2>/dev/null | head -n 1 || true)"
  if [ -n "$_pkg_ver" ]; then
    MINGDAO_VERSION="v${_pkg_ver}"
  else
    MINGDAO_VERSION="$MINGDAO_DEFAULT_VERSION"
  fi
fi
# 只允许安全字符（要拼进 URL / git 参数）；不能以 - 开头（防被 git 当成选项）、不能含 ..
case "$MINGDAO_VERSION" in
  ''|-*|*..*|*[!A-Za-z0-9._/-]*)
    die "MINGDAO_VERSION 非法（只允许字母/数字/._/-，不能以 - 开头或含 ..）：${MINGDAO_VERSION}" ;;
esac

if is_repo "$SCRIPT_DIR"; then
  cd "$SCRIPT_DIR"
elif [ "$OFFLINE" = "1" ]; then
  # 离线模式绝不联网：拿不到本地源码就直接失败并说清怎么做，而不是偷偷去下载
  die "离线安装需要在本仓库目录内运行（离线包解压后进入该目录再执行）。当前目录不是仓库：$SCRIPT_DIR"
else
  TMP_TGZ="$(mktemp 2>/dev/null || echo /tmp/mingdao-repo.$$.tgz)"
  info "未在仓库目录中运行，自动获取发布 tag ${MINGDAO_VERSION} 的源码（平台：${PLATFORM:-自动}）…"
  fetch_repo
fi

# v0.13.2（审计 M-05）：自动获取的源码必须与钉定 tag 的版本一致——防镜像/账号被控时
# 同名 tag 或错误归档返回别的版本（git 已由 tag 保证 commit 身份；这里再核对内容自述版本）。
verify_source_version() {
  local want got
  case "$MINGDAO_VERSION" in
    v[0-9]*.[0-9]*.[0-9]*) want="${MINGDAO_VERSION#v}" ;;
    *) return 0 ;;   # 非 vX.Y.Z 的显式覆盖（如自定义 ref）不做版本一致性检查
  esac
  got="$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' package.json 2>/dev/null | head -n 1 || true)"
  if [ "$got" != "$want" ]; then
    die "安装源版本不一致：钉定 tag 是 v${want}，但源码 package.json 的 version 是 ${got:-（读不到）}——可能镜像/tag 被替换，已中止安装。"
  fi
}
if [ "$REPO_MODE" != "local" ]; then verify_source_version; fi

# ---------- 1. 检查 Node.js >= 18.17 ----------
need_node() {
  if command -v node >/dev/null 2>&1; then
    # v0.4.7（T23）：此前只比主版本（>=18），而 package.json 的 engines 与文档都要求 >= 18.17——
    # Node 18.0–18.16 会被判为合格，随后在运行期才暴露问题。现比较完整的三段版本。
    local cur
    cur="$(node -p 'process.versions.node' 2>/dev/null || echo 0.0.0)"
    local maj min
    maj="$(printf '%s' "$cur" | cut -d. -f1)"
    min="$(printf '%s' "$cur" | cut -d. -f2)"
    maj="${maj:-0}"; min="${min:-0}"
    if [ "$maj" -gt 18 ] || { [ "$maj" -eq 18 ] && [ "$min" -ge 17 ]; }; then return 0; fi
    warn "检测到 Node.js ${cur}，需要 >= 18.17"
    return 1
  fi
  return 1
}

# ---------- 1b. 供应链常量与校验（v0.11.1 审计 H-6） ----------
# 背景：nvm 的 install.sh 是「下载 → 直接 bash 执行」的代码，等于安装期的远程代码执行点。
# 旧实现有两处降级：① 官方源虽钉了 v0.40.1，但 Gitee 镜像取的是**可变的 master 分支**；
# ② 下载后不校验摘要就执行，且把输出/失败全吞掉（`>/dev/null 2>&1 || true`）。
# 现在的口径：
#   · 版本钉死（NVM_VERSION），官方与镜像都走 tagged 路径，全脚本不再出现 master/latest；
#   · 内置官方 v0.40.1 install.sh 的 SHA-256（NVM_INSTALL_SHA256），下载后先校验；
#     校验不通过、或机器上没有 sha256sum/shasum/openssl（无法校验）→ **非零退出**，绝不执行；
#   · 镜像（Gitee）必须显式 MINGDAO_INSTALL_NVM_MIRROR=1 才启用（换的是信任根，不能静默发生），
#     且同样按**官方摘要**校验——镜像内容与官方不一致就校验失败、安装中止；
#   · Node 二进制镜像（npmmirror）是第二道显式开关 MINGDAO_INSTALL_NODE_MIRROR=1：
#     nvm 用同一 mirror 取 SHASUMS256.txt，等于换了校验根，不能顺带开启。
# 摘要如何复核（发新版 nvm 时改这里 + 更新常量）：
#   curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/vX.Y.Z/install.sh | sha256sum
#   （macOS 无 sha256sum 时用 `shasum -a 256`；两者在 verify_sha256 里都支持）
NVM_VERSION="v0.40.1"
NVM_INSTALL_SHA256="abdb525ee9f5b48b34d8ed9fc67c6013fb0f659712e401ecd88ab989b3af8f53"

# 计算文件 SHA-256：sha256sum（Linux）→ shasum（macOS 自带）→ openssl（兜底）。
# 一个都不可用时返回非零（调用方按「无法校验」处理，即拒绝执行）。
sha256_of() {
  local f="$1" out
  if command -v sha256sum >/dev/null 2>&1; then
    out="$(sha256sum "$f" 2>/dev/null)" || return 1
    printf '%s\n' "${out%% *}" | tr 'A-F' 'a-f'
  elif command -v shasum >/dev/null 2>&1; then
    out="$(shasum -a 256 "$f" 2>/dev/null)" || return 1
    printf '%s\n' "${out%% *}" | tr 'A-F' 'a-f'
  elif command -v openssl >/dev/null 2>&1; then
    out="$(openssl dgst -sha256 "$f" 2>/dev/null)" || return 1
    printf '%s\n' "${out##* }" | tr 'A-F' 'a-f'
  else
    return 1
  fi
}

# 校验一个下载文件的 SHA-256；任何不确定情况都 **fail-closed**（die = exit 1）。
verify_sha256() {
  local file="$1" expected="$2" label="$3" actual lower
  if [ ! -f "$file" ]; then
    die "校验失败：${label} 的下载文件不存在（${file}）——拒绝继续"
  fi
  if [ "${#expected}" -ne 64 ]; then
    die "校验失败：${label} 的预期 SHA-256 未配置或长度非法（需要 64 位十六进制）——拒绝在未校验的情况下执行"
  fi
  case "$expected" in
    *[!0-9a-fA-F]*) die "校验失败：${label} 的预期 SHA-256 含非十六进制字符——拒绝继续" ;;
  esac
  if ! actual="$(sha256_of "$file")"; then
    die "校验失败：本机没有 sha256sum / shasum / openssl，无法校验 ${label}——拒绝在未校验的情况下执行"
  fi
  lower="$(printf '%s' "$expected" | tr 'A-F' 'a-f')"
  if [ "$actual" != "$lower" ]; then
    die "SHA-256 校验失败：${label}（期望 ${lower}，实际 ${actual}）——已中止安装，未执行下载内容"
  fi
  info "$label SHA-256 校验通过"
}

install_node() {
  info "未找到合适的 Node.js，尝试通过 nvm 自动安装…"
  if ! command -v curl >/dev/null 2>&1; then
    die "缺少 curl，无法自动安装。请手动安装 Node.js 18+（https://nodejs.org）后重新运行本脚本。"
  fi
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  local nvm_tmp nvm_url nvm_source mirror=0
  [ "${MINGDAO_INSTALL_NVM_MIRROR:-0}" = "1" ] && mirror=1
  if [ "$mirror" = "1" ]; then
    nvm_url="https://gitee.com/mirrors/nvm/raw/${NVM_VERSION}/install.sh"
    nvm_source="Gitee 镜像（显式 MINGDAO_INSTALL_NVM_MIRROR=1）"
    warn "使用 nvm 镜像源（版本钉 ${NVM_VERSION}，同样按官方 SHA-256 校验）…"
  else
    nvm_url="https://raw.githubusercontent.com/nvm-sh/nvm/${NVM_VERSION}/install.sh"
    nvm_source="官方源"
  fi
  nvm_tmp="$(mktemp 2>/dev/null || echo /tmp/mingdao-nvm.$$)"
  if ! curl -fsSL -m 60 "$nvm_url" -o "$nvm_tmp" 2>/dev/null; then
    rm -f "$nvm_tmp"
    if [ "$mirror" = "1" ]; then
      die "nvm 下载失败（${nvm_source}）。请检查网络，或手动安装 Node.js 18+：https://nodejs.org"
    fi
    die "nvm 官方源不可达（${NVM_VERSION}）。若确需国内镜像，请**显式**设置 MINGDAO_INSTALL_NVM_MIRROR=1 后重跑（镜像同样钉 ${NVM_VERSION}、同样按官方 SHA-256 校验）；或手动安装 Node.js 18+：https://nodejs.org"
  fi
  # v0.11.1（审计 H-6）：下载后**先校验再执行**。校验不通过 / 无法计算摘要 → die（非零退出），
  # 绝不把未校验的下载内容交给 bash。
  verify_sha256 "$nvm_tmp" "$NVM_INSTALL_SHA256" "nvm ${NVM_VERSION} install.sh（${nvm_source}）"
  # Node 二进制镜像会连 SHASUMS256.txt 一起换源（nvm 用同一 mirror 取校验和），等于换校验根；
  # 因此它是**第二道显式开关**，不能由 nvm 镜像顺带开启。
  if [ "$mirror" = "1" ] && [ "${MINGDAO_INSTALL_NODE_MIRROR:-0}" = "1" ]; then
    export NVM_NODEJS_ORG_MIRROR="${NVM_NODEJS_ORG_MIRROR:-https://npmmirror.com/mirrors/node}"
    warn "Node 二进制也走镜像（npmmirror）：nvm 的 SHASUMS256 与 tarball 同源，校验根等于镜像本身。"
  fi
  # v0.11.1（审计 H-6）：不再 `>/dev/null 2>&1 || true` 吞掉失败。之前那写法让「校验不了」
  # 与「装失败」都以成功姿态继续，用户排障时看不到任何原因；现在保留输出并 fail-closed。
  if ! bash "$nvm_tmp"; then
    rm -f "$nvm_tmp"
    die "nvm 安装脚本执行失败（详见上方输出）。可手动安装 Node.js 18+ 后重跑本脚本。"
  fi
  rm -f "$nvm_tmp"
  # shellcheck disable=SC1090
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
  if ! command -v nvm >/dev/null 2>&1; then
    die "nvm 安装失败，请手动安装 Node.js：https://nodejs.org"
  fi
  nvm install 20 >/dev/null || nvm install --lts
  nvm use 20 2>/dev/null || true
  info "Node.js 已就绪：$(node --version)"
}

if [ "$OFFLINE" = "1" ]; then
  if ! need_node; then
    die "离线安装不下载 Node.js。请先在离线包/内网源中安装 Node.js ≥ 18.17，再重新执行本脚本。"
  fi
  info "离线模式：使用本机已有 Node.js $(node --version)"
else
  if ! need_node; then install_node; fi
  if ! need_node; then die "Node.js 版本检查失败。"; fi
fi

# ---------- 2. 安装 mingdao 命令 ----------
# 优先 npm link：全局命令软链到仓库 → 仓库常驻，mingdao update 可自更新
info "安装 mingdao 命令…"
if [ "$OFFLINE" = "1" ]; then
  # 离线模式不走 npm：`npm link` 可能因 devDependencies 触发 registry 访问，
  # 而本项目**运行时零依赖**，直接用软链即可，完全不需要 npm。
  warn "离线模式：跳过 npm，改用用户目录软链（不访问 registry）"
  chmod +x "$(pwd)/src/cli.js"
  mkdir -p "$HOME/.local/bin"
  ln -sf "$(pwd)/src/cli.js" "$HOME/.local/bin/mingdao"
  ln -sf "$(pwd)/src/cli.js" "$HOME/.local/bin/mdh"
  if ! printf '%s' "$PATH" | tr ':' '\n' | grep -qx "$HOME/.local/bin"; then
    warn "请把 $HOME/.local/bin 加入 PATH（在 ~/.bashrc 或 ~/.zshrc 末尾添加）："
    echo "    export PATH=\"\$HOME/.local/bin:\$PATH\""
  fi
  info "已安装到 $HOME/.local/bin（离线模式不支持 mingdao update 自更新——没有 .git，且升级需重新投放离线包）"
elif command -v npm >/dev/null 2>&1 && npm link --silent >/dev/null 2>&1; then
  info "已全局安装（npm link → 指向仓库，支持 mingdao update 自更新）"
else
  warn "npm link 失败（可能没有管理员权限），改为用户目录软链（同样支持 mingdao update）…"
  chmod +x "$(pwd)/src/cli.js"
  mkdir -p "$HOME/.local/bin"
  ln -sf "$(pwd)/src/cli.js" "$HOME/.local/bin/mingdao"
  ln -sf "$(pwd)/src/cli.js" "$HOME/.local/bin/mdh"
  if ! printf '%s' "$PATH" | tr ':' '\n' | grep -qx "$HOME/.local/bin"; then
    warn "请把 $HOME/.local/bin 加入 PATH（在 ~/.bashrc 或 ~/.zshrc 末尾添加）："
    echo "    export PATH=\"\$HOME/.local/bin:\$PATH\""
  fi
fi

# ---------- 3. 完成 ----------
if command -v mingdao >/dev/null 2>&1; then
  info "安装完成！"
  echo ""
  echo "  接下来："
  echo "    1. 运行 'mingdao init' 配置模型（API Key 从 https://platform.deepseek.com 获取）"
  echo "    2. 输入 'mingdao' 开始对话"
  echo "    3. 'mingdao \"你的问题\"' 可单次提问，'mingdao --continue' 继续上次会话"
  if [ "$REPO_MODE" = "tarball" ]; then
    echo "    4. 新版本发布后重新运行本安装脚本即可升级"
  else
    echo "    4. 新版本发布后 'mingdao update' 一键升级（失败自动回滚）"
  fi
else
  warn "安装完成，但当前终端还找不到 mingdao 命令。"
  warn "请重新打开终端，或按上方提示把 ~/.local/bin 加入 PATH 后重试。"
fi
