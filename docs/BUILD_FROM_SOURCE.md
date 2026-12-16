# 从源码构建、安装与清理云宝工作台

> 这里说明构建组成、命令、缓存与安装机制。版本变更见[更新记录](../CHANGELOG.md)。

## 环境

- macOS 14+
- Node 22（`.node-version`）
- Corepack / pnpm（由 `packageManager` 锁定）
- Rust（`rust-toolchain.toml`）
- Python 3.11+ 与 `uv`，校验脚本还需 `rg`（ripgrep）
- Swift 6 / Xcode 或 Command Line Tools

## 安装依赖

```bash
corepack pnpm install --frozen-lockfile
cd services/orchestrator
uv sync --extra dev --frozen
```

## 开发

```bash
export CLUTCH_RUNTIME_MODE=hybrid
corepack pnpm tauri:dev
```

桌面开发启动器可复用当前工作树已启动的 Vite。3000 有其他服务或旧版 Vite 时会提示占用；
同提交的两个工作树也需要区分，因此按实际目录识别，响应头仅含目录摘要。仅开发服务器使用此标识。
`tauri:dev:sh` 兼容命令走同一入口。

开发 sidecar 默认使用 `127.0.0.1:8124`；正式应用使用 `127.0.0.1:8125`。

<a id="web-development"></a>

### Web 开发与环境诊断

在 Linux 云端或只需浏览器时，在项目根目录分两个终端启动。第一个运行
`cd services/orchestrator && uv run --frozen uvicorn src.main:app --host 127.0.0.1 --port 8124`，
第二个运行 `pnpm dev`。浏览器打开 <http://127.0.0.1:3000>。Vite 默认仅监听本机，将 API、WebSocket 和健康检查代理到本机 8124。不要在公网或局域网上开放这两个开发端口。
若云端的 uv 已装在 `~/.local/bin`，将该目录加入 PATH。独立开发数据可通过进程环境
`YUNBAO_STORAGE_DIR` 指向专用绝对路径。

浏览器没有原生目录选择器。在自己的开发实例中，向 `POST /api/workspaces` 提交
`{"path":"/已授权目录的绝对路径"}`，再调用 `POST /api/preferences/onboarding-complete`，
刷新页面。执行模型任务需要已配置的连接。

`./scripts/doctor.sh` 核对当前工具版本及云宝健康响应。安装态使用 8125，开发态使用
8124。使用 `./scripts/export-run-debug.sh --help` 查看单个任务的诊断导出用法。
本地服务启用认证时，使用该实例的会话令牌，或通过已认证的 App 查看。

## 验证

新下载的源码可以运行 `./scripts/verify.sh --source`。这个入口执行类型检查、前端构建、无需外部参考包的组件测试、服务端测试、工程测试和桌宠边界检查。它会在日志列出未运行的外部对照测试数量。它不下载其他应用，不要求真实模型账号，也不替代原生窗口检查。


验证只证明当前源码和测试层，不代表已经生成或安装新的 `.app`。

单元测试在加载应用前关闭系统钥匙串。测试若需要模拟凭据，明确注入内存后端或原生命令替身。普通和真实 E2E 都使用临时数据目录，覆盖两套历史环境变量。真实验收使用单独的测试账号，按需在受控终端为本次运行设置 `CLUTCH_E2E_DEEPSEEK_KEY` 或 `CLUTCH_E2E_AGNES_KEY`。未指定时不从个人模型文件或钥匙串补取。自动化不应使用任何人的工作账号。已登录的外部 CLI 仍可能使用自己的凭据，运行前请核对测试范围及费用。

E2E 两个入口在读取验收凭据或建立临时数据前检查 8124／3000 与原生测试 socket。
占用时退出并保留原进程，不再按端口或应用名清场；只回收本次 `$!` 启动的进程树和自建临时目录。
异常后若仍有遗留进程，先核对实际归属，不使用旧全局 teardown。真实验收入口的清理在
持有子进程 PID 的日志子 shell 内执行，原生未就绪即失败。

