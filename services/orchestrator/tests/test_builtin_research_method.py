"""Exercise the adopted method in isolated processes, never real cloud accounts."""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import textwrap

import pytest
from fastapi.testclient import TestClient

from src.main import app
from src.skills_storage import BUILTIN_SKILLS_ROOT, load_registry, save_registry
from test_pragma_task_host import bindings

KEY = "yunbao-builtin/ctyun-research"
CLI = BUILTIN_SKILLS_ROOT / "ctyun-research" / "cli-kyzs"


def isolated(tmp_path, code=None, args=(), **extra_env):
    env = {key: value for key, value in os.environ.items()
           if not key.startswith("CTYUN_")}
    env.update(HOME=str(tmp_path), PYTHONDONTWRITEBYTECODE="1", **extra_env)
    command = ([sys.executable, "-c", textwrap.dedent(code)] if code is not None
               else ["bash", str(CLI / "cli-kyzs"), *args])
    return subprocess.run(command, cwd=CLI, env=env, capture_output=True, text=True, timeout=15)


def test_catalog_read_exact_binding_and_rescan_keep_bundled_method(tmp_path, monkeypatch):
    from src.agent_skills import load_skill_body, resolve_user_skill_invocations, resolve_effective_skill_keys
    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "registry"))
    monkeypatch.setattr("src.skills_storage.discover_default_skill_directories", lambda **_: [])
    client = TestClient(app)
    row = next(s for s in client.get("/api/skills").json()["skills"] if s["key"] == KEY)
    assert row["isActiveGlobally"] is False
    assert KEY not in resolve_effective_skill_keys(workspace_path=str(tmp_path))
    assert KEY in resolve_effective_skill_keys({"skills": [KEY]}, workspace_path=str(tmp_path))
    assert Path(row["source"]) == BUILTIN_SKILLS_ROOT.resolve()
    from src.skills_scanner import _parse_skill_md
    assert (row["label"], row["desc"]) == _parse_skill_md(CLI.parent / "SKILL.md")
    assert "任务 × 硬件" in (CLI.parent / "references/workflows.md").read_text()
    assert "云宝科研计算方法" in load_skill_body(KEY)
    assert resolve_user_skill_invocations([KEY]) == (KEY,)
    assert client.post("/api/skills/toggle", json={"key": KEY, "is_active": True}).status_code == 200
    assert next(s for s in client.get("/api/skills").json()["skills"] if s["key"] == KEY)["isActiveGlobally"]
    persisted = json.loads((tmp_path / "registry/registry.json").read_text())
    assert next(s for s in persisted["skills"] if s["key"] == KEY) == {
        "key": KEY, "isActiveGlobally": True,
    }
    # Neither stale paths from an App update nor a conflicting mount may replace it.
    save_registry(skills=[{"key": KEY, "source": "/stale/application",
                          "relativePath": "other", "isActiveGlobally": False}])
    assert "云宝科研计算方法" in load_skill_body(KEY)
    assert not next(s for s in load_registry()["skills"] if s["key"] == KEY)["isActiveGlobally"]


def test_help_and_preview_do_not_need_credentials_or_write_package(tmp_path):
    before = sorted(str(path.relative_to(CLI)) for path in CLI.rglob("*"))
    help_result = isolated(tmp_path, args=("pool", "survey", "--help"), CTYUN_PYTHON=sys.executable)
    assert help_result.returncode == 0, help_result.stderr
    assert "--with-local-storage" in help_result.stdout
    preview = isolated(tmp_path, args=("ide", "create", "--name", "research-demo",
        "--image-id", "10", "--queue-id", "20", "--region-name", "test-region",
        "--spec-id", "30", "--dry-run"), CTYUN_PYTHON=sys.executable, CTYUN_AK="incomplete")
    assert preview.returncode == 0, preview.stderr
    assert json.loads(preview.stdout) == {
        "_dryRun": True, "method": "POST",
        "url": "https://bc-global.ctapi.ctyun.cn/api/bc/v2/createIde",
        "body": {"name": "research-demo", "imageId": 10, "queueId": 20,
                 "regionName": "test-region", "specId": 30},
    }
    assert not (tmp_path / ".ctyun").exists()
    assert sorted(str(path.relative_to(CLI)) for path in CLI.rglob("*")) == before


