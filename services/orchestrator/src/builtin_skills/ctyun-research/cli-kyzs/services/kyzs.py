"""
天翼云科研助手（批量计算 BC）服务 — API 封装

终端节点: bc-global.ctapi.ctyun.cn
API 版本: /api/bc/v2/

复用独立科研助手的查询、决策聚合与写操作请求构造。
真实写操作由云宝原命令批准控制；本模块不自动重试。
"""

import math
import os
import sys
from typing import Any, Dict, List, Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core.api_client import BCClient, BCApiError


def _page(body: Dict[str, Any], page_num, page_size) -> Dict[str, Any]:
    if page_num is not None:
        body["pageNum"] = page_num
    if page_size is not None:
        body["pageSize"] = page_size
    return body


def _compact(**kw) -> Dict[str, Any]:
    """构造 body：丢弃值为 None 的键"""
    return {k: v for k, v in kw.items() if v is not None}


def _gpu_total_memory_gb(card_count: Any, per_card_gb: Any) -> Optional[float]:
    """Nominal capacity of the listed SKU, before sharding or runtime overhead."""
    try:
        cards = float(str(card_count))
        memory = float(str(per_card_gb))
    except ValueError:
        return None
    if not cards.is_integer() or cards <= 0 or memory <= 0 or not math.isfinite(memory):
        return None
    return cards * memory


def _valid_cidr(s: str) -> bool:
    """校验 SSH 白名单是否为合法 CIDR/IP（precheck R5 用，纯标准库，无外部依赖）。"""
    import ipaddress
    try:
        ipaddress.ip_network(s, strict=False)
        return True
    except ValueError:
        return False


