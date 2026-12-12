from __future__ import annotations

import asyncio
import base64
import io
import json
import logging
import math
import os
import platform
import re
import subprocess
import threading
import time
import urllib.request
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel
from scipy.signal import resample_poly
from transformers import AutoModelForCausalLM, AutoProcessor

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)
logger = logging.getLogger("kanana-bear")

MODEL_ID = os.environ.get("KANANA_MODEL_ID", "kakaocorp/kanana-2-o-1.3b")
GITHUB_REPO = os.environ.get("KANANA_GITHUB_REPO", "creatorjosephkr/kanana-chat")
DATA_DIR = Path(os.environ.get("KANANA_DATA_DIR", Path.home() / ".kanana-bear"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
SETTINGS_PATH = DATA_DIR / "settings.json"
HISTORY_PATH = DATA_DIR / "chat_history.json"
MEDIA_DIR = DATA_DIR / "media"
MEDIA_DIR.mkdir(parents=True, exist_ok=True)
FRONTEND_DIR = Path(
    os.environ.get(
        "KANANA_FRONTEND_DIR",
        Path(__file__).resolve().parent.parent / "frontend",
    )
)

MAX_IMAGE_SIDE = 1024
MAX_HISTORY_TURNS = 12
TARGET_SR = 16000
UPDATE_CACHE_TTL_SEC = 600


def get_app_version() -> str:
    env_ver = os.environ.get("KANANA_APP_VERSION", "").strip()
    if env_ver:
        return env_ver.lstrip("v")
    pyproject = Path(__file__).resolve().parent / "pyproject.toml"
    if pyproject.exists():
        m = re.search(r'^version\s*=\s*"([^"]+)"', pyproject.read_text(encoding="utf-8"), re.M)
        if m:
            return m.group(1).strip().lstrip("v")
    return "1.0.0"


def _parse_semver(ver: str) -> tuple[int, ...]:
    cleaned = ver.strip().lstrip("v").split("-", 1)[0]
    parts = [int(p) for p in re.findall(r"\d+", cleaned)]
    return tuple(parts) if parts else (0,)


def _pick_platform_asset_url(assets: list[dict[str, Any]]) -> str | None:
    sys_name = platform.system().lower()
    machine = platform.machine().lower()
    names_urls = [(a.get("name", ""), a.get("browser_download_url", "")) for a in assets]

    if sys_name == "darwin":
        is_arm = machine in ("arm64", "aarch64")
        suffixes = ("macos-arm.dmg", "aarch64.dmg") if is_arm else ("macos-intel.dmg", "x64.dmg")
        for suffix in suffixes:
            for name, url in names_urls:
                if name.lower().endswith(suffix):
                    return url
        for name, url in names_urls:
            if name.lower().endswith(".dmg"):
                return url
    elif sys_name == "windows":
        for suffix in ("windows.exe", "-setup.exe", ".exe", ".msi"):
            for name, url in names_urls:
                if name.lower().endswith(suffix):
                    return url
    return None


_update_cache: dict[str, Any] = {"ts": 0.0, "data": None}


def check_github_update(force: bool = False) -> dict[str, Any]:
    current = get_app_version()
    now = time.time()
    if (
        not force
        and _update_cache["data"] is not None
        and (now - _update_cache["ts"]) < UPDATE_CACHE_TTL_SEC
        and _update_cache["data"].get("current_version") == current
    ):
        return _update_cache["data"]

    api_url = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
    req = urllib.request.Request(
        api_url,
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": f"KananaBear/{current}",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=6) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        tag = str(payload.get("tag_name") or "").strip()
        latest = tag.lstrip("v") or current
        release_url = payload.get("html_url") or f"https://github.com/{GITHUB_REPO}/releases"
        assets = payload.get("assets") or []
        download_url = _pick_platform_asset_url(assets) or release_url
        result = {
            "current_version": current,
            "latest_version": latest,
            "has_update": _parse_semver(latest) > _parse_semver(current),
            "release_name": payload.get("name") or f"v{latest}",
            "release_url": release_url,
            "download_url": download_url,
            "error": None,
        }
        _update_cache["ts"] = now
        _update_cache["data"] = result
        return result
    except Exception as exc:
        logger.warning("Update check failed: %s", exc)
        return {
            "current_version": current,
            "latest_version": current,
            "has_update": False,
            "release_name": f"v{current}",
            "release_url": f"https://github.com/{GITHUB_REPO}/releases",
            "download_url": f"https://github.com/{GITHUB_REPO}/releases",
            "error": str(exc),
        }


STYLE_PROMPTS: dict[str, str] = {
    "friendly": "친근하고 따뜻한 친구처럼 다정하게 반말로 대화하세요.",
    "polite": "항상 정중하고 부드러운 존댓말(해요체)로 예의 바르게 대화하세요.",
    "concise": "불필요한 미사여구 없이 핵심만 짧고 명확하게 정리해서 답변하세요.",
    "teacher": "친절한 선생님처럼 이해하기 쉽게 단계별 설명과 예시를 들어 설명하세요.",
    "playful": "밝고 유쾌하며 귀여운 말투로 적절한 이모지를 섞어 즐겁게 대화하세요.",
}


class UserSettings(BaseModel):
    bot_name: str = "카나나곰"
    user_name: str = ""
    honorific: str = "님"
    chat_style: str = "friendly"
    custom_instructions: str = ""
    onboarded: bool = False


def load_settings() -> UserSettings:
    if SETTINGS_PATH.exists():
        try:
            data = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
            return UserSettings(**data)
        except Exception as exc:
            logger.warning("Failed to load settings.json: %s", exc)
    return UserSettings()


def save_settings(settings: UserSettings) -> None:
    SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
    SETTINGS_PATH.write_text(
        settings.model_dump_json(indent=2),
        encoding="utf-8",
    )


def build_system_prompt(settings: UserSettings) -> str:
    bot = (settings.bot_name or "카나나곰").strip()
    user = (settings.user_name or "").strip()
    honorific = (settings.honorific or "").strip()
    style_key = (settings.chat_style or "friendly").strip()
    style_rule = STYLE_PROMPTS.get(style_key, STYLE_PROMPTS["friendly"])
    custom = (settings.custom_instructions or "").strip()

    parts = [f"당신의 이름은 '{bot}'입니다. 당신은 귀엽고 똑똑한 곰돌이 AI 어시스턴트입니다."]
    if user:
        parts.append(f"사용자를 항상 '{user}{honorific}'이라고 자연스럽게 불러주세요.")
    parts.append(style_rule)
    if custom:
        parts.append(f"[맞춤 지침 / 역할]\n{custom}")
    parts.append("이미지나 음성이 함께 들어오면 내용을 정확히 이해해서 한국어로 답변하세요.")
    return "\n".join(parts)


def pick_device_and_dtype() -> tuple[str, torch.dtype]:
    forced = os.environ.get("KANANA_DEVICE")
    if forced:
        dev = forced
    elif torch.cuda.is_available():
        dev = "cuda"
    elif hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        dev = "mps"
    else:
        dev = "cpu"

    if dev == "cuda":
        dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
    elif dev == "mps":
        dtype = torch.bfloat16
    else:
        dtype = torch.float32
    return dev, dtype


@dataclass
class TurnRecord:
    role: str
    text: str | None = None
    image: Image.Image | None = None
    audio: np.ndarray | None = None
    image_file: str | None = None
    audio_sec: float = 0.0
    timestamp: str = ""


@dataclass
class ModelState:
    status: str = "loading"  # loading | ready | error
    message: str = "모델을 준비하고 있어요..."
    device: str = "cpu"
    dtype: str = "float32"
    error: str | None = None
    processor: Any = None
    model: Any = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


state = ModelState()
persistent_history: list[TurnRecord] = []


def _load_history_from_disk() -> list[TurnRecord]:
    if not HISTORY_PATH.exists():
        return []
    try:
        items = json.loads(HISTORY_PATH.read_text(encoding="utf-8"))
        records: list[TurnRecord] = []
        for item in items:
            img_obj = None
            img_file = item.get("image_file")
            if img_file:
                img_path = MEDIA_DIR / img_file
                if img_path.exists():
                    try:
                        img_obj = Image.open(img_path).convert("RGB")
                    except Exception:
                        img_file = None
                else:
                    img_file = None
            records.append(
                TurnRecord(
                    role=item.get("role", "user"),
                    text=item.get("text"),
                    image=img_obj,
                    image_file=img_file,
                    audio_sec=float(item.get("audio_sec") or 0.0),
                    timestamp=str(item.get("timestamp") or ""),
                )
            )
        return records
    except Exception as exc:
        logger.warning("Failed to load chat_history.json: %s", exc)
        return []


def _save_history_to_disk(records: list[TurnRecord]) -> None:
    try:
        serialized = [
            {
                "role": r.role,
                "text": r.text,
                "image_file": r.image_file,
                "audio_sec": r.audio_sec,
                "timestamp": r.timestamp,
            }
            for r in records
        ]
        HISTORY_PATH.write_text(
            json.dumps(serialized, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    except Exception as exc:
        logger.warning("Failed to save chat_history.json: %s", exc)


def _clear_history_on_disk() -> None:
    persistent_history.clear()
    if HISTORY_PATH.exists():
        try:
            HISTORY_PATH.unlink()
        except Exception:
            pass
    for p in MEDIA_DIR.glob("*"):
        try:
            p.unlink()
        except Exception:
            pass


def _serialize_turn_for_ui(r: TurnRecord) -> dict[str, Any]:
    image_data_url = None
    if r.image_file:
        img_path = MEDIA_DIR / r.image_file
        if img_path.exists():
            try:
                b64 = base64.b64encode(img_path.read_bytes()).decode("ascii")
                image_data_url = f"data:image/jpeg;base64,{b64}"
            except Exception:
                pass
    return {
        "role": r.role,
        "text": r.text or "",
        "image_data_url": image_data_url,
        "audio_sec": r.audio_sec,
        "timestamp": r.timestamp,
    }


persistent_history = _load_history_from_disk()


def _load_model_sync() -> None:
    try:
        device, dtype = pick_device_and_dtype()
        state.device = device
        state.dtype = str(dtype).replace("torch.", "")
        state.message = f"카나나 모델 다운로드 및 로딩 중... ({device.upper()})"
        logger.info("Loading %s on %s (%s)", MODEL_ID, device, dtype)

        processor = AutoProcessor.from_pretrained(MODEL_ID, trust_remote_code=True)
        model = AutoModelForCausalLM.from_pretrained(
            MODEL_ID,
            trust_remote_code=True,
            dtype=dtype,
        )
        model = model.to(device).eval()

        state.processor = processor
        state.model = model
        state.status = "ready"
        state.message = "준비 완료!"
        logger.info("Kanana-2-o model loaded and ready on %s", device)
    except Exception as exc:
        logger.exception("Failed to load Kanana-2-o model")
        state.status = "error"
        state.error = str(exc)
        state.message = f"모델 로딩 실패: {exc}"


def _prepare_image(raw_bytes: bytes) -> Image.Image:
    img = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
    w, h = img.size
    if max(w, h) > MAX_IMAGE_SIDE:
        scale = MAX_IMAGE_SIDE / float(max(w, h))
        img = img.resize((int(w * scale), int(h * scale)), Image.Resampling.LANCZOS)
    return img


def _prepare_audio(raw_bytes: bytes) -> np.ndarray:
    wave, sr = sf.read(io.BytesIO(raw_bytes), dtype="float32")
    if wave.ndim > 1:
        wave = wave.mean(axis=1)
    if sr != TARGET_SR:
        g = math.gcd(int(sr), TARGET_SR)
        wave = resample_poly(wave, TARGET_SR // g, int(sr) // g).astype(np.float32)
    wave = np.clip(wave, -1.0, 1.0).astype(np.float32)
    if wave.size < 160:
        raise ValueError("음성이 너무 짧습니다. 조금 더 길게 말씀해 주세요.")
    return wave


def _run_inference_sync(
    history: list[TurnRecord],
    settings: UserSettings,
    max_new_tokens: int = 384,
) -> str:
    processor = state.processor
    model = state.model
    device = state.device

    messages: list[dict[str, Any]] = [
        {"role": "system", "content": build_system_prompt(settings)}
    ]
    images: list[Image.Image] = []
    audios: list[np.ndarray] = []

    recent = history[-MAX_HISTORY_TURNS:]
    for idx, turn in enumerate(recent):
        if turn.role == "assistant":
            messages.append({"role": "assistant", "content": turn.text or ""})
            continue

        content: list[dict[str, Any]] = []
        # Keep media from recent 4 turns to stay memory-friendly on 16GB devices
        keep_media = idx >= len(recent) - 4
        if turn.image is not None and keep_media:
            content.append({"type": "image"})
            images.append(turn.image)
        if turn.audio is not None and keep_media:
            content.append({"type": "audio"})
            audios.append(turn.audio)
        if turn.text:
            content.append({"type": "text", "text": turn.text})
        elif not content:
            content.append({"type": "text", "text": "(이전 미디어)"})

        messages.append({"role": "user", "content": content})

    prompt = processor.apply_chat_template(
        messages,
        tokenize=False,
        add_generation_prompt=True,
    )
    proc_kwargs: dict[str, Any] = {
        "text": prompt,
        "return_tensors": "pt",
    }
    if images:
        proc_kwargs["images"] = images
    if audios:
        proc_kwargs["audio"] = audios
        proc_kwargs["sampling_rate"] = TARGET_SR

    inputs = processor(**proc_kwargs).to(device)
    input_len = inputs["input_ids"].shape[1]

    with torch.no_grad():
        output_ids = model.generate(
            **inputs,
            max_new_tokens=max_new_tokens,
            do_sample=True,
            temperature=0.7,
            top_p=0.9,
        )

    generated_ids = output_ids[0][input_len:]
    reply = processor.tokenizer.decode(generated_ids, skip_special_tokens=True).strip()
    # Strip any accidental <think>...</think> blocks
    if "</think>" in reply:
        reply = reply.split("</think>", 1)[-1].strip()
    return reply


app = FastAPI(title="Kanana Bear Chatbot")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
async def startup_event() -> None:
    threading.Thread(target=_load_model_sync, daemon=True).start()


@app.get("/api/health")
async def get_health() -> JSONResponse:
    return JSONResponse(
        {
            "status": state.status,
            "message": state.message,
            "device": state.device,
            "dtype": state.dtype,
            "model_id": MODEL_ID,
            "app_version": get_app_version(),
            "error": state.error,
        }
    )


@app.get("/api/update-check")
async def get_update_check(force: bool = False) -> JSONResponse:
    data = await asyncio.to_thread(check_github_update, force)
    return JSONResponse(data)


@app.get("/api/settings")
async def get_settings() -> UserSettings:
    return load_settings()


@app.post("/api/settings")
async def update_settings(payload: UserSettings) -> UserSettings:
    style = payload.chat_style if payload.chat_style in STYLE_PROMPTS else "friendly"
    cleaned = UserSettings(
        bot_name=(payload.bot_name or "카나나곰").strip()[:20] or "카나나곰",
        user_name=(payload.user_name or "").strip()[:20],
        honorific=(payload.honorific or "").strip()[:10],
        chat_style=style,
        custom_instructions=(payload.custom_instructions or "").strip()[:600],
        onboarded=True,
    )
    save_settings(cleaned)
    return cleaned


@app.get("/api/history")
async def get_history() -> JSONResponse:
    return JSONResponse({"messages": [_serialize_turn_for_ui(r) for r in persistent_history]})


@app.post("/api/reset")
async def reset_session(session_id: str = Form("default")) -> JSONResponse:
    _clear_history_on_disk()
    return JSONResponse({"ok": True})


class MarkdownExportRequest(BaseModel):
    filename: str = ""
    content: str = ""
    choose_path: bool = True


def _open_save_markdown_dialog(default_name: str, initial_dir: Path) -> tuple[Path | None, bool, bool]:
    """Open native OS Save File dialog. Returns (chosen_path, cancelled, dialog_supported)."""
    sys_name = platform.system().lower()
    env = os.environ.copy()
    env["KANANA_DEFAULT_NAME"] = default_name
    env["KANANA_INITIAL_DIR"] = str(initial_dir)

    if sys_name == "darwin":
        script = (
            'set defName to system attribute "KANANA_DEFAULT_NAME"\n'
            'set initDir to system attribute "KANANA_INITIAL_DIR"\n'
            'tell current application\n'
            '  activate\n'
            '  set chosenFile to choose file name with prompt "대화 내용 저장 (.md)" default name defName default location (POSIX file initDir)\n'
            '  return POSIX path of chosenFile\n'
            'end tell'
        )
        proc = subprocess.run(
            ["/usr/bin/osascript", "-e", script],
            capture_output=True,
            text=True,
            env=env,
            timeout=300,
        )
        if proc.returncode == 0:
            raw = proc.stdout.strip()
            if raw:
                return Path(raw), False, True
            return None, True, True
        err_text = (proc.stderr or "").lower()
        if "-128" in err_text or "cancel" in err_text:
            return None, True, True
        logger.warning("macOS save dialog failed: %s", proc.stderr)
        return None, False, False

    if sys_name == "windows":
        ps_script = (
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$owner = New-Object System.Windows.Forms.Form; "
            "$owner.TopMost = $true; "
            "$dlg = New-Object System.Windows.Forms.SaveFileDialog; "
            "$dlg.Title = '대화 내용 저장 (.md)'; "
            "$dlg.Filter = 'Markdown 파일 (*.md)|*.md|모든 파일 (*.*)|*.*'; "
            "$dlg.DefaultExt = 'md'; "
            "$dlg.AddExtension = $true; "
            "$dlg.FileName = $env:KANANA_DEFAULT_NAME; "
            "$dlg.InitialDirectory = $env:KANANA_INITIAL_DIR; "
            "if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { "
            "  Write-Output $dlg.FileName "
            "} "
            "$owner.Dispose()"
        )
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-STA", "-Command", ps_script],
            capture_output=True,
            text=True,
            encoding="utf-8",
            env=env,
            creationflags=creationflags,
            timeout=300,
        )
        if proc.returncode == 0:
            raw = proc.stdout.strip()
            if raw:
                return Path(raw), False, True
            return None, True, True
        logger.warning("Windows save dialog failed: %s", proc.stderr)
        return None, False, False

    return None, False, False


@app.post("/api/export-markdown")
async def export_markdown(payload: MarkdownExportRequest) -> JSONResponse:
    content = payload.content
    if not content.strip():
        raise HTTPException(status_code=400, detail="저장할 대화 내용이 없습니다.")

    raw_name = (payload.filename or "").strip()
    # Sanitize filename to prevent path traversal
    safe_name = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", Path(raw_name).name).strip(" .")
    if not safe_name:
        safe_name = f"KananaGom-{time.strftime('%Y%m%d-%H%M%S')}.md"
    if not safe_name.lower().endswith(".md"):
        safe_name += ".md"

    downloads_dir = Path.home() / "Downloads"
    try:
        downloads_dir.mkdir(parents=True, exist_ok=True)
        target_dir = downloads_dir
    except Exception:
        target_dir = DATA_DIR / "exports"
        target_dir.mkdir(parents=True, exist_ok=True)

    if payload.choose_path:
        try:
            chosen, cancelled, supported = await asyncio.to_thread(
                _open_save_markdown_dialog, safe_name, target_dir
            )
        except Exception as exc:
            logger.warning("Native save dialog error: %s", exc)
            chosen, cancelled, supported = None, False, False

        if cancelled:
            return JSONResponse({"ok": False, "cancelled": True})
        if supported and chosen is not None:
            if not chosen.suffix:
                chosen = chosen.with_suffix(".md")
            chosen.parent.mkdir(parents=True, exist_ok=True)
            chosen.write_text(content, encoding="utf-8")
            return JSONResponse({"ok": True, "filename": chosen.name, "path": str(chosen)})

    stem = Path(safe_name).stem
    suffix = Path(safe_name).suffix
    out_path = target_dir / safe_name
    counter = 1
    while out_path.exists():
        out_path = target_dir / f"{stem}_{counter}{suffix}"
        counter += 1

    out_path.write_text(content, encoding="utf-8")
    return JSONResponse({"ok": True, "filename": out_path.name, "path": str(out_path)})


@app.post("/api/chat")
async def chat(
    session_id: str = Form("default"),
    text: str = Form(""),
    timestamp: str = Form(""),
    image: UploadFile | None = File(None),
    audio: UploadFile | None = File(None),
) -> JSONResponse:
    if state.status != "ready":
        raise HTTPException(
            status_code=503,
            detail=state.message or "모델이 아직 로딩 중입니다.",
        )

    clean_text = text.strip() or None
    pil_image: Image.Image | None = None
    saved_image_file: str | None = None
    audio_wave: np.ndarray | None = None
    audio_sec = 0.0

    if image is not None:
        raw_img = await image.read()
        if raw_img:
            try:
                pil_image = _prepare_image(raw_img)
                saved_image_file = f"{uuid.uuid4().hex}.jpg"
                pil_image.save(MEDIA_DIR / saved_image_file, format="JPEG", quality=85)
            except Exception as exc:
                raise HTTPException(status_code=400, detail=f"이미지 처리 오류: {exc}") from exc

    if audio is not None:
        raw_aud = await audio.read()
        if raw_aud:
            try:
                audio_wave = _prepare_audio(raw_aud)
                audio_sec = round(float(audio_wave.size) / float(TARGET_SR), 1)
            except Exception as exc:
                raise HTTPException(status_code=400, detail=f"음성 처리 오류: {exc}") from exc

    if clean_text is None and pil_image is None and audio_wave is None:
        raise HTTPException(status_code=400, detail="메시지, 이미지, 또는 음성을 입력해 주세요.")

    user_ts = timestamp.strip() or time.strftime("%H:%M")
    persistent_history.append(
        TurnRecord(
            role="user",
            text=clean_text,
            image=pil_image,
            audio=audio_wave,
            image_file=saved_image_file,
            audio_sec=audio_sec,
            timestamp=user_ts,
        )
    )

    settings = load_settings()
    t0 = time.perf_counter()
    async with state.lock:
        try:
            reply = await asyncio.to_thread(_run_inference_sync, list(persistent_history), settings)
        except Exception as exc:
            persistent_history.pop()
            logger.exception("Inference error")
            raise HTTPException(status_code=500, detail=f"추론 중 오류: {exc}") from exc
    elapsed = round(time.perf_counter() - t0, 2)

    bot_ts = time.strftime("%H:%M")
    persistent_history.append(TurnRecord(role="assistant", text=reply, timestamp=bot_ts))
    if len(persistent_history) > 100:
        del persistent_history[:-100]
    _save_history_to_disk(persistent_history)

    return JSONResponse(
        {
            "reply": reply,
            "elapsed_sec": elapsed,
            "bot_name": settings.bot_name,
        }
    )


if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")


def main() -> None:
    import uvicorn

    host = os.environ.get("KANANA_HOST", "127.0.0.1")
    port = int(os.environ.get("KANANA_PORT", "8765"))
    uvicorn.run(app, host=host, port=port, log_level="info")


if __name__ == "__main__":
    main()