def test_bound_research_method_requires_exact_user_invocation(bindings):
    from src.agent_storage import save_agents
    from src.pragma_task_host import call_bound_tool

    request, router, prepare, _, roles = bindings
    for role in roles:
        role.update(skills=[KEY], skillUsage={KEY: {"required": True, "when": "明确选用科研方法时"}})
    save_agents(roles)
    # The production Host uses the SDK's frontmatter parser to pass this
    # declaration to the existing reader; binding alone is not invocation.
    header = (CLI.parent / "SKILL.md").read_text().split("---", 2)[1]
    assert "disable-model-invocation: true" in header.splitlines()
    binding = prepare(request, router)
    denied = call_bound_tool(binding, "member", "read_skill", {"key": KEY}, explicit_keys=(KEY,))
    assert denied["isError"] and "云宝科研计算方法" not in denied["text"]
    invoked = prepare(request.model_copy(update={"skill_invocations": [KEY]}), router)
    result = call_bound_tool(invoked, "member", "read_skill", {"key": KEY}, explicit_keys=(KEY,))
    assert not result.get("isError") and "云宝科研计算方法" in result["text"]
    # Explicit selection does not grant another participant this method.
    with pytest.raises(ValueError):
        call_bound_tool(invoked, "lead", "read_skill", {"key": KEY}, explicit_keys=(KEY,))


def test_relocated_package_retains_key_and_runs_from_path_with_spaces(tmp_path, monkeypatch):
    import shutil
    from src.agent_skills import load_skill_body
    root = tmp_path / "App Resources" / "builtin_skills"
    shutil.copytree(CLI.parent, root / "ctyun-research")
    monkeypatch.setattr("src.skills_storage.BUILTIN_SKILLS_ROOT", root)
    monkeypatch.setenv("CLUTCH_SKILLS_DIR", str(tmp_path / "registry"))
    assert str(root) in load_skill_body(KEY)
    result = subprocess.run(
        ["bash", str(root / "ctyun-research/cli-kyzs/cli-kyzs"), "--help"],
        env={"CTYUN_PYTHON": sys.executable, "HOME": str(tmp_path), "PATH": "/usr/bin:/bin"},
        capture_output=True, text=True, timeout=15,
    )
    assert result.returncode == 0, result.stderr
    assert "pool" in result.stdout


def test_invalid_explicit_interpreter_does_not_fall_back(tmp_path):
    result = isolated(tmp_path, args=("--help",), CTYUN_PYTHON="/missing/python")
    assert result.returncode != 0
    assert "CTYUN_PYTHON 不可执行" in result.stderr


def test_resource_display_does_not_invent_runtime_or_billing(tmp_path):
    result = isolated(tmp_path, """
        from main import _fmt_ide_list
        text = _fmt_ide_list({"ides": [{"id": 1, "state": "STOPPED", "stopDuration": 4,
            "createTime": "2026-01-01", "isFreezed": True}]})
        assert "已停4h" not in text and "仅存储费" not in text and "疑欠费" not in text
        assert "创建于2026-01-01" in text and "原因待核对" in text
    """)
    assert result.returncode == 0, result.stderr


def test_missing_dependencies_are_reported_without_installing(tmp_path):
    # -S excludes site-packages, making this deterministic without mutating a venv.
    result = subprocess.run(
        [sys.executable, "-S", str(CLI / "main.py"), "ide", "list"],
        env={"HOME": str(tmp_path), "PYTHONDONTWRITEBYTECODE": "1"},
        capture_output=True, text=True, timeout=15,
    )
    assert result.returncode == 1 and "缺少 requests" in result.stderr
    assert not list(tmp_path.iterdir())