`test:visual-browser` 执行 `playwright.config.ts` 中 `visual-browser` 与 `visual-webkit` 的完整
`testMatch`，不再用两个文件名截断覆盖范围。`--list` 只证明收集范围，不代表用例运行通过。
默认 `verify.sh` 已包含 E2E 入口的进程归属与 Sidecar 地址检查；它不启动上述完整 E2E 或操作正式窗口。


同一次 `verify.sh` 执行桌面类型检查、构建、前后端全量测试及结构检查各一次。
其中 UI 检查使用 `--structure-only`，仅复用此前已执行的前端测试，ABI、可达图和
必要测试文件检查仍执行；直接调用 `check-ui-design-baseline.sh` 默认包含前端测试。
提交钩子在完整验证后不再次执行已包含的文档检查，工作流文档单独提交仍执行文档检查。

`visual-browser` 默认使用当前 Playwright 配套的 Chromium，`visual-webkit` 使用配套 WebKit；
缺少浏览器时，在 `e2e` 中执行 `pnpm exec playwright install chromium webkit`。
要核对机器上独立更新的 Google Chrome，显式设置 `CLUTCH_E2E_SYSTEM_CHROME=1`；
这个既有开关也保留给 `desktop` 的浏览器 fixture，不改变其 `tauri` 模式的原生连接。
报告须区分 Chromium、系统 Chrome 和原生 WebView，不将其中一种的通过替代另一种。
对单个组件文件按用例分片时，需同时传 `--fully-parallel --shard=1/3`，否则 Playwright
按文件分片，不会把一个文件拆成三组。断言结束但运行器未正常退出仍是失败，保留原日志。

提交钩子调用验证时，在子 shell 中清除 `git rev-parse --local-env-vars` 列出的 Git 局部环境；
避免临时仓库测试继承 `GIT_DIR`／`GIT_INDEX_FILE` 后误写调用仓库。该隔离由
`scripts/tests/test_pre_commit_environment.py` 纳入原 `verify.sh`，不跳过正常提交检查。

<a id="pragma-sdk-build"></a>
### 专家团 SDK 构建

```bash
bash scripts/build-pragma-sdk.sh
```

该入口从仓库 `vendor/pragma/` 的固定 Git 源码包、原许可／归属及已采用补丁，生成
被忽略的 `vendor/pragma/source/`。沿原 `pnpm@10.12.1` 和冻结锁文件，只安装／构建
Core、Interpreter、Local Host、PI 的依赖闭包；禁止安装脚本，不升级主窗口 pnpm／锁文件。

冻结输入为 `UPSTREAM.json` 指定的 v0.2.75／`34c1c1db` 原归档加 5 个职责分组补丁。
该上游 PI 1.3.0 已包含 Undici 8.12.2，移除旧 PI 0.87.1 的定向 override；
材料化测试核对整个 package／lock 与原归档一致，安装仍须 `--frozen-lockfile`。
九个原库及 tsconfig 必须构建，未使用 Memory 不等于可以删掉上游声明依赖。
源码复原不依赖研究临时目录；重复执行检查既有补丁，不覆盖开发改动；不同来源或不完整补丁
明确失败，需要审阅，而非自动重置。升级前记录并移动保留既有 `source/`（含本地改动），
再由固定归档重新生成，不在旧目录强行覆盖。材料化测试已纳入原 `verify.sh`，SDK 编译和运行检查独立执行。

原生库、真实模型和受控进程采用单独的 SDK 验证；例如以下过程只使用临时配置与本地脚本响应，
不读取正式凭据或任务。请在已有后端虚拟环境准备好后运行：

```bash
YUNBAO_PRAGMA_SOURCE="$PWD/vendor/pragma/source" \
YUNBAO_POLICY_PYTHON="$PWD/services/orchestrator/.venv/bin/python" \
YUNBAO_POLICY_ROOT="$PWD/services/orchestrator" \
corepack pnpm --dir vendor/pragma/source exec tsx --test \
  "$PWD/scripts/tests/fixtures/pragma/local-host-controlled-process.test.mjs"
```

