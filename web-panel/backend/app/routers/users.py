"""User management and per-server permission matrix endpoints (Super Admin only)."""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User, UserServerPermission
from app.schemas import (
    ResetPasswordRequest,
    ServerPermissionInput,
    UserCreateRequest,
    UserOut,
    UserPermissionsUpdateRequest,
    UserUpdateRequest,
)
from app.security import hash_password, require_super_admin, serialize_user
from app.services.audit_service import log_action

router = APIRouter(prefix="/api/users", tags=["users"])


def _apply_permissions(db: Session, user: User, perms: list[ServerPermissionInput]) -> None:
    db.query(UserServerPermission).filter(UserServerPermission.user_id == user.id).delete()
    seen: set[str] = set()
    for p in perms:
        sname = p.server_name.strip()
        if not sname or sname in seen:
            continue
        seen.add(sname)
        has_any = bool(p.can_view or p.can_add_domains or p.can_remove_domains)
        if not has_any:
            continue
        db.add(
            UserServerPermission(
                user_id=user.id,
                server_name=sname,
                can_view=True,
                can_add_domains=bool(p.can_add_domains),
                can_remove_domains=bool(p.can_remove_domains),
            )
        )


def _active_super_admin_count(db: Session, exclude_user_id: int | None = None) -> int:
    q = db.query(User).filter(User.role == "super_admin", User.is_active.is_(True))
    if exclude_user_id is not None:
        q = q.filter(User.id != exclude_user_id)
    return q.count()


@router.get("")
def list_users(
    _admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """List all panel users with their per-server permissions."""
    users = db.query(User).order_by(User.role.asc(), User.username.asc()).all()
    return {"items": [serialize_user(u) for u in users]}


@router.post("", response_model=UserOut, status_code=status.HTTP_201_CREATED)
def create_user(
    body: UserCreateRequest,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Create a new panel user with optional initial server permissions."""
    username = body.username.strip()
    if db.query(User).filter(User.username == username).first():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Usuário já existe.")

    email = body.email.strip() if body.email and body.email.strip() else None
    if email and db.query(User).filter(User.email == email).first():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="E-mail já cadastrado.")

    user = User(
        username=username,
        email=email,
        full_name=body.full_name.strip(),
        password_hash=hash_password(body.password),
        role=body.role,
        is_active=body.is_active,
    )
    db.add(user)
    db.flush()
    if body.role == "user" and body.permissions:
        _apply_permissions(db, user, body.permissions)
    db.commit()
    db.refresh(user)

    log_action(
        db,
        admin,
        "user.create",
        target=user.username,
        details={"role": user.role, "servers_count": len(user.permissions)},
    )
    return serialize_user(user)


@router.put("/{user_id}", response_model=UserOut)
def update_user(
    user_id: int,
    body: UserUpdateRequest,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Update user profile, role, or active state."""
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuário não encontrado.")

    target_role = body.role if body.role is not None else user.role
    target_active = body.is_active if body.is_active is not None else user.is_active

    if user.id == admin.id and not target_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Você não pode desativar sua própria conta.",
        )
    if user.id == admin.id and target_role != "super_admin":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Você não pode remover seu próprio papel de Super Admin.",
        )
    if (
        user.role == "super_admin"
        and (target_role != "super_admin" or not target_active)
        and _active_super_admin_count(db, exclude_user_id=user.id) == 0
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Deve existir pelo menos um Super Admin ativo.",
        )

    if body.email is not None:
        email = body.email.strip() if body.email.strip() else None
        if email:
            conflict = db.query(User).filter(User.email == email, User.id != user.id).first()
            if conflict:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT, detail="E-mail já cadastrado."
                )
        user.email = email
    if body.full_name is not None:
        user.full_name = body.full_name.strip()
    user.role = target_role
    user.is_active = target_active
    db.commit()
    db.refresh(user)

    log_action(
        db,
        admin,
        "user.update",
        target=user.username,
        details={"role": user.role, "is_active": user.is_active},
    )
    return serialize_user(user)


@router.put("/{user_id}/permissions", response_model=UserOut)
def update_user_permissions(
    user_id: int,
    body: UserPermissionsUpdateRequest,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Replace all per-server permissions for a regular user."""
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuário não encontrado.")

    _apply_permissions(db, user, body.permissions)
    db.commit()
    db.refresh(user)

    log_action(
        db,
        admin,
        "user.permissions",
        target=user.username,
        details={"servers": [p.server_name for p in user.permissions]},
    )
    return serialize_user(user)


@router.post("/{user_id}/reset-password")
def reset_password(
    user_id: int,
    body: ResetPasswordRequest,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Reset another user's password."""
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuário não encontrado.")
    user.password_hash = hash_password(body.new_password)
    db.commit()
    log_action(db, admin, "user.reset_password", target=user.username)
    return {"ok": True}


@router.delete("/{user_id}")
def delete_user(
    user_id: int,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Delete a user account (cannot delete self or last active Super Admin)."""
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuário não encontrado.")
    if user.id == admin.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Você não pode excluir sua própria conta.",
        )
    if (
        user.role == "super_admin"
        and user.is_active
        and _active_super_admin_count(db, exclude_user_id=user.id) == 0
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Deve existir pelo menos um Super Admin ativo.",
        )

    username = user.username
    db.delete(user)
    db.commit()
    log_action(db, admin, "user.delete", target=username)
    return {"deleted": username}