def test_credentials_are_whole_source_and_config_writes_preserve_other_profiles(tmp_path):
    result = isolated(tmp_path, """
        import os, stat
        from pathlib import Path
        from core import config as c
        p = Path(c.config_path()); p.parent.mkdir()
        p.write_text("[DEFAULT]\\naccess_key=default-a\\nsecret_key=default-s\\n"
                     "[prod]\\naccess_key=prod-a\\nsecret_key=prod-s\\n"
                     "[half]\\naccess_key=half-a\\n")
        os.environ.update(CTYUN_AK="env-a", CTYUN_SK="env-s")
        assert c.load_config("prod")["access_key"] == "prod-a"
        assert c.load_config()["access_key"] == "env-a"
        assert c.resolve_source("prod")["ak"] == "已配置"
        for name in ["half", "missing"]:
            try: c.load_config(name)
            except ValueError: pass
            else: raise AssertionError(name)
        del os.environ["CTYUN_SK"]
        try: c.load_config()
        except ValueError: pass
        else: raise AssertionError("mixed env/file credentials")
        c.write_config("new", "new-a", "new-s")
        assert c.load_config("prod")["secret_key"] == "prod-s"
        assert stat.S_IMODE(p.stat().st_mode) == 0o600
        p.write_text("[invalid")
        try: c.write_config("new", "a", "s")
        except Exception: pass
        else: raise AssertionError("overwrote malformed config")
        assert p.read_text() == "[invalid"
    """)
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize("failure", ["timeout", "http", "json", "business", "write-not-found"])
def test_api_failure_never_replays_or_reports_success(tmp_path, failure):
    result = isolated(tmp_path, f"""
        from unittest.mock import Mock
        import requests
        from core.api_client import BCClient, BCApiError
        client = BCClient("test-a", "test-s")
        assert client.session.get_adapter("https://").max_retries.total == 0
        response = Mock(status_code=200)
        response.json.return_value = {{"statusCode": "200", "returnObj": {{"status": {{"code": "ok"}}}}}}
        client.session.request = Mock(return_value=response)
        failure = {failure!r}
        if failure == "timeout": client.session.request.side_effect = requests.Timeout("private details")
        if failure == "http": response.status_code = 500
        if failure == "json": response.json.side_effect = ValueError("bad")
        if failure in ("business", "write-not-found"):
            response.json.return_value["returnObj"]["status"]["code"] = (
                "NotFound" if failure == "write-not-found" else "PermissionDenied")
        try: client.post("/createIde", {{"name": "demo"}})
        except BCApiError as exc:
            assert "test-s" not in str(exc) and "private details" not in str(exc)
            if failure == "business":
                assert exc.error_code == "PermissionDenied" and "当前请求被拒绝" in str(exc)
                assert "子账号" not in str(exc)
        else: raise AssertionError("reported success")
        assert client.session.request.call_count == 1
        assert client.session.request.call_args.kwargs["allow_redirects"] is False
    """)
    assert result.returncode == 0, result.stderr


def test_detail_absence_is_read_result_but_survey_failure_is_not_empty_stock(tmp_path):
    result = isolated(tmp_path, """
        from unittest.mock import Mock
        from core.api_client import BCClient, BCApiError
        from services.kyzs import KyzsService
        client = BCClient("test-a", "test-s")
        client.session.request = Mock(return_value=Mock(status_code=200, json=Mock(
            return_value={"statusCode": "200", "returnObj": {"status": {"code": "NotFound"}}})))
        assert client.post("/getIdeDetail", {"ideId": 1})["status"]["code"] == "NotFound"
        svc = KyzsService(client)
        svc.all_zones = Mock(return_value={"poolErrors": [], "zones": [{"poolId": 12, "regionName": "test-region"}]})
        svc.ide_flavors = Mock(side_effect=BCApiError("PermissionDenied"))
        try: svc.fleet_survey()
        except BCApiError as exc:
            assert "test-region" in str(exc) and "PermissionDenied" in str(exc)
        else: raise AssertionError("failure became zero inventory")
    """)
    assert result.returncode == 0, result.stderr


def test_decision_views_follow_pages_and_reject_nonadvancing_page(tmp_path):
    result = isolated(tmp_path, """
        from core.api_client import BCApiError
        from services.kyzs import KyzsService
        pages = []
        def fetch(**args):
            pages.append(args["page_num"])
            return {"resources": [{"id": i} for i in (
                range(100) if args["page_num"] == 1 else [100])], "totalRecord": 101}
        rows = KyzsService._all_pages(fetch, "resources")
        assert len(rows) == 101 and pages == [1, 2]
        try:
            KyzsService._all_pages(
                lambda **_: {"specs": list(range(100)), "totalRecord": 200}, "specs")
        except BCApiError: pass
        else: raise AssertionError("nonadvancing API falsely declared complete")
    """)
    assert result.returncode == 0, result.stderr


def test_npu_inventory_is_not_rendered_as_empty_or_cpu(tmp_path):
    result = isolated(tmp_path, """
        from main import FORMATTERS
        from services.kyzs import KyzsService
        from unittest.mock import Mock
        svc = KyzsService(None)
        svc.all_zones = Mock(return_value={"poolErrors": [], "zones": [{"poolId": 12, "regionName": "test-region"}]})
        svc.ide_flavors = Mock(return_value={"flavors": [{"specType": "NPU", "sellable": True}]})
        result = svc.fleet_survey(spec_type="NPU")
        assert result["survey"][0]["availableSpecs"] == 1
        assert "1项可售规格" in FORMATTERS[("pool", "survey")](result)
        text = FORMATTERS[("ide", "flavors")]({"flavors": [{
            "specId": 1, "specType": "NPU", "cpu": 8, "memGi": 32, "sellable": True}]})
        assert "CPU型" not in text and "NPU" in text
    """)
    assert result.returncode == 0, result.stderr


