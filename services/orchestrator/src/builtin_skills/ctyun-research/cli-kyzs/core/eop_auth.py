"""
天翼云 EOP 签名认证（自含实现，零依赖 ctyun-cli）

签名算法：HMAC-SHA256
协议版本：EOP v1
签名头：ctyun-eop-request-id + Eop-date + Eop-Authorization
"""

import hashlib
import hmac
import base64
import uuid
from datetime import datetime, timezone, timedelta
from urllib.parse import quote
from typing import Dict, Any, Optional

# 北京东八区时区（EOP 要求 Eop-date 用北京时间）
_BJ_TZ = timezone(timedelta(hours=8))


class EOPAuth:
    """天翼云 EOP 签名认证"""

    def __init__(self, access_key: str, secret_key: str):
        self.access_key = access_key
        self.secret_key = secret_key

    def sign_request(
        self,
        method: str,
        url: str,
        query_params: Optional[Dict[str, Any]] = None,
        body: Optional[str] = None,
        extra_headers: Optional[Dict[str, str]] = None,
    ) -> Dict[str, str]:
        """对请求签名，返回完整的请求头"""
        request_id = str(uuid.uuid4())
        # 🔴 EOP 要求传北京东八区(UTC+8)本地时间，结尾 'Z' 仅为格式占位符、非真实 UTC。
        #    切勿改成 datetime.utcnow()/gmtime —— 会令时间戳超服务端校验窗口、签名被拒。
        #    与官方 ctyun-cli auth/eop_signature.py::_get_eop_date 一致（已对 v1.20.2 核验）。
        #    强制用 _BJ_TZ，避免非东八区机器（如本机 PDT）生成的时间戳被服务端判过期。
        eop_date = datetime.now(_BJ_TZ).strftime("%Y%m%dT%H%M%SZ")

        headers = {
            "Content-Type": "application/json",
            "ctyun-eop-request-id": request_id,
            "Eop-date": eop_date,
        }
        if extra_headers:
            headers.update(extra_headers)

        sig_string = self._signature_string(headers, query_params, body)
        kdate = self._build_kdate(eop_date)
        signature = base64.b64encode(
            hmac.new(kdate, sig_string.encode(), hashlib.sha256).digest()
        ).decode()

        signed_headers = "ctyun-eop-request-id;eop-date"
        headers["Eop-Authorization"] = (
            f"{self.access_key} Headers={signed_headers} Signature={signature}"
        )
        return headers

    def _signature_string(
        self,
        headers: Dict[str, str],
        query_params: Optional[Dict[str, Any]],
        body: Optional[str],
    ) -> str:
        """构造待签名字符串"""
        # 1. Header 部分（按 key 字母序）
        signed_keys = sorted(["ctyun-eop-request-id", "eop-date"])
        header_lines = []
        for key in signed_keys:
            for k, v in headers.items():
                if k.lower() == key:
                    header_lines.append(f"{key}:{v}\n")
                    break
        header_str = "".join(header_lines)

        # 2. Query 部分
        query_str = ""
        if query_params:
            parts = []
            for k, v in sorted(query_params.items()):
                parts.append(f"{k}={quote(str(v), safe='')}")
            query_str = "&".join(parts)

        # 3. Body SHA256
        body_hash = hashlib.sha256((body or "").encode()).hexdigest()

        return f"{header_str}\n{query_str}\n{body_hash}"

    def _build_kdate(self, eop_date: str) -> bytes:
        """构造动态密钥：sk → ktime → kAk → kdate"""
        ktime = hmac.new(
            self.secret_key.encode(), eop_date.encode(), hashlib.sha256
        ).digest()
        kAk = hmac.new(ktime, self.access_key.encode(), hashlib.sha256).digest()
        date_part = eop_date.split("T")[0]
        return hmac.new(kAk, date_part.encode(), hashlib.sha256).digest()
