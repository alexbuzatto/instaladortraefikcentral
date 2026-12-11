"""Authentication, password hashing, JWT tokens, and RBAC dependencies."""

from datetime import datetime, timedelta, timezone
from typing import Literal

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request, status
from sqlalchemy.orm import Session

from app.config import get_jwt_secret, settings
from app.database import get_db
from app.models import User, UserServerPermission

COOKIE_NAME = "tc_panel_token"
JWT_ALGORITHM = "HS256"


def hash_password(password: str) -> str:
    """Hash a plaintext password with bcrypt."""
    hashed = bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt())
    return hashed.decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    """Verify a plaintext password against its bcrypt hash."""
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except ValueError:
        return False


def create_access_token(user: User, expire_hours: int | None = None) -> str:
    """Create a signed HS256 JWT token for the given user."""
    now = datetime.now(timezone.utc)
    hours = expire_hours if expire_hours is not None else settings.PANEL_JWT_EXPIRE_HOURS
    expire = now + timedelta(hours=hours)
    payload = {
        "sub": str(user.id),
        "username": user.username,
        "role": user.role,
        "iat": int(now.timestamp()),
        "exp": int(expire.timestamp()),
    }
    return jwt.encode(payload, get_jwt_secret(), algorithm=JWT_ALGORITHM)


def decode_access_token(token: str) -> dict:
    """Decode and validate an HS256 JWT token."""
    try:
        return jwt.decode(token, get_jwt_secret(), algorithms=[JWT_ALGORITHM])
    except jwt.PyJWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sessão expirada ou inválida.",
        ) from exc


def extract_token(request: Request) -> str | None:
    """Read JWT from HttpOnly cookie or Authorization Bearer header."""
    cookie_token = request.cookies.get(COOKIE_NAME)
    if cookie_token:
        return cookie_token
    auth_header = request.headers.get("Authorization", "")
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip()
    return None


def get_current_user(request: Request, db: Session = Depends(get_db)) -> User:
    """Resolve and validate the authenticated active user."""
    token = extract_token(request)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Autenticação necessária.",
        )
    payload = decode_access_token(token)
    user_id = payload.get("sub")
    if not user_id or not str(user_id).isdigit():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token inválido.",
        )
    user = db.get(User, int(user_id))
    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Usuário inativo ou inexistente.",
        )
    return user


def require_super_admin(current_user: User = Depends(get_current_user)) -> User:
    """Ensure the authenticated user has the super_admin role."""
    if current_user.role != "super_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Acesso restrito ao Super Admin.",
        )
    return current_user


def get_allowed_server_names(db: Session, user: User) -> set[str] | None:
    """Return None for super_admin (all servers) or set of allowed server names."""
    if user.role == "super_admin":
        return None
    perms = (
        db.query(UserServerPermission)
        .filter(UserServerPermission.user_id == user.id)
        .all()
    )
    return {
        p.server_name
        for p in perms
        if (p.can_view or p.can_add_domains or p.can_remove_domains)
    }


def get_server_permission_flags(
    db: Session, user: User, server_name: str
) -> dict[str, bool]:
    """Return {can_view, can_add_domains, can_remove_domains} for a user and server."""
    if user.role == "super_admin":
        return {
            "can_view": True,
            "can_add_domains": True,
            "can_remove_domains": True,
        }
    perm = (
        db.query(UserServerPermission)
        .filter(
            UserServerPermission.user_id == user.id,
            UserServerPermission.server_name == server_name,
        )
        .first()
    )
    if not perm:
        return {
            "can_view": False,
            "can_add_domains": False,
            "can_remove_domains": False,
        }
    return {
        "can_view": bool(perm.can_view or perm.can_add_domains or perm.can_remove_domains),
        "can_add_domains": bool(perm.can_add_domains),
        "can_remove_domains": bool(perm.can_remove_domains),
    }


def check_server_permission(
    db: Session,
    user: User,
    server_name: str,
    action: Literal["view", "add", "remove"],
) -> None:
    """Raise HTTP 403 if the user lacks the required permission on server_name."""
    flags = get_server_permission_flags(db, user, server_name)
    allowed = {
        "view": flags["can_view"],
        "add": flags["can_add_domains"],
        "remove": flags["can_remove_domains"],
    }[action]
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Sem permissão '{action}' para o servidor '{server_name}'.",
        )


def serialize_user(user: User) -> dict:
    """Convert User ORM object to response dict."""
    return {
        "id": user.id,
        "username": user.username,
        "email": user.email,
        "full_name": user.full_name,
        "role": user.role,
        "is_active": user.is_active,
        "created_at": user.created_at,
        "updated_at": user.updated_at,
        "last_login_at": user.last_login_at,
        "permissions": [
            {
                "id": p.id,
                "server_name": p.server_name,
                "can_view": bool(p.can_view or p.can_add_domains or p.can_remove_domains),
                "can_add_domains": bool(p.can_add_domains),
                "can_remove_domains": bool(p.can_remove_domains),
            }
            for p in sorted(user.permissions, key=lambda x: x.server_name)
        ],
    }
