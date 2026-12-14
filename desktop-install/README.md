# 单一桌面应用包机制

目标：本机只保留 **一个日用安装**（`com.deepseek.harness`）。构建和备份校验需要的临时 `.app` 只能位于隔离目录，不能当成第二套安装或用于日常启动。

## 规则

1. 唯一的应用包是 `/Applications/DeepSeek Harness.app`。禁止 `-before-hybrid`、`-staged`、`-failed`、`-rollback` 之类的同目录副本。
2. 云端流程的构建产物只能是压缩包：`~/dsh-builds/DeepSeekHarness-<version>-<commit>-<time>.zip`，其旧规则默认只保留 **1** 个；本机 fallback 使用独立唯一输出且**不删除旧 ZIP**，见下文。
3. 构建后立刻删除 `.desktop-build` 里解包出来的 `.app`，`build.sh` 已内置这一步。
4. 替换应用只通过 `install.sh`。脚本在退出旧应用前把旧 `.app` 归档到 `~/Library/Application Support/dsh-install/backups/rollback-*/previous.zip`，解压验证 bundle ID、版本和签名；验证失败不退出或替换旧应用。备份只含应用包，不含 profile 或 cookies。
5. 回滚 ZIP 不放进 `/Applications` 或代码仓库，成功及失败时均持久保留，脚本不会自动删除；只有用户确认后才另行清理。此目录独立于 `~/dsh-builds`，不会被 `build.sh --keep` 的构建产物清理规则删除。
6. 提交或交付前跑 `audit.sh`；它发现重复包会返回非零。
7. **只运行自己从源码构建的版本**：本地无签名构建不含 `app-update.yml`，桌面更新器因此整体关闭（不检查、不下载、不安装）。不得安装官方签名发行版，也不得手工添加更新源或 `app-update.yml`；`build.sh` 和 `install.sh` 都会拒绝携带该文件的产物。
8. **版本号带本地后缀**：`<官方版本>.local.<x>.<y>`，例如 `0.2.2-alpha.2.local.1.0`。`x` 是本地主版本（默认 1，本地不兼容改动时手工加一），`y` 每次打包自增；官方基线变化时重置为 `1.0`。`install.sh` 拒绝缺少 `.local.` 的包，`audit.sh` 报告已安装包是否本地构建。

## 本地版本号

- 计算与状态：[local-version.py](local-version.py)，状态存 `desktop-install/local-version.json`。
- `python3 desktop-install/local-version.py show` 查看当前状态；`build.sh <worktree> --print-version` 只算不构建。
- 预发布基线追加点号字段：`0.2.3-alpha.3` → `0.2.3-alpha.3.local.1.0`；稳定基线按打包校验要求先出现 `test`：`0.2.3` → `0.2.3-test.local.1.0`。上游自动编号使用日期和序号，但 `dsh-v0.2.3-alpha.3` 的 `--build-version` 校验仍接受这两种 `.local` 格式；本工具不使用上游自动编号。
- 递增只发生在**打包成功后**；构建失败不会消耗序号。
- 这是桌面应用版本；自研插件 bundle 的版本仍由各自仓库维护。

## 本机备用构建（基础设施无进展时）

**这不是默认构建路径，也不替代全部 CI。** 仅在同一个已审查、已固定的候选上，按既有重试预算连续/有界地遇到云端 runner 未获得执行（0 步）、无产物等基础设施无进展，且明确不是源码、测试、签名或产物校验失败时，才可在真实 Apple Silicon 机器使用本机 fallback。不得切换到 fallback 来洗掉源码/测试/签名失败、绕过 pre-push、强制云端 CI 或取消他人的 run。正式主线合入后必须从同一主线提交生成最终产物；安装、退出/重启 App 和 GUI 验收仍需单独授权，不能由本流程自动完成。

**必须使用同一候选、同一完整提交。** 由唯一执行者先准备独立、可写、无其他任务的候选 worktree；所有 `.desktop-build` 中间物固定留在该 worktree，不放进 scratch。scratch、`pnpm-store`/`downloads` cache、私有 HOME/TMP 分开准备，不能把真实 HOME 或 `~/dsh-builds` 作为默认目的。