def test_catalog_keeps_unsold_specs_and_names_unreadable_region(tmp_path):
    result = isolated(tmp_path, """
        from core.api_client import BCApiError
        from main import _build_parser, _dispatch, FORMATTERS
        from services.kyzs import KyzsService

        class FixtureClient:
            def post(self, path, body):
                if path == "/listResources":
                    return {"resources": [{"id": 12, "state": "RUNNING"}]}
                if path == "/listResourceRegions":
                    return {"resourceRegionInfo": [
                        {"regionName": "east", "capabilitiesName": ["本地盘", "端口服务"]},
                        {"regionName": "north"},
                        {"regionName": "west", "capabilitiesName": []},
                    ]}
                assert path == "/listResourceSpecs" and body["resourcePoolId"] == 12
                region = body["regionName"]
                if region == "north":
                    raise BCApiError("PermissionDenied")
                return {"specs": [{"id": 1, "specType": "GPU", "gpuModel": "L4" if region == "east" else "H800",
                                   "quotaGpu": 1 if region == "east" else 8, "gpuMem": 24 if region == "east" else 80,
                                   "sellout": "UNSOLDOUT" if region == "east" else "SOLDOUT"}]}

        parser = _build_parser()
        service = KyzsService(FixtureClient())
        zones = _dispatch(service, parser.parse_args(["zone", "list"]))
        east, north, west = zones["zones"]
        assert east["localDisk"] and east["externalPort"] and not east["shareDataset"]
        for flag in ("localDisk", "externalPort", "shareDataset"):
            assert north[flag] is None and west[flag] is False
        assert "本地盘未返回" in FORMATTERS[("zone", "list")](zones)
        args = ["ide", "flavors", "--all-regions", "--spec-type", "GPU"]
        catalog = _dispatch(service, parser.parse_args(args))
        east, north, west = catalog["regions"]
        assert east["flavors"][0]["sellable"] and not west["flavors"][0]["sellable"]
        assert not catalog["complete"] and north == {"resourcePoolId": 12, "regionName": "north", "error": "PermissionDenied"}
        table = FORMATTERS[("ide", "flavors")](catalog)
        assert "2/3 个可见区域" in table and "其余区域的规格未知" in table
        assert "8×H800" in table and "80 GB" in table and "north 规格查询失败" in table
        assert "east · specId=1 每台配置 1×L4" in table and "west · specId=1 每台配置 8×H800" in table
        available = _dispatch(service, parser.parse_args(args + ["--sellable-only"]))
        assert not available["regions"][2]["flavors"]
        survey = _dispatch(service, parser.parse_args(["pool", "survey", "--spec-type", "GPU"]))
        assert not survey["complete"] and survey["count"] == 2
        assert [(z["region"], z["availableSpecs"]) for z in survey["survey"]] == [("east", 1), ("west", 0)]
        assert survey["errors"] == [{**north, "operation": "listResourceSpecs"}]
        rendered = FORMATTERS[("pool", "survey")](survey)
        assert "north（池 12） 可售规格未知" in rendered and "8×H800" not in rendered
    """)
    assert result.returncode == 0, result.stderr


