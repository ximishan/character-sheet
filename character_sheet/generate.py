from __future__ import annotations

import base64
import mimetypes
from pathlib import Path

import requests

DEFAULT_PROMPT = (
    "请根据参考图中的人物，重新绘制一张干净的角色设定图。"
    "只保留参考图里的同一个人物，作为画面唯一主体。"
    "在一张纯白背景的照片中，并排保存该人物的正面照和侧面照："
    "左侧为正面全身站立，右侧为侧面全身站立（人物面朝画面右侧）。"
    "完整保留人物的外貌、发型、服装、配色、配饰和原有画风，不要换成其他人，不要美化成另一个角色。"
    "去掉手机播放器界面、进度条、按钮、黑边、字幕、水印、原场景背景和任何杂物。"
    "全身、站立、均匀光线、干净线条；不要文字、不要分镜框、不要多个人物、不要道具场景。"
)

ARK_KEY_HELP = (
    "还没有配置火山方舟 API Key，抽帧已完成，但无法生成角色设定图。\n"
    "请到 https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey 创建密钥，\n"
    "然后把 ARK_API_KEY 写到本项目的 .env 文件（可复制 .env.example）。\n"
    "建议开通 Doubao Seedream 图像生成，默认模型：doubao-seedream-4-0-260415。"
)


class GenerateError(RuntimeError):
    pass


class MissingApiKey(GenerateError):
    def __init__(self, message: str = ARK_KEY_HELP):
        super().__init__(message)


def _data_url(path: Path) -> str:
    mime = mimetypes.guess_type(path.name)[0] or "image/jpeg"
    payload = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:{mime};base64,{payload}"


def generate_character_sheet(
    reference_images: list[Path],
    dest: Path,
    *,
    api_key: str,
    model: str,
    base_url: str,
    size: str = "2048x1152",
    watermark: bool = False,
    timeout_seconds: int = 180,
    prompt: str = DEFAULT_PROMPT,
) -> Path:
    if not api_key:
        raise MissingApiKey()
    if not reference_images:
        raise GenerateError("没有可用的参考帧")

    images = [_data_url(path) for path in reference_images]
    body = {
        "model": model,
        "prompt": prompt,
        "image": images if len(images) > 1 else images[0],
        "size": size,
        "response_format": "b64_json",
        "watermark": bool(watermark),
        "sequential_image_generation": "disabled",
    }
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }

    try:
        resp = requests.post(base_url, json=body, headers=headers, timeout=timeout_seconds)
    except requests.RequestException as exc:
        raise GenerateError(f"调用火山方舟接口失败：{exc}") from exc

    if resp.status_code >= 400:
        raise GenerateError(_format_api_error(resp, api_key))

    try:
        data = resp.json()
    except ValueError as exc:
        raise GenerateError(f"接口返回了无法解析的内容（HTTP {resp.status_code}）") from exc

    b64 = _first_b64(data)
    if not b64:
        raise GenerateError("接口没有返回图片数据")

    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(base64.b64decode(b64))
    if dest.stat().st_size == 0:
        raise GenerateError("保存生成图失败：文件为空")
    return dest


def _first_b64(data: dict) -> str | None:
    for item in data.get("data") or []:
        if not isinstance(item, dict):
            continue
        if item.get("b64_json"):
            return item["b64_json"]
        # Some accounts/models may still return a URL.
        url = item.get("url")
        if url:
            try:
                r = requests.get(url, timeout=60)
                r.raise_for_status()
                return base64.b64encode(r.content).decode("ascii")
            except requests.RequestException as exc:
                raise GenerateError(f"下载生成图失败：{exc}") from exc
    return None


def _format_api_error(resp: requests.Response, api_key: str) -> str:
    text = resp.text or ""
    if api_key and api_key in text:
        text = text.replace(api_key, "***")
    text = text.strip()
    if len(text) > 800:
        text = text[:800] + "..."
    return f"火山方舟接口错误 HTTP {resp.status_code}：{text or '无详情'}"
