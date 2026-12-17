/* SIA Console — Tela de entrada (chave de acesso).
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

function showLogin(message) {
  // hidden + display inline: independe de qualquer regra de CSS carregada
  $("#app").hidden = true;
  $("#app").style.display = "none";
  $("#login").hidden = false;
  $("#login").style.display = "grid";
  if (message) {
    const error = $("#login-error");
    error.textContent = message;
    error.hidden = false;
  }
}

function startApp() {
  $("#login").hidden = true;
  $("#login").style.display = "none";
  $("#app").hidden = false;
  $("#app").style.display = "flex";
  if (authMode === "none") {
    const logout = $("#logout");
    if (logout) logout.hidden = true;
  }
  mostrarAcessos();
  aplicarHash();
}

/** O item "Acessos" só aparece para quem administra. */
async function mostrarAcessos() {
  const link = $("#nav-acessos");
  if (!link) return;
  try {
    const eu = /** @type {{ canManageAccess: boolean }} */ (await api("/api/me"));
    link.hidden = !eu.canManageAccess;
  } catch {
    link.hidden = true;
  }
}
