import os
import shutil
import tempfile
import threading
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile


def get_settings() -> dict[str, str]:
    return {
        "model_name": os.environ.get("WHISPER_MODEL", "base"),
        "compute_type": os.environ.get("WHISPER_COMPUTE_TYPE", "int8"),
        "device": os.environ.get("WHISPER_DEVICE", "cpu"),
        "cache_dir": os.environ.get("WHISPER_CACHE_DIR", "/models"),
    }


class LazyWhisperManager:
    """Loads Faster Whisper lazily on first transcription and caches weights on disk."""

    def __init__(self) -> None:
        self._model: Optional[Any] = None
        self._lock = threading.Lock()

    @property
    def is_loaded(self) -> bool:
        return self._model is not None

    def get_model(self) -> Any:
        if self._model is not None:
            return self._model

        with self._lock:
            if self._model is None:
                settings = get_settings()
                cache_dir = Path(settings["cache_dir"])
                cache_dir.mkdir(parents=True, exist_ok=True)

                from faster_whisper import WhisperModel

                self._model = WhisperModel(
                    settings["model_name"],
                    device=settings["device"],
                    compute_type=settings["compute_type"],
                    download_root=str(cache_dir),
                )
        return self._model


def create_app(manager: Optional[LazyWhisperManager] = None) -> FastAPI:
    whisper_manager = manager or LazyWhisperManager()
    app = FastAPI(title="BolCut Speech Service", version="0.1.0")

    @app.get("/health")
    def health() -> dict[str, Any]:
        settings = get_settings()
        return {
            "status": "ok",
            "model_loaded": whisper_manager.is_loaded,
            "model_name": settings["model_name"],
            "device": settings["device"],
            "compute_type": settings["compute_type"],
            "cache_dir": settings["cache_dir"],
        }

    @app.post("/transcribe")
    def transcribe(
        file: UploadFile = File(...),
        language: Optional[str] = Form(default=None),
        word_timestamps: bool = Form(default=False),
    ) -> dict[str, Any]:
        if not file.filename:
            raise HTTPException(status_code=400, detail="Audio file is required.")

        suffix = Path(file.filename).suffix or ".wav"
        tmp_path: Optional[str] = None
        try:
            with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
                tmp_path = tmp.name
                shutil.copyfileobj(file.file, tmp)
                if tmp.tell() == 0:
                    raise HTTPException(status_code=400, detail="Uploaded audio file is empty.")

            model = whisper_manager.get_model()
            transcribe_kwargs: dict[str, Any] = {
                "language": language or None,
                "vad_filter": True,
                "word_timestamps": word_timestamps,
            }
            if word_timestamps:
                transcribe_kwargs["initial_prompt"] = (
                    "Umm, uhh, um, uh, erm, er, ah, ahh, hmm, like, you know, "
                    "basically, actually, literally. Transcribe every word verbatim "
                    "including disfluencies, hesitations, um, and uh."
                )
                transcribe_kwargs["vad_parameters"] = {
                    "min_silence_duration_ms": 250,
                    "speech_pad_ms": 120,
                }
            segments_iter, info = model.transcribe(tmp_path, **transcribe_kwargs)
            segments = []
            for seg in segments_iter:
                item: dict[str, Any] = {
                    "start": round(seg.start, 3),
                    "end": round(seg.end, 3),
                    "text": seg.text.strip(),
                }
                if word_timestamps and getattr(seg, "words", None):
                    item["words"] = [
                        {
                            "word": (w.word or "").strip(),
                            "startMs": max(0, int(round(w.start * 1000))),
                            "endMs": max(0, int(round(w.end * 1000))),
                            "probability": round(float(getattr(w, "probability", 1.0)), 3),
                        }
                        for w in seg.words
                        if (w.word or "").strip()
                    ]
                segments.append(item)
            full_text = " ".join(s["text"] for s in segments if s["text"]).strip()

            return {
                "text": full_text,
                "language": getattr(info, "language", None),
                "language_probability": getattr(info, "language_probability", None),
                "duration": getattr(info, "duration", None),
                "segments": segments,
            }
        finally:
            if tmp_path and os.path.exists(tmp_path):
                os.unlink(tmp_path)

    return app


app = create_app()