原 Project 存储／编译验证为 `scripts/tests/fixtures/pragma/project-store.test.mjs`，
文件草稿／语义审阅／原管理工具验证为同目录 `project-authoring.test.mjs`：同样显式指定
`YUNBAO_PRAGMA_SOURCE` 后以 Node 22 的 `node --test` 执行。该项采用真实 repository／ProjectService，
只创建并清理自己的临时根；不启动模型或正式 Home。受控 Host 套件另含保存团队的重新加载、
委派、批准、实际文件与检查点继续，不能将它等同主窗口保存入口验收。
`project-store.test.mjs` 的包内 Flow 准备用例还验证原闭包、工具专属外部引用、节点模型覆盖、旧修订和错误目标；
须显式 `YUNBAO_PRAGMA_BUNDLE` 并装配当前 Host，SOURCE 模式跳过该包内进程路径。
Python 同链用例位于 `tests/test_pragma_projects.py`，显式 `YUNBAO_TEST_PRAGMA_BUNDLE` 后执行，定义读取不代表 Flow 任务启动。
`tests/test_pragma_flow_tasks.py` 使用同一显式包运行现有任务 API／Host：受控 HTTP 模型、原生子 Flow／Team 节点、实际文件批准与跨进程人工恢复；默认模式仅执行绑定单测，不能将跳过项计为运行证明。

Flow 原生接缝验证为同目录 `flow-execution.test.mjs`，同样用 Node 22 的 `node --test`，显式选择
`YUNBAO_PRAGMA_SOURCE` 或 `YUNBAO_PRAGMA_BUNDLE`（二选一）。它运行原 Project compiler、Core Flow、
Local Host／Mission control，Runtime 为脚本化测试驱动，产物写入自建临时目录；不调用模型或读取正式 Home。
覆盖有界返工、原修订检查点、Host 待答与准确回应；重组发生在同一进程，不当作 App 重启验收。
使用 `YUNBAO_PRAGMA_BUNDLE` 时还通过包内 `read-source.mjs` 的独立进程读取 Flow 根来源、节点与冷回应准备，
核对错误目标拒绝、无 Session、读取不恢复或新增事件，以及完成后的原问题回执。该部分须重新装配包含当前
`scripts/pragma-mission-source.mjs` 的运行包；仅设置 SOURCE 不执行这些包内进程检查，不能宣称同等覆盖。
该显式 SDK 测试不在默认 `verify.sh` 内，执行记录单列，不把默认套件通过当作已经跑过它。

这里不是第二个 App／daemon，也不自动启用团队任务、Memory 或凭据库。macOS 正式构建沿
`build-sidecar.py` 调用本入口，随后装配包内 Node／SDK；其他平台仍需显式运行包。
不能依赖用户 PATH 或上述开发目录；实际构建与运行证据只见开发状态。

<a id="pragma-runtime-package"></a>
### 专家团本机运行包装配

先完成上述 SDK 编译，再装配到一个明确、尚不存在的绝对目录。装配只读取已有 `dist`，
不会重新编译 SDK；每次源码／补丁变化后都须先运行原 `build-pragma-sdk.sh`，避免将旧编译
产物与新补丁一起打包。源码测试与包内测试分别核对，不能由前者推定后者采用了新代码。

```bash
node scripts/build-pragma-runtime.mjs --target /absolute/new/runtime
```

默认复制构建机当前 Node，也可用 `--node /absolute/node` 指定；必须是与构建机平台／架构
一致、提供原生 `findPackageJSON` 的 Node 22，原发行目录须有 `LICENSE`。macOS 还检查只
依赖系统动态库；不下载 Node，不从用户 PATH 补救安装态缺失的二进制。已有目标明确拒绝，
不覆盖；成功前只有本次 staging，失败清理本次 staging，不修改 SDK 或正式 App。

装配沿原 `pnpm@10.12.1` 的 shared-lock deploy，离线、生产依赖、禁止安装脚本；不能使用
会重新解析版本的 legacy deploy。在一次性 SDK 副本中配置本平台的 workspace injection，
增加仅引用四个已采用入口的临时聚合包；保留审阅后 SDK 锁中的 dependency snapshots／版本／integrity，
装配不再改主窗口或 SDK 依赖。部署后移除构建副本；Host 与 PI 共用同一 Core，不分开复制依赖闭包。

