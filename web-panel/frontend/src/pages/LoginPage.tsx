import React, { useEffect, useState } from "react";
import { Eye, EyeOff, Lock, Moon, Shield, Sun, UserCheck } from "lucide-react";
import { useAuth } from "../contexts/AuthContext";
import { useTheme } from "../contexts/ThemeContext";
import { useToast } from "../contexts/ToastContext";
import { api } from "../lib/api";

const LAST_USER_STORAGE_KEY = "tc_panel_last_user";

export function LoginPage() {
  const { needsSetup, setAuthenticatedUser } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { notify } = useToast();

  const [username, setUsername] = useState(() => {
    try {
      return localStorage.getItem(LAST_USER_STORAGE_KEY) || "";
    } catch {
      return "";
    }
  });
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("Administrador Master");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (needsSetup) {
      setUsername("");
    }
  }, [needsSetup]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (needsSetup && password !== confirmPassword) {
      notify("As senhas não conferem.", "error");
      return;
    }
    setSubmitting(true);
    try {
      const trimmedUser = username.trim();
      if (needsSetup) {
        const res = await api.setup({
          username: trimmedUser,
          email: email.trim() || undefined,
          full_name: fullName.trim() || "Administrador Master",
          password,
        });
        try {
          localStorage.setItem(LAST_USER_STORAGE_KEY, res.user.username);
        } catch {
          // ignore storage error
        }
        setAuthenticatedUser(res.user);
        notify("Super Admin criado com sucesso!");
      } else {
        const res = await api.login(trimmedUser, password, rememberMe);
        try {
          if (rememberMe) {
            localStorage.setItem(LAST_USER_STORAGE_KEY, trimmedUser);
          } else {
            localStorage.removeItem(LAST_USER_STORAGE_KEY);
          }
        } catch {
          // ignore storage error
        }
        setAuthenticatedUser(res.user);
        notify(`Bem-vindo, ${res.user.full_name || res.user.username}!`);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha na autenticação.", "error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-center items-center p-4 bg-gradient-to-br from-slate-100 via-blue-50/60 to-slate-100 dark:from-slate-950 dark:via-blue-950/30 dark:to-slate-950">
      <div className="fixed top-4 right-4">
        <button
          onClick={toggleTheme}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 shadow-sm hover:border-blue-400"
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
      </div>

      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
        <div className="bg-gradient-to-r from-blue-700 via-blue-600 to-blue-500 px-6 py-6 text-white">
          <div className="flex items-center gap-3">
            <div className="h-11 w-11 rounded-xl bg-white/15 backdrop-blur flex items-center justify-center font-bold text-lg">
              {needsSetup ? <Shield className="h-6 w-6" /> : <Lock className="h-6 w-6" />}
            </div>
            <div>
              <h1 className="text-xl font-bold leading-tight">Traefik Central</h1>
              <p className="text-blue-100 text-xs mt-0.5">
                {needsSetup
                  ? "Configuração Inicial — Criar Super Admin"
                  : "Acesse o painel de servidores e domínios"}
              </p>
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {needsSetup && (
            <div className="rounded-xl bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800/70 p-3 text-xs text-blue-800 dark:text-blue-200">
              Nenhum usuário cadastrado ainda. Crie o <strong>Super Admin (Master)</strong> para
              gerenciar servidores, permissões e certificados.
            </div>
          )}

          <div>
            <label htmlFor="login-username" className="block text-sm font-medium mb-1">
              {needsSetup ? "Usuário" : "Usuário ou e-mail"}
            </label>
            <input
              id="login-username"
              name="username"
              type="text"
              required
              autoFocus
              autoComplete="username"
              placeholder={needsSetup ? "ex: admin" : "ex: admin ou seu@email.com.br"}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 text-sm focus:border-blue-500 focus:outline-none"
            />
          </div>

          {needsSetup && (
            <>
              <div>
                <label className="block text-sm font-medium mb-1">Nome completo</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 text-sm focus:border-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">E-mail (opcional)</label>
                <input
                  type="email"
                  placeholder="admin@empresa.com.br"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 text-sm focus:border-blue-500 focus:outline-none"
                />
              </div>
            </>
          )}

          <div>
            <label htmlFor="login-password" className="block text-sm font-medium mb-1">
              Senha
            </label>
            <div className="relative">
              <input
                id="login-password"
                name="password"
                type={showPassword ? "text" : "password"}
                required
                minLength={needsSetup ? 6 : 1}
                autoComplete={needsSetup ? "new-password" : "current-password"}
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 pl-3.5 pr-10 py-2.5 text-sm focus:border-blue-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                title={showPassword ? "Ocultar senha" : "Mostrar senha"}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {!needsSetup && (
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              Manter conectado (30 dias) e lembrar usuário
            </label>
          )}

          {needsSetup && (
            <div>
              <label className="block text-sm font-medium mb-1">Confirmar senha</label>
              <input
                type="password"
                required
                minLength={6}
                placeholder="••••••••"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 text-sm focus:border-blue-500 focus:outline-none"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white py-2.5 px-4 text-sm font-semibold shadow-md shadow-blue-600/20 transition-colors"
          >
            <UserCheck className="h-4 w-4" />
            {submitting
              ? "Aguarde..."
              : needsSetup
              ? "Criar Super Admin e Entrar"
              : "Entrar no Painel"}
          </button>
        </form>
      </div>
    </div>
  );
}