准备可由唯一执行者按以下步骤完成。包装器不为源检出或共享环境安装依赖；但上游 `prepare-dsh.ts` 会在私有产物树执行两次 `pnpm install`（并剔除 `npm_` / `pnpm_` 环境前缀），可能访问 registry，因此不能据此声称全离线。

1. 从候选源仓库创建独立可写 worktree，检出精确 `FALLBACK_SHA`，并确认 `git status --porcelain` 为空。不得复用正在开发或只读的候选。
2. 按该候选的 `pnpm-lock.yaml` 预置私有依赖与 cache；`FALLBACK_CACHE_ROOT` 必须已含 `pnpm-store/` 和 `downloads/`。Electron Builder 使用同一根下的 `electron-builder/`，不读日用 HOME 的缓存。可以只在该私有目录预置 [`icons@1.2.3/icons-bundle.tar.gz`](https://github.com/electron-userland/electron-builder-binaries/releases/download/icons@1.2.3/icons-bundle.tar.gz)，SHA-256 必须为 `4e5bb546c9d3ab0c2bbacc22857467bf415f742a34c2be9dd138779d2fc066f9`；不要复制宿主缓存整树、解包目录或 `.state`。缓存须由当前用户拥有、不可由组或其他用户写入；拒绝 Electron Builder 缓存中的符号链接和已有归档摘要错误。`check` 只读报告归档有无及摘要；`build` 才创建缺少的 `electron-builder/`（`0700`）和固定的 CommonJS `package.json`，避免仓库的 ESM 设置影响图标工具。若已有不符的 `package.json`，会拒绝而非覆盖。未预置归档时下载器仍可能联网。
3. 使用 Node 24.22.3 或更新的 24.x 正式版（上游 primary runtime 锁定 24.22.3，候选 Electron 由锁文件确定，`dsh-v0.2.3-alpha.3` 为 44.11.5，[Electron 44 要求 macOS 13+](https://www.electronjs.org/docs/latest/breaking-changes#removed-macos-12-support)；不要替换 Electron），用与所选 Node 完全一致的版本准备 `FALLBACK_HEADERS`，须含 `node.h`、`node_api.h`、`node_version.h` 和 `config.gypi`，直接指向该版本的 `include/node`。使用绝对路径的 Node/pnpm。若实际 Node 相邻的 `../include/node/node_api.h` 缺失，`build` 会在私有 run 内逐字节复制 Node、复算 SHA-256，并将 `node-prefix/include/node` 链接到已验 headers，从该副本运行；不会改原安装。需要暂存时应使用可独立运行的 Node（如 DSH 自带的二进制），而不是依赖安装前缀内动态库的版本。
4. 准备绝对、已存在、私有且独占的 `FALLBACK_SCRATCH_ROOT`；scratch 只放本次运行日志、私有工具和临时 ZIP，不接管 `.desktop-build`。在 macOS 上使用短的实际路径，不经 `/tmp` 或其他符号链接。每次运行独占创建 `<scratch>/r<随机八位>/t` 作为 `TMPDIR`；预检按 `<TMPDIR>/tsx-<euid>/<pid>.pipe` 计算 103 字节上限（预留六位 PID）。输出文件名不再影响 socket 长度。
5. 根 `local-packages/` 只作为最终交付目录；不要用它扩容或放临时依赖/App。

**先做只读预检，再决定是否备料。** 在插件根目录设置已有源码工作树、完整提交和协调版本。以下检查不要求先准备数 GiB 新依赖。可用 `load_workspace_dependencies` 查询本机 Node/pnpm；不要用全局 Node 25 替代。

```bash
runtime="$HOME/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies"
FALLBACK_NODE="${FALLBACK_NODE:-$runtime/node/bin/node}"
FALLBACK_PNPM="${FALLBACK_PNPM:-$runtime/pnpm/bin/pnpm.mjs}"
python3 -B desktop-install/local-candidate.py check \
  --worktree "${FALLBACK_WORKTREE:?absolute candidate checkout}" \
  --commit "${FALLBACK_SHA:?full SHA}" --version "${FALLBACK_VERSION:?coordinated version}" \
  --node "$FALLBACK_NODE" --pnpm "$FALLBACK_PNPM"
```

`check OK` 只表示已给出的条件通过；未提供私有缓存和 scratch 时不代表可以构建。返回 2 会说明首个未满足的条件（例如磁盘空间、匹配的头文件或缓存）。检查不会下载、创建候选目录或运行 pnpm。

有容量且隔离 store 已预热后，唯一执行者只对受信任冻结候选准备私有依赖；这是 **prepare**，不是 build 内部行为。HOME/TMP/nodedir 全部使用私有路径；`env -i` 不携带正式 token、`.npmrc` 或 Git 授权。`--offline` 失败就停止；不承诺网络被阻断。

```bash
test "$FALLBACK_HEADERS" = "${FALLBACK_HEADERS%/include/node}/include/node" || { echo "FALLBACK_HEADERS must be the include/node directory" >&2; exit 2; }
FALLBACK_PREP_HOME="$FALLBACK_SCRATCH_ROOT/prep-home"
FALLBACK_PREP_TMP="$FALLBACK_SCRATCH_ROOT/prep-tmp"
FALLBACK_NODEDIR="${FALLBACK_HEADERS%/include/node}"
mkdir -p "$FALLBACK_PREP_HOME" "$FALLBACK_PREP_TMP"
chmod 700 "$FALLBACK_PREP_HOME" "$FALLBACK_PREP_TMP"
FALLBACK_NODE="${FALLBACK_NODE:-/Users/hanzebei/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node}"
FALLBACK_PNPM="${FALLBACK_PNPM:-/Users/hanzebei/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.mjs}"
( cd "$FALLBACK_WORKTREE" && env -i \
  PATH="$(dirname "$FALLBACK_NODE"):/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin" \
  HOME="$FALLBACK_PREP_HOME" TMPDIR="$FALLBACK_PREP_TMP" \
  npm_config_nodedir="$FALLBACK_NODEDIR" \
  "$FALLBACK_NODE" "$FALLBACK_PNPM" install --offline --frozen-lockfile --store-dir "$FALLBACK_CACHE_ROOT/pnpm-store" )
```

以下完整命令从工具仓库根执行；用于交付时，选择 `local-packages/` 下不存在的新子目录。工具开发实证可显式指向独立验证目录并使用非交付测试版本，不进留号或 `local-packages/`。

`--swift-toolchain` 可选，传入已验签、当前用户持有的私有 `.xctoolchain` 绝对路径。预检和构建用 `EXTERNAL_TOOLCHAINS_DIR` 与 `TOOLCHAINS` 选择它，核对 `xcrun --find swift` 指向包内驱动，并比对两次 `xcrun swift --version`。路径、`bundleId` 和 `version` 记录在预检 `swiftToolchain` 与交付收据 `toolchain.swiftToolchain`。不安装到系统或用户 Library；不传时保持 Xcode 默认工具链。

`--include-cua` 默认关闭，它控制是否预编原生 helper，而不是 CUA JS 包或 profile 的开关。上游会携带 CUA 组合包和 macOS 可选 provider，但 `package-target` 不编译 Swift helper。启用参数时，包装器先在私有环境内调用该候选的 `packages/computer-use/cua-macos/native/build_app.py --arch arm64 --variant release --identity -`，Swift 的 HOME、TMP、模块缓存与编译输出放私有 run，helper 暂存到独占候选 worktree 中 Git 忽略的 `native/bin/darwin-arm64`。需现有 Xcode/CLT 的 Swift 6 工具链（helper 声明 macOS 14+）；拒绝已有 `native/bin`，不会覆盖或删除旧输出，也不读取发行签名/公证凭据。

打包后，`Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64/current.json` 必须指向唯一的 `<generation>/DSH Computer Use.app`，且代际必须与本次预编完成、打包开始前读取的 `current.json` 一致；不一致则不归档。provenance 分别记录 `packaging.cuaPreparedGeneration` 和 `artifact.cuaHelper.generation`。这是收据比对，不是签名前后的整包逐字节比较。另检查 bundle ID `com.deepseek.harness.computer-use`、`dsh-cua-native` 与 `Contents/Helpers/dsh-app-cast-helper` 的 thin arm64、严格验签和 ad-hoc 签名，并记录主可执行文件 SHA-256；未指定该参数时拒绝意外原生 helper。上游正式签名 workflow 另行使用 `scripts/cua-helper/package.ts` 与 `stage.ts` 准备 Developer ID 签名、公证后的载荷；本流程不替代它。

构建与验包不启用 profile 的 CUA bundle、不启动 GUI 或原生 helper，也不证明 macOS 权限、应用授权、`cua_run_code` 或 PTC 的 `run_code → tools.cua` 可用。运行验收须在独立获准环境确认：标准/非 PTC Agent 上注册 `cua_run_code`；默认 PTC 根的模型直接入口仍只有 `run_code`，其绑定才是 `tools.cua`。ToolRegistry Roots 的旧配置/API 迁移、真实启动保护、GUI 和授权均不能由 packaged-host smoke 代验。

`--proxy` 默认关闭且不继承外层代理设置。可显式指定 `http://127.0.0.1:PORT` 或 `http://localhost:PORT`（端口 `1..65535`，不带凭据、路径、查询或片段），仅注入私有构建进程，绕过 loopback 目的地，不修改系统网络。它给支持代理变量的 Node/Electron 和依赖下载器使用，不保证所有子进程的流量经过代理，也不保证离线。建议只连接自己信任的本机监听器。

```bash
set -euo pipefail
: "${FALLBACK_WORKTREE:?absolute DSH source worktree}"
: "${FALLBACK_SHA:?full fixed candidate commit}"
: "${FALLBACK_VERSION:?coordinator-assigned exact .local version}"
: "${FALLBACK_HEADERS:?prepared private native headers}"
: "${FALLBACK_CACHE_ROOT:?prepared private pnpm-store/downloads}"
: "${FALLBACK_SCRATCH_ROOT:?absolute existing private exclusive build disk}"
FALLBACK_NODE="${FALLBACK_NODE:-/Users/hanzebei/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node}"
FALLBACK_PNPM="${FALLBACK_PNPM:-/Users/hanzebei/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.mjs}"
FALLBACK_DELIVERY_ROOT="${FALLBACK_DELIVERY_ROOT:-$(pwd -P)/local-packages}"
case "$FALLBACK_DELIVERY_ROOT" in /*) ;; *) echo "FALLBACK_DELIVERY_ROOT must be absolute" >&2; exit 2 ;; esac
FALLBACK_SUBDIR="$FALLBACK_DELIVERY_ROOT/$FALLBACK_VERSION-$FALLBACK_SHA"
FALLBACK_OUTPUT="$FALLBACK_SUBDIR/DeepSeekHarness-$FALLBACK_VERSION-$FALLBACK_SHA.zip"
FALLBACK_SHA256="$FALLBACK_OUTPUT.sha256"
FALLBACK_PROVENANCE="$FALLBACK_OUTPUT.provenance.json"
test "$(git -C "$FALLBACK_WORKTREE" rev-parse HEAD)" = "$FALLBACK_SHA"
test -z "$(git -C "$FALLBACK_WORKTREE" status --porcelain)"
test -f "$FALLBACK_WORKTREE/pnpm-lock.yaml"
test -d "$FALLBACK_WORKTREE/apps/desktop"
test ! -e "$FALLBACK_WORKTREE/apps/desktop/.desktop-build"
for header in node.h node_api.h node_version.h config.gypi; do test -f "$FALLBACK_HEADERS/$header"; done
test -d "$FALLBACK_CACHE_ROOT/pnpm-store" && test -d "$FALLBACK_CACHE_ROOT/downloads"
test -d "$FALLBACK_SCRATCH_ROOT" && test -w "$FALLBACK_SCRATCH_ROOT"
test ! -e "$FALLBACK_SUBDIR"

feature_flags=()
# 需要验证本机 ad-hoc CUA 原生 helper 时取消下一行注释：
# feature_flags+=(--include-cua)
if [ -n "${FALLBACK_SWIFT_TOOLCHAIN:-}" ]; then feature_flags+=(--swift-toolchain "$FALLBACK_SWIFT_TOOLCHAIN"); fi
if [ -n "${FALLBACK_PROXY:-}" ]; then feature_flags+=(--proxy "$FALLBACK_PROXY"); fi

# 只读预检：不初始化 HOME/cache/TMP，不运行 pnpm 或子构建。
python3 desktop-install/local-candidate.py check \
  --worktree "$FALLBACK_WORKTREE" --commit "$FALLBACK_SHA" --version "$FALLBACK_VERSION" \
  --node "$FALLBACK_NODE" --pnpm "$FALLBACK_PNPM" --headers "$FALLBACK_HEADERS" \
  --cache-root "$FALLBACK_CACHE_ROOT" --scratch-root "$FALLBACK_SCRATCH_ROOT" \
  --output "$FALLBACK_OUTPUT" --min-free-gib 20 "${feature_flags[@]}"

# build 要求该 worktree 可写且独占；.desktop-build 固定留在 worktree；
# CLI 会在 scratch 的私有 run 下生成 HOME/TMP，不传系统 TMPDIR 或外部目录。
python3 desktop-install/local-candidate.py build \
  --worktree "$FALLBACK_WORKTREE" --commit "$FALLBACK_SHA" --version "$FALLBACK_VERSION" \
  --node "$FALLBACK_NODE" --pnpm "$FALLBACK_PNPM" --headers "$FALLBACK_HEADERS" \
  --cache-root "$FALLBACK_CACHE_ROOT" --scratch-root "$FALLBACK_SCRATCH_ROOT" \
  --min-free-gib 20 --output "$FALLBACK_OUTPUT" --provenance "$FALLBACK_PROVENANCE" "${feature_flags[@]}"

test -s "$FALLBACK_OUTPUT"
test -s "$FALLBACK_SHA256"
test -s "$FALLBACK_PROVENANCE"
( cd "$FALLBACK_SUBDIR" && shasum -a 256 -c "$(basename "$FALLBACK_OUTPUT").sha256" )
```

`check` 是只读的：只验证 Git 状态、精确 SHA、版本、工具链、headers、容量和输出独占性；不初始化 HOME/cache/TMP，不运行 pnpm 或子构建，可在只读候选上运行，**不执行 smoke**。package-target 始终在独占 worktree 内写 `.desktop-build`；build 只支持本轮私有 HOME/TMP，不复用正式 HOME 或其它会话运行状态。`build` 要求**可写且独占**的 worktree、同一完整提交、已准备好的 `--cache-root`（`pnpm-store`、`downloads`）和私有 scratch；包装器不为源检出/共享环境安装依赖，但上游 `prepare-dsh.ts` 会在私有产物树执行两次 `pnpm install` 并可能访问 registry。不得声称整个构建完全离线或 cache 只读：pnpm-store 可能被写入，允许条件下也可能从公网补缺；应记录实际行为，不把预检当作已完成 smoke 或网络隔离。固定入口是 `pnpm --dir apps/desktop run package:mac:arm64:unsigned -- --dir --build-version V`；package-target 自身的 packaged-host smoke 才提供烟雾证据（不另加 GUI/side smoke），并校验 bundle id/版本/arm64/无 `app-update.yml`/codesign，最后输出 `OUT.zip`、`OUT.zip.sha256`、`OUT.zip.provenance.json` 三文件。provenance 记录 `toolchain.electronBuilderCache`、`toolchain.nodeStagedPrefix`、`toolchain.loopbackProxy`、`packaging.includeCua` 及 `artifact.cuaHelper`（bundle ID、二进制 SHA-256、架构；无 CUA 时为 `null`）。`check`/`build` 退出码 2 是输入/容量/资源 NO-GO，3 是打包或烟测/审计失败并保留部分目录；不得把失败目录改名成成功产物。

**容量是动态的，不作永久结论：** 早先观察到约 12–15 GiB 可用；后来显式 Node 24.21.0 预检时约 **21.96 GiB**。这两个值都不是磁盘总量，也不是已证明的峰值上限；当前私有 headers/cache 未备，不能据此推断现在可打包，必须重跑 `check`。只有空间不达标时 `check` 才会列出相应卷的 free/required；不要把一次测量或一次 NO-GO 当作永久“低于 20 GiB”的结论。政策下限仍是**每个不同的 build/scratch/cache/home/tmp 卷至少 20 GiB 可用**，`--min-free-gib` 只能提高；同一卷目录不求和。最终输出卷另检 **实际 ZIP 大小 + 8 GiB 预留**，切换输出目录不放宽 20 GiB 下限；build 期间 scratch 低于 8 GiB 停止。准入后三件套才放入 `local-packages/<候选>/`；不得删旧包或同 APFS 卷凑容量；不足就用独立卷或等待 runner。

**版本与产物边界：**

- 版本号由发布协调单独分配并重新核号；`.local.1.8` 已是 Desktop Interactive 定稿不可复用，`.local.1.9` 是 SSH 候选的云端号，`.local.1.10` 目前只有建议、未锁未消耗。`local-candidate.py` 只接受显式 `--version`，不得改共享 `desktop-install/local-version.json`、不得自动递增、不得沿用旧号。
- `check` 可选 `--scratch-root`（只读）；`build` 必须提供**绝对、已存在、私有、独占的 work-disk** `--scratch-root`；`.desktop-build` 固定在 worktree，scratch 仅放私有 run/log/stage，cache 与 HOME/TMP 分开。`build` 的 `--output` 必需且只表示最终交付文件；可以是 `local-packages/<unique>/` 下被忽略的路径，不再要求 mode-0700/private。输出 ZIP/.sha256/provenance 必须原本不存在；只交付验证后的三文件，复制到最终目录时重算 SHA，不覆盖已有候选。`build` 使用可写独占 worktree；只读候选只能 `check`。不删除旧 ZIP，不清旧构建，不写入正式 profile、真实数据或凭据。
- 根 `local-packages/` 是最终交付目录，不是构建工作区或扩容：每个候选一个全新子目录，输出直接指向该唯一路径；`local-candidate` 只在验证成功后复制最终 ZIP、`.sha256` 和 provenance，并在目标重算 SHA；不覆盖已有候选目录。跨卷时只复制已验最终三文件，不复制中间物；不得把临时依赖、缓存的 App 或构建工作目录写进 `local-packages/`。它仍是同一系统卷，不增加可用容量。
- 正式验收至少核对：真实 Apple Silicon/arm64、完整本地版本号、ad-hoc 签名、无更新源/`app-update.yml`、三文件、ZIP SHA-256 与 provenance 来源、package-target 自身的 packaged-host smoke、独立人工 GUI/认证/目标功能验收。package-target smoke 不是 GUI 验收，未知峰值也不能写成已证明上限。
- 该路径不替代完整 CI，也不自动发布、安装、重启或发版；两端不得同时启动同一候选构建，`install.sh` 只能在另行授权后执行，并继续遵守原有备份/回滚规则。产物必须保留来源/版本/架构/签名/更新源/hash/provenance 证据；云端路径另保留 run/artifact ID。

## 为什么不会跟着官方更新

桌面更新器只在 `app.isPackaged && existsSync(<Resources>/app-update.yml)` 时才启用（见 `apps/desktop/src/update-coordinator.ts` 的 `enabled`）；即便启用，`autoDownload` 与 `autoInstallOnAppQuit` 也都是 `false`，自动检查只在后台获取元数据，不会下载或安装。本地无签名 macOS 构建按打包文档“omit update feeds”，因此更新检查直接报 “no packaged update source”，等于永久关闭。官方签名发行版才会带该文件，所以“拒绝 app-update.yml”就等价于“只跑自己的构建”。

## 使用

```bash
# 从已完成的 GitHub Actions run 获取并校验云端构建产物
desktop-install/fetch-build.sh latest  # 或传入明确的 run ID

# 安装（唯一入口；先备份校验，再退出应用并替换）
# 成功退出码不代表功能验收；失败时检查输出确认实际回滚状态。
desktop-install/install.sh "$HOME/dsh-builds/替换为实际下载文件名.zip"

# 只检查
desktop-install/audit.sh
```

## 边界

- `install.sh` 会退出正在运行的应用，因此在应用内会话中执行会中断当前对话；使用共享缓存锁避免并发替换。若发现遗留锁或 `hold` 目录，应先人工检查，不会自动覆盖。
- 进程检测使用两条不依赖 argv 的系统探测：LaunchServices 的 bundle id 实例（`lsappinfo`），以及正在执行该应用包内文件的所有进程（`lsof -d txt`）。正向命中即视为仍有进程占用应用包；只有两条探测都成功且结构完整时才会判定为已停止，任一探测不可用、带警告或输出不完整一律按“未知”处理并拒绝替换/回滚：`lsof` 的逐条记录必须含纯数字 PID，且每个 PID 下每条文件记录都要有非空、绝对路径的名字（`n/...`）；空名字、只有 PID、结尾停在 `p`/`f` 都算不完整。`pgrep -f` 已实测会漏检正在运行的 GUI 主进程，因此不再使用。两条探测都只覆盖当前用户可见的进程，其他用户的占用不在检测范围内；从同一应用包启动的 CLI（例如本地 8877 测试实例）也会算作占用，安装器不会结束它，需要协调者先停止该服务。
- 启动成功不只依据“进程存在”：还要求 LaunchServices 报告该 bundle 的 GUI 实例、取得其 pid，并确认该 pid 正在执行目标包 `Info.plist` 声明的 `CFBundleExecutable` 精确路径（不泛匹配 `Contents/MacOS/` 下任意文件名）；无法证实 GUI 启动时保留 `hold` 和持久 ZIP 并报告未证实，不回滚（避免覆盖可能仍在运行的新进程）。log 扫描仍是有限的已知认证、RPC 错误与 crash 报告检查，无法证明 GUI、认证或功能正常。退出码 0 和 `--no-launch` 均不构成验收，必须手动检查 GUI、登录认证和目标功能。`desktop-install/pipeline.sh` 在安装完成后设置独立交互验收门，`--yes-install` 或 `--yes-push` 不能替代确认；非交互时不会继续推送。
- 检测到失败时，回滚前会再次确认当前包内进程已停止；无法确认即拒绝回滚并保留 `hold` 与持久 ZIP。恢复失败、启动命令失败、进程未退出或检测不可用时都会保留 `hold` 和持久 ZIP 并提示人工处理，不自动重启旧 App。替换前除退出等待外还有一次独立复核，缩小退出后的竞态窗口。备份校验失败可能遗留 `rollback-*/verify/` 下的临时 `.app`，应由用户检查后人工清理，勿删除需要保留的 ZIP。没有旧包时不能回滚。
- 打包工具链优先使用应用自带的 pnpm（`runtime/primary-runtime/dependencies/pnpm`），避免与仓库声明的 pnpm 版本不一致。
- 审计只识别 `com.deepseek.harness`；应用内置的 Helper 包属于同一应用，不计入重复。
- 没有强制的系统级拦截：不经过这两个脚本手工复制 `.app` 仍会产生副本，靠 `audit.sh` 和规则约束发现。
