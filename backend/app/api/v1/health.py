from fastapi import APIRouter, HTTPException, Request

from app.core import config
from app.core.rate_limit import client_key, forwarded_for

router = APIRouter()


@router.get("/health")
def health_check() -> dict[str, str]:
	return {"status": "running"}


@router.get("/health/client")
def client_identity(request: Request) -> dict:
    """Show the caller how this API identifies it, to set TRUSTED_PROXY_HOPS.

    Off (404) unless CLIENT_IP_DIAGNOSTICS is on. It returns only what the caller's
    own request carried: its X-Forwarded-For entries, the socket peer, and the
    address the login/signup limiter would key on.
    """
    if not config.CLIENT_IP_DIAGNOSTICS:
        raise HTTPException(status_code=404, detail="Not Found")
    client = request.client
    return {
        "socket_peer": client.host if client else None,
        "x_forwarded_for": forwarded_for(request),
        "trusted_proxy_hops": config.TRUSTED_PROXY_HOPS,
        "limiter_key": client_key(request),
        "other_headers": {
            name: request.headers.get(name)
            for name in ("true-client-ip", "cf-connecting-ip", "x-real-ip")
            if request.headers.get(name)
        },
    }
