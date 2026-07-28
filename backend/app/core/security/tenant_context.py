from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request


class TenantContextMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        tenant_id = getattr(request.state, "tenant_id", None)
        role = getattr(request.state, "role", None)

        if tenant_id:
            from app.core.database import async_session_factory
            async with async_session_factory() as session:
                # Use parameterized queries to prevent SQL injection
                # tenant_id and role come from authenticated JWT claims, but
                # we still parameterize to follow defense-in-depth
                await session.execute(
                    "SET app.current_tenant = :tenant_id",
                    {"tenant_id": str(tenant_id)},
                )
                if role:
                    await session.execute(
                        "SET app.current_role = :role",
                        {"role": str(role)},
                    )

        response = await call_next(request)
        return response
