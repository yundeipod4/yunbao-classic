"""
读取 ~/.ctyun/config 配置（与 ctyun-cli 共享，零代码依赖）
支持 INI 格式（ctyun-cli 实际使用）和 YAML 格式。
"""

import configparser
import os
from typing import Dict


_DEFAULT_CONFIG_FILE = os.path.expanduser("~/.ctyun/config")


def load_config(profile: str = "default") -> Dict[str, str]:
    """
    读取天翼云配置。优先级：环境变量 > 配置文件。

    Returns:
        {"access_key": ..., "secret_key": ..., "region_id": ...}
    """
    config, _ = _resolve(profile)
    ak, sk = config.get("access_key", ""), config.get("secret_key", "")
    region = config.get("region", "")

    if not isinstance(ak, str) or not ak or not isinstance(sk, str) or not sk:
        raise ValueError(
            "缺少认证信息。请配置环境变量 CTYUN_AK/CTYUN_SK，"
            "或运行 `cli-kyzs config init`（交互式，零依赖 ctyun-cli）"
        )

    return {"access_key": ak, "secret_key": sk, "region_id": region}


def _read_config_file(profile: str) -> Dict[str, str]:
    """读取 ~/.ctyun/config（INI 格式，兼容 YAML）"""
    if not os.path.exists(_DEFAULT_CONFIG_FILE):
        return {}

    with open(_DEFAULT_CONFIG_FILE, encoding="utf-8") as stream:
        text = stream.read()
    if text.lstrip().startswith("["):
        # INI 格式（ctyun-cli 实际使用）。读取顺序：
        #  ① 具名 section 优先（支持多 profile：[default]/[prod]/...）
        #  ② 回退 DEFAULT section（兼容 ctyun-cli 写的 [DEFAULT]）
        # 顺序对调（具名优先）使 --profile 生效，且对「[DEFAULT]-only」旧文件
        # 完全向后兼容：has_section('default') 对 [DEFAULT] 返回 False → 仍走 defaults()。
        parser = configparser.ConfigParser(interpolation=None)
        try:
            parser.read_string(text)
        except configparser.Error:
            raise ValueError("天翼云 INI 配置格式错误；请修正原配置，未回退账号") from None
        if parser.has_section(profile):
            return dict(parser._sections[profile])
        defaults = dict(parser.defaults())
        if defaults and profile == "default":
            return defaults
        raise ValueError(f"配置中没有 profile [{profile}]")

    try:
        # 回退到 YAML 格式
        import yaml
        try:
            data = yaml.safe_load(text)
        except yaml.YAMLError:
            raise ValueError("天翼云 YAML 配置格式错误；请修正原配置") from None
        if not isinstance(data, dict):
            raise ValueError("天翼云配置必须是 INI 或 YAML 对象")
        if profile in data and isinstance(data[profile], dict):
            return data[profile]
        if profile == "default" and "access_key" in data:
            return data
        raise ValueError(f"配置中没有 profile [{profile}]")
    except ModuleNotFoundError as exc:
        if exc.name != "yaml":
            raise
        raise ValueError("读取 YAML 配置需要所选环境安装 PyYAML；未自动安装") from exc


# ============================================================
# 配置管理（cli-kyzs config init / show）— 与 ctyun-cli 共享 ~/.ctyun/config，互不冲突
# 写入原则：保留其他 section；解析失败不覆盖；0600 临时文件原子替换。
# ============================================================

def config_path() -> str:
    """凭据文件路径（与 ctyun-cli 共享）。"""
    return _DEFAULT_CONFIG_FILE


def profile_exists(profile: str = "default") -> bool:
    """目标 profile 是否已存在（具名 section，或 default 落在 [DEFAULT]）。"""
    if not os.path.exists(_DEFAULT_CONFIG_FILE):
        return False
    parser = configparser.ConfigParser(interpolation=None)
    try:
        parser.read(_DEFAULT_CONFIG_FILE)
    except configparser.Error:
        raise ValueError("config init 不覆盖非 INI 或格式错误的原配置") from None
    return parser.has_section(profile) or (profile == "default" and bool(parser.defaults()))


def write_config(profile, ak, sk, endpoint=None, region=None):
    """
    把凭据写入 ~/.ctyun/config 的 [profile] 具名 section（不动其他 section）。
    返回 (path, action, backup_path|None)。action ∈ {created, updated}。
    """
    import tempfile

    parser = configparser.ConfigParser(interpolation=None)
    backup = None
    if os.path.exists(_DEFAULT_CONFIG_FILE):
        try:
            parser.read(_DEFAULT_CONFIG_FILE)
        except configparser.Error:
            raise ValueError("config init 不覆盖非 INI 或格式错误的原配置") from None

    existed = parser.has_section(profile)
    if not existed and profile != parser.default_section:   # profile 恒为小写，不会等于 'DEFAULT'
        parser.add_section(profile)
    parser.set(profile, "access_key", ak)
    parser.set(profile, "secret_key", sk)
    if region:
        parser.set(profile, "region", region)
    if endpoint:
        parser.set(profile, "endpoint", endpoint)

    os.makedirs(os.path.dirname(_DEFAULT_CONFIG_FILE), exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".config-", dir=os.path.dirname(_DEFAULT_CONFIG_FILE))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            parser.write(stream)
        os.replace(temporary, _DEFAULT_CONFIG_FILE)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return _DEFAULT_CONFIG_FILE, ("updated" if existed else "created"), backup


def _resolve(profile: str):
    if profile == "default":
        ak, sk = os.environ.get("CTYUN_AK", ""), os.environ.get("CTYUN_SK", "")
        if bool(ak) != bool(sk):
            raise ValueError("CTYUN_AK 和 CTYUN_SK 必须成对提供，不会从文件补另一半")
        if ak and sk:
            return {"access_key": ak, "secret_key": sk,
                    "region": os.environ.get("CTYUN_REGION_ID", "")}, "环境变量 CTYUN_AK/CTYUN_SK"
    return _read_config_file(profile), f"文件 {_DEFAULT_CONFIG_FILE} [{profile}]"


def resolve_source(profile: str = "default") -> Dict[str, object]:
    """显示当前生效凭据来源（脱敏）。优先级同 load_config：环境变量 > 文件。"""
    fc, source = _resolve(profile)
    ak, sk = fc.get("access_key", ""), fc.get("secret_key", "")
    if ak and sk:
        return {"source": source, "ak": "已配置", "sk": "已配置",
                "region": fc.get("region", ""), "ok": True}
    return {"source": "未配置", "ak": "-", "sk": "-", "region": "", "ok": False}
