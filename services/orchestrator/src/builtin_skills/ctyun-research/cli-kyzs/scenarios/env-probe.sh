#!/bin/bash
# ============================================================
# env-probe.sh — 科研助手开发机【环境探查 + 冲突分析】· 基础能力(universal)
#
# 定位：这是 cli-kyzs 的「基础能力」，不是某个场景的安装脚本。
#   装什么/怎么修坑 = leaf(个性化，按机沉淀)；
#   「先探清环境、分析冲突、给建议、自动发现挂载路径」= base(对所有任务都先做这一步)。
#
# 用法（经 SSH base64 下发到开发机，只读探查，不改环境）：
#   WANT="vllm" bash env-probe.sh           # 探查 + 针对"要装/跑 vllm"做冲突分析
#   WANT="docker open-webui" bash env-probe.sh
#   bash env-probe.sh                        # 仅探查
#
# 输出：结构化环境画像 + (给 WANT 时)冲突分析与建议；
#       机器可读行 DISCOVERED_DISK=<path> / HAS_DOCKER=<0|1> / PY=<path> 供下游脚本 grep 复用。
# ============================================================
set -uo pipefail
WANT="${WANT:-}"
# 科研助手镜像 python 常在 /opt/conda/bin，bare SSH PATH 没有 → 自适应补上
[ -d /opt/conda/bin ] && export PATH="/opt/conda/bin:$PATH"

echo "##### 科研助手环境画像 #####"
echo "[host] $(hostname) | user=$(whoami) | $(uname -m)"

echo "== ① 硬件(GPU/显存/驱动/CUDA) =="
if command -v nvidia-smi >/dev/null 2>&1; then
  nvidia-smi --query-gpu=name,memory.total,memory.free,driver_version --format=csv,noheader 2>&1 | sed 's/^/  /'
else
  echo "  无 nvidia-smi → CPU 机或驱动缺失"
fi

echo "== ② 存储(容量 + 自动发现持久挂载路径) =="
df -h 2>/dev/null | awk 'NR==1 || /overlay|\/home|\/data|dataset|\/mnt/' | sed 's/^/  /'
# 自动发现"可写的持久盘"：科研文件挂载点 / 本地盘 / 兜底本地。点8：脚本自适应这个路径，不写死。
DISK=""; PERSIST=""
# 🔴 最优先: 已挂载的科研文件(df 里 /home/dataset-assist-N/<名>，真持久·删机不丢)——比本地盘更该推荐
#    (真机实测: 父目录 /home/dataset-assist-0 是 root:不可写，真正可写持久的是其下 JuiceFS/SFS 子挂载)
RESEARCH=$(df -P 2>/dev/null | awk '$NF ~ /^\/home\/dataset-assist-[0-9]+\// {print $NF}' | head -1)
if [ -n "$RESEARCH" ] && [ -w "$RESEARCH" ]; then
  DISK="$RESEARCH"; PERSIST="科研文件挂载/持久(删机不丢)"
else
  for c in /home/dataset-assist-0 /home/dataset-assist-1 /data /mnt/localdisk /localdisk "$HOME/localdisk"; do
    [ -d "$c" ] && [ -w "$c" ] && { DISK="$c"; PERSIST="可写目录/持久性未确认"; break; }
  done
fi
[ -z "$DISK" ] && { DISK="$HOME"; PERSIST="本地盘/临时(删机丢)"; }
echo "  候选路径: $DISK  ($PERSIST)；请结合真实挂载和云资源详情核对生命周期"
echo "DISCOVERED_DISK=$DISK"

echo "== ③ docker(装没/daemon/dind/存储路径) =="
if command -v docker >/dev/null 2>&1; then
  echo "  $(docker --version 2>&1)"
  if docker info >/dev/null 2>&1; then
    docker info --format '  driver={{.Driver}} root={{.DockerRootDir}} 容器数={{.Containers}}' 2>/dev/null
    echo "  ✅ docker daemon 可用"; HAS_DOCKER=1
  else
    echo "  ⚠️ docker 装了但 daemon 不可用 → 建机需 dindEnabled + 本地盘(localStorageInfo)"; HAS_DOCKER=0
  fi
else
  echo "  ❌ 无 docker → 建机时需开 dindEnabled(且区支持本地盘)"; HAS_DOCKER=0
fi
echo "HAS_DOCKER=$HAS_DOCKER"

echo "== ④ python/框架(版本/位置/已装关键包) =="
for py in python python3 /opt/conda/bin/python; do
  command -v "$py" >/dev/null 2>&1 && echo "  $py → $($py --version 2>&1) @ $(command -v $py)"