class KyzsService:
    """科研助手查询、决策与操作请求。"""

    def __init__(self, client: BCClient):
        self.client = client

    @staticmethod
    def _all_pages(fetch, field, alternate=None):
        """Decision views must not mistake the first 100 rows for all inventory."""
        rows, previous, page = [], None, 1
        while True:
            result = fetch(page_num=page, page_size=100)
            items = result.get(field)
            if items is None and alternate is not None:
                items = result.get(alternate)
            if not isinstance(items, list):
                raise BCApiError(f"分页响应缺少列表 {field}，不能确认完整查询结果")
            if items and items == previous:
                raise BCApiError("分页未推进，不能确认完整查询结果")
            rows.extend(items)
            total = result.get("totalRecord")
            if total is not None:
                if len(rows) >= int(total):
                    return rows
                if not items:
                    raise BCApiError("分页提前结束，不能确认完整查询结果")
            elif len(items) < 100:
                return rows
            previous, page = items, page + 1

    # ============================================================
    # 资源池 pool
    # ============================================================
    def list_resources(self, page_num=None, page_size=None) -> Any:
        """资源池列表（17290）"""
        return self.client.post("/listResources", _page({}, page_num, page_size))

    def get_resource_detail(self, resource_pool_id: int) -> Any:
        """资源池详情（17291）"""
        return self.client.post("/getResourceDetail", {"resourcePoolId": resource_pool_id})

    def list_resource_regions(self, resource_pool_id: int) -> Any:
        """资源池可用区列表（17292）"""
        return self.client.post("/listResourceRegions", {"resourcePoolId": resource_pool_id})

    def list_resource_specs(self, resource_pool_id: int, region_name: str,
                            page_num=None, page_size=None) -> Any:
        """资源池规格列表（17293）"""
        body = {"resourcePoolId": resource_pool_id, "regionName": region_name}
        return self.client.post("/listResourceSpecs", _page(body, page_num, page_size))

    def list_shared_cluster_quotas(self, cluster_id: Optional[int] = None) -> Any:
        """共享集群信息 + 租户配额（21551）"""
        body = {}
        if cluster_id is not None:
            body["clusterId"] = cluster_id
        return self.client.post("/listSharedClusterQuotas", body)

    def query_spec_local_storage_inventory(self, region_name_eng: str, spec_id: int) -> Any:
        """本地盘存储余量（22957）"""
        return self.client.post("/querySpecLocalStorageInventory",
                                {"regionNameEng": region_name_eng, "specId": spec_id})

    # ============================================================
    # 队列 queue
    # ============================================================
    def list_queues(self, page_num=None, page_size=None, project_id=None) -> Any:
        """队列列表（17294）"""
        body = _page({}, page_num, page_size)
        if project_id:
            body["projectId"] = project_id
        return self.client.post("/listQueues", body)

    def get_instances_and_quota(self, queue_id: int) -> Any:
        """实例和配额（22067）"""
        return self.client.post("/getInstancesAndQuota", {"queueId": queue_id})

    # ============================================================
    # 并行计算作业 job
    # ============================================================
    def list_training_jobs(self, page_num=None, page_size=None, name=None,
                           state: Optional[List[str]] = None, project_id=None) -> Any:
        """并行计算作业列表（20650）"""
        body = _page({}, page_num, page_size)
        if name:
            body["name"] = name
        if state:
            body["state"] = state
        if project_id:
            body["projectId"] = project_id
        return self.client.post("/listTrainingJobs", body)

    def get_training_job(self, training_job_id: str) -> Any:
        """并行计算作业详情（20653）"""
        return self.client.post("/getTrainingJob", {"trainingJobId": training_job_id})

    def query_training_job_logs(self, training_job_id: str, pod_name: str,
                                begin_timestamp: str, end_timestamp: str,
                                page_num=None, page_size=None) -> Any:
        """并行计算任务日志（21024）"""
        body = {"trainingJobId": training_job_id, "podName": pod_name,
                "beginTimestamp": begin_timestamp, "endTimestamp": end_timestamp}
        return self.client.post("/queryTrainingJobLogs", _page(body, page_num, page_size))

    # ============================================================
    # 开发机 ide
    # ============================================================
    def list_ides(self, page_num=None, page_size=None, project_id=None) -> Any:
        """开发机列表（17298）"""
        body = _page({}, page_num, page_size)
        if project_id:
            body["projectId"] = project_id
        return self.client.post("/listIdes", body)

    def get_ide_detail(self, ide_id: int) -> Any:
        """开发机详情（17297）"""
        return self.client.post("/getIdeDetail", {"ideId": ide_id})

    def list_public_images(self, page_num=None, page_size=None, image_type=None) -> Any:
        """开发机公共镜像列表（17295）"""
        body = _page({}, page_num, page_size)
        if image_type is not None:
            body["imageType"] = image_type
        return self.client.post("/listPublicImages", body)

    def list_customer_ide_images(self, page_num=None, page_size=None, project_id=None) -> Any:
        """自定义开发机镜像列表（20727）"""
        body = _page({}, page_num, page_size)
        if project_id:
            body["projectId"] = project_id
        return self.client.post("/listCustomerIdeImages", body)

    # ============================================================
    # SSH 公钥 ssh
    # ============================================================
    def list_public_keys(self, page_num=None, page_size=None) -> Any:
        """SSH 公钥列表（22362）"""
        return self.client.post("/listPublicKeys", _page({}, page_num, page_size))

    # ============================================================
    # 科研文件 storage
    # ============================================================
    def list_storage_research(self, region_name=None, page_num=None,
                              page_size=None, project_id=None) -> Any:
        """科研文件列表（18805）"""
        body = _page({}, page_num, page_size)
        if region_name:
            body["regionName"] = region_name
        if project_id:
            body["projectId"] = project_id
        return self.client.post("/listStorageResearch", body)

    def list_storage_research_specs(self, region_id: int) -> Any:
        """科研文件存储规格列表（18806）"""
        return self.client.post("/listStorageResearchSpecs", {"regionId": region_id})

    def get_storage_research_detail(self, storage_id: int) -> Any:
        """科研文件详情（21416）"""
        return self.client.post("/getStorageResearchDetail", {"storageId": storage_id})

    # ============================================================
    # 镜像组织 image
    # ============================================================
    def list_customer_image_orgs(self, org_region_id: int) -> Any:
        """自定义镜像组织列表（20694）"""
        return self.client.post("/listCustomerImageOrgs", {"orgRegionId": org_region_id})

    def list_customer_image_org_regions(self) -> Any:
        """自定义镜像组织区域列表（20690，无参）"""
        return self.client.post("/listCustomerImageOrgRegions", {})

    # ============================================================
    # 账单 bill / 用量 usage
    # ============================================================
    def list_user_bill_detail(self, project_id: str, account_period: str,
                              page_num=None, page_size=None, ctyun_user_id=None) -> Any:
        """子账号账单明细（21825）"""
        body = {"projectId": project_id, "accountPeriod": account_period}
        if ctyun_user_id:
            body["ctyunUserId"] = ctyun_user_id
        return self.client.post("/listUserBillDetail", _page(body, page_num, page_size))

    def get_resource_usage_rate(self, object_type: str, object_uuid: str,
                                start_time: int, end_time: int) -> Any:
        """资源使用率（22068）"""
        return self.client.post("/getResourceUsageRate",
                                {"objectType": object_type, "objectUuid": object_uuid,
                                 "startTime": start_time, "endTime": end_time})

    # ============================================================
    # 决策辅助（编排 — 服务创建开发机的选型流程）
    # ============================================================

    def fleet_survey(self, spec_type: Optional[str] = None, gpu_model: Optional[str] = None,
                     with_local_storage: bool = False, running_only: bool = True) -> Dict[str, Any]:
        """🛰️ 资源池能力普查：全 fleet 聚合「区 × 可售算力 × 本地盘 × 对外端口」地图，按任务匹配。

        核心能力④的命令载体——一条命令扫全部池，不靠手动逐区查。
          spec_type: GPU/GENERAL/NPU 过滤；gpu_model: 模糊匹配卡型(如 A100/4090)；
          with_local_storage: 加查每个规格本地盘可开通容量(docker 用，慢，逐 spec 调 API)。
        """
        from collections import Counter
        discovery = self.all_zones(running_only=running_only, allow_partial=True)
        survey: List[Dict[str, Any]] = []
        errors = []
        for z in discovery["zones"]:
            rn = z["regionName"]
            catalog = self._zone_flavors(z, spec_type=spec_type)
            if "error" in catalog:
                errors.append({**catalog, "operation": "listResourceSpecs"})
                continue
            gpu = Counter()
            cpu_specs = 0
            matched_specs = 0
            unknown_sale_specs = 0
            local_specs: List[Dict[str, Any]] = []
            for f in catalog["flavors"]:
                if gpu_model and gpu_model.lower() not in str(f.get("gpuModel", "")).lower():
                    continue
                if f["sellable"] is not True:
                    if f["sellable"] is None:
                        unknown_sale_specs += 1
                    continue
                matched_specs += 1
                if f.get("specType") == "GPU":
                    gpu[f"{f.get('gpuModel')}×{f.get('gpuCount')}卡"] += 1
                elif f.get("specType") == "GENERAL":
                    cpu_specs += 1
                if with_local_storage:
                    try:
                        cap = self.query_spec_local_storage_inventory(rn, f["specId"]).get("localStorageCapacity")
                        if cap is None:
                            raise BCApiError("响应未返回 localStorageCapacity")
                    except BCApiError as exc:
                        errors.append({"resourcePoolId": z["poolId"], "regionName": rn,
                                       "specId": f["specId"], "operation": "querySpecLocalStorageInventory",
                                       "error": str(exc)})
                        continue
                    if cap and int(cap) > 0:
                        local_specs.append({"specId": f.get("specId"),
                                            "spec": f.get("gpuModel") or f.get("specType"),
                                            "localGb": cap})
            survey.append({
                "region": rn, "cluster": z.get("clusterName"), "pool": z.get("poolId"),
                "gpu": dict(gpu), "cpuSpecs": cpu_specs, "availableSpecs": matched_specs,
                "unknownSaleSpecs": unknown_sale_specs,
                "localDisk": z.get("localDisk"), "externalPort": z.get("externalPort"),
                "dataset": z.get("shareDataset"),
                "localStorageSpecs": local_specs if with_local_storage else None,
            })
        pool_errors = discovery["poolErrors"]
        if (pool_errors or errors) and not survey:
            failures = [f"池 {e['resourcePoolId']} 区域列表：{e['error']}" for e in pool_errors]
            failures.extend(f"{e['regionName']}（池 {e['resourcePoolId']}）：{e['error']}" for e in errors)
            raise BCApiError("未取得任何区域的规格：" + "；".join(failures))
        return {"count": len(survey), "complete": not (pool_errors or errors),
                "poolErrors": pool_errors, "errors": errors,
                "availableInstanceCount": None,
                "withLocalStorage": with_local_storage,
                "specTypeFilter": spec_type, "gpuModelFilter": gpu_model, "survey": survey}

    def all_zones(self, running_only: bool = False, *, allow_partial: bool = False) -> Dict[str, Any]:
        """全部可用区（聚合：资源池 × 各池可用区）。

        用于「获取全部科研助手可用区」。每个资源池(=大区)下可能有多个可用区。
        """
        resources = self._all_pages(self.list_resources, "resources", "rows")
        zones: List[Dict[str, Any]] = []
        pool_errors = []
        for p in resources:
            state = p.get("state")
            if running_only and state != "RUNNING":
                continue
            pid = p.get("id")
            try:
                response = self.list_resource_regions(pid)
                regions = response.get("resourceRegionInfo") if isinstance(response, dict) else None
                if not isinstance(regions, list):
                    raise BCApiError("响应缺少区域列表 resourceRegionInfo")
            except BCApiError as exc:
                if not allow_partial:
                    raise
                pool_errors.append({"resourcePoolId": pid, "operation": "listResourceRegions", "error": str(exc)})
                continue
            for r in regions:
                caps = r.get("capabilitiesName")
                zones.append({
                    "poolId": pid,
                    "poolName": p.get("resourcePoolName"),
                    "clusterName": p.get("clusterName"),
                    "state": state,
                    "regionName": r.get("regionName"),   # 开发机/作业用（如 xj-hami-2）
                    "regionId": r.get("id"),             # 🔴 科研文件 create 用 regionId(int)，与 regionName 不同！
                    "regionCnName": r.get("regionCnName"),
                    "capabilities": caps,
                    "localDisk": None if caps is None else "本地盘" in caps,       # 🔴 支持本地盘 → 才能配本地盘 → 才能开 docker
                    "shareDataset": None if caps is None else "Share Dataset" in caps,  # 数据集
                    "externalPort": None if caps is None else ("对外端口" in caps or "端口服务" in caps),  # 对外端口服务支持
                })
        return {"complete": not pool_errors, "poolErrors": pool_errors, "totalZones": len(zones),
                "runningOnly": running_only, "zones": zones}

    def ide_flavors(self, resource_pool_id: Optional[int] = None, region_name: str = None,
                    sellable_only: bool = False,
                    spec_type: Optional[str] = None,
                    gpu_count: Optional[int] = None) -> Dict[str, Any]:
        """开发机可选规格（决策视图）：算力类型/GPU 型号/卡数/显存/CPU/内存 + **是否可售**。

        基于 listResourceSpecs，将已知的在售、售罄状态映射为布尔值，未知状态保留为 None。
        对应控制台「算力类型 → GPU数量 → 开发机规格」三级选择。
        resource_pool_id 可省 → 由 region_name 自动解析（少手抄 pool id）。
        """
        if resource_pool_id is None:
            discovery = self.all_zones(allow_partial=True)
            zone = next((z for z in discovery["zones"]
                         if z.get("regionName") == region_name), None)
            if not zone:
                if discovery["poolErrors"]:
                    failures = "；".join(f"池 {e['resourcePoolId']}：{e['error']}" for e in discovery["poolErrors"])
                    raise BCApiError(f"尚未定位区域 {region_name}，部分资源池的区域列表未取得（{failures}）")
                return {"regionName": region_name, "total": 0, "sellableCount": 0, "flavors": [],
                        "apiStatus": {"code": "NotFound", "message": f"{region_name} 不在任何资源池"}}
            resource_pool_id = zone["poolId"]
        # Query failure is not proof of zero inventory.
        specs = self._all_pages(
            lambda **paging: self.list_resource_specs(resource_pool_id, region_name, **paging),
            "specs",
        )
        flavors: List[Dict[str, Any]] = []
        unknown_sale_ids = []
        for s in specs:
            f = {
                "specId": s.get("id"),
                "specType": s.get("specType"),        # GPU / GENERAL / NPU
                "gpuModel": s.get("gpuModel"),        # 哪种卡，如 NVIDIA-RTX-3060 / NVIDIA-A800-80G
                "gpuCount": s.get("quotaGpu"),        # GPU 卡数（控制台 GPU数量 1/2/4/8）
                "gpuMem": s.get("gpuMem"),            # 单卡显存 GB
                "cpu": s.get("quotaCpu"),
                "memGi": s.get("quotaMem"),
                "localStorageGb": s.get("quotaLocalStorage"),
                "description": s.get("description"),
                "sellable": {"UNSOLDOUT": True, "SOLDOUT": False}.get(s.get("sellout")),
                "sellout": s.get("sellout"),
                "availableInstanceCount": None,  # This endpoint has no per-SKU stock count.
            }
            if f["specType"] == "GPU":
                f["gpuTotalMemGb"] = _gpu_total_memory_gb(f["gpuCount"], f["gpuMem"])
            if spec_type and f["specType"] != spec_type:
                continue
            if gpu_count is not None and f["gpuCount"] != gpu_count:
                continue
            if sellable_only and f["sellable"] is not True:
                if f["sellable"] is None:
                    unknown_sale_ids.append(f["specId"])
                continue
            flavors.append(f)
        result = {
            "resourcePoolId": resource_pool_id,
            "regionName": region_name,
            "total": len(flavors),
            "sellableCount": sum(1 for f in flavors if f["sellable"]),
            "availableInstanceCount": None,  # listResourceSpecs reports sale flags, not allocatable units.
            "flavors": flavors,
        }
        if sellable_only:
            result["excludedUnknownSaleSpecIds"] = unknown_sale_ids
        return result

    def _zone_flavors(self, zone, **filters):
        pool, region = zone["poolId"], zone["regionName"]
        try:
            return self.ide_flavors(pool, region, **filters)
        except BCApiError as exc:
            return {"resourcePoolId": pool, "regionName": region, "error": str(exc)}

    def regional_flavors(self, *, sellable_only=False, spec_type=None, gpu_count=None):
        """Enumerate visible regions once and retain the scope of each query failure."""
        discovery = self.all_zones(allow_partial=True)
        regions = [self._zone_flavors(zone, sellable_only=sellable_only, spec_type=spec_type,
                                      gpu_count=gpu_count) for zone in discovery["zones"]]
        queried = sum("error" not in item for item in regions)
        return {"complete": discovery["complete"] and queried == len(regions),
                "queriedRegionCount": queried, "listedRegionCount": len(regions),
                "filters": _compact(specType=spec_type, gpuCount=gpu_count, sellableOnly=sellable_only),
                "poolErrors": discovery["poolErrors"], "regions": regions}

    def ide_precheck(self, region_name: str, spec_id: Optional[int] = None,
                     queue_id: Optional[int] = None, dind_enabled: bool = False,
                     local_storage: bool = False, ssh_enabled: bool = False,
                     ssh_keys=None, ssh_client_ips: Optional[str] = None,
                     research_storage_id: Optional[int] = None) -> Dict[str, Any]:
        """创建开发机前置校验（一次性做对）：用查询接口校验 createIde 的跨字段/跨资源依赖。

        规则（从场景挖掘的字段关联）：
          R1 可用区存在且所属资源池 RUNNING
          R2 specId 在该(池,区)可售(sellout=UNSOLDOUT)
          R3 queueId 属于该区所在资源池（同池）
          R4 dindEnabled → 可用区支持本地盘 且 已配 localStorageInfo
          R5 sshEnabled → sshKeys 且 sshClientIps 均提供，且白名单为合法 CIDR、非 0.0.0.0/0
          R6 researchStorage 与开发机同区（storage.regionId == zone.regionId）
          R7 sshEnabled → 可用区支持「对外端口」（SSH 仅对外端口✅区可开，否则 createIde 报错）
        """
        checks: List[Dict[str, Any]] = []

        def add(rule, ok, detail):
            checks.append({"rule": rule, "ok": bool(ok), "detail": detail})

        zone = next((z for z in self.all_zones().get("zones", [])
                     if z.get("regionName") == region_name), None)
        if not zone:
            add("R1 可用区存在", False, f"{region_name} 不在任何资源池的可用区中")
            return {"ok": False, "regionName": region_name, "checks": checks}
        pool_id, region_id = zone["poolId"], zone["regionId"]
        add("R1 可用区→池RUNNING", zone.get("state") == "RUNNING",
            f"{region_name}→池{pool_id}({zone.get('clusterName')}) state={zone.get('state')} regionId={region_id}")

        if spec_id is not None:
            f = next((x for x in self.ide_flavors(pool_id, region_name).get("flavors", [])
                      if x["specId"] == spec_id), None)
            add("R2 规格可售", bool(f and f["sellable"]),
                (f"specId {spec_id}: {f['specType']} {f['gpuCount']}x{f['gpuModel']} sellout={f['sellout']}"
                 if f else f"specId {spec_id} 不在 {region_name}"))

        if queue_id is not None:
            q = next((x for x in self._all_pages(self.list_queues, "queues")
                      if x.get("id") == queue_id), None)
            add("R3 队列同池", bool(q and q.get("resourcePoolId") == pool_id),
                (f"queue {q.get('queueName')} 属池{q.get('resourcePoolId')}（需={pool_id}）"
                 if q else f"queueId {queue_id} 不存在"))

        if dind_enabled:
            add("R4 docker-可用区支持本地盘", zone.get("localDisk"), f"localDisk={zone.get('localDisk')}")
            add("R4 docker-需配本地盘", local_storage, "dindEnabled 必须配 localStorageInfo")

        if ssh_enabled:
            add("R5 ssh-需密钥", bool(ssh_keys), "sshEnabled 时 sshKeys 必填")
            ips = [x.strip() for x in (ssh_client_ips or "").split(",") if x.strip()]
            add("R5 ssh-需白名单", bool(ips), "sshEnabled 时 sshClientIps 必填")
            # 🔴 precheck 全绿须真正等价于 createIde 不会因 SSH/白名单失败（否则 = 假绿灯）：
            #    0.0.0.0/0 被 API 拒、只接受具体源 IP；CIDR 形态也先校验。
            if ips:
                bad = [ip for ip in ips if ip in ("0.0.0.0/0", "0.0.0.0") or not _valid_cidr(ip)]
                add("R5 ssh-白名单合法", not bad,
                    (f"0.0.0.0/0/非法CIDR 被 API 拒，需真实源IP/32: {bad}" if bad
                     else "; ".join(ips)))
            # R7: SSH 只有「对外端口✅」的区支持，否则 createIde 报 InvalidArgument:当前可用区不支持开发机开启SSH
            add("R7 ssh-区支持(对外端口)", zone.get("externalPort"),
                f"{region_name} 对外端口={zone.get('externalPort')}（SSH 仅对外端口✅区支持）")

        if research_storage_id is not None:
            sres = self.get_storage_research_detail(research_storage_id)
            srid = (sres.get("storageResearch") or sres).get("regionId")
            # 🔴 类型对齐：storage detail 的 regionId 常是字符串 "188"，zone 的是 int 188 →
            #    直接 == 会因类型不同误判（真机 E2E 实测：188 vs 188 却 ❌）。统一转 str 比对。
            add("R6 科研文件同区", str(srid) == str(region_id),
                f"storage.regionId={srid} vs zone.regionId={region_id}")

        return {"ok": all(c["ok"] for c in checks), "regionName": region_name,
                "poolId": pool_id, "regionId": region_id, "checks": checks}

    # ============================================================
    # 写操作（21 个）— create/delete/update/start/stop/resize/save
    # ⚠️ 真实创建/删除资源，调用方需二次确认。嵌套对象传已解析的 dict/list。
    # ============================================================

    # ---- 资源池 ----
    def one_click_init(self) -> Any:
        """一键初始化资源池+队列（17253）"""
        return self.client.post("/createResourceAndQueueByOneClick", {})

    def create_resource(self, cluster_id: int, resource_pool_name: str) -> Any:
        """创建资源池（21548）"""
        return self.client.post("/createResource",
                                {"clusterId": cluster_id, "resourcePoolName": resource_pool_name})

    def delete_resource(self, resource_pool_id: int) -> Any:
        """删除资源池（21550）"""
        return self.client.post("/deleteResource", {"resourcePoolId": resource_pool_id})

    # ---- 队列 ----
    def create_queue(self, queue_name: str, resource_pool_id: int,
                     cpu, gpu, memory, project_id: Optional[str] = None) -> Any:
        """创建队列（21552）。capability 是嵌套对象 {cpu,gpu,memory}，值为字符串。"""
        return self.client.post("/createQueue", _compact(
            queueName=queue_name, resourcePoolId=resource_pool_id,
            capability={"cpu": str(cpu), "gpu": str(gpu), "memory": str(memory)},
            projectId=project_id))

    def update_queue(self, queue_id: int, cpu, gpu, memory) -> Any:
        """更新队列（21554）。capability 嵌套对象，值为字符串。"""
        return self.client.post("/updateQueue", {
            "queueId": queue_id,
            "capability": {"cpu": str(cpu), "gpu": str(gpu), "memory": str(memory)}})

    def delete_queue(self, queue_id: int) -> Any:
        """删除队列（21553）"""
        return self.client.post("/deleteQueue", {"queueId": queue_id})

    # ---- 开发机 ----
    def create_ide(self, name: str, image_id: int, queue_id: int, region_name: str, spec_id: int,
                   image_type: Optional[int] = None, project_id: Optional[str] = None,
                   auto_stop: Optional[str] = None, stop_duration: Optional[int] = None,
                   ssh_enabled: Optional[bool] = None, ssh_keys: Optional[List[int]] = None,
                   ssh_client_ips: Optional[str] = None, dind_enabled: Optional[bool] = None,
                   research_storage_info: Optional[List[Dict]] = None,
                   local_storage_info: Optional[Dict] = None,
                   extra: Optional[Dict] = None) -> Any:
        """创建开发机（17296）。research_storage_info/local_storage_info 传已解析的 list/dict。"""
        body = _compact(
            name=name, imageId=image_id, queueId=queue_id, regionName=region_name, specId=spec_id,
            imageType=image_type, projectId=project_id, autoStop=auto_stop, stopDuration=stop_duration,
            sshEnabled=ssh_enabled, sshKeys=ssh_keys, sshClientIps=ssh_client_ips,
            dindEnabled=dind_enabled, researchStorageInfo=research_storage_info,
            localStorageInfo=local_storage_info)
        if extra:
            body.update(extra)
        return self.client.post("/createIde", body)

    def launch_ide(self, ide_id: int, auto_stop=None, stop_duration=None, ssh_enabled=None,
                   ssh_keys=None, ssh_client_ips=None, dind_enabled=None) -> Any:
        """启动开发机（17300）。可选项可在重启时重设 SSH/docker。"""
        return self.client.post("/launchIde", _compact(
            ideId=ide_id, autoStop=auto_stop, stopDuration=stop_duration, sshEnabled=ssh_enabled,
            sshKeys=ssh_keys, sshClientIps=ssh_client_ips, dindEnabled=dind_enabled))

    def stop_ide(self, ide_id: int) -> Any:
        """停止开发机（17301）"""
        return self.client.post("/stopIde", {"ideId": ide_id})

    def delete_ide(self, ide_id: int) -> Any:
        """删除开发机（17299）"""
        return self.client.post("/deleteIde", {"ideId": ide_id})

    def create_public_key(self, name: str, public_key: str) -> Any:
        """创建 SSH 公钥（22361）"""
        return self.client.post("/createPublicKey", {"name": name, "publicKey": public_key})

    def delete_public_key(self, key_id: int) -> Any:
        """删除 SSH 公钥（22363）"""
        return self.client.post("/deletePublicKey", {"id": key_id})

    def delete_customer_ide_image(self, image_id: int) -> Any:
        """删除自定义开发机镜像（20728）"""
        return self.client.post("/deleteCustomerIdeImage", {"imageId": image_id})

    # ---- 科研文件 ----
    def create_storage_research(self, name: str, spec_id: int, volume_size: int,
                                region_id: int, project_id: Optional[str] = None) -> Any:
        """创建科研文件（18803）"""
        return self.client.post("/createStorageResearch", _compact(
            name=name, specId=spec_id, volumeSize=volume_size, regionId=region_id, projectId=project_id))

    def delete_storage_research(self, storage_id: int) -> Any:
        """删除科研文件（18804）"""
        return self.client.post("/deleteStorageResearch", {"storageId": storage_id})

    def resize_storage_research(self, storage_id: int, volume_size: int) -> Any:
        """科研文件扩容（20729）"""
        return self.client.post("/resizeStorageResearch",
                                {"storageId": storage_id, "volumeSize": volume_size})

    # ---- 镜像 ----
    def save_ide_image(self, ide_id: int, org_region_id: int, org_id: int,
                       image_name: str, image_tag: str) -> Any:
        """保存开发机镜像（21040）"""
        return self.client.post("/saveIdeImage", {
            "ideId": ide_id, "orgRegionId": org_region_id, "orgId": org_id,
            "imageName": image_name, "imageTag": image_tag})

    # ---- 并行计算 ----
    def create_training_job(self, body: Dict) -> Any:
        """创建并行计算作业（20644）。嵌套复杂（nodeConfigs/researchStorageConfigs 等）→ 传完整 body。"""
        return self.client.post("/createTrainingJob", body)

    def start_training_job(self, training_job_id: str) -> Any:
        """启动并行计算作业（20649）"""
        return self.client.post("/startTrainingJob", {"trainingJobId": training_job_id})

    def stop_training_job(self, training_job_id: str) -> Any:
        """停止并行计算作业（20647）"""
        return self.client.post("/stopTrainingJob", {"trainingJobId": training_job_id})

    def delete_training_job(self, training_job_id: str) -> Any:
        """删除并行计算作业（20648）"""
        return self.client.post("/deleteTrainingJob", {"trainingJobId": training_job_id})
