from urllib.parse import urlsplit

from app.core import model_url


def test_reachable_model_url_keeps_remote_and_host_urls(monkeypatch) -> None:
    monkeypatch.setattr(model_url, "in_docker", lambda: False)
    assert (
        model_url.reachable_model_url("https://openrouter.ai/api/v1/")
        == "https://openrouter.ai/api/v1/"
    )
    assert (
        model_url.reachable_model_url("http://127.0.0.1:1234/v1")
        == "http://127.0.0.1:1234/v1"
    )


def test_reachable_model_url_rewrites_local_hosts_in_docker(monkeypatch) -> None:
    monkeypatch.setattr(model_url, "in_docker", lambda: True)
    monkeypatch.setattr(model_url, "host_gateway_ipv4", lambda: "192.168.65.254")

    rewritten = model_url.reachable_model_url("http://127.0.0.1:1234/v1")
    parsed = urlsplit(rewritten)
    assert parsed.hostname == "192.168.65.254"
    assert parsed.port == 1234
    assert parsed.path == "/v1"

    rewritten = model_url.reachable_model_url("http://localhost:11434/v1/")
    parsed = urlsplit(rewritten)
    assert parsed.hostname == "192.168.65.254"
    assert parsed.port == 11434

    rewritten = model_url.reachable_model_url("http://host.docker.internal:1234/v1")
    parsed = urlsplit(rewritten)
    assert parsed.hostname == "192.168.65.254"


def test_reachable_model_url_leaves_lan_hosts_alone(monkeypatch) -> None:
    monkeypatch.setattr(model_url, "in_docker", lambda: True)
    monkeypatch.setattr(model_url, "host_gateway_ipv4", lambda: "192.168.65.254")
    assert (
        model_url.reachable_model_url("http://192.168.1.20:1234/v1")
        == "http://192.168.1.20:1234/v1"
    )


def test_validate_model_url_allows_localhost_and_blocks_metadata() -> None:
    assert model_url.validate_model_url("http://127.0.0.1:1234/v1") == "http://127.0.0.1:1234/v1"
    assert model_url.validate_model_url("http://localhost:11434/v1") == "http://localhost:11434/v1"
    assert model_url.validate_model_url("http://[::1]:1234/v1") == "http://[::1]:1234/v1"
    try:
        model_url.validate_model_url("http://169.254.169.254/latest/meta-data")
    except ValueError as exc:
        assert "запрещён" in str(exc)
    else:
        raise AssertionError("metadata URL must be rejected")


def test_validate_model_url_blocks_ipv6_mapped_link_local_multicast_and_unspecified(
    monkeypatch,
) -> None:
    monkeypatch.setenv("MODEL_ALLOW_PRIVATE_URLS", "true")
    model_url.get_settings.cache_clear()
    try:
        for bad_url in (
            "http://[::ffff:169.254.169.254]/latest/meta-data",
            "http://[::ffff:0.0.0.0]/v1",
            "http://0.0.0.0:1234/v1",
            "http://[fe80::1]/v1",
            "http://[ff02::1]/v1",
        ):
            try:
                model_url.validate_model_url(bad_url)
            except ValueError as exc:
                assert "запрещён" in str(exc), f"unexpected error for {bad_url}: {exc}"
            else:
                raise AssertionError(f"{bad_url} must be rejected")
    finally:
        model_url.get_settings.cache_clear()


def test_provider_redirect_validates_target_and_caps_response(monkeypatch) -> None:
    import http.client
    import urllib.request

    from app.core.runtime import RuntimeSettings
    from app.services import provider

    handler = provider._SafeRedirectHandler()
    req = urllib.request.Request(
        "https://openrouter.ai/api/v1/models",
        headers={"Authorization": "Bearer sk-secret"},
    )
    try:
        handler.redirect_request(
            req,
            None,
            302,
            "Found",
            {},
            "http://169.254.169.254/latest/meta-data",
        )
    except ValueError as exc:
        assert "запрещён" in str(exc)
    else:
        raise AssertionError("unsafe redirect target must be rejected")

    redirected = handler.redirect_request(
        req,
        None,
        302,
        "Found",
        {},
        "https://example.com/models",
    )
    assert redirected is not None
    assert not redirected.has_header("Authorization")

    downgraded = handler.redirect_request(
        req,
        None,
        302,
        "Found",
        {},
        "http://openrouter.ai/api/v1/models",
    )
    assert downgraded is not None
    assert not downgraded.has_header("Authorization")

    class _OversizedResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self, size: int = -1) -> bytes:
            return b"x" * size

    runtime = RuntimeSettings(
        model_api_key="sk-test",
        model_name="m",
        model_path="https://openrouter.ai/api/v1",
        model_health_timeout_seconds=2.0,
        signup_enabled=True,
        deleted_chat_retention_days=30,
        deleted_chat_purge_interval_seconds=3600,
        message_max_length=8000,
        search_query_max_length=200,
        chat_title_max_length=120,
        folder_name_max_length=40,
        generation_poll_interval_seconds=0.4,
        stream_persist_interval_seconds=0.3,
        system_prompt="",
        model_context_window=40000,
        model_temperature=0.7,
    )
    monkeypatch.setattr(provider._OPENER, "open", lambda *a, **kw: _OversizedResponse())
    try:
        provider._open("https://openrouter.ai/api/v1/models", runtime, timeout=1.0)
    except ValueError as exc:
        assert "слишком большой" in str(exc)
    else:
        raise AssertionError("oversized provider response must be rejected")

    def _raise_http_exc(*args, **kwargs):
        raise http.client.RemoteDisconnected("closed")

    monkeypatch.setattr(provider._OPENER, "open", _raise_http_exc)
    monkeypatch.setattr(provider, "validate_model_url", lambda url: url)
    assert provider.probe_model(runtime) == "error"