done
PY=$(command -v python 2>/dev/null || command -v python3 2>/dev/null || echo "")
echo "PY=$PY"
# pip 本身（装包工具，六类采集之一）+ nvcc（CUDA toolkit 版本，区别于驱动级 CUDA）
if [ -n "$PY" ]; then echo "  pip: $($PY -m pip --version 2>&1 | awk '{print $1,$2}' || echo 未装)"; fi
if command -v nvcc >/dev/null 2>&1; then echo "  nvcc(CUDA toolkit): $(nvcc --version 2>&1 | grep -i release | sed 's/^.*release/release/')"; else echo "  nvcc: 无(仅驱动级CUDA，编译类扩展可能需装 toolkit)"; fi
echo "  隔离env工具: uv=$(command -v uv >/dev/null 2>&1 && uv --version 2>&1 | awk '{print $2}' || echo 未装) | conda=$(command -v conda >/dev/null 2>&1 || [ -x /opt/conda/bin/conda ] && echo 有 || echo 无)  (建隔离env首选 uv+国内源, conda兜底)"
if [ -n "$PY" ]; then
  $PY -c "
import importlib.util as u
for p in ['torch','transformers','vllm','modelscope','accelerate','xformers']:
    s=u.find_spec(p)
    v='未装'
    if s:
        try: v=__import__(p).__version__
        except Exception as exc: v='导入失败: '+type(exc).__name__+': '+str(exc)
    print('  %-13s %s'%(p+':',v))
" 2>/dev/null
  $PY -c "import torch;print('  torch-cuda:',torch.version.cuda,'| cuda_avail',torch.cuda.is_available())" 2>/dev/null
fi

if [ "${CTYUN_PROBE_NETWORK:-0}" = 1 ]; then
echo "== ⑤ 镜像源连通(pip/docker/model，仅网络可达性，不代表镜像可信) =="
# HTTP 000=不通；registry /v2/ 常回 401(需凭据)=主机可达，也算 ✓
probe(){ c=$(curl -s -m 6 -o /dev/null -w "%{http_code}" "$2" 2>/dev/null); echo "  $1: HTTP $c $([ "$c" = 000 ] && echo ✗不通 || echo ✓可达)"; }
probe "pip-清华"        "https://pypi.tuna.tsinghua.edu.cn/simple/"
probe "docker-1ms"      "https://docker.1ms.run/v2/"
probe "docker-daocloud" "https://docker.m.daocloud.io/v2/"
probe "ghcr-南大"       "https://ghcr.nju.edu.cn/v2/"
probe "quay-南大"       "https://quay.nju.edu.cn/v2/"
probe "hf-mirror"       "https://hf-mirror.com"
probe "modelscope"      "https://modelscope.cn"

echo "== ⑥ 网络出口 =="
EIP=$(curl -s -m 6 https://ifconfig.me 2>/dev/null || curl -s -m 6 https://api.ipify.org 2>/dev/null)
echo "  出口IP: ${EIP:-取失败} (对外端口白名单用得上)"
else
  echo "网络探查未启用；确需检查镜像源/出口IP时显式设置 CTYUN_PROBE_NETWORK=1"
fi

if [ -n "$WANT" ]; then
  echo "== ⑦ 冲突分析: 要装/跑 '$WANT' =="
  # base 规则(不写死具体包版本，给通用判定 + 下游 leaf 现场补具体)
  if echo "$WANT" | grep -qiE "vllm|xformers|flash-attn|deepspeed|apex|bitsandbytes"; then
    echo "  ⚠️[ABI绑定·重型] 与 torch 版本死绑："
    echo "     现有 torch 在→钉它装兼容版(不重下CUDA)；冲突/python<3.9→建隔离env(uv 配国内源优先·秒级·无 stdin 坑 / conda 兜底)；禁 --no-deps 硬凑；起服务前验 import+cuda.is_available()。"
  fi
  if echo "$WANT" | grep -qiE "docker|open-webui|nginx|redis|prometheus|playwright"; then
    [ "${HAS_DOCKER:-0}" = 1 ] && echo "  ✅[docker] daemon 就绪" || echo "  ⚠️[docker] daemon 不可用→建机需 dindEnabled+本地盘"
    echo "     拉镜像选源：Hub→docker.1ms.run/docker.m.daocloud.io ; ghcr/quay/gcr/nvcr→*.nju.edu.cn(南大,比1ms快) ; HF模型→加 HF_ENDPOINT=https://hf-mirror.com"
    echo "     配对端口：核对当前控制台发布的监听端口，不把历史示例端口当固定值"
    echo "     配对磁盘：先核对上面候选路径的真实挂载和持久性，再配置 volume → $DISK"
  fi
  if echo "$WANT" | grep -qiE "python3\.(9|1[0-9])|py31|conda env"; then
    echo "  ⚠️[python版本] 目标 python 与镜像自带不同 → 用 conda/uv 建隔离 env，勿动 base。"
  fi
  echo "  → 报错归因口诀：import 报 No module=依赖缺；undefined symbol/ABI=版本不匹配；CUDA/driver=环境(驱动/卡)。"
  echo "    🔴 但 cli-kyzs API 报 PermissionDenied/InsufficientBalance/QuotaExceeded/InvalidArgument = 账号/计费/参数层，【不是机器环境】，别装软件/改环境绕（去控制台 IAM/充值/提配额）。"
fi
echo "##### 画像结束 #####"
