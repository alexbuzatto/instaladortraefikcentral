"""Pydantic request and response schemas."""

from datetime import datetime
from typing import Literal
from pydantic import BaseModel, Field, field_validator


class ServerPermissionInput(BaseModel):
    """Per-server permission payload."""

    server_name: str = Field(..., min_length=1, max_length=128)
    can_view: bool = True
    can_add_domains: bool = False
    can_remove_domains: bool = False


class ServerPermissionOut(ServerPermissionInput):
    """Per-server permission response."""

    id: int | None = None


class UserOut(BaseModel):
    """User account public representation."""

    id: int
    username: str
    email: str | None = None
    full_name: str
    role: Literal["super_admin", "user"]
    is_active: bool
    created_at: datetime
    updated_at: datetime
    last_login_at: datetime | None = None
    permissions: list[ServerPermissionOut] = []


class SetupStatusResponse(BaseModel):
    """Indicates whether initial super admin setup is needed."""

    needs_setup: bool


class SetupRequest(BaseModel):
    """Initial super admin creation payload."""

    username: str = Field(..., min_length=3, max_length=64, pattern=r"^[a-zA-Z0-9._-]+$")
    email: str | None = Field(default=None, max_length=255)
    full_name: str = Field(default="Administrador Master", max_length=120)
    password: str = Field(..., min_length=6, max_length=128)


class LoginRequest(BaseModel):
    """User login payload."""

    username: str = Field(..., min_length=1, max_length=255)
    password: str = Field(..., min_length=1, max_length=128)
    remember_me: bool = False


class LoginResponse(BaseModel):
    """Successful authentication payload."""

    user: UserOut
    token: str


class ChangePasswordRequest(BaseModel):
    """Self-service password change payload."""

    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=6, max_length=128)


class UserCreateRequest(BaseModel):
    """Create new user payload."""

    username: str = Field(..., min_length=3, max_length=64, pattern=r"^[a-zA-Z0-9._-]+$")
    email: str | None = Field(default=None, max_length=255)
    full_name: str = Field(default="", max_length=120)
    password: str = Field(..., min_length=6, max_length=128)
    role: Literal["super_admin", "user"] = "user"
    is_active: bool = True
    permissions: list[ServerPermissionInput] = []


class UserUpdateRequest(BaseModel):
    """Update user profile/role/status payload."""

    email: str | None = Field(default=None, max_length=255)
    full_name: str | None = Field(default=None, max_length=120)
    role: Literal["super_admin", "user"] | None = None
    is_active: bool | None = None


class UserPermissionsUpdateRequest(BaseModel):
    """Replace user's server permissions."""

    permissions: list[ServerPermissionInput]


class ResetPasswordRequest(BaseModel):
    """Admin password reset payload."""

    new_password: str = Field(..., min_length=6, max_length=128)


class ServerCreateRequest(BaseModel):
    """Create new destination server in servers.yml."""

    name: str = Field(..., min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    ip: str = Field(..., min_length=7, max_length=45)
    port: int = Field(default=443, ge=1, le=65535)
    domains: list[str] = Field(..., min_length=1)

    @field_validator("domains")
    @classmethod
    def validate_domains(cls, v: list[str]) -> list[str]:
        cleaned = [d.strip().lower() for d in v if d and d.strip()]
        if not cleaned:
            raise ValueError("Informe pelo menos um domínio.")
        return cleaned


class AddDomainsRequest(BaseModel):
    """Add domains to an existing server."""

    domains: list[str] = Field(..., min_length=1)

    @field_validator("domains")
    @classmethod
    def validate_domains(cls, v: list[str]) -> list[str]:
        cleaned = [d.strip().lower() for d in v if d and d.strip()]
        if not cleaned:
            raise ValueError("Informe pelo menos um domínio.")
        return cleaned


class BaseDomainRequest(BaseModel):
    """Register a custom base domain for combobox selection only."""

    base_domain: str = Field(..., min_length=3, max_length=253)


class CheckDnsRequest(BaseModel):
    """Pre-flight DNS check request."""

    domains: list[str] = Field(..., min_length=1)


class TestConnectionRequest(BaseModel):
    """TCP connectivity test to destination IP:port."""

    ip: str = Field(..., min_length=7, max_length=45)
    port: int = Field(default=443, ge=1, le=65535)


class DiagnoseFixRequest(BaseModel):
    """Diagnose and optionally fix invalid DNS domains."""

    dry_run: bool = True


class ApplyQueueRequest(BaseModel):
    """Regenerate tls.domains queue and optionally restart Traefik."""

    restart: bool = False


class Go2RtcRequest(BaseModel):
    """go2rtc/WebRTC TCP+UDP configuration."""

    ip: str = Field(..., min_length=7, max_length=45)
    public_port: int = Field(default=8555, ge=1, le=65535)
    target_port: int = Field(default=8555, ge=1, le=65535)


class RustDeskRequest(BaseModel):
    """RustDesk hbbs/hbbr TCP+UDP configuration."""

    ip: str = Field(..., min_length=7, max_length=45)
    web_ports: bool = False


class RustDeskClientConfigRequest(BaseModel):
    """Saved RustDesk client settings for 1-click import string generation."""

    public_domain: str = Field(default="", max_length=255)
    relay_domain: str = Field(default="", max_length=255)
    public_key: str = Field(default="", max_length=255)
    api_url: str = Field(default="", max_length=255)


class RustDeskTestRequest(BaseModel):
    """Live connectivity test request for RustDesk."""

    ip: str = Field(..., min_length=7, max_length=45)
    public_domain: str = Field(default="", max_length=255)
    web_ports: bool = False


class Go2RtcTestRequest(BaseModel):
    """Live connectivity test request for go2rtc."""

    ip: str = Field(..., min_length=7, max_length=45)
    public_port: int = Field(default=8555, ge=1, le=65535)
    target_port: int = Field(default=8555, ge=1, le=65535)
    public_domain: str = Field(default="", max_length=255)


class RestoreBackupRequest(BaseModel):
    """Backup restore payload."""

    filename: str = Field(..., min_length=1, max_length=255)


class CleanupBackupsRequest(BaseModel):
    """Backup cleanup payload."""

    keep: int = Field(default=5, ge=1, le=100)
