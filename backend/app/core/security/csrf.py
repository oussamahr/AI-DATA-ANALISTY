from fastapi import HTTPException, Request, status

from app.core.config import settings

UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def _session_cookie_present(request: Request) -> bool:
    return bool(request.cookies.get(settings.SESSION_COOKIE_NAME))


def _csrf_cookie_present(request: Request) -> bool:
    return bool(request.cookies.get(settings.CSRF_COOKIE_NAME))


def _bearer_token_present(request: Request) -> bool:
    """Check if the client is using Bearer token auth via Authorization header."""
    auth_header = request.headers.get("authorization", "")
    return auth_header.lower().startswith("bearer ")


async def validate_csrf(request: Request) -> None:
    if request.method not in UNSAFE_METHODS:
        return

    # CSRF protection is only enforced when session cookie mode is enabled.
    # In session mode, the browser automatically sends the session cookie,
    # so we require a matching CSRF token in the X-CSRF-Token header.
    if not settings.SESSION_COOKIE_ENABLED:
        return

    # If the client is using Bearer token auth (Authorization header),
    # CSRF does not apply because the token is not automatically sent by
    # the browser and must be explicitly set by the client.
    if _bearer_token_present(request):
        return

    # If no session cookie is present, the client is not using session auth
    if not _session_cookie_present(request):
        return

    csrf_cookie = request.cookies.get(settings.CSRF_COOKIE_NAME)
    csrf_header = request.headers.get("X-CSRF-Token")

    if not csrf_cookie or not csrf_header or csrf_cookie != csrf_header:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="CSRF validation failed",
        )


def set_csrf_cookie_headers(response, csrf_token: str) -> None:
    response.set_cookie(
        key=settings.CSRF_COOKIE_NAME,
        value=csrf_token,
        httponly=False,
        secure=not settings.is_development(),
        samesite="strict",
        path="/",
    )