def test_catalog_compares_whole_gpu_skus_without_guessing_missing_capacity(tmp_path):
    result = isolated(tmp_path, """
        from unittest.mock import Mock
        from main import FORMATTERS
        from services.kyzs import KyzsService

        service = KyzsService(None)
        specs = [
            {"id": 241, "specType": "GPU", "gpuModel": "L4", "quotaGpu": 1, "gpuMem": 24},
            {"id": 404, "specType": "GPU", "gpuModel": "L40S", "quotaGpu": "2", "gpuMem": "48"},
            {"id": 808, "specType": "GPU", "gpuModel": "H800", "quotaGpu": 8.0, "gpuMem": 80},
            {"id": 9, "specType": "GPU", "gpuModel": "L4", "quotaGpu": 1},
            {"id": 10, "specType": "GPU", "gpuModel": "L4", "gpuMem": 24},
            {"id": 11, "specType": "GENERAL"},
            {"id": 12, "specType": "GPU", "quotaGpu": 1.5, "gpuMem": 24},
        ]
        service.list_resource_specs = Mock(return_value={"specs": specs})
        catalog = service.ide_flavors(17, "east")
        flavors = catalog["flavors"]
        assert [f["gpuTotalMemGb"] for f in flavors[:5]] == [24, 96, 640, None, None]
        assert "gpuTotalMemGb" not in flavors[5]
        assert flavors[6]["gpuTotalMemGb"] is None
        table = FORMATTERS[("ide", "flavors")](catalog)
        assert "specId=404 每台配置 2×L40S 单卡显存 48 GB，整机标称显存 96 GB" in table
        assert "CPU 核数未知 / 内存未知" in table
        assert table.count("整机标称显存 未知") == 3
    """)
    assert result.returncode == 0, result.stderr


def test_survey_scopes_disk_failures_to_one_spec_and_preserves_stock(tmp_path):
    result = isolated(tmp_path, """
        from unittest.mock import Mock, call
        from main import FORMATTERS
        from core.api_client import BCApiError
        from services.kyzs import KyzsService
        service = KyzsService(None)
        service.all_zones = Mock(return_value={"poolErrors": [], "zones": [
            {"regionName": "shared", "poolId": 10}, {"regionName": "shared", "poolId": 11}]})
        service.ide_flavors = Mock(side_effect=[
            {"flavors": [{"specId": n, "specType": "GENERAL", "sellable": True} for n in range(1, 5)]},
            {"flavors": []},
        ])
        service.query_spec_local_storage_inventory = Mock(side_effect=[
            {"localStorageCapacity": 0}, BCApiError("denied"), {}, {"localStorageCapacity": 64}])
        result = service.fleet_survey(with_local_storage=True)
        service.all_zones.assert_called_once_with(running_only=True, allow_partial=True)
        assert service.ide_flavors.call_args_list == [
            call(10, "shared", spec_type=None),
            call(11, "shared", spec_type=None)]
        assert not result["complete"] and result["count"] == 2
        east, west = result["survey"]
        assert east["availableSpecs"] == 4 and west["availableSpecs"] == 0
        assert east["localStorageSpecs"] == [{"specId": 4, "spec": "GENERAL", "localGb": 64}]
        assert [(e["resourcePoolId"], e["specId"], e["error"]) for e in result["errors"]] == [
            (10, 2, "denied"), (10, 3, "响应未返回 localStorageCapacity")]
        assert "规格 2 的本地盘容量未知" in FORMATTERS[("pool", "survey")](result)
    """)
    assert result.returncode == 0, result.stderr


def test_sale_flags_do_not_imply_allocatable_machines(tmp_path):
    result = isolated(tmp_path, """
        from unittest.mock import Mock
        from main import FORMATTERS
        from services.kyzs import KyzsService
        svc = KyzsService(None)
        svc.all_zones = Mock(return_value={"poolErrors": [], "zones": [{"regionName": "one", "poolId": 4}]})
        specs = [{"id": i, "specType": "GPU", "gpuModel": "X", "quotaGpu": 8, "gpuMem": 80}
                 for i in range(4)]
        for spec, state in zip(specs, ["UNSOLDOUT", "SOLDOUT", "FUTURE"]):
            spec["sellout"] = state
        svc.list_resource_specs = Mock(return_value={"specs": specs})
        catalog = svc.ide_flavors(4, "one")
        assert [f["sellable"] for f in catalog["flavors"]] == [True, False, None, None]
        assert catalog["sellableCount"] == 1 and catalog["availableInstanceCount"] is None
        assert all(f["availableInstanceCount"] is None for f in catalog["flavors"])
        filtered = svc.ide_flavors(4, "one", sellable_only=True)
        assert [f["specId"] for f in filtered["flavors"]] == [0]
        assert filtered["excludedUnknownSaleSpecIds"] == [2, 3]
        assert "下单状态仍未知（未入选）：specId=2、specId=3" in FORMATTERS[("ide", "flavors")](filtered)
        assert svc.ide_flavors(4, "one", sellable_only=True, gpu_count=1)["excludedUnknownSaleSpecIds"] == []
        survey = svc.fleet_survey()
        assert survey["survey"][0]["unknownSaleSpecs"] == 2 and survey["survey"][0]["availableSpecs"] == 1
        assert survey["availableInstanceCount"] is None
        assert "2 种规格的在售状态待核" in FORMATTERS[("pool", "survey")](survey)
        display = FORMATTERS[("ide", "flavors")](catalog)
        assert display.splitlines()[0] == "库存信息：目录未提供库存台数，当前能开几台未知。"
        assert "所需整机台数和最早交付日" in display
        assert display.count("可售性待核对") == 2
        assert "暂不可下单（售罄） ｜ 当前可开台数：未知" in display
        assert display.count("当前可开台数：未知") == len(specs)
        catalog["flavors"][0]["availableInstanceCount"] = 0
        counted = FORMATTERS[("ide", "flavors")](catalog)
        assert "当前可开台数：0 台" in counted and "目录未提供库存台数" not in counted
        unknown_region = svc.ide_flavors(region_name="not-listed")
        assert "共 0 种" not in FORMATTERS[("ide", "flavors")](unknown_region)
    """)
    assert result.returncode == 0, result.stderr