产物含 `bin/node`、`sdk`、正式 `host/task-host.mjs`、采用的 `host/project-store.mjs`／`project-authoring.mjs`、薄导入／诊断脚本、原来源读取薄层，以及 Node／Pragma 原许可、
归属、对应源码包和补丁。发布该目录前核对所有链接均留在包内，并用包内 Node、空 PATH 与
临时空 Home 加载原 SDK；不选择默认 Memory／secret composition，不启动模型或创建 Mission。
装配／诊断不启动任务，也不替代 macOS Tauri 打包、签名、数据连续性和原生验收。
Project repository 的 AST／Zod 沿同一 Interpreter 包的导出与声明依赖解析，不能假设聚合包根目录
提升了传递依赖；装配不新加依赖或变更已接受锁文件。Host `.mjs` 由装配直接复制，SDK 源码变化仍须先编译。
制作工具的原 schema／实现通过 Local Host 自己的依赖解析 `@pragma/built-in-agents`，
诊断同时检查该模块和文件草稿入口，不依赖聚合包提升它。仅 Host 变化需重新装配，不要求重编未变 SDK。

搬迁后的受控执行验证改用产物，不再指定开发 SDK：

```bash
TASK_PRAGMA_BUNDLE="/absolute/new/runtime"
YUNBAO_PRAGMA_BUNDLE="$TASK_PRAGMA_BUNDLE" "$TASK_PRAGMA_BUNDLE/bin/node" --test \
  scripts/tests/fixtures/pragma/runtime-transport.test.mjs
YUNBAO_PRAGMA_SOURCE= YUNBAO_PRAGMA_BUNDLE="$TASK_PRAGMA_BUNDLE" \
YUNBAO_POLICY_PYTHON="$PWD/services/orchestrator/.venv/bin/python" \
YUNBAO_POLICY_ROOT="$PWD/services/orchestrator" \
corepack pnpm --dir vendor/pragma/source exec tsx --test \
  "$PWD/scripts/tests/fixtures/pragma/project-store.test.mjs" \
  "$PWD/scripts/tests/fixtures/pragma/project-authoring.test.mjs" \
  "$PWD/scripts/tests/fixtures/pragma/local-host-controlled-process.test.mjs"
```

传输反例使用包内 Node 和 PI 实际依赖，验证安全参数进入每个源的连接，不访问外部服务。
其余父测试使用原 SDK 的开发 `tsx` 加载前台解码／reducer；真实 Host／reader 子进程只使用产物
`bin/node`、空 PATH 和包内 SDK，不从父测试开发目录补救缺失运行依赖。该流程仍使用隔离的
Python ports、脚本化 Provider 和临时任务档案，不是正式启动模块的验证。
源码位置与运行包位置不能同时提供，缺项或包外模块明确失败，不退回
开发目录／全局模块。轻量输入及导入边界测试纳入原 `verify.sh`，实际装配与受控执行独立运行。

#### 候选 App 冻结后端与主窗口浏览器链

先按下文完成干净源码的 macOS App 构建。复用已有单专家执行与任务记录、制作、团队修订和科研导入场景，
可将测试后端切换为该 App 的 `Contents/MacOS/orchestrator`；不安装、不停止正式 App。
从仓库根目录运行：

```bash
app_candidate="$PWD/apps/desktop/src-tauri/target/release/bundle/macos/云宝工作台.app"
evidence_dir="$(mktemp -d /tmp/yunbao-expert-browser.XXXXXX)"
cd services/orchestrator
YUNBAO_SIDECAR_TOKEN= YUNBAO_TEST_PRAGMA_BROWSER=1 \
YUNBAO_TEST_FROZEN_APP="$app_candidate" \
YUNBAO_TEST_PRAGMA_BUNDLE="$app_candidate/Contents/Resources/pragma-runtime" \
YUNBAO_TEST_UI_EVIDENCE="$evidence_dir" \
uv run pytest -q \
  'tests/test_pragma_single_expert.py::test_native_single_expert_delivery_and_cold_continuation[browser]' \
  'tests/test_pragma_authoring_task.py::test_packaged_authoring_creates_only_after_native_approval_and_runs_saved_expert[browser]' \
  'tests/test_pragma_authoring_team.py::test_authoring_team_atomic_revision_rejection_and_original_task_reuse[browser]' \
  tests/test_workmethod_import_browser.py
```

