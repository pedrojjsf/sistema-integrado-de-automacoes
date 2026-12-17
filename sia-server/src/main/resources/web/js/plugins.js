/* SIA Console — Gestao de plugins (instalar, ativar, remover).
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

async function renderPlugins() {
  const content = $("#content");
  content.replaceChildren(skeleton(2));
  try {
    const plugins = /** @type {PluginInfo[]} */ (await api("/api/plugins"));
    const cartaoDeInstalacao = cartaoInstalarPlugin();
    if (!plugins.length) {
      content.replaceChildren(
        emptyState("Nenhum plugin instalado ainda", "Os plugins trazem as rotinas. Envie abaixo o arquivo .jar do plugin."),
        cartaoDeInstalacao);
      return;
    }
    content.replaceChildren(
      cartaoDeInstalacao,
      h("div", { class: "card-grid" },
        plugins.map((plugin) => {
          const total = (plugin.automations || []).length;
          return h("article", { class: "card" },
            h("div", { class: "card-head" },
              h("div", { style: "min-width: 0" },
                h("h3", { class: "title" }, plugin.name),
                h("p", { class: "card-meta mono" }, `${plugin.id} · v${plugin.version}`)),
              statusPill(plugin.state, plugin.state === "ENABLED" ? "Ligado" : "Desligado")),
            h("p", { class: "muted small", style: "margin-top: 10px" },
              plugin.description || "Este plugin não tem descrição."),
            h("p", { class: "card-ops" },
              `${total} ${total === 1 ? "rotina" : "rotinas"}` +
                (total ? " · " + (plugin.automations || []).map((id) => id.split(".").pop()).join(" · ") : "")),
            h("div", { class: "card-foot" },
              h("span", { class: "faint small" }, plugin.state === "ENABLED" ? "pronto para usar" : "as rotinas dele estão paradas"),
              h("span", { class: "row", style: "gap: 8px" },
                h("button", {
                  class: "btn btn-sm",
                  type: "button",
                  onclick: () => pluginAction(plugin, plugin.state === "ENABLED" ? "disable" : "enable"),
                }, plugin.state === "ENABLED" ? "Desligar" : "Ligar"),
                h("button", {
                  class: "btn btn-sm btn-danger",
                  type: "button",
                  "aria-label": `Remover ${plugin.name}`,
                  onclick: () => removePlugin(plugin),
                }, "Remover"))));
        })),
    );
  } catch (error) {
    content.replaceChildren(emptyState("Não consegui carregar os plugins", error.message,
      { rotulo: "Tentar de novo", ir: () => navigate("plugins") }));
  }
}

/**
 * Envia o .jar escolhido no navegador. Se o plugin já existe, o SIA responde 409 com as duas
 * versões e só troca depois da confirmação (?atualizar=true).
 * @param {File} arquivo
 * @param {boolean} atualizar
 * @returns {Promise<any>}
 */
async function enviarPlugin(arquivo, atualizar = false) {
  /** @type {Record<string, string>} */
  const headers = { "Content-Type": "application/java-archive" };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  let response;
  try {
    response = await fetch(`/api/plugins/upload${atualizar ? "?atualizar=true" : ""}`, { method: "POST", headers, body: arquivo });
  } catch {
    throw new Error("Não consegui falar com o SIA. Confira se ele está aberto e se a rede está funcionando.");
  }
  const texto = await response.text();
  let data = null;
  try { data = texto ? JSON.parse(texto) : null; } catch { data = null; }
  if (response.status === 409 && data && data.needsConfirmation && !atualizar) {
    const ok = await confirmar({
      titulo: `Atualizar ${data.id}?`,
      texto: `Está instalada a versão ${data.installedVersion}; o arquivo traz a versão ${data.version}. ` +
        "As configurações e senhas do plugin continuam. Se a versão nova não abrir, a atual volta a funcionar.",
      sim: "Atualizar plugin",
      nao: "Cancelar",
    });
    return ok ? enviarPlugin(arquivo, true) : null;
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error(response.status === 401
      ? "Sua sessão terminou. Entre de novo com a chave de acesso."
      : "Sua chave de acesso não permite instalar plugins. Peça a quem cuida do SIA.");
  }
  if (!response.ok) throw new Error(mensagemDoServidor(response.status, data));
  return data;
}