def test_pool_discovery_preserves_partial_catalog_without_claiming_absence(tmp_path):
    result = isolated(tmp_path, """
        from unittest.mock import Mock
        from main import FORMATTERS, _build_parser, _dispatch
        from core.api_client import BCApiError
        from services.kyzs import KyzsService

        svc = KyzsService(None)
        svc.list_resources = Mock(return_value={"resources": [
            {"id": i, "state": "RUNNING"} for i in range(4)]})
        def regions(pool):
            if pool == 0: raise BCApiError("PermissionDenied")
            if pool == 1: return {}
            if pool == 2: return {"resourceRegionInfo": []}
            return {"resourceRegionInfo": [{"regionName": "east"}, {"regionName": "west"}]}
        svc.list_resource_regions = Mock(side_effect=regions)
        def specs(pool, region, **page):
            if region == "west": raise BCApiError("Timeout")
            return {"specs": [{"id": 20, "specType": "GENERAL"}]}
        svc.list_resource_specs = Mock(side_effect=specs)
        def view(args):
            return _dispatch(svc, _build_parser().parse_args(args.split()))
        zones = view("zone list")
        assert not zones["complete"] and zones["totalZones"] == 2
        assert [e["resourcePoolId"] for e in zones["poolErrors"]] == [0, 1]
        assert "resourceRegionInfo" in zones["poolErrors"][1]["error"]
        catalog = view("ide flavors --all-regions --spec-type GPU")
        assert catalog["poolErrors"] == zones["poolErrors"] and not catalog["complete"]
        assert catalog["queriedRegionCount"] == 1 and catalog["listedRegionCount"] == 2
        assert catalog["filters"] == {"specType": "GPU", "sellableOnly": False}
        assert catalog["regions"][0]["total"] == 0 and catalog["regions"][1]["error"] == "Timeout"
        target = view("ide flavors --region-name east")
        assert target["resourcePoolId"] == 3 and [f["specId"] for f in target["flavors"]] == [20]
        try: view("ide flavors --region-name west")
        except BCApiError as exc: assert "Timeout" in str(exc)
        else: raise AssertionError("target catalog failure must remain visible")
        survey = view("pool survey")
        assert survey["count"] == 1 and not survey["complete"]
        for name, obj in [(("zone","list"),zones), (("ide","flavors"),catalog), (("pool","survey"),survey)]:
            table = FORMATTERS[name](obj)
            assert "池 0" in table and "PermissionDenied" in table and "区域列表" in table
        for lookup in [lambda: svc.ide_flavors(region_name="hidden"), lambda: svc.ide_precheck("hidden")]:
            try: lookup()
            except BCApiError as exc: assert "PermissionDenied" in str(exc)
            else: raise AssertionError("incomplete lookup reported absence or accepted precheck")
        svc.list_resources.return_value = {"resources": [{"id": 0, "state": "RUNNING"}]}
        only_hidden = view("ide flavors --all-regions")
        assert not only_hidden["complete"] and only_hidden["regions"] == []
        rendered = FORMATTERS[("ide","flavors")](only_hidden)
        assert "没有可见区域" not in rendered and "PermissionDenied" in rendered
        try: view("pool survey")
        except BCApiError as exc: assert "池 0" in str(exc)
        else: raise AssertionError("unreadable pool reported as empty stock")
        svc.list_resources.return_value = {"resources": [{"id": 2, "state": "RUNNING"}]}
        assert view("ide flavors --all-regions")["complete"]
    """)
    assert result.returncode == 0, result.stderr
