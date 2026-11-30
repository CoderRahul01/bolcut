import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

try:
    from fastapi.testclient import TestClient
except Exception:  # pragma: no cover - optional when running without fastapi installed locally
    TestClient = None  # type: ignore


@unittest.skipIf(TestClient is None, "fastapi is not installed in local python environment")
class SpeechServiceTest(unittest.TestCase):
    def test_health_does_not_load_model(self) -> None:
        from app.main import LazyWhisperManager, create_app

        manager = LazyWhisperManager()
        app = create_app(manager)
        client = TestClient(app)

        res = client.get("/health")
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["status"], "ok")
        self.assertFalse(body["model_loaded"])
        self.assertEqual(body["device"], "cpu")
        self.assertEqual(body["compute_type"], "int8")

    def test_transcribe_loads_model_lazily_once(self) -> None:
        from app.main import LazyWhisperManager, create_app

        fake_model = MagicMock()
        fake_model.transcribe.return_value = (
            [
                SimpleNamespace(
                    start=0.0,
                    end=1.2,
                    text="Trim first five seconds",
                    words=[
                        SimpleNamespace(word="Trim", start=0.0, end=0.3, probability=0.95),
                        SimpleNamespace(word="first", start=0.31, end=0.6, probability=0.96),
                    ],
                )
            ],
            SimpleNamespace(language="en", language_probability=0.98, duration=1.2),
        )

        manager = LazyWhisperManager()
        app = create_app(manager)
        client = TestClient(app)

        with patch.object(manager, "get_model", wraps=lambda: fake_model) as mocked_get:
            res = client.post(
                "/transcribe",
                files={"file": ("clip.wav", b"RIFFfakewavbytes", "audio/wav")},
                data={"word_timestamps": "true"},
            )
            self.assertEqual(res.status_code, 200)
            self.assertEqual(mocked_get.call_count, 1)
            data = res.json()
            self.assertEqual(data["text"], "Trim first five seconds")
            self.assertEqual(data["language"], "en")
            self.assertEqual(len(data["segments"][0]["words"]), 2)
            self.assertEqual(data["segments"][0]["words"][0]["word"], "Trim")


if __name__ == "__main__":
    unittest.main()
