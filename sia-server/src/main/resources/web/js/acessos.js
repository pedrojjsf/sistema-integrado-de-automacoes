/* SIA Console — Pagina "Acessos" (chaves por pessoa) e envio do formulario de entrada.
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

const PAPEIS = {
  viewer: ["Acompanha", "vê o que rodou, não executa"],
  operator: ["Opera", "executa rotinas e acompanha"],
  admin: ["Administra", "tudo, inclusive agendas, plugins e chaves"],
};

async function renderAcessos() {
  const content = $("#content");
  content.replaceChildren(skeleton(2));
  try {
    const listas = h("div");
    await preencherChaves(listas);
    const aviso = authMode === "chaves"
      ? null
      : h("p", { class: "muted small", style: "margin-bottom: 12px" },
          authMode === "none"
            ? "O SIA está no modo sem login (só neste computador). As chaves passam a valer quando ele for aberto para a rede com auth.mode: chaves."
            : "As chaves criadas aqui já valem junto com as do arquivo de configuração. Depois de entregar uma chave para cada pessoa, troque para auth.mode: chaves e apague as antigas do arquivo.");
    content.replaceChildren(
      ...(aviso ? [aviso] : []),
      cartaoNovaChave(() => preencherChaves(listas)),
      listas);
  } catch (error) {
    content.replaceChildren(emptyState("Não consegui carregar as chaves", error.message,
      { rotulo: "Tentar de novo", ir: () => navigate("acessos") }));
  }
}

async function preencherChaves(listas) {
  const chaves = /** @type {any[]} */ (await api("/api/access-keys"));
  const ativas = chaves.filter((c) => c.active);
  const revogadas = chaves.filter((c) => !c.active);
  listas.replaceChildren(
    h("section", { class: "card", style: "margin-top: 16px" },
      h("h3", { class: "title" }, `Em uso (${ativas.length})`),
      ativas.length
        ? h("div", { class: "lista-chaves" }, ativas.map(linhaChave))
        : h("p", { class: "muted small" }, "Nenhuma chave ativa.")),
    revogadas.length
      ? h("details", { class: "card", style: "margin-top: 16px" },
          h("summary", {}, `Revogadas (${revogadas.length})`),
          h("div", { class: "lista-chaves" }, revogadas.map(linhaChave)))
      : "");
}

function linhaChave(chave) {
  const [papel, explica] = PAPEIS[chave.role] || [chave.role, ""];
  const uso = chave.lastUsedAt ? `usada ${tempoAtras(chave.lastUsedAt)}` : "ainda não usada";
  return h("div", { class: "row", style: "justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid var(--border, #e5e5e5)" },
    h("div", { style: "min-width: 0" },
      h("strong", {}, chave.name),
      h("p", { class: "muted small" },
        h("span", { class: "mono" }, chave.prefix + "…"),
        ` · ${papel} (${explica}) · criada ${tempoAtras(chave.createdAt)}`,
        chave.active ? ` · ${uso}` : ` · revogada ${tempoAtras(chave.revokedAt)}`)),
    chave.active
      ? h("button", { class: "btn btn-sm btn-danger", type: "button", "aria-label": `Revogar a chave de ${chave.name}`,
          onclick: () => revogarChave(chave) }, "Revogar")
      : null);
}

async function revogarChave(chave) {
  const ok = await confirmar({
    titulo: `Revogar a chave de ${chave.name}?`,
    texto: "Quem usa essa chave perde o acesso na hora. Não dá para desfazer: se precisar, crie uma chave nova.",
    sim: "Revogar",
    perigo: true,
  });
  if (!ok) return;
  try {
    await api(`/api/access-keys/${encodeURIComponent(chave.id)}/revoke`, { method: "POST" });
    toast(`Chave de ${chave.name} revogada.`);
    renderAcessos();
  } catch (error) {
    toast(error.message, "error");
  }
}

/** @param {() => Promise<void>} aoCriar */
function cartaoNovaChave(aoCriar) {
  const nome = h("input", { type: "text", id: "chave-nome", placeholder: "Nome de quem vai usar (ex.: Camila)", maxlength: "80", autocomplete: "off", "aria-label": "Nome" });
  const papel = h("select", { "aria-label": "O que a pessoa pode fazer" },
    Object.entries(PAPEIS).map(([valor, [rotulo, explica]]) =>
      h("option", { value: valor, selected: valor === "operator" ? "" : null }, `${rotulo} — ${explica}`)));
  const resultado = h("div", { "aria-live": "polite" });
  const criar = h("button", { class: "btn btn-sm btn-primary", type: "submit" }, "Criar chave");
  const form = h("form", { class: "row", style: "gap: 8px; flex-wrap: wrap; margin-top: 10px" }, nome, papel, criar);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    criar.disabled = true;
    try {
      const criada = /** @type {any} */ (await api("/api/access-keys", {
        method: "POST",
        body: { name: /** @type {HTMLInputElement} */ (nome).value, role: /** @type {HTMLSelectElement} */ (papel).value },
      }));
      const campo = h("input", { type: "text", readonly: "", class: "mono", value: criada.secret, style: "flex: 1; min-width: 280px", "aria-label": "Chave criada" });
      const copiar = h("button", { class: "btn btn-sm", type: "button", onclick: async () => {
        try { await navigator.clipboard.writeText(criada.secret); toast("Chave copiada."); }
        catch { /** @type {HTMLInputElement} */ (campo).select(); toast("Selecionei a chave: copie com Ctrl+C."); }
      } }, "Copiar");
      resultado.replaceChildren(h("div", { class: "card", style: "margin-top: 12px; border-color: var(--warning, #b7791f)" },
        h("strong", {}, `Chave de ${criada.name}`),
        h("p", { class: "muted small" }, "Copie agora e entregue só para essa pessoa. Ela não aparece de novo: se perder, revogue e crie outra."),
        h("div", { class: "row", style: "gap: 8px; margin-top: 8px" }, campo, copiar)));
      /** @type {HTMLInputElement} */ (nome).value = "";
      await aoCriar();
    } catch (error) {
      resultado.replaceChildren(h("p", { class: "feedback error" }, error.message));
    } finally {
      criar.disabled = false;
    }
  });
  return h("section", { class: "card" },
    h("h3", { class: "title" }, "Nova chave"),
    h("p", { class: "muted small" }, "Cada pessoa entra no SIA com a própria chave. O histórico mostra quem executou cada rotina."),
    form,
    resultado);
}

$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  // aceita a chave colada com espaços, aspas ou com "Bearer " na frente
  const token = $("#token-input").value.trim().replace(/^["']|["']$/g, "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return;
  state.token = token;
  const botao = /** @type {HTMLButtonElement} */ ($("#login-form button[type=submit]"));
  botao.classList.add("ocupado");
  botao.disabled = true;
  try {
    await api("/api/health");
    localStorage.setItem(TOKEN_KEY, token);
    $("#login-error").hidden = true;
    startApp();
  } catch (error) {
    state.token = "";
    const recusada = String(error.message).startsWith("Sua sessão");
    showLogin(recusada ? "Essa chave não foi aceita. Confira se copiou ela inteira." : error.message);
    /** @type {HTMLInputElement} */ ($("#token-input")).select();
  } finally {
    botao.classList.remove("ocupado");
    botao.disabled = false;
  }
});

const encerrarSessao = () => {
  localStorage.removeItem(TOKEN_KEY);
  state.token = "";
  showLogin();
};
const botaoSair = $("#logout");
if (botaoSair) botaoSair.addEventListener("click", encerrarSessao);
