"""FastAPI application: middleware, routers, error handlers, first-admin bootstrap."""
import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.sessions import SessionMiddleware

from app.config import get_settings
from app.database import SessionLocal
from app.models import Role, User
from app.routers import auth, billing, classrooms, edu, evaluations, pages, reports, student
from app.security import MAX_PASSWORD_BYTES, hash_password
from app.services.retention import purge_loop

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("app")
settings = get_settings()


def bootstrap_admin() -> None:
    """Create the first admin from env vars when no admin exists yet."""
    if not (settings.initial_admin_email and settings.initial_admin_password):
        return
    password = settings.initial_admin_password
    if not 8 <= len(password.encode("utf-8")) <= MAX_PASSWORD_BYTES:
        # Never stop the whole site over a bad bootstrap value; just skip it.
        log.error(
            "INITIAL_ADMIN_PASSWORD must be 8-%d bytes (English letters/digits); admin not created",
            MAX_PASSWORD_BYTES,
        )
        return
    with SessionLocal() as db:
        if db.scalar(select(User).where(User.role == Role.admin)):
            return
        email = settings.initial_admin_email.strip().lower()
        if db.scalar(select(User).where(User.email == email)):
            log.warning("INITIAL_ADMIN_EMAIL %s already belongs to a teacher; not promoting", email)
            return
        db.add(
            User(
                email=email,
                full_name="ผู้ดูแลระบบ",
                role=Role.admin,
                password_hash=hash_password(settings.initial_admin_password),
            )
        )
        db.commit()
        log.info("Created first admin %s", email)


@asynccontextmanager
async def lifespan(_: FastAPI):
    if settings.is_production and settings.secret_key == "dev-only-change-me":
        raise RuntimeError("SECRET_KEY must be set in production")
    bootstrap_admin()
    purge_task = asyncio.create_task(purge_loop()) if settings.retention_enabled else None
    yield
    if purge_task:
        purge_task.cancel()


app = FastAPI(
    title="Student Analysis API",
    description="API ระบบวิเคราะห์ผู้เรียนรายบุคคล",
    version="0.1.0",
    lifespan=lifespan,
    # API docs only outside production, so the API surface is not advertised publicly.
    docs_url=None if settings.is_production else "/docs",
    redoc_url=None,
    openapi_url=None if settings.is_production else "/openapi.json",
)

app.add_middleware(
    SessionMiddleware,
    secret_key=settings.secret_key,
    session_cookie="sa_session",
    max_age=settings.session_max_age_hours * 3600,
    same_site="lax",
    https_only=settings.is_production,
)

CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; "
    "img-src 'self' data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; "
    "base-uri 'self'; form-action 'self'"
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    if not request.url.path.startswith(("/docs", "/openapi.json")):
        response.headers.setdefault("Content-Security-Policy", CSP)
    if settings.is_production:
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000")
    if request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    else:
        # Pages, scripts and styles: the browser keeps its copy but asks every time whether it
        # changed (a cheap 304), so phones never run an old script after a deploy.
        response.headers.setdefault("Cache-Control", "no-cache")
    return response


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError):
    msgs = []
    for e in exc.errors():
        msg = str(e.get("msg", "")).removeprefix("Value error, ")
        msgs.append(msg)
    return JSONResponse({"detail": "ข้อมูลไม่ถูกต้อง: " + "; ".join(msgs[:3])}, status_code=422)


@app.exception_handler(StarletteHTTPException)
async def http_error(request: Request, exc: StarletteHTTPException):
    return JSONResponse({"detail": exc.detail}, status_code=exc.status_code, headers=getattr(exc, "headers", None))


@app.exception_handler(Exception)
async def unhandled_error(request: Request, exc: Exception):
    log.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse({"detail": "เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่อีกครั้ง"}, status_code=500)


@app.get("/healthz", include_in_schema=False)
def healthz():
    return {"status": "ok"}


app.mount("/static", StaticFiles(directory=str(Path(__file__).resolve().parent / "static")), name="static")
app.include_router(auth.router)
app.include_router(billing.router)
app.include_router(billing.admin_router)
app.include_router(classrooms.router)
app.include_router(edu.router)
app.include_router(evaluations.router)
app.include_router(reports.router)
app.include_router(student.router)
app.include_router(pages.router)
