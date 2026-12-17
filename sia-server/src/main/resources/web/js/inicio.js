/* SIA Console — Partida do console. Ultimo arquivo: todas as partes ja estao carregadas.
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

async function boot() {
  try {
    const health = await api("/api/health");
    state.health = health;
    authMode = health.auth;
    // sem login configurado: entra direto
    if (authMode === "none") {
      startApp();
      return;
    }
    if (state.token) {
      startApp();
      return;
    }
  } catch (error) {
    // 401 esperado quando auth=dev e ainda nao ha chave
  }
  showLogin();
}

boot();
