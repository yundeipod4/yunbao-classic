#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
天翼云科研助手（批量计算 BC）CLI — cli-kyzs
==========================================
独立于 ctyun-cli，技术栈一致（EOP 签名）。50 命令 = 27 只读/决策 + 21 写 + 2 凭据(config)；
其中 zone/survey/flavors/precheck 为决策聚合视图（封装 44 BC API + 客户端聚合）。
写操作支持 --dry-run（只回显请求 body 不实际调用）。
认证：复用 ~/.ctyun/config 或环境变量 CTYUN_AK/CTYUN_SK；config init 可零依赖 bootstrap。
🔴 信封顶层 statusCode=="200" 仅 HTTP 层；业务错误在 returnObj.status.code（权限/欠费/配额/参数），
   api_client 已显式归因为「非环境问题」并 raise（见 _ERROR_ATTRIBUTION）。
"""

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from core.config import load_config
# api_client/services 依赖 requests；config/--help 等纯本地命令不需要它
# → 容错导入，让 `cli-kyzs config init` 能在 requests 尚未安装的全新机器上 bootstrap。
try:
    from core.api_client import BCClient, BCApiError
    from services.kyzs import KyzsService
except ModuleNotFoundError as exc:
    if exc.name not in {"requests", "urllib3"}:
        raise
    BCClient = KyzsService = None

    class BCApiError(Exception):
        pass


def _out(data):
    print(json.dumps(data, ensure_ascii=False, indent=2))


def _yn(v):
    if v is None:
        return "未返回"
    return "✅" if v else "—"


def _fmt_ide_detail(d):
    """开发机详情人话化：突出 state / 打开地址(openLink) / 科研文件挂载路径。
    已删资源 detail 返回 status.code=NotFound（非空响应），此处优雅提示而非崩在缺字段上。"""
    if (d.get("status") or {}).get("code") == "NotFound":
        return "  ❌ 开发机不存在（已删除或 ID 错误）"
    name = d.get("name") or d.get("ideName") or ""
    lines = [
        f"开发机 {name} [{d.get('state', '?')}]",
        f"  类型={d.get('ideType')} 框架={d.get('framework')} 架构={d.get('arch')} "
        f"docker={_yn(d.get('dindEnabled'))} ssh={_yn(d.get('sshEnabled'))}",
        f"  打开地址({'就绪✅' if d.get('urlReady') else '未就绪⏳(RUNNING 后生成)'}): "
        f"{d.get('openLink') or '—'}",
    ]
    if d.get("sshEnabled") and d.get("sshCommand"):
        lines.append(f"  SSH 登录: {d.get('sshCommand')}  (SSH白名单 {d.get('sshClientIps', '?')})")
    if d.get("dindEnabled"):
        lines.append("  ⚠️ 对外端口(发布服务的公网访问地址/监听端口/对外白名单)=仅控制台·API取不到 "
                     "→ 开发机→配置→对外端口→「访问地址」列(公网IP:端口)")
    for m in (d.get("researchStorageInfo") or []):
        ro = ",只读" if m.get("readOnly") else ""
        lines.append(f"  科研文件挂载: storageId={m.get('storageId')} {m.get('storageName', '')} "
                     f"→ {m.get('mountPath')} ({m.get('type', '')}{ro})")
    if d.get("localStorageInfo"):
        lines.append(f"  本地盘: {json.dumps(d.get('localStorageInfo'), ensure_ascii=False)}")
        lines.append("  ⚠️ 本地盘/home 不能据此认定持久；停启前核对真实持久化配置、挂载与备份")
    return "\n".join(lines)


def _fmt_storage_detail(d):
    """科研文件详情人话化：state 在嵌套 storageResearch 下（非顶层）。"""
    if (d.get("status") or {}).get("code") == "NotFound":
        return "  ❌ 科研文件不存在（已删除或 ID 错误）"
    sr = d.get("storageResearch") or {}
    return "\n".join([
        f"科研文件 {sr.get('storageName', '')} [{sr.get('state', '?')}]",
        f"  storageId={sr.get('storageId')} 规格={sr.get('specName', '')} "
        f"容量={sr.get('volumeSize')}Gi 类型={sr.get('provider', '')}",
        f"  regionId={sr.get('regionId')} 企业项目={sr.get('projectName') or sr.get('projectId')}",
        f"  访问地址={sr.get('accessUrl', '')}",
    ])


def _fmt_ide_list(d):
    """展示实际字段；创建时间不是本次开机时长，停机配置不是已停时长。"""
    rows = []
    for i in d.get("ides", []):
        st = i.get("state", "?")
        billing = "费用以当前计费配置与账单为准"
        dur = f"创建于{i['createTime']}" if i.get("createTime") else ""
        autostop = f" 自停={i.get('autoStop')}" if i.get("autoStop") else ""
        froze = " ⚠️已冻结(原因待核对)" if i.get("isFreezed") else ""
        rows.append(
            f"  id={str(i.get('id')):<10} {str(i.get('ideName','')):<24} [{st:<9}] "
            f"{i.get('ideType','')}/{i.get('framework','')} 区={i.get('regionName','')} "
            f"{billing} {dur}{autostop} 打开{'✅' if i.get('urlReady') else '⏳'}{froze}")
    return "\n".join(rows) or "  (无开发机)"


def _fmt_ssh_list(d):
    """SSH 公钥列表：id / 名称 / 绑定开发机 / 创建时间（--table 人话化）。"""
    keys = d.get("publicKeyInfo") or d.get("publicKeys") or []
    rows = []
    for k in keys:
        binds = k.get("bindingIdeInfo") or []  # 一把 key 可绑多台开发机 → list
        names = ",".join(str(b.get("ideName") or b.get("ideId")) for b in binds) if binds else "未绑定"
        rows.append(f"  id={str(k.get('id')):<8} {str(k.get('name','')):<24} 绑定={names}  建于{k.get('createTime','')}")
    return "\n".join(rows) or "  (无公钥)"


def _fmt_custom_images(d):
    """自定义/私有镜像：与 public-images 同款人话表（imageId/名称/框架·cuda·IDE）。"""
    imgs = d.get("images") or d.get("customImages") or d.get("rows") or []
    rows = [f"  imageId={str(i.get('imageId')):<6} {i.get('name','')}  "
            f"[{i.get('aiFramework','')}/{i.get('cudaVersion','')}/{i.get('ideType','')}]" for i in imgs]
    return "\n".join(rows) or "  (无自定义镜像)"


def _pool_errors(data):
    return [f"池 {e['resourcePoolId']} 区域列表未知：{e['error']}" for e in data["poolErrors"]]


def _fmt_zones(data):
    rows = [f"已列出 {data['totalZones']} 个可用区", *_pool_errors(data)]
    for z in data["zones"]:
        rows.append(f"  {z.get('regionCnName') or ''} {z['regionName']} regionId={z['regionId']} "
                    f"池{z['poolId']}/{z['state']}  本地盘{_yn(z['localDisk'])} "
                    f"对外端口{_yn(z['externalPort'])} 数据集{_yn(z['shareDataset'])}")
    return "\n".join(rows)


def _fmt_ide_flavors(data):
    catalogs = data.get("regions", [data])
    items = [item for catalog in catalogs for item in catalog.get("flavors", [])]
    body = _fmt_flavor_catalog(data)
    if items and all(item.get("availableInstanceCount") is None for item in items):
        return (
            "库存信息：目录未提供库存台数，当前能开几台未知。\n"
            "该目录也不提供交付日期。按期订购须向资源供应方核实所需整机台数和最早交付日。\n"
            f"{body}"
        )
    return body


def _fmt_flavor_catalog(data):
    if "regions" in data:
        regions = data["regions"]
        if not regions and data["complete"]:
            return "没有可见区域"
        queried = data["queriedRegionCount"]
        header = f"已查 {queried}/{len(regions)} 个可见区域的规格" if regions else "尚未取得区域列表"
        if queried < len(regions):
            header += "，其余区域的规格未知"
        filters = data["filters"]
        limits = [filters.get("specType")]
        if "gpuCount" in filters:
            limits.append(f"{filters['gpuCount']} 卡")
        if filters["sellableOnly"]:
            limits.append("仅在售")
        if any(limits):
            header += "（" + "、".join(s for s in limits if s) + "）"
        return "\n".join([header, *_pool_errors(data), *(_fmt_flavor_catalog(item) for item in regions)])
    region = data.get("regionName", "")
    if "error" in data:
        return f"{region} 规格查询失败：{data['error']}"
    if data.get("apiStatus"):
        return f"{region} 目录未取得：{data['apiStatus'].get('message')}"
    rows = [f"{region} 共 {data.get('total')} 种规格，确认在售 {data.get('sellableCount')} 种；下单状态来自 listResourceSpecs.sellout"]
    if "excludedUnknownSaleSpecIds" in data:
        rows[0] = f"{region} 仅列确认在售：{data['sellableCount']} 种规格"
        unknown_ids = data["excludedUnknownSaleSpecIds"]
        if unknown_ids:
            rows.append("  下单状态仍未知（未入选）："
                        + "、".join(f"specId={spec_id}" for spec_id in unknown_ids))
    for item in data.get("flavors", []):
        hardware = item["specType"]
        if hardware == "GPU":
            total = item.get("gpuTotalMemGb")
            capacity = f"{total:g} GB" if total is not None else "未知"
            hardware = (f"每台配置 {item.get('gpuCount') or '?'}×{item.get('gpuModel') or 'GPU'} "
                        f"单卡显存 {item.get('gpuMem') or '?'} GB，整机标称显存 {capacity}")
        order = {True: "目录在售", False: "暂不可下单（售罄）", None: "可售性待核对"}[item["sellable"]]
        count = item.get("availableInstanceCount")
        units = "未知" if count is None else f"{count} 台"
        cpu, memory = item["cpu"], item["memGi"]
        processor = f"{cpu} 核" if cpu is not None else "CPU 核数未知"
        ram = f"{memory} GiB" if memory is not None else "内存未知"
        rows.append(f"  {region} · specId={item['specId']} {hardware} {processor} / {ram}"
                    f"  下单状态：{order} ｜ 当前可开台数：{units}")
    return "\n".join(rows)


def _fmt_pool_survey(data):
    rows = [f"已查询 {data['count']} 个区域的规格在售状态，接口未提供可开台数", *_pool_errors(data)]
    for zone in data["survey"]:
        hardware = [f"{kind}（{count} 种规格）" for kind, count in zone["gpu"].items()]
        if zone["cpuSpecs"]:
            hardware.append(f"CPU {zone['cpuSpecs']} 种规格")
        rows.append(
            f"{zone['region']}（池 {zone['pool']}） {zone['availableSpecs']}项可售规格 "
            + "、".join(hardware)
            + f"  本地盘{_yn(zone['localDisk'])} 对外端口{_yn(zone['externalPort'])} 数据集{_yn(zone['dataset'])}"
        )
        if zone["unknownSaleSpecs"]:
            rows.append(f"  另有 {zone['unknownSaleSpecs']} 种规格的在售状态待核")
        for disk in zone["localStorageSpecs"] or []:
            rows.append(f"  specId={disk['specId']} 本地盘可开 {disk['localGb']} GB")
    for item in data["errors"]:
        target = f"{item['regionName']}（池 {item['resourcePoolId']}）"
        field = f"规格 {item['specId']} 的本地盘容量" if "specId" in item else "可售规格"
        rows.append(f"{target} {field}未知（{item['operation']}）：{item['error']}")
    return "\n".join(rows)


# 人话输出格式化器（--table 时用）：把裸 JSON 翻成可读行，对齐 skill「说人话」
FORMATTERS = {
    ("pool", "list"): lambda d: "\n".join(
        f"  [{r.get('state'):<8}] id={r.get('id'):<6} {r.get('clusterName','')}  {r.get('resourcePoolName','')}"
        for r in d.get("resources", [])) or "  (无资源池)",
    ("pool", "survey"): _fmt_pool_survey,
    ("zone", "list"): _fmt_zones,
    ("ide", "flavors"): _fmt_ide_flavors,
    ("queue", "list"): lambda d: "\n".join(
        f"  id={q.get('id'):<8} {q.get('queueName',''):<26} 池{q.get('resourcePoolId')} "
        f"CPU{q.get('allocatedCpu')}/{q.get('capabilityCpu')} GPU{q.get('allocatedGpu')}/{q.get('capabilityGpu')}"
        for q in d.get("queues", [])) or "  (无队列)",
    ("ide", "public-images"): lambda d: "\n".join(
        f"  imageId={i.get('imageId'):<6} {i.get('name','')}  [{i.get('aiFramework','')}/{i.get('cudaVersion','')}/{i.get('ideType','')}]"
        for i in d.get("images", [])) or "  (无镜像)",
    ("ide", "precheck"): lambda d: (
        f"前置校验 {'✅ 全过(可创建)' if d.get('ok') else '❌ 有阻断项(勿创建)'} "
        f"[区{d.get('regionName')}→池{d.get('poolId')} regionId={d.get('regionId')}]\n" + "\n".join(
            f"  {'✅' if c['ok'] else '❌'} {c['rule']}: {c['detail']}" for c in d.get("checks", []))),
    ("storage", "specs"): lambda d: "\n".join(
        f"  specId={s.get('specId'):<6} {s.get('specName','')}  最小{s.get('extraInfo',{}).get('minSize')}Gi "
        f"provider={s.get('extraInfo',{}).get('provider')}"
        for s in d.get("specs", [])) or "  (无规格)",
    ("ide", "detail"): _fmt_ide_detail,
    ("storage", "detail"): _fmt_storage_detail,
    ("ide", "list"): _fmt_ide_list,
    ("ssh", "list"): _fmt_ssh_list,
    ("ide", "custom-images"): _fmt_custom_images,
    ("storage", "list"): lambda d: "\n".join(
        f"  storageId={str(s.get('storageId')):<8} {str(s.get('storageName','')):<22} [{s.get('state','?'):<9}] "
        f"{s.get('specName','')} {s.get('volumeSize')}Gi/{s.get('provider','')} 区={s.get('regionId')}"
        for s in d.get("storageResearches", [])) or "  (无科研文件)",
}


def _build_service(dry_run=False, profile="default"):
    if BCClient is None:
        raise ValueError("所选 Python 环境缺少 requests；请显式安装到该环境后重试，未自动安装")
    cfg = {"access_key": "", "secret_key": ""} if dry_run else load_config(profile)
    return KyzsService(BCClient(cfg["access_key"], cfg["secret_key"], dry_run=dry_run))


def _json(s):
    return json.loads(s) if s else None


def _page(p, project=False):
    p.add_argument("--page-num", type=int); p.add_argument("--page-size", type=int)
    if project:
        p.add_argument("--project-id")
    return p


def _w(p):
    """写操作通用：加 --dry-run（只回显请求体，不实际调用）"""
    p.add_argument("--dry-run", action="store_true", help="只回显将发送的请求 body，不实际调用")
    return p


def _t(p):
    """加 --table：人话可读输出（替代裸 JSON），见 FORMATTERS"""
    p.add_argument("--table", action="store_true", help="人话表格输出(替代裸 JSON)")
    return p


def _build_parser():
    ap = argparse.ArgumentParser(prog="cli-kyzs", description="天翼云科研助手（批量计算 BC）CLI",
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--profile", default="default", metavar="NAME",
                    help="凭据 profile（默认 default；置于 group 前，如 cli-kyzs --profile prod ide list）")
    G = ap.add_subparsers(dest="group", metavar="GROUP")

    # ===== config 凭据配置（本地，零依赖 ctyun-cli）=====
    s = G.add_parser("config", help="凭据配置(init/show)").add_subparsers(dest="action", metavar="ACTION")
    pi = s.add_parser("init", help="[写]交互式写入凭据到 ~/.ctyun/config（零依赖 ctyun-cli）")
    pi.add_argument("--ak", help="Access Key（不给则交互输入）")
    pi.add_argument("--sk", help="Secret Key（不给则交互输入）")
    pi.add_argument("--endpoint", help="可选，自定义端点")
    pi.add_argument("--region", help="可选，默认 region")
    pi.add_argument("--secure", action="store_true", help="SK 隐藏输入(getpass)")
    pi.add_argument("--non-interactive", action="store_true", help="不交互，仅用 --ak/--sk")
    pi.add_argument("--force", action="store_true", help="profile 已存在时不提示直接覆盖")
    s.add_parser("show", help="显示当前生效凭据来源(脱敏)")

    # ===== pool 资源池 =====
    s = G.add_parser("pool", help="资源池").add_subparsers(dest="action", metavar="ACTION")
    _t(_page(s.add_parser("list", help="资源池列表")))
    s.add_parser("detail", help="资源池详情").add_argument("--resource-pool-id", type=int, required=True)
    s.add_parser("regions", help="可用区列表").add_argument("--resource-pool-id", type=int, required=True)
    p = s.add_parser("specs", help="规格列表"); p.add_argument("--resource-pool-id", type=int, required=True)
    p.add_argument("--region-name", required=True); _t(_page(p))
    s.add_parser("shared-quotas", help="共享集群+配额").add_argument("--cluster-id", type=int)
    p = s.add_parser("local-storage", help="本地盘余量")
    p.add_argument("--region-name-eng", required=True); p.add_argument("--spec-id", type=int, required=True)
    p = _t(s.add_parser("survey", help="运行中资源池的可售算力汇总（完整规格目录用 zone list 和 ide flavors）"))
    p.add_argument("--spec-type", help="GPU/GENERAL/NPU 过滤"); p.add_argument("--gpu-model", help="卡型模糊匹配(如 A100/4090)")
    p.add_argument("--with-local-storage", action="store_true", help="加查每规格本地盘可开通容量(docker用,慢)")
    _w(s.add_parser("init", help="[写]一键初始化资源池+队列"))
    p = _w(s.add_parser("create", help="[写]创建资源池"))
    p.add_argument("--cluster-id", type=int, required=True); p.add_argument("--resource-pool-name", required=True)
    _w(s.add_parser("delete", help="[写]删除资源池")).add_argument("--resource-pool-id", type=int, required=True)

    # ===== queue 队列 =====
    s = G.add_parser("queue", help="队列").add_subparsers(dest="action", metavar="ACTION")
    _t(_page(s.add_parser("list", help="队列列表"), project=True))
    s.add_parser("instances-quota", help="实例和配额").add_argument("--queue-id", type=int, required=True)
    p = _w(s.add_parser("create", help="[写]创建队列"))
    for a, t, r in [("--queue-name", str, True), ("--resource-pool-id", int, True),
                    ("--cpu", int, True), ("--gpu", int, True), ("--memory", int, True), ("--project-id", str, False)]:
        p.add_argument(a, type=t, required=r)
    p = _w(s.add_parser("update", help="[写]更新队列"))
    for a, t in [("--queue-id", int), ("--cpu", int), ("--gpu", int), ("--memory", int)]:
        p.add_argument(a, type=t, required=True)
    _w(s.add_parser("delete", help="[写]删除队列")).add_argument("--queue-id", type=int, required=True)

    # ===== job 并行计算 =====
    s = G.add_parser("job", help="并行计算作业").add_subparsers(dest="action", metavar="ACTION")
    p = _page(s.add_parser("list", help="作业列表"), project=True)
    p.add_argument("--name"); p.add_argument("--state", help="状态,逗号分隔")
    s.add_parser("detail", help="作业详情").add_argument("--training-job-id", required=True)
    p = s.add_parser("logs", help="任务日志")
    for a in ["--training-job-id", "--pod-name", "--begin-timestamp", "--end-timestamp"]:
        p.add_argument(a, required=True)
    _page(p)
    _w(s.add_parser("create", help="[写]创建作业(复杂,用 --body-json)")).add_argument(
        "--body-json", required=True, help="完整请求体 JSON")
    _w(s.add_parser("start", help="[写]启动作业")).add_argument("--training-job-id", required=True)
    _w(s.add_parser("stop", help="[写]停止作业")).add_argument("--training-job-id", required=True)
    _w(s.add_parser("delete", help="[写]删除作业")).add_argument("--training-job-id", required=True)

    # ===== ide 开发机 =====
    s = G.add_parser("ide", help="开发机").add_subparsers(dest="action", metavar="ACTION")
    _t(_page(s.add_parser("list", help="开发机列表"), project=True))
    _t(s.add_parser("detail", help="开发机详情")).add_argument("--ide-id", type=int, required=True)
    p = _page(s.add_parser("public-images", help="公共镜像/框架")); p.add_argument("--image-type", type=int); _t(p)
    _t(_page(s.add_parser("custom-images", help="自定义镜像"), project=True))
    p = s.add_parser("flavors", help="区域规格目录，包含暂不可售规格")
    scope = p.add_mutually_exclusive_group(required=True)
    scope.add_argument("--region-name")
    scope.add_argument("--all-regions", action="store_true", help="列各可见区域的规格及查询失败项")
    p.add_argument("--resource-pool-id", type=int, help="指定区域所在池")
    p.add_argument("--sellable-only", action="store_true", help="仅保留可售规格，默认列出全部"); p.add_argument("--spec-type", choices=["GPU", "GENERAL", "NPU"])
    p.add_argument("--gpu-count", type=int); _t(p)
    p = s.add_parser("precheck", help="创建开发机前置校验(一次性做对:校验跨字段依赖)")
    p.add_argument("--region-name", required=True)
    p.add_argument("--spec-id", type=int); p.add_argument("--queue-id", type=int)
    p.add_argument("--dind-enabled", action="store_true"); p.add_argument("--local-storage", action="store_true")
    p.add_argument("--ssh-enabled", action="store_true"); p.add_argument("--ssh-keys"); p.add_argument("--ssh-client-ips")
    p.add_argument("--research-storage-id", type=int); _t(p)
    # 写
    p = _w(s.add_parser("create", help="[写]创建开发机"))
    p.add_argument("--name", required=True); p.add_argument("--image-id", type=int, required=True)
    p.add_argument("--queue-id", type=int, required=True); p.add_argument("--region-name", required=True)
    p.add_argument("--spec-id", type=int, required=True); p.add_argument("--image-type", type=int)
    p.add_argument("--project-id"); p.add_argument("--auto-stop", choices=["ON", "OFF"])
    p.add_argument("--stop-duration", type=int)
    p.add_argument("--ssh-enabled", action="store_true"); p.add_argument("--ssh-keys", help="密钥id,逗号分隔")
    p.add_argument("--ssh-client-ips", help="CIDR白名单,逗号分隔")
    p.add_argument("--dind-enabled", action="store_true", help="启用docker(需可用区支持本地盘+配本地盘)")
    p.add_argument("--research-storage-info", help="科研文件挂载 JSON 数组")
    p.add_argument("--local-storage-info", help="本地盘 JSON 对象")
    p = _w(s.add_parser("launch", help="[写]启动开发机(可重设SSH/docker)；⚠️stop→launch 重启会清空本地盘+home，挂本地盘的机请先确认数据已落科研文件卷"))
    p.add_argument("--ide-id", type=int, required=True); p.add_argument("--auto-stop", choices=["ON", "OFF"])
    p.add_argument("--stop-duration", type=int); p.add_argument("--ssh-enabled", action="store_true")
    p.add_argument("--ssh-keys"); p.add_argument("--ssh-client-ips"); p.add_argument("--dind-enabled", action="store_true")
    _w(s.add_parser("stop", help="[写]停止开发机")).add_argument("--ide-id", type=int, required=True)
    _w(s.add_parser("delete", help="[写]删除开发机")).add_argument("--ide-id", type=int, required=True)
    _w(s.add_parser("delete-custom-image", help="[写]删除自定义镜像")).add_argument("--image-id", type=int, required=True)

    # ===== ssh 公钥 =====
    s = G.add_parser("ssh", help="SSH 公钥").add_subparsers(dest="action", metavar="ACTION")
    _t(_page(s.add_parser("list", help="公钥列表")))
    p = _w(s.add_parser("create", help="[写]创建公钥"))
    p.add_argument("--name", required=True); p.add_argument("--public-key", required=True)
    _w(s.add_parser("delete", help="[写]删除公钥")).add_argument("--id", type=int, required=True, dest="key_id")

    # ===== storage 科研文件 =====
    s = G.add_parser("storage", help="科研文件").add_subparsers(dest="action", metavar="ACTION")
    p = _t(_page(s.add_parser("list", help="科研文件列表"), project=True)); p.add_argument("--region-name")
    _t(s.add_parser("specs", help="存储规格")).add_argument("--region-id", type=int, required=True)
    _t(s.add_parser("detail", help="科研文件详情")).add_argument("--storage-id", type=int, required=True)
    p = _w(s.add_parser("create", help="[写]创建科研文件"))
    p.add_argument("--name", required=True); p.add_argument("--spec-id", type=int, required=True)
    p.add_argument("--volume-size", type=int, required=True); p.add_argument("--region-id", type=int, required=True)
    p.add_argument("--project-id")
    _w(s.add_parser("delete", help="[写]删除科研文件")).add_argument("--storage-id", type=int, required=True)
    p = _w(s.add_parser("resize", help="[写]扩容(volume-size=增量GB,非目标总量)"))
    p.add_argument("--storage-id", type=int, required=True)
    p.add_argument("--volume-size", type=int, required=True,
                   help="🔴扩容【增量】GB,非目标总量!如 10Gi 文件传 20→变 30Gi(实测);Hpfs 需 512 整数倍")

    # ===== image 镜像 =====
    s = G.add_parser("image", help="镜像组织").add_subparsers(dest="action", metavar="ACTION")
    s.add_parser("orgs", help="镜像组织列表").add_argument("--org-region-id", type=int, required=True)
    s.add_parser("org-regions", help="组织区域列表")
    p = _w(s.add_parser("save", help="[写]保存开发机镜像"))
    for a, t in [("--ide-id", int), ("--org-region-id", int), ("--org-id", int), ("--image-name", str), ("--image-tag", str)]:
        p.add_argument(a, type=t, required=True)

    # ===== bill / usage =====
    s = G.add_parser("bill", help="账单").add_subparsers(dest="action", metavar="ACTION")
    p = s.add_parser("user-detail", help="子账号账单明细")
    p.add_argument("--project-id", required=True); p.add_argument("--account-period", required=True)
    p.add_argument("--ctyun-user-id"); _page(p)
    s = G.add_parser("usage", help="资源用量").add_subparsers(dest="action", metavar="ACTION")
    p = s.add_parser("resource-rate", help="资源使用率")
    for a in ["--object-type", "--object-uuid"]:
        p.add_argument(a, required=True)
    p.add_argument("--start-time", type=int, required=True); p.add_argument("--end-time", type=int, required=True)

    # ===== zone 可用区聚合 =====
    s = G.add_parser("zone", help="可用区(聚合)").add_subparsers(dest="action", metavar="ACTION")
    _t(s.add_parser("list", help="全部可用区")).add_argument("--running-only", action="store_true")

    return ap


def _ids(s):
    return [int(x) for x in s.split(",")] if s else None


def _dispatch(svc, a):
    g, act = a.group, getattr(a, "action", None)
    D = {
        ("pool", "list"): lambda: svc.list_resources(a.page_num, a.page_size),
        ("pool", "detail"): lambda: svc.get_resource_detail(a.resource_pool_id),
        ("pool", "regions"): lambda: svc.list_resource_regions(a.resource_pool_id),
        ("pool", "survey"): lambda: svc.fleet_survey(a.spec_type, a.gpu_model, a.with_local_storage),
        ("pool", "specs"): lambda: svc.list_resource_specs(a.resource_pool_id, a.region_name, a.page_num, a.page_size),
        ("pool", "shared-quotas"): lambda: svc.list_shared_cluster_quotas(a.cluster_id),
        ("pool", "local-storage"): lambda: svc.query_spec_local_storage_inventory(a.region_name_eng, a.spec_id),
        ("pool", "init"): lambda: svc.one_click_init(),
        ("pool", "create"): lambda: svc.create_resource(a.cluster_id, a.resource_pool_name),
        ("pool", "delete"): lambda: svc.delete_resource(a.resource_pool_id),
        ("queue", "list"): lambda: svc.list_queues(a.page_num, a.page_size, a.project_id),
        ("queue", "instances-quota"): lambda: svc.get_instances_and_quota(a.queue_id),
        ("queue", "create"): lambda: svc.create_queue(a.queue_name, a.resource_pool_id, a.cpu, a.gpu, a.memory, a.project_id),
        ("queue", "update"): lambda: svc.update_queue(a.queue_id, a.cpu, a.gpu, a.memory),
        ("queue", "delete"): lambda: svc.delete_queue(a.queue_id),
        ("job", "list"): lambda: svc.list_training_jobs(a.page_num, a.page_size, a.name, a.state.split(",") if a.state else None, a.project_id),
        ("job", "detail"): lambda: svc.get_training_job(a.training_job_id),
        ("job", "logs"): lambda: svc.query_training_job_logs(a.training_job_id, a.pod_name, a.begin_timestamp, a.end_timestamp, a.page_num, a.page_size),
        ("job", "create"): lambda: svc.create_training_job(_json(a.body_json)),
        ("job", "start"): lambda: svc.start_training_job(a.training_job_id),
        ("job", "stop"): lambda: svc.stop_training_job(a.training_job_id),
        ("job", "delete"): lambda: svc.delete_training_job(a.training_job_id),
        ("ide", "list"): lambda: svc.list_ides(a.page_num, a.page_size, a.project_id),
        ("ide", "detail"): lambda: svc.get_ide_detail(a.ide_id),
        ("ide", "public-images"): lambda: svc.list_public_images(a.page_num, a.page_size, a.image_type),
        ("ide", "custom-images"): lambda: svc.list_customer_ide_images(a.page_num, a.page_size, a.project_id),
        ("ide", "flavors"): lambda: (
            svc.regional_flavors(sellable_only=a.sellable_only, spec_type=a.spec_type, gpu_count=a.gpu_count)
            if a.all_regions else svc.ide_flavors(a.resource_pool_id, a.region_name, a.sellable_only, a.spec_type, a.gpu_count)),
        ("ide", "precheck"): lambda: svc.ide_precheck(
            a.region_name, a.spec_id, a.queue_id, a.dind_enabled, a.local_storage,
            a.ssh_enabled, _ids(a.ssh_keys), a.ssh_client_ips, a.research_storage_id),
        ("ide", "create"): lambda: svc.create_ide(
            a.name, a.image_id, a.queue_id, a.region_name, a.spec_id, image_type=a.image_type,
            project_id=a.project_id, auto_stop=a.auto_stop, stop_duration=a.stop_duration,
            ssh_enabled=(True if a.ssh_enabled else None), ssh_keys=_ids(a.ssh_keys),
            ssh_client_ips=a.ssh_client_ips, dind_enabled=(True if a.dind_enabled else None),
            research_storage_info=_json(a.research_storage_info), local_storage_info=_json(a.local_storage_info)),
        ("ide", "launch"): lambda: svc.launch_ide(
            a.ide_id, auto_stop=a.auto_stop, stop_duration=a.stop_duration,
            ssh_enabled=(True if a.ssh_enabled else None), ssh_keys=_ids(a.ssh_keys),
            ssh_client_ips=a.ssh_client_ips, dind_enabled=(True if a.dind_enabled else None)),
        ("ide", "stop"): lambda: svc.stop_ide(a.ide_id),
        ("ide", "delete"): lambda: svc.delete_ide(a.ide_id),
        ("ide", "delete-custom-image"): lambda: svc.delete_customer_ide_image(a.image_id),
        ("ssh", "list"): lambda: svc.list_public_keys(a.page_num, a.page_size),
        ("ssh", "create"): lambda: svc.create_public_key(a.name, a.public_key),
        ("ssh", "delete"): lambda: svc.delete_public_key(a.key_id),
        ("storage", "list"): lambda: svc.list_storage_research(a.region_name, a.page_num, a.page_size, a.project_id),
        ("storage", "specs"): lambda: svc.list_storage_research_specs(a.region_id),
        ("storage", "detail"): lambda: svc.get_storage_research_detail(a.storage_id),
        ("storage", "create"): lambda: svc.create_storage_research(a.name, a.spec_id, a.volume_size, a.region_id, a.project_id),
        ("storage", "delete"): lambda: svc.delete_storage_research(a.storage_id),
        ("storage", "resize"): lambda: svc.resize_storage_research(a.storage_id, a.volume_size),
        ("image", "orgs"): lambda: svc.list_customer_image_orgs(a.org_region_id),
        ("image", "org-regions"): lambda: svc.list_customer_image_org_regions(),
        ("image", "save"): lambda: svc.save_ide_image(a.ide_id, a.org_region_id, a.org_id, a.image_name, a.image_tag),
        ("bill", "user-detail"): lambda: svc.list_user_bill_detail(a.project_id, a.account_period, a.page_num, a.page_size, a.ctyun_user_id),
        ("usage", "resource-rate"): lambda: svc.get_resource_usage_rate(a.object_type, a.object_uuid, a.start_time, a.end_time),
        ("zone", "list"): lambda: svc.all_zones(a.running_only, allow_partial=True),
    }
    fn = D.get((g, act))
    return fn() if fn else None


def _handle_config(a):
    """config init / show —— 本地操作，不走凭据加载链（init 正是用来创建凭据的）。"""
    from core import config as cfgmod
    profile = getattr(a, "profile", "default")
    if a.action == "show":
        src = cfgmod.resolve_source(profile)
        print(f"profile : {profile}")
        print(f"来源    : {src['source']}")
        print(f"AK      : {src['ak']}")
        print(f"SK      : {src['sk']}")
        print(f"region  : {src['region'] or '-'}")
        if not src["ok"]:
            print("⚠️ 未找到完整凭据 → 运行 `cli-kyzs config init`")
        return
    # init
    import getpass
    ak, sk = a.ak, a.sk
    if not a.non_interactive:
        if not ak:
            ak = getpass.getpass(f"Access Key (AK) [{profile}](隐藏): ").strip()
        if not sk:
            sk = getpass.getpass("Secret Key (SK)(隐藏): ").strip()
    if not ak or not sk:
        print("❌ 需要 AK 和 SK（交互输入，或 --ak/--sk）", file=sys.stderr); sys.exit(1)
    if cfgmod.profile_exists(profile) and not a.force:
        if a.non_interactive:
            raise ValueError("profile 已存在；非交互覆盖需要显式 --force")
        ans = input(f"⚠️ profile [{profile}] 已存在于 {cfgmod.config_path()}，覆盖? [y/N]: ").strip().lower()
        if ans != "y":
            print("已取消，未改动。"); return
    path, action, backup = cfgmod.write_config(profile, ak, sk, endpoint=a.endpoint, region=a.region)
    verb = "更新" if action == "updated" else "写入"
    print(f"✅ 凭据已{verb} {path}  (profile=[{profile}], 权限 600)")
    if backup:
        print(f"   原文件已备份: {backup}（保留 ctyun-cli 既有配置）")
    print(f"   验证: cli-kyzs --profile {profile} zone list --table")


def main():
    ap = _build_parser()
    a = ap.parse_args()
    if not a.group:
        ap.print_help(); sys.exit(0)
    if not getattr(a, "action", None):
        ap.parse_args([a.group, "--help"]); sys.exit(2)
    if getattr(a, "all_regions", False) and a.resource_pool_id is not None:
        ap.error("--resource-pool-id 仅与 --region-name 配合使用")
    try:
        if a.group == "config":
            _handle_config(a); return
        result = _dispatch(_build_service(getattr(a, "dry_run", False), getattr(a, "profile", "default")), a)
        if result is None:
            print(f"❌ 未实现: {a.group} {a.action}", file=sys.stderr); sys.exit(2)
        if getattr(a, "table", False) and (a.group, a.action) in FORMATTERS:
            print(FORMATTERS[(a.group, a.action)](result))
        else:
            _out(result)
    except BCApiError as e:
        print(f"❌ API 错误: {e}", file=sys.stderr); sys.exit(1)
    except (ValueError, OSError) as e:
        print(f"❌ {e}", file=sys.stderr); sys.exit(1)
    except (KeyError, AttributeError, TypeError, IndexError) as e:
        # 响应形态与预期不符（如某接口字段缺失/嵌套不同）→ 清晰报错而非裸 traceback
        print(f"❌ 响应结构异常({type(e).__name__}: {e})——该接口返回形态可能变了，"
              f"用不带 --table 看原始 JSON 排查", file=sys.stderr); sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(130)


if __name__ == "__main__":
    main()