/** Instalação pelo console: envia o .jar daqui (ou usa um caminho no computador do SIA). */
function cartaoInstalarPlugin() {
  const feedback = h("p", { class: "feedback", "aria-live": "polite" });
  const definirFeedback = (texto, tipo) => {
    feedback.textContent = texto || "";
    feedback.className = "feedback" + (tipo ? " " + tipo : "");
  };

  const arquivo = /** @type {HTMLInputElement} */ (h("input", {
    type: "file",
    id: "install-file",
    accept: ".jar",
    hidden: true,
  }));
  const escolher = h("button", { class: "btn btn-sm btn-primary", type: "button" }, "Escolher arquivo .jar");

  /** @param {File | undefined | null} escolhido */
  const enviar = async (escolhido) => {
    if (!escolhido) return;
    if (!/\.jar$/i.test(escolhido.name)) {
      definirFeedback("Escolha o arquivo .jar do plugin.", "err");
      return;
    }
    escolher.classList.add("ocupado");
    escolher.disabled = true;
    definirFeedback(`Enviando ${escolhido.name}… o SIA confere tudo antes de instalar.`);
    try {
      const plugin = await enviarPlugin(escolhido);
      if (!plugin) {
        definirFeedback("Atualização cancelada. Nada mudou.");
        return;
      }
      toast(!plugin.previousVersion
        ? `${plugin.name} instalado e pronto para usar.`
        : plugin.previousVersion === plugin.version
          ? `${plugin.name} reinstalado (versão ${plugin.version}).`
          : `${plugin.name} atualizado da versão ${plugin.previousVersion} para ${plugin.version}.`);
      renderPlugins();
      loadConnection();
    } catch (error) {
      definirFeedback(error.message, "err");
    } finally {
      escolher.classList.remove("ocupado");
      escolher.disabled = false;
      arquivo.value = "";
    }
  };

  escolher.addEventListener("click", () => arquivo.click());
  arquivo.addEventListener("change", () => enviar(arquivo.files && arquivo.files[0]));

  const campo = h("input", {
    type: "text",
    id: "install-path",
    placeholder: "C:\\build\\meu-plugin-1.0.0.jar ou C:\\plugins\\meu-plugin",
    "aria-label": "Caminho do plugin no computador do SIA",
    autocomplete: "off",
    spellcheck: "false",
  });
  const validar = h("button", { class: "btn btn-sm", type: "button" }, "Conferir");
  const instalar = h("button", { class: "btn btn-sm", type: "button" }, "Instalar");

  /** @param {string} acao */
  const executar = async (acao) => {
    // "Copiar como caminho" do Windows traz aspas; tira para o usuário não ter de apagar
    const caminho = campo.value.trim().replace(/^["']+|["']+$/g, "").trim();
    campo.value = caminho;
    if (!caminho) {
      definirFeedback("Cole o caminho do arquivo .jar ou da pasta do plugin.", "err");
      campo.focus();
      return;
    }
    const botao = acao === "install" ? instalar : validar;
    botao.classList.add("ocupado");
    botao.disabled = true;
    definirFeedback(acao === "install" ? "Instalando… isso leva alguns segundos." : "Conferindo o plugin…");
    try {
      if (acao === "install") {
        const plugin = await api("/api/plugins/install", { method: "POST", body: { path: caminho } });
        toast(`${plugin.name} instalado e pronto para usar.`);
        renderPlugins();
        loadConnection();
        return;
      }
      const resultado = await api("/api/plugins/validate", { method: "POST", body: { path: caminho } });
      const detalhes = [
        resultado.name || resultado.id || null,
        resultado.version ? `versão ${resultado.version}` : null,
      ].filter(Boolean).join(" · ");
      definirFeedback(`Tudo certo com o plugin (${detalhes}). Pode instalar.`, "ok");
    } catch (error) {
      definirFeedback(error.message, "err");
    } finally {
      botao.classList.remove("ocupado");
      botao.disabled = false;
    }
  };

  validar.addEventListener("click", () => executar("validate"));
  instalar.addEventListener("click", () => executar("install"));
  campo.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); executar("install"); }
  });

  const cartao = h("section", { class: "card", id: "install-card", style: "margin-bottom: 16px" },
    h("div", { class: "card-head" },
      h("div", {},
        h("h3", { class: "title" }, "Instalar ou atualizar um plugin"),
        h("p", { class: "muted small", style: "margin-top: 2px" },
          "Escolha (ou arraste para cá) o arquivo .jar do plugin. Se ele já estiver instalado, o SIA pergunta antes de trocar pela versão nova.")),
      null),
    h("div", { class: "row", style: "gap: 8px; margin-top: 10px" }, escolher, arquivo),
    h("details", { style: "margin-top: 12px" },
      h("summary", { class: "muted small" }, "O arquivo já está no computador do SIA? Informe o caminho"),
      h("div", { class: "field-inline", style: "margin-top: 8px" },
        h("div", { class: "field" }, h("label", { class: "field-label", for: "install-path" }, "Onde está o plugin"), campo),
        validar,
        instalar)),
    feedback);

  cartao.addEventListener("dragover", (event) => {
    event.preventDefault();
    cartao.classList.add("arrastando");
  });
  cartao.addEventListener("dragleave", () => cartao.classList.remove("arrastando"));
  cartao.addEventListener("drop", (event) => {
    event.preventDefault();
    cartao.classList.remove("arrastando");
    enviar(event.dataTransfer && event.dataTransfer.files[0]);
  });
  return cartao;
}

async function pluginAction(plugin, action, desfazendo = false) {
  try {
    await api(`/api/plugins/${plugin.id}/${action}`, { method: "POST" });
    if (desfazendo) toast("Pronto, desfeito.");
    else toast(action === "enable" ? `${plugin.name} ligado.` : `${plugin.name} desligado. As rotinas dele param até você ligar de novo.`, "info", {
      rotulo: "Desfazer",
      executar: () => pluginAction(plugin, action === "enable" ? "disable" : "enable", true),
    });
    renderPlugins();
    loadConnection();
  } catch (error) {
    toast(error.message, "error");
  }
}

/** @returns {Promise<boolean>} se removeu */
async function removePlugin(plugin) {
  const ok = await confirmar({
    titulo: `Remover ${plugin.name}?`,
    texto: "As rotinas e agendas dele param de funcionar. O histórico continua guardado, e dá para instalar de novo depois.",
    sim: "Remover plugin",
    nao: "Manter",
    perigo: true,
  });
  if (!ok) return false;
  try {
    await api(`/api/plugins/${plugin.id}/uninstall`, { method: "POST" });
    toast(`${plugin.name} removido.`);
    renderPlugins();
    loadConnection();
    return true;
  } catch (error) {
    toast(error.message, "error");
    return false;
  }
}
