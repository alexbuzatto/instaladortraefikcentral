import React, { useCallback, useEffect, useState } from "react";
import { KeyRound, Plus, Shield, Trash2, UserCheck, Users } from "lucide-react";
import { Badge } from "../components/Badge";
import { Modal } from "../components/Modal";
import { useAuth } from "../contexts/AuthContext";
import { useToast } from "../contexts/ToastContext";
import { api } from "../lib/api";
import type { DestinationServer, ServerPermission, User } from "../types";

export function UsersPage() {
  const { user: currentUser } = useAuth();
  const { notify } = useToast();

  const [users, setUsers] = useState<User[]>([]);
  const [servers, setServers] = useState<DestinationServer[]>([]);
  const [loading, setLoading] = useState(true);

  // Create user modal
  const [createOpen, setCreateOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"user" | "super_admin">("user");
  const [createPerms, setCreatePerms] = useState<Record<string, ServerPermission>>({});
  const [saving, setSaving] = useState(false);

  // Permissions modal
  const [permUser, setPermUser] = useState<User | null>(null);
  const [editPerms, setEditPerms] = useState<Record<string, ServerPermission>>({});

  // Reset password modal
  const [resetUser, setResetUser] = useState<User | null>(null);
  const [resetPwd, setResetPwd] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [uRes, sRes] = await Promise.all([api.listUsers(), api.listServers()]);
      setUsers(uRes.items);
      setServers(sRes.items);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao carregar usuários.", "error");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const buildPermMap = (existing: ServerPermission[] = []): Record<string, ServerPermission> => {
    const map: Record<string, ServerPermission> = {};
    for (const s of servers) {
      const match = existing.find((p) => p.server_name === s.name);
      map[s.name] = match
        ? { ...match }
        : {
            server_name: s.name,
            can_view: false,
            can_add_domains: false,
            can_remove_domains: false,
          };
    }
    return map;
  };

  const togglePermField = (
    setter: React.Dispatch<React.SetStateAction<Record<string, ServerPermission>>>,
    serverName: string,
    field: "can_view" | "can_add_domains" | "can_remove_domains"
  ) => {
    setter((prev) => {
      const cur = prev[serverName] || {
        server_name: serverName,
        can_view: false,
        can_add_domains: false,
        can_remove_domains: false,
      };
      const next = { ...cur, [field]: !cur[field] };
      if ((field === "can_add_domains" || field === "can_remove_domains") && next[field]) {
        next.can_view = true;
      }
      if (field === "can_view" && !next.can_view) {
        next.can_add_domains = false;
        next.can_remove_domains = false;
      }
      return { ...prev, [serverName]: next };
    });
  };

  const handleOpenCreate = () => {
    setUsername("");
    setFullName("");
    setEmail("");
    setPassword("");
    setRole("user");
    setCreatePerms(buildPermMap());
    setCreateOpen(true);
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const perms = Object.values(createPerms).filter(
        (p) => p.can_view || p.can_add_domains || p.can_remove_domains
      );
      await api.createUser({
        username: username.trim(),
        full_name: fullName.trim(),
        email: email.trim() || undefined,
        password,
        role,
        is_active: true,
        permissions: role === "user" ? perms : [],
      });
      notify(`Usuário '${username.trim()}' criado com sucesso!`);
      setCreateOpen(false);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao criar usuário.", "error");
    } finally {
      setSaving(false);
    }
  };

  const openPermissionsModal = (u: User) => {
    setPermUser(u);
    setEditPerms(buildPermMap(u.permissions));
  };

  const handleSavePermissions = async () => {
    if (!permUser) return;
    setSaving(true);
    try {
      const perms = Object.values(editPerms).filter(
        (p) => p.can_view || p.can_add_domains || p.can_remove_domains
      );
      await api.updateUserPermissions(permUser.id, perms);
      notify(`Permissões de '${permUser.username}' atualizadas!`);
      setPermUser(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao salvar permissões.", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (u: User) => {
    try {
      await api.updateUser(u.id, { is_active: !u.is_active });
      notify(`Usuário '${u.username}' ${!u.is_active ? "ativado" : "desativado"}.`);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao atualizar usuário.", "error");
    }
  };

  const handleResetPwd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetUser) return;
    setSaving(true);
    try {
      await api.resetUserPassword(resetUser.id, resetPwd);
      notify(`Senha de '${resetUser.username}' redefinida.`);
      setResetUser(null);
      setResetPwd("");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao redefinir senha.", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteUser = async (u: User) => {
    if (!window.confirm(`Excluir permanentemente o usuário '${u.username}'?`)) return;
    try {
      await api.deleteUser(u.id);
      notify(`Usuário '${u.username}' excluído.`);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao excluir usuário.", "error");
    }
  };

  const renderPermissionMatrix = (
    permMap: Record<string, ServerPermission>,
    setter: React.Dispatch<React.SetStateAction<Record<string, ServerPermission>>>
  ) => (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
      <div className="bg-slate-50 dark:bg-slate-800/60 px-4 py-2.5 flex items-center justify-between text-xs font-semibold">
        <span>Servidores Permitidos</span>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => {
              const all: Record<string, ServerPermission> = {};
              for (const s of servers) {
                all[s.name] = {
                  server_name: s.name,
                  can_view: true,
                  can_add_domains: true,
                  can_remove_domains: true,
                };
              }
              setter(all);
            }}
            className="text-blue-600 dark:text-blue-400 hover:underline"
          >
            Marcar todos
          </button>
          <button
            type="button"
            onClick={() => setter(buildPermMap())}
            className="text-slate-500 hover:underline"
          >
            Limpar
          </button>
        </div>
      </div>

      {servers.length === 0 ? (
        <div className="p-4 text-xs text-slate-500">
          Nenhum servidor cadastrado no Traefik Central ainda.
        </div>
      ) : (
        <table className="w-full text-xs">
          <thead className="border-b border-slate-200 dark:border-slate-700 text-slate-500">
            <tr>
              <th className="text-left px-4 py-2">Servidor</th>
              <th className="text-center px-2 py-2">Visualizar</th>
              <th className="text-center px-2 py-2">+ Domínios</th>
              <th className="text-center px-2 py-2">- Domínios</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {servers.map((s) => {
              const p = permMap[s.name] || {
                server_name: s.name,
                can_view: false,
                can_add_domains: false,
                can_remove_domains: false,
              };
              return (
                <tr key={s.name}>
                  <td className="px-4 py-2.5 font-medium">
                    <div>{s.name}</div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      {s.ip}:{s.port}
                    </div>
                  </td>
                  <td className="text-center px-2 py-2.5">
                    <input
                      type="checkbox"
                      checked={p.can_view}
                      onChange={() => togglePermField(setter, s.name, "can_view")}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                  </td>
                  <td className="text-center px-2 py-2.5">
                    <input
                      type="checkbox"
                      checked={p.can_add_domains}
                      onChange={() => togglePermField(setter, s.name, "can_add_domains")}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                  </td>
                  <td className="text-center px-2 py-2.5">
                    <input
                      type="checkbox"
                      checked={p.can_remove_domains}
                      onChange={() => togglePermField(setter, s.name, "can_remove_domains")}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Users className="h-6 w-6 text-blue-600 dark:text-blue-400" />
            Usuários & Permissões
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Cadastre usuários e defina exatamente quais servidores cada usuário pode gerenciar
          </p>
        </div>
        <button
          onClick={handleOpenCreate}
          className="inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 text-sm font-semibold shadow-sm shadow-blue-600/25"
        >
          <Plus className="h-4 w-4" />
          Novo Usuário
        </button>
      </div>

      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
        {loading ? (
          <div className="p-6 text-sm text-slate-500">Carregando usuários...</div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-left text-xs uppercase text-slate-500">
              <tr>
                <th className="px-5 py-3">Usuário</th>
                <th className="px-5 py-3">Perfil</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Servidores Permitidos</th>
                <th className="px-5 py-3 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="px-5 py-3.5">
                    <div className="font-semibold">{u.full_name || u.username}</div>
                    <div className="text-xs text-slate-500">
                      @{u.username} {u.email ? `• ${u.email}` : ""}
                    </div>
                  </td>
                  <td className="px-5 py-3.5">
                    <Badge variant={u.role === "super_admin" ? "blue" : "slate"}>
                      {u.role === "super_admin" ? "Super Admin" : "Usuário"}
                    </Badge>
                  </td>
                  <td className="px-5 py-3.5">
                    <button
                      onClick={() => void handleToggleActive(u)}
                      disabled={u.id === currentUser?.id}
                      title="Alternar ativo/inativo"
                    >
                      <Badge variant={u.is_active ? "green" : "red"}>
                        {u.is_active ? "Ativo" : "Inativo"}
                      </Badge>
                    </button>
                  </td>
                  <td className="px-5 py-3.5">
                    {u.role === "super_admin" ? (
                      <span className="text-xs text-blue-600 dark:text-blue-400 font-medium">
                        Acesso total (todos os servidores)
                      </span>
                    ) : u.permissions.length === 0 ? (
                      <span className="text-xs text-slate-400">Nenhum servidor liberado</span>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {u.permissions.map((p) => (
                          <Badge key={p.server_name} variant="blue">
                            {p.server_name} (
                            {[
                              p.can_view ? "V" : "",
                              p.can_add_domains ? "+D" : "",
                              p.can_remove_domains ? "-D" : "",
                            ]
                              .filter(Boolean)
                              .join("/")}
                            )
                          </Badge>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {u.role !== "super_admin" && (
                        <button
                          onClick={() => openPermissionsModal(u)}
                          title="Editar permissões por servidor"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium hover:border-blue-500"
                        >
                          <Shield className="h-3.5 w-3.5 text-blue-600" />
                          Permissões
                        </button>
                      )}
                      <button
                        onClick={() => {
                          setResetUser(u);
                          setResetPwd("");
                        }}
                        title="Redefinir senha"
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <KeyRound className="h-4 w-4" />
                      </button>
                      {u.id !== currentUser?.id && (
                        <button
                          onClick={() => void handleDeleteUser(u)}
                          title="Excluir usuário"
                          className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Create User Modal */}
      <Modal
        open={createOpen}
        title="Cadastrar Novo Usuário"
        subtitle="Defina perfil e servidores com acesso individualizado."
        onClose={() => setCreateOpen(false)}
        maxWidth="2xl"
      >
        <form onSubmit={handleCreateUser} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-1">Usuário (login)</label>
              <input
                type="text"
                required
                pattern="^[a-zA-Z0-9._-]+$"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Nome completo</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">E-mail (opcional)</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Senha inicial</label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">Perfil de Acesso</label>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as "user" | "super_admin")}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
            >
              <option value="user">Usuário (acesso personalizado por servidor)</option>
              <option value="super_admin">Super Admin (acesso total)</option>
            </select>
          </div>

          {role === "user" && renderPermissionMatrix(createPerms, setCreatePerms)}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white px-4 py-2 text-sm font-medium"
            >
              <UserCheck className="h-4 w-4" />
              {saving ? "Salvando..." : "Criar Usuário"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Permissions Modal */}
      <Modal
        open={Boolean(permUser)}
        title={`Permissões de @${permUser?.username || ""}`}
        subtitle="Selecione quais servidores este usuário pode acessar e quais ações pode executar."
        onClose={() => setPermUser(null)}
        maxWidth="2xl"
      >
        <div className="space-y-4">
          {renderPermissionMatrix(editPerms, setEditPerms)}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setPermUser(null)}
              className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => void handleSavePermissions()}
              disabled={saving}
              className="rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white px-4 py-2 text-sm font-medium"
            >
              {saving ? "Salvando..." : "Salvar Permissões"}
            </button>
          </div>
        </div>
      </Modal>

      {/* Reset Password Modal */}
      <Modal
        open={Boolean(resetUser)}
        title={`Redefinir senha de @${resetUser?.username || ""}`}
        onClose={() => setResetUser(null)}
        maxWidth="md"
      >
        <form onSubmit={handleResetPwd} className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">Nova senha (mín. 6 caracteres)</label>
            <input
              type="password"
              required
              minLength={6}
              value={resetPwd}
              onChange={(e) => setResetPwd(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setResetUser(null)}
              className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-sm font-medium"
            >
              {saving ? "Salvando..." : "Confirmar"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
