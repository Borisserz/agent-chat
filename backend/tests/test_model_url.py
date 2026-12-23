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
    try:
        model_url.validate_model_url("http://169.254.169.254/latest/meta-data")
    except ValueError as exc:
        assert "запрещён" in str(exc)
    else:
        raise AssertionError("metadata URL must be rejected")
