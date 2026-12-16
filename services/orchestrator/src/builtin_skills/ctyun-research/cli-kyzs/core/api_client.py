"""
科研助手（批量计算 BC）API HTTP 客户端（零依赖 ctyun-cli，自含 EOP 签名）

与 cli-ext/ECIClient 的差异（按科研助手 API 实测/文档归纳）：
- 端点 bc-global.ctapi.ctyun.cn，前缀 /api/bc/v2
- 账户级服务：**不注入 regionId header**（region 仅个别接口在 body 里，如 regionName）
- 全部 POST + JSON body（无 GET → 无 query 编码与签名失配问题）
- 成功码 statusCode == "200"（**字符串**！区别于 ELB/IMS 的 800、ECI 的 int 200）
- 错误信封：{statusCode, message, error, returnObj}
"""

import json
import os
import sys
from typing import Any, Dict, Optional

import requests

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core.eop_auth import EOPAuth


class BCApiError(Exception):
    """科研助手 API 错误"""

    def __init__(self, message: str, status_code: str = "", error_code: str = ""):
        super().__init__(message)
        self.status_code = status_code
        self.error_code = error_code


# 🔴 业务错误码 → 归因（点10：额度/欠费/权限/参数 ≠ 机器环境问题，别让用户去装软件/改环境绕）
# 信封顶层 statusCode=="200" 只代表 HTTP/网关层通；真实业务结果在 returnObj.status.code。
_ERROR_ATTRIBUTION = {
    "PermissionDenied": "当前请求被拒绝，请核对该资源及接口的访问范围",
    "Forbidden": "当前请求被拒绝，请核对该资源及接口的访问范围",
    "Unauthenticated": "🔒 认证失败（AK/SK 无效/过期，非环境）→ 核对凭据 `cli-kyzs config show`",
    "InsufficientBalance": "💰 余额不足/欠费（计费层，非环境问题）→ 控制台充值后重试",
    "Arrears": "💰 账号欠费（计费层，非环境问题）→ 控制台充值",
    "InsufficientFunds": "💰 余额不足（计费层，非环境问题）→ 控制台充值",
    "QuotaExceeded": "📦 配额告罄/超限（额度层，非环境问题）→ 换可用区，或控制台/运营提配额",
    "ResourceExhausted": "📦 资源/配额告罄（额度层，非环境问题）→ 换区或提配额，别在机器里折腾环境",
    "LimitExceeded": "📦 超出限额（额度层，非环境问题）→ 换区或提配额",
    "InvalidArgument": "⚠️ 参数错误（命令参数不合法，非环境、非权限）→ 核对参数",
    "InvalidParameter": "⚠️ 参数错误（命令参数不合法）→ 核对参数",
    "FailedPrecondition": "⏳ 前置条件不满足（资源状态/依赖未就绪，非环境）→ 看 message 提示",
}


def _classify_business_error(code: str, message: str) -> str:
    hint = _ERROR_ATTRIBUTION.get(code, "业务错误（账号/计费/参数层，通常不是机器环境问题）")
    return f"[{code}] {message} —— {hint}"


class BCClient:
    """天翼云科研助手（批量计算 BC）API 客户端"""

    BASE_URL = "https://bc-global.ctapi.ctyun.cn"
    API_PREFIX = "/api/bc/v2"

    def __init__(self, access_key: str, secret_key: str, dry_run: bool = False):
        self.auth = EOPAuth(access_key, secret_key)
        self.dry_run = dry_run
        self.session = self._create_session()

    def _create_session(self) -> requests.Session:
        session = requests.Session()
        # BC uses POST for both reads and writes. No automatic request replay.
        return session

    def request(
        self,
        method: str,
        path: str,
        body: Optional[Dict[str, Any]] = None,
    ) -> Any:
        """发送 API 请求。path 不含 prefix（如 /listResources）。"""
        url = f"{self.BASE_URL}{self.API_PREFIX}{path}"

        # dry-run：只回显将发送的请求，不实际调用（写操作前预检用）
        if self.dry_run:
            return {"_dryRun": True, "method": method, "url": url, "body": body or {}}

        body_str = json.dumps(body, ensure_ascii=False) if body else ""
        # 签名用 body_str.encode()（utf-8）做 SHA256；实发同一份 utf-8 字节防签名失配
        body_bytes = body_str.encode("utf-8") if body_str else None

        headers = self.auth.sign_request(
            method=method, url=url, query_params=None, body=body_str
        )
        request_id = headers["ctyun-eop-request-id"]

        try:
            resp = self.session.request(
                method=method, url=url, data=body_bytes, headers=headers, timeout=60,
                allow_redirects=False,
            )
        except requests.exceptions.RequestException as exc:
            raise BCApiError(
                f"云端结果未确认（{type(exc).__name__}）；请求号 {request_id}，"
                "先查询目标状态再决定是否重试；停止本地命令不代表云端回滚",
                error_code="RemoteOutcomeUnknown",
            ) from exc

        if not 200 <= resp.status_code < 300:
            raise BCApiError(
                f"HTTP {resp.status_code}；请求号 {request_id}；未自动重试。"
                "写操作请先查询目标状态",
                status_code=str(resp.status_code),
            )

        try:
            data = resp.json()
        except ValueError as exc:
            raise BCApiError(
                f"响应不是 JSON；请求号 {request_id}；写操作结果未知，请先查询目标状态",
                error_code="RemoteOutcomeUnknown",
            ) from exc
        if not isinstance(data, dict):
            raise BCApiError(f"响应信封不是对象；请求号 {request_id}，不能确认成功")

        # BC 成功码是字符串 "200"；兼容 int 200 / "0" 容错
        sc = str(data.get("statusCode", ""))
        if sc not in ("200", "0"):
            error = data.get("error", "")
            message = data.get("message", "响应缺少成功状态")
            raise BCApiError(
                f"[{error}] {message}", status_code=sc, error_code=error
            )

        # 🔴 信封 200 ≠ 业务成功：权限/欠费/配额/参数类错误都在 returnObj.status.code（实测：
        # bill/usage 无权限时顶层仍 "200"，错误藏在 status.code=PermissionDenied/InvalidArgument）。
        # 不在此拦截 → exit 0 当成功 → 下游 formatter 把"无权限"渲染成"无资源"（点10 误判）。
        # 放行 ok/NotFound/None：NotFound 由 detail formatter 优雅提示"资源不存在"，非错误。
        result = data.get("returnObj", data)
        biz = (result.get("status") or {}) if isinstance(result, dict) else {}
        code = biz.get("code")
        not_found_detail = code == "NotFound" and path in {
            "/getIdeDetail", "/getStorageResearchDetail", "/getTrainingJob",
            "/getResourceDetail",
        }
        if code and code not in ("ok", "OK", "200", "0") and not not_found_detail:
            raise BCApiError(_classify_business_error(code, biz.get("message", "")),
                             status_code=sc, error_code=code)
        return result

    def post(self, path: str, body: Optional[Dict[str, Any]] = None) -> Any:
        return self.request("POST", path, body)
