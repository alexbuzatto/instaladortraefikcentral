"""Authentication and initial setup endpoints."""

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import User, utcnow
from app.schemas import (
    ChangePasswordRequest,
    LoginRequest,
    LoginResponse,
    SetupRequest,
    SetupStatusResponse,
    UserOut,
)
from app.security import (
    COOKIE_NAME,
    create_access_token,
    get_current_user,
    hash_password,
    serialize_user,
    verify_password,
)
from app.services.audit_service import log_action

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _should_use_secure_cookie(request: Request) -> bool:
    mode = settings.PANEL_COOKIE_SECURE.lower().strip()
    if mode == "true":
        return True
    if mode == "false":
        return False
    forwarded_proto = request.headers.get("x-forwarded-proto", "").lower()
    return forwarded_proto == "https" or request.url.scheme == "https"


def _set_auth_cookie(
    response: Response,
    request: Request,
    token: str,
    max_age_hours: int | None = None,
) -> None:
    hours = max_age_hours if max_age_hours is not None else settings.PANEL_JWT_EXPIRE_HOURS
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=_should_use_secure_cookie(request),
        max_age=hours * 3600,
        path="/",
    )


@router.get("/setup-status", response_model=SetupStatusResponse)
def setup_status(db: Session = Depends(get_db)):
    """Check whether the first Super Admin account still needs to be created."""
    user_count = db.query(User).count()
    return {"needs_setup": user_count == 0}


@router.post("/setup", response_model=LoginResponse, status_code=status.HTTP_201_CREATED)
def setup_initial_admin(
    body: SetupRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """Create the initial Super Admin when no users exist in the database."""
    if db.query(User).count() > 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="O painel já possui usuários configurados.",
        )

    email = body.email.strip() if body.email and body.email.strip() else None
    admin = User(
        username=body.username.strip(),
        email=email,
        full_name=body.full_name.strip() or "Administrador Master",
        password_hash=hash_password(body.password),
        role="super_admin",
        is_active=True,
        last_login_at=utcnow(),
    )
    db.add(admin)
    db.commit()
    db.refresh(admin)

    log_action(db, admin, "auth.setup", target=admin.username, details={"role": "super_admin"})

    token = create_access_token(admin)
    _set_auth_cookie(response, request, token)
    return {"user": serialize_user(admin), "token": token}


@router.post("/login", response_model=LoginResponse)
def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    """Authenticate user with username or email (case-insensitive) and password."""
    ident = body.username.strip().lower()
    user = (
        db.query(User)
        .filter(
            or_(
                func.lower(User.username) == ident,
                func.lower(User.email) == ident,
            )
        )
        .first()
    )
    if not user or not verify_password(body.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Usuário ou senha inválidos.",
        )
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Conta desativada pelo administrador.",
        )

    user.last_login_at = utcnow()
    db.commit()
    db.refresh(user)

    log_action(db, user, "auth.login", target=user.username)
    expire_hours = (
        settings.PANEL_JWT_REMEMBER_DAYS * 24
        if body.remember_me
        else settings.PANEL_JWT_EXPIRE_HOURS
    )
    token = create_access_token(user, expire_hours=expire_hours)
    _set_auth_cookie(response, request, token, max_age_hours=expire_hours)
    return {"user": serialize_user(user), "token": token}


@router.post("/logout")
def logout(response: Response):
    """Clear authentication session cookie."""
    response.delete_cookie(key=COOKIE_NAME, path="/")
    return {"ok": True}


@router.get("/me", response_model=UserOut)
def me(current_user: User = Depends(get_current_user)):
    """Return currently authenticated user profile and permissions."""
    return serialize_user(current_user)


@router.post("/change-password")
def change_password(
    body: ChangePasswordRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Allow authenticated user to change their own password."""
    if not verify_password(body.current_password, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Senha atual incorreta.",
        )
    current_user.password_hash = hash_password(body.new_password)
    db.commit()
    log_action(db, current_user, "auth.change_password", target=current_user.username)
    return {"ok": True}
