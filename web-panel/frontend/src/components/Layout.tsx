import React, { useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import {
  Activity,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Network,
  Server,
  ShieldCheck,
  Sun,
  Users,
  X,
} from "lucide-react";
import { useAuth } from "../contexts/AuthContext";
import { useTheme } from "../contexts/ThemeContext";
import { useToast } from "../contexts/ToastContext";
import { api } from "../lib/api";
import { Badge } from "./Badge";
import { Modal } from "./Modal";

export function Layout() {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { notify } = useToast();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [currentPwd, setCurrentPwd] = useState("");
  const [newPwd, setNewPwd] = useState("");
  const [savingPwd, setSavingPwd] = useState(false);

  const isAdmin = user?.role === "super_admin";

  const navItems = [
    { to: "/", label: "Visão Geral", icon: LayoutDashboard, show: true },
    { to: "/servers", label: "Servidores & Domínios", icon: Server, show: true },
    { to: "/ssl", label: "Certificados SSL & DNS", icon: ShieldCheck, show: true },
    { to: "/network", label: "go2rtc & RustDesk", icon: Network, show: isAdmin },
    { to: "/users", label: "Usuários & Permissões", icon: Users, show: isAdmin },
    {
      to: "/system",
      label: isAdmin ? "Sistema, Logs & Backups" : "Minhas Atividades",
      icon: Activity,
      show: true,
    },
  ].filter((item) => item.show);

  const handleChangePwd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPwd.length < 6) {
      notify("A nova senha precisa ter no mínimo 6 caracteres.", "error");
      return;
    }
    setSavingPwd(true);
    try {
      await api.changePassword(currentPwd, newPwd);
      notify("Senha alterada com sucesso.");
      setPwdOpen(false);
      setCurrentPwd("");
      setNewPwd("");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Erro ao alterar senha.", "error");
    } finally {
      setSavingPwd(false);
    }
  };

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Mobile backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-950/60 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-68 w-72 transform bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col transition-transform duration-200 lg:static lg:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between h-16 px-5 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-blue-600 to-blue-500 flex items-center justify-center text-white font-bold shadow-md shadow-blue-600/25">
              TC
            </div>
            <div>
              <div className="font-semibold text-sm text-slate-900 dark:text-white leading-tight">
                Traefik Central
              </div>
              <div className="text-xs text-blue-600 dark:text-blue-400 font-medium">
                Painel de Gestão
              </div>
            </div>
          </div>
          <button
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === "/"}
                onClick={() => setSidebarOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors ${
                    isActive
                      ? "bg-blue-600 text-white shadow-sm shadow-blue-600/25"
                      : "text-slate-600 dark:text-slate-300 hover:bg-blue-50 dark:hover:bg-slate-800/80 hover:text-blue-700 dark:hover:text-blue-300"
                  }`
                }
              >
                <Icon className="h-4.5 w-4.5 shrink-0 h-[18px] w-[18px]" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 p-3 border border-slate-200/70 dark:border-slate-700/70">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                {user?.full_name || user?.username}
              </span>
              <Badge variant={isAdmin ? "blue" : "slate"}>
                {isAdmin ? "Super Admin" : "Usuário"}
              </Badge>
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
              @{user?.username}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setPwdOpen(true)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <KeyRound className="h-3.5 w-3.5" />
              Senha
            </button>
            <button
              onClick={() => void logout()}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-900/70 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sair
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white/80 dark:bg-slate-900/80 backdrop-blur border-b border-slate-200 dark:border-slate-800 flex items-center justify-between px-4 lg:px-8 sticky top-0 z-20">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden rounded-lg p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Menu className="h-5 w-5" />
            </button>
            <span className="text-sm font-medium text-slate-500 dark:text-slate-400 hidden sm:inline">
              Gerenciamento centralizado de rotas HTTPS, SSL e serviços TCP/UDP
            </span>
          </div>

          <button
            onClick={toggleTheme}
            title={theme === "dark" ? "Alternar para tema claro" : "Alternar para tema escuro"}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-blue-400 dark:hover:border-blue-500 transition-colors"
          >
            {theme === "dark" ? (
              <>
                <Sun className="h-4 w-4 text-amber-400" />
                <span>Tema Claro</span>
              </>
            ) : (
              <>
                <Moon className="h-4 w-4 text-blue-600" />
                <span>Tema Escuro</span>
              </>
            )}
          </button>
        </header>

        <main className="flex-1 p-4 lg:p-8 max-w-7xl w-full mx-auto">
          <Outlet />
        </main>
      </div>

      <Modal
        open={pwdOpen}
        title="Alterar minha senha"
        onClose={() => setPwdOpen(false)}
        maxWidth="md"
      >
        <form onSubmit={handleChangePwd} className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">Senha atual</label>
            <input
              type="password"
              required
              value={currentPwd}
              onChange={(e) => setCurrentPwd(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Nova senha (mín. 6 caracteres)</label>
            <input
              type="password"
              required
              minLength={6}
              value={newPwd}
              onChange={(e) => setNewPwd(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-sm focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setPwdOpen(false)}
              className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={savingPwd}
              className="rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white px-4 py-2 text-sm font-medium"
            >
              {savingPwd ? "Salvando..." : "Atualizar senha"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