原浏览器夹具只替换后端启动方式：模型配置经原存储 owner 写入临时目录，工作区经正式 API
授权；冻结进程使用独立 Home／storage、随机端口、空 token 和受控本地模型 HTTP，
不继承开发 Home、Keychain 或 `CLUTCH_E2E_FAKE_LLM`。健康身份必须匹配候选 manifest，
Host／SDK 必须来自同一 App。结束时关闭该进程组，保留截图、trace、来源回读与日志。
去掉 `YUNBAO_TEST_FROZEN_APP` 即验证原源码后端；两种模式不替换业务断言。
浏览器仍加载当前工作树的前端，必须确认它与候选源码匹配；这证明冻结后端的业务链，
不代替 Tauri WebView、正式数据连续性、真实模型／云业务或用户验收。

Sidecar 的只读 `GET /api/runs/{run_id}/runtime/source` 入口使用绝对
`YUNBAO_PRAGMA_BUNDLE` 指向上述运行包；仅执行包内 `bin/node` 和 `host/read-source.mjs`，
不以开发 SDK／用户 PATH 替代。成员必须同时提供 `execution_id` 与 `invocation_id`，只选择该原任务
Session 拥有的准确调用，不接受调用者替换 Mission 或让根读取覆盖当前 Execution；缺少成对目标返回
400，原 Session 不拥有执行／调用不存在返回 404，不回退最新成员。
root 来源可用 `before_cursor` 读取原 Session 更早的执行页，`page_limit` 默认 5、范围 1–20；
成员的 `before_cursor` 则限定准确 Mission／Execution／Invocation 的原消息序号，不能带根执行页游标，
坏 cursor 返回 400。成员页先保持工具配对与原文本序号再限制正文，同样默认 5、范围 1–20；
SDK 内部仍读取全量原历史，不声称磁盘分页。页读不启动模型、续跑或提交用户请求。
档案位置见[数据与隐私](./DATA_AND_PRIVACY.md#专家任务的原始依据)。缺包返回 503，缺任务／
档案返回 404，来源或工作区不匹配返回 409，读取超时返回 504；不返回假的空会话或自动恢复任务。
此入口沿原 Sidecar 认证，不另开服务／端口。上述 packaged fixture 同时通过这个 HTTP router
读取检查点、协调者与成员；它不调用正式任务启动，也不加载真实模型配置／凭据。

正式只读 Team Task 的原 Sidecar 路由使用同一明确运行包，按需启动 `host/task-host.mjs`，
不使用 `YUNBAO_POLICY_*` 测试端口或单独服务。macOS release shell 从 Tauri `resource_dir()`
取得 `pragma-runtime`，以同一 `YUNBAO_PRAGMA_BUNDLE` 传给 Sidecar；不改只读／执行路径的
定位逻辑，也不回退到用户 Node 或研究目录。开发和测试仍显式指定运行包；本节不授权安装。
新建只接受原工作区／专家／模型配置与方法选择，命令按已存 run↔Mission 定位；退出后 operation
通过同一包内 reader 查询，不重启任务。已结束任务的显式纯文字 `send` 也只使用此包：从原档案
读绑定和准确终态，再按需创建同 Mission／Session 的 Host；打开历史、核对原 request 或被拒绝
的过期目标不启动模型。原命令消费、投影、停止及进程收尾的受控场景属于下述同一 pytest 入口。
用干净检出构建候选，按[安装说明](INSTALL.md)核对实际运行的版本。沿用应用内置服务。
活动任务的 `GET /api/runs/{run_id}/runtime/watch` 则订阅同一个正式 Host，不另起 reader。
沿现有 Sidecar 认证，返回 NDJSON；根 `after` 是原 Mission 耐久游标。成员使用成对
`execution_id`／`invocation_id`，复用原 Core 订阅，seed 后即建立观察，结束以所选调用为准，
不带整项 Mission 事件；成员携带 `after` 返回 400，不将根游标误用为成员输出水位。
关闭 HTTP 只释放观察，慢消费者与超大帧明确报错；任务未恢复、重发或停止。主窗口沿原
Port／唯一 ChatFeed 只读观察，历史页与活动输出合并，不开放尚未接通的执行动作。
验证正式模块、实际 HTTP 路由与包内 SDK（响应／凭据仍为本地脚本）可显式启用：

```bash
cd services/orchestrator
YUNBAO_SIDECAR_TOKEN= YUNBAO_TEST_PRAGMA_BUNDLE="/absolute/new/runtime" \
uv run --frozen pytest tests/test_pragma_task_host.py tests/test_pragma_runtime_source.py tests/test_pragma_task_binding.py tests/test_pragma_observation.py
```

默认 `verify.sh` 不运行此实际子进程组；定向联测与整体检查分别保留证据。它不需要正式模型密钥、
不接正式 Home，也不能替代真实 Provider、Native／Data／User 或检查点重启的验收。

## 正式构建

```bash
./scripts/build-macos-app.sh
```

正式构建首先执行 `scripts/verify-data-protection.sh`。会话或长期记忆静默淘汰、SQLite/WAL
恢复失败、延迟启动丢数据、WebView 关键状态丢失、安装回滚不完整时，构建立即终止，不产出
可交付的 main App。该门禁固定调用构建机的系统 `python3`，覆盖 macOS 自带 SQLite 对
checkpoint 后 WAL-mode 数据库的兼容路径；审计回退只允许 SQLite 创建易失协调文件，连接
立即启用 `query_only`，不得忽略非空 WAL 或改写逻辑数据。该门禁对 main 直接修改和分支
合并一视同仁。

该入口从当前仓库源码生成：

正式输入须是准确的 clean committed candidate：可以是 main，也可以是已批准、从
正式 source commit 选择性收齐修复的干净发布分支。构建前拒绝所有 tracked dirty，
不只检查手工列出的生产路径；同时保留既有 build_info 对 Transcript、字体／public、
HTML 入口和实际构建脚本的内容识别。桌宠仍从同一 HEAD 导出，不读取并行工作副本。
独立 clone 的准确提交和 release ref 必须保存回主仓库对象库，不以临时路径作为唯一来源。

1. React 前台生产资源；
2. FastAPI/PyInstaller sidecar；
3. 仓库内 Swift 桌宠和刘海；
4. 固定 Pragma SDK、原 Host 和同平台 Node 22；
5. Tauri `云宝工作台.app`。

macOS sidecar 使用 PyInstaller onedir：可执行文件在 `Contents/MacOS/orchestrator`，
通过 PyInstaller 原有 `BUNDLE` 生成符合 macOS 签名要求的 `Contents/Frameworks`
（Python／动态库）和 `Contents/Resources`（CA／SOP／包元数据），保留其相对交叉链接，
由 Tauri `macOS.files` 纳入最终 App 后统一签名。不能直接把 onedir 的 `_internal`
塞入 `MacOS`：App 内 bootloader 读取 `Frameworks`，带点的元数据目录也不属于代码目录。
长驻服务不再依赖系统临时目录的 `_MEI*` 展开文件；
`build-sidecar.py` 与最终 bundle 检查均要求 CA 和 schema 存在。其他平台保持原 onefile
布局。本地 HTTPS 资源缺失明确报错，不关闭证书校验；冻结版 SOP 资源缺失也不再显示
正常空列表或回退到机器上的开发仓库。仅重启旧版只能重新展开资源，不等于这个修复已安装。

同一 `build-sidecar.py` 在 macOS Sidecar staging 后编译固定 SDK，再调用原
`build-pragma-runtime.mjs`，将新包生成到
`binaries/orchestrator-runtime/Resources/pragma-runtime`；原 `tauri.conf.json` 的
`macOS.files` 一并携带，无第二份资源安装器。编译失败立即终止，不打包旧 dist；装配不接受
已存在的目标。原构建身份包含固定源码包、补丁、Host 和构建脚本，不包含生成 SDK 缓存。
签名完成后，从最终 App 内执行 `check-runtime.mjs`，使用临时空 Home、空 PATH，核对实际
Node／依赖和共享 Core，不启动模型或 Mission。测试通过和资源存在均不替代主窗口原生验收。

参考取舍：固定 Pragma `5232703` 的 Electron 构建将 workspace 依赖纳入主进程资源；
Kimi 2.1.1 `f67e6398` 的 native packaging 分发同目标的自带 Node SEA 可执行文件。
云宝保留 Tauri／Python Sidecar，不能直接运行 Electron 主进程或用 Kimi 可执行文件加载
Pragma SDK；因此沿已验证的 Node／SDK 装配器携带原依赖，复用云宝现有资源与启动链。

桌宠的 `apps/desktop-pet/build.sh` 只生成主应用嵌入产物，不创建第二份独立安装。构建不得
从外部项目、旧 `/Applications` 应用或历史安装包复制源码与资源。

仓库内桌宠只有一套产品源码面，不再通过编译条件保留手机版本。构建门禁递归读取 SwiftPM
真实 target source list，拒绝手机账号、局域网命令、云中继、远程终端、手机推送和未限制
入站 TCP 监听。独立版保留的推理代理必须显式绑定 `127.0.0.1` 且只接受本机连接。
经典版桌宠通过 `WorkstationActivityProjection` 消费主应用的实际任务状态，随包检查
覆盖四层角色资源、形象选择、动作图鉴和配套脚本。内嵌包不得夹带独立 OpenCode 执行器。
只在本机维护独立历史模式时才需要自行提供该模式的旧引擎。经典版无需下载它。

默认增量构建在缓存存在时复用可验证的 Node、Rust、Python 和 Swift 编译缓存；临时桌宠
构建目录在结束时回收。需要排除缓存污染时，优先使用脚本支持的 clean 模式，不手工删除
未知目录。完成 S/T/B/I/R 验真后，如果用户明确表示不再需要构建加速，也可以只清除已经
审计为可重建的精确路径；这不会影响已安装应用，但下一次构建会完整重建相应产物。

Swift PCH／module cache 含绝对路径，不能将另一工作树的缓存直接视为可迁移缓存。
若出现缓存路径冲突，沿原构建入口用 `YUNBAO_PET_SWIFT_CACHE_DIR` 指向当前工作树内
新的专用缓存目录重建；不覆盖来源缓存，也不通过绕过签名或验证继续交付。

## 直接安装

```bash
./scripts/install-macos-app.sh
```

唯一正式目标是：

```text
/Applications/云宝工作台.app
```

安装脚本先保留可回滚副本，再优先使用 APFS clone 替换，失败时回退普通复制；替换后执行
签名、目录组成、健康检查、进程一致性和数据连续性验证。安装前会在
`~/Library/Application Support/yunbao-workstation-backups/` 耐久保存正式用户数据和
`~/Library/WebKit/com.ctyun.yunbao.workstation/`；启动后经过稳定观察窗口，多次确认既有
会话、消息、Todo/Plan/Tool/命令状态、记忆、笔记、批注、博物馆、SQLite/WAL 和关键
WebView 状态未减少。任一门禁失败都会恢复上一版 App 和两类数据。不制作 DMG，不调用
Clutch Updater/Release 流程，也不安装独立桌宠。

任务记录沿同一检查器保护：`sessions/task-notes/*.json` 的原文件内容（含观察／整理请求
回执）在安装窗口不得被静默改写，新增记录允许。即使原文件不能解析也按原字节备份、
核对和恢复，不在安装中“修复”成空记录。博物馆索引按已有类型读取：`task-note` 使用
`dataFileName` 指向原 JSON 藏品，旧网页仍使用 `fileName`；两者都核对内容及索引并沿原
回滚路径恢复。这里不调用模型、不整理记录，也不新增备份格式或存储 owner。
桌宠 `activity_sessions` 的既有维护策略按 `end_time` 保留 90 天；安装快照记录原行结束时间，仅允许在检查时已经越过该期限的行自然清理。未过期行缺失、存活行稳定内容改变、整表丢失仍回滚；缺少结束时间的旧快照仍严格检查，不将此表整体标为滚动数据。此规则与 `ActivityStore.performMaintenance` 的实际保留期同步维护。

WebView 连续性同时核对原 `ctyun_handoff_summary` 与 `ctyun_continue_from`，保留已确认但
尚未首发的绑定包及旧版交接值；安装窗口内丢失／改写会触发原回滚。这不表示未提交草稿
已经持久化，也不表示消息已被引擎接收。

## 构建与安装证据

必须分别记录：

| 层级 | 证据 |
|---|---|
| S 源码 | Git diff/commit 与目标实现 |
| T 测试 | 实际命令、退出码和测试结果 |
| B 构建 | 新 `.app` 由当前源码构建完成 |
| I 安装 | `/Applications/云宝工作台.app` 已替换 |
| R 运行 | 主进程、sidecar、桌宠/刘海和 `/health` 一致，旧桌宠引擎未启动 |
| U 用户验收 | 用户在安装态真实操作确认 |

分享测试结果时请去除本机路径、配置和会话内容。

使用隔离发布分支时，安装完成还需核对这批产品差额是否已回到后续开发主线。
在授权范围内用 Git 差额选择性集成，并验证与主线既有消费者的组合；不能整分支覆盖
并行代码，也不能因 release ref 已保存就视为主线已包含修复。仍只存在于发布分支的
修复须在当前状态中明确列为待集成，避免下一轮从 main 构建时丢失。该核对沿用 Git
提交、diff 和现有测试，不新增版本账本；主线收口不要求重装产品内容未变的有效 App。

## 缓存与垃圾

缓存分三类：

- **有效增量缓存**：能显著缩短下一次构建，且可由锁文件和源码重新验证；
- **一次性临时目录**：能确认其创建方、使用状态及可重建性时回收。
- **历史包与备份**：安装产生的回滚包、失败现场、业务数据和 WebView 各有用途，逐项确认依赖及保留来源。

审计：

```bash
./scripts/cleanup-build-artifacts.sh --before YYYY-MM-DD
```

该入口列出早于本地午夜截止日期的安装目录与构建暂存目录。加 `--apply` 时只移除
仍为空的经典版安装目录，使用 `rmdir` 复查空性。回滚、失败 App 和非空目录进入人工核销，
日期本身不证明可清理。安装日志按实际 App 包计数，空目录不计入。

App 回滚副本在 `/private/tmp/yunbao-workstation-install.*`，长期数据和 WebView 快照在
`~/Library/Application Support/yunbao-workstation-backups`。将当前包之前的可用回滚 App 与
对应的完整数据和 WebView 快照配对保留。版本指纹相同也可能是不同安装时点，不能据此去重
数据快照。另保留恢复过遗失资料的来源、跨格式迁移的前一份快照，以及待处置的失败现场。
APFS 目录大小是空间估算，实际释放通过清理前后的磁盘占用复查。G2、官方参考环境及其各自备份
使用对应工作线的入口核对。

允许在最终安装验真后显式清除的仓库内可重建路径仅包括：前台 `dist`、Rust `target`、
orchestrator 的 `build/dist`、桌宠嵌入 staging 和 Vite 临时缓存。删除前必须逐个解析为
仓库内绝对路径，删除后必须复查路径不存在，并再次确认安装应用签名、`/health` 和产品进程
正常。依赖目录、固定引擎源、用户数据和本地 Git 恢复对象不属于此清单。

归档工作树前检查分支唯一提交、未提交内容、忽略的必要测试证据、运行进程与对话引用。Codex
管理的 worktree 使用其可恢复归档入口，手工 worktree 与独立克隆按实际 Git 归属核对。

## 禁止

- 不运行旧 Clutch、DMG、GitHub Release 或独立桌宠安装流程。
- 不用 `reset`、`checkout`、`clean` 或删除缓存来掩盖构建问题。
- 不用历史缓存的存在证明当前源码可以独立构建。
- 不把构建完成写成已安装，也不把安装完成写成用户验收闭环。
- 不绕过 `install-macos-app.sh` 手工覆盖正式 App，不自动删除版本前数据快照。
