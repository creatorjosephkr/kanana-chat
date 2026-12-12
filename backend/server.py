from __future__ import annotations

import asyncio
import io
import json
import logging
import math
import os
import threading
import time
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
DATA_DIR = Path(os.environ.get("KANANA_DATA_DIR", Path.home() / ".kanana-bear"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
SETTINGS_PATH = DATA_DIR / "settings.json"
FRONTEND_DIR = Path(
    os.environ.get(
        "KANANA_FRONTEND_DIR",
        Path(__file__).resolve().parent.parent / "frontend",
    )
)

MAX_IMAGE_SIDE = 1024
MAX_HISTORY_TURNS = 12
TARGET_SR = 16000


class UserSettings(BaseModel):
    bot_name: str = "나나곰"
    user_name: str = ""
    honorific: str = "님"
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
    bot = (settings.bot_name or "나나곰").strip()
    user = (settings.user_name or "").strip()
    honorific = (settings.honorific or "").strip()
    if user:
        call_name = f"{user}{honorific}"
        return (
            f"당신의 이름은 '{bot}'입니다. 당신은 귀엽고 다정한 곰돌이 AI 친구입니다. "
            f"사용자를 항상 '{call_name}'이라고 자연스럽고 친근하게 불러주세요. "
            f"이미지나 음성이 함께 들어오면 내용을 정확히 이해해서 한국어로 간결하고 따뜻하게 답변하세요."
        )
    return (
        f"당신의 이름은 '{bot}'입니다. 당신은 귀엽고 다정한 곰돌이 AI 친구입니다. "
        f"이미지나 음성이 함께 들어오면 내용을 정확히 이해해서 한국어로 간결하고 따뜻하게 답변하세요."
    )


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
sessions: dict[str, list[TurnRecord]] = {}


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
            "error": state.error,
        }
    )


@app.get("/api/settings")
async def get_settings() -> UserSettings:
    return load_settings()


@app.post("/api/settings")
async def update_settings(payload: UserSettings) -> UserSettings:
    cleaned = UserSettings(
        bot_name=(payload.bot_name or "나나곰").strip()[:20] or "나나곰",
        user_name=(payload.user_name or "").strip()[:20],
        honorific=(payload.honorific or "").strip()[:10],
        onboarded=True,
    )
    save_settings(cleaned)
    return cleaned


@app.post("/api/reset")
async def reset_session(session_id: str = Form("default")) -> JSONResponse:
    sessions.pop(session_id, None)
    return JSONResponse({"ok": True})


@app.post("/api/chat")
async def chat(
    session_id: str = Form("default"),
    text: str = Form(""),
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
    audio_wave: np.ndarray | None = None

    if image is not None:
        raw_img = await image.read()
        if raw_img:
            try:
                pil_image = _prepare_image(raw_img)
            except Exception as exc:
                raise HTTPException(status_code=400, detail=f"이미지 처리 오류: {exc}") from exc

    if audio is not None:
        raw_aud = await audio.read()
        if raw_aud:
            try:
                audio_wave = _prepare_audio(raw_aud)
            except Exception as exc:
                raise HTTPException(status_code=400, detail=f"음성 처리 오류: {exc}") from exc

    if clean_text is None and pil_image is None and audio_wave is None:
        raise HTTPException(status_code=400, detail="메시지, 이미지, 또는 음성을 입력해 주세요.")

    history = sessions.setdefault(session_id, [])
    history.append(
        TurnRecord(
            role="user",
            text=clean_text,
            image=pil_image,
            audio=audio_wave,
        )
    )

    settings = load_settings()
    t0 = time.perf_counter()
    async with state.lock:
        try:
            reply = await asyncio.to_thread(_run_inference_sync, list(history), settings)
        except Exception as exc:
            history.pop()
            logger.exception("Inference error")
            raise HTTPException(status_code=500, detail=f"추론 중 오류: {exc}") from exc
    elapsed = round(time.perf_counter() - t0, 2)

    history.append(TurnRecord(role="assistant", text=reply))
    if len(history) > MAX_HISTORY_TURNS * 2:
        del history[:-MAX_HISTORY_TURNS]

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
