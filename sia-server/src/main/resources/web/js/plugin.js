/* SIA Console — Pagina de um plugin.
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

/**
 * Abre a página do plugin (breadcrumb + cabeçalho + abas), como no protótipo.
 * A tela do plugin continua sendo a dele: "Executar operação" abre a moldura com o painel.
 */
async function abrirPlugin(id, aba, automationId) {
  concluirPendente();
  state.view = "plugin";
  const params = new URLSearchParams();
  if (aba && aba !== "visao") params.set("tab", aba);
  if (aba === "painel" && automationId) params.set("automation", automationId);
  const consulta = params.toString();
  const hash = `#/plugin/${encodeURIComponent(id)}${consulta ? "?" + consulta : ""}`;
  if (location.hash !== hash) history.pushState(null, "", hash);
  const cabecalho = /** @type {HTMLElement | null} */ (document.querySelector(".page-header"));
  if (cabecalho) cabecalho.hidden = true;
  marcarNavegacao("automacoes");
  if (aba !== "painel" && state.panel) {
    state.panel = null;
  }
  if (aba !== "painel") liberarTelaCheia();
  await renderPluginPage(id, aba || "visao", automationId);
}

/** @param {string} pluginId @param {string} aba */
async function renderPluginPage(pluginId, aba, automationId) {
  const content = $("#content");
  content.replaceChildren(skeleton(4));
  try {
    const [plugins, automations, runs] = /** @type {[PluginInfo[], Automation[], Run[]]} */ (
      await Promise.all([api("/api/plugins"), api("/api/automations"), api("/api/runs?limit=100")])
    );
    const plugin = plugins.find((item) => item.id === pluginId);
    if (!plugin) {
      content.replaceChildren(
        h("button", { class: "back-link", type: "button", onclick: () => navigate("automacoes") }, "← Voltar para Automações"),
        emptyState("Não encontrei esse plugin", "Talvez ele tenha sido removido. Veja os que estão instalados.",
          { rotulo: "Ver plugins", ir: () => navigate("plugins") }));
      return;
    }
    const crumb = $("#crumb");
    if (crumb) crumb.textContent = plugin.name;
    document.title = `${plugin.name} · SIA`;

    const minhas = (plugin.automations || []);
    const minhasAutomacoes = automations.filter((item) => minhas.includes(String(item.id)));
    const meusRuns = runs.filter((run) => run.plugin === plugin.id);
    const terminadas = meusRuns.filter((run) => TERMINAL.has(String(run.status)));
    const falhas = terminadas.filter((run) => run.status === "FAILURE");
    const taxa = terminadas.length ? Math.round((100 * (terminadas.length - falhas.length)) / terminadas.length) : null;
    const tempoMedio = (() => {
      const duracoes = meusRuns
        .filter((run) => run.startedAt && run.finishedAt)
        .map((run) => new Date(String(run.finishedAt)).getTime() - new Date(String(run.startedAt)).getTime());
      if (!duracoes.length) return "—";
      const media = duracoes.reduce((soma, valor) => soma + valor, 0) / duracoes.length;
      return duration({ startedAt: new Date(0).toISOString(), finishedAt: new Date(media).toISOString() });
    })();
    const ultima = meusRuns[0];
    const iniciais = plugin.name.replace(/[^A-Za-zÀ-ÿ]/g, "").slice(0, 2);

    /** @type {Array<[string, string, number?]>} */
    const abas = [
      ["visao", "Visão geral"],
      ["operacoes", "Rotinas", minhas.length],
      ["configuracoes", "Configurações"],
      ["logs", "Logs"],
    ];

    const cabecalho = h("header", { class: "plugin-hero" },
      h("div", { class: "plugin-id-tile", "aria-hidden": "true" }, iniciais),
      h("div", { style: "min-width: 0" },
        h("p", { class: "eyebrow" }, "Plugin"),
        h("h1", { class: "plugin-name" }, plugin.name),
        h("p", { class: "muted" }, plugin.description || "Este plugin não tem descrição."),
        h("div", { class: "plugin-chips" },
          statusPill(plugin.state, plugin.state === "ENABLED" ? "Ligado" : "Desligado"),
          h("span", { class: "chip" }, `versão ${plugin.version}`),
          h("span", { class: "chip" }, `${meusRuns.length} ${meusRuns.length === 1 ? "execução" : "execuções"}`),
          h("span", { class: "chip" },
            ultima && ultima.startedAt ? `última ${tempoAtras(ultima.startedAt)}` : "ainda não foi executado"))),
      h("div", { class: "plugin-actions" },
        h("button", { class: "btn", type: "button", onclick: () => abrirPlugin(plugin.id, "configuracoes") }, "Configurações"),
        h("button", {
          class: "btn btn-primary",
          type: "button",
          disabled: plugin.state !== "ENABLED" || !minhasAutomacoes.length,
          onclick: () => abrirPlugin(plugin.id, "painel", minhasAutomacoes[0] ? String(minhasAutomacoes[0].id) : undefined),
        }, "Abrir a tela")));

    const navegacao = h("nav", { class: "tabs", "aria-label": "Seções do plugin" },
      abas.map(([chave, rotulo, contagem]) =>
        h("button", {
          class: "tab" + (aba === chave ? " active" : ""),
          type: "button",
          "aria-current": aba === chave ? "page" : null,
          onclick: () => abrirPlugin(plugin.id, chave),
        }, rotulo, typeof contagem === "number" && contagem > 0 ? h("b", {}, String(contagem)) : null)));

    const automation = automationId
      ? minhasAutomacoes.find((item) => String(item.id) === String(automationId)) || minhasAutomacoes[0]
      : null;

    content.replaceChildren(
      h("button", { class: "back-link", type: "button", onclick: () => navigate("automacoes") }, "← Voltar para Automações"),
      cabecalho,
      navegacao,
      corpoDaAba(plugin, aba, { minhasAutomacoes, meusRuns, taxa, tempoMedio, falhas, ultima }));

    if (aba === "painel") {
      await montarTelaDoPlugin(plugin, automation);
    }
  } catch (error) {
    content.replaceChildren(emptyState("Não consegui abrir este plugin", error.message,
      { rotulo: "Tentar de novo", ir: () => abrirPlugin(pluginId, aba, automationId) }));
  }
}

/**
 * Formulário dos campos de configuração declarados pelo plugin (settings do plugin.yml).
 * Senhas nunca voltam do servidor: o campo mostra só se já existe uma no cofre.
 */
async function carregarConfiguracoesPlugin(plugin, alvo) {
  let dados;
  try {
    dados = await api(`/api/plugins/${encodeURIComponent(plugin.id)}/settings`);
  } catch (error) {
    alvo.replaceChildren(emptyState("Não consegui carregar as configurações", error.message,
      { rotulo: "Tentar de novo", ir: () => carregarConfiguracoesPlugin(plugin, alvo) }));
    return;
  }
  const entradas = new Map();
  const grupos = new Map();
  for (const campo of dados.fields) {
    const grupo = campo.group || "Configurações";
    if (!grupos.has(grupo)) grupos.set(grupo, []);
    let entrada;
    if (campo.type === "select") {
      entrada = h("select", { name: campo.key },
        campo.options.map((op) => h("option", { value: op.value, selected: op.value === campo.value }, op.label)));
    } else {
      entrada = h("input", {
        name: campo.key,
        type: campo.type === "password" ? "password" : campo.type === "number" ? "number" : "text",
        autocomplete: campo.type === "password" ? "new-password" : "off",
        placeholder: campo.type === "password" ? (campo.defined ? "deixe em branco para manter a atual" : "digite a senha") : "",
        inputmode: campo.type === "number" ? "numeric" : campo.type === "email" ? "email" : null,
      });
      if (campo.type !== "password") entrada.value = campo.value || "";
      // e-mail: tira espaços e deixa minúsculo ao sair do campo (colar de outro lugar traz sujeira)
      if (campo.type === "email") {
        entrada.addEventListener("blur", () => { entrada.value = entrada.value.trim().toLowerCase(); });
      }
    }
    entradas.set(campo.key, entrada);
    grupos.get(grupo).push(h("label", { class: "field" },
      h("span", { class: "field-label" }, campo.label + (campo.required ? " *" : "")),
      entrada,
      campo.type === "password"
        ? h("span", { class: "muted small" }, campo.defined ? "Já está guardada com segurança no SIA." : "Ainda não foi informada.")
        : null,
      campo.help ? h("span", { class: "muted small" }, campo.help) : null));
  }
  const feedback = h("p", { class: "feedback" });
  feedback.setAttribute("aria-live", "polite");
  const salvar = h("button", { class: "btn btn-sm btn-primary", type: "button" }, "Salvar configurações");
  salvar.addEventListener("click", async () => {
    const values = {};
    entradas.forEach((entrada, chave) => { values[chave] = String(entrada.value).trim(); });
    // prevenção: e-mail sem @ nunca vai funcionar, avisa antes de salvar
    const emailRuim = [...entradas.entries()].find(([, entrada]) =>
      entrada.getAttribute("inputmode") === "email" && entrada.value.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(entrada.value.trim()));
    if (emailRuim) {
      feedback.className = "feedback err";
      feedback.textContent = "Esse e-mail parece incompleto. Confira se tem @ e o domínio (ex.: nome@empresa.com.br).";
      emailRuim[1].focus();
      return;
    }
    salvar.disabled = true;
    salvar.classList.add("ocupado");
    feedback.className = "feedback";
    feedback.textContent = "Salvando…";
    try {
      const r = await api(`/api/plugins/${encodeURIComponent(plugin.id)}/settings`, { method: "POST", body: { values } });
      feedback.className = "feedback ok";
      feedback.textContent = r.secretsPersisted === false
        ? "Salvo. Mas a senha só vale até o SIA ser reiniciado: o Windows não deixou guardá-la."
        : "Pronto, configurações salvas.";
      toast("Configurações salvas.");
      carregarConfiguracoesPlugin(plugin, alvo);
    } catch (error) {
      feedback.className = "feedback err";
      feedback.textContent = error.message;
      salvar.disabled = false;
      salvar.classList.remove("ocupado");
    }
  });
  alvo.replaceChildren(
    h("h3", { class: "title" }, "Configurações do plugin"),
    h("p", { class: "muted small", style: "margin-top: 2px" }, "O que o plugin precisa para trabalhar. Senhas ficam guardadas no SIA e nunca aparecem de volta aqui."),
    ...[...grupos.entries()].map(([titulo, campos]) =>
      h("div", { style: "margin-top: 16px" },
        h("p", { class: "eyebrow" }, titulo),
        h("div", { class: "form-grid", style: "margin-top: 8px" }, campos))),
    h("div", { class: "row", style: "justify-content: flex-end; margin-top: 18px; gap: 10px; align-items: center" },
      feedback, salvar));
}

/** Monta o conteúdo da aba escolhida. */
function corpoDaAba(plugin, aba, dados) {
  const { minhasAutomacoes, meusRuns, taxa, tempoMedio, falhas, ultima } = dados;

  if (aba === "painel") {
    return h("section", { class: "plugin-screen-wrap" },
      h("div", { class: "plugin-screen-head" },
        h("span", { class: "eyebrow" }, `${plugin.name} · v${plugin.version}`),
        h("button", {
          class: "btn btn-sm",
          type: "button",
          onclick: () => abrirPlugin(plugin.id, "visao"),
        }, "Fechar a tela")),
      h("div", { class: "plugin-screen" },
        h("iframe", {
          id: "panel-frame",
          class: "panel-frame",
          sandbox: "allow-scripts allow-forms",
          title: `Tela do plugin ${plugin.name}`,
        })));
  }

  if (aba === "operacoes") {
    return h("section", { class: "card" },
      h("h3", { class: "title" }, "Rotinas deste plugin"),
      h("p", { class: "muted small", style: "margin-top: 2px" }, "Cada rotina abre a tela do plugin, onde você escolhe o que executar."),
      minhasAutomacoes.length
        ? h("div", {},
            minhasAutomacoes.map((automation) =>
              h("div", { class: "op-card" },
                h("div", {},
                  h("strong", {}, automation.name || automation.id),
                  h("span", { class: "muted" }, automation.description || automation.id)),
                h("button", {
                  class: "btn btn-sm",
                  type: "button",
                  disabled: plugin.state !== "ENABLED",
                  onclick: () => abrirPlugin(plugin.id, "painel", String(automation.id)),
                }, "Abrir"))))
        : emptyState("Este plugin não tem rotinas", "Ele pode servir de apoio a outros plugins."));
  }

  if (aba === "configuracoes") {
    const metadados = h("section", { class: "card" },
      h("h3", { class: "title" }, "Sobre o plugin"),
      h("dl", { class: "kv", style: "margin-top: 14px" },
        dt("Nome"), dd(plugin.name),
        dt("Identificador"), dd(plugin.id),
        dt("Versão"), dd(plugin.version),
        dt("Situação"), dd(plugin.state === "ENABLED" ? "ligado" : "desligado"),
        dt("Rotinas"), dd(String(minhasAutomacoes.length))),
      h("div", { class: "row", style: "justify-content: flex-end; margin-top: 18px; gap: 10px" },
        h("button", {
          class: "btn btn-sm",
          type: "button",
          onclick: async () => {
            await pluginAction(plugin, plugin.state === "ENABLED" ? "disable" : "enable");
            abrirPlugin(plugin.id, "configuracoes");
          },
        }, plugin.state === "ENABLED" ? "Desligar" : "Ligar"),
        h("button", {
          class: "btn btn-sm btn-danger",
          type: "button",
          onclick: async () => {
            if (await removePlugin(plugin)) navigate("plugins");
          },
        }, "Remover plugin")));
    if (!plugin.hasSettings) return metadados;
    const formulario = h("section", { class: "card", style: "margin-bottom: 16px" },
      h("p", { class: "muted" }, "Carregando configurações…"));
    carregarConfiguracoesPlugin(plugin, formulario);
    return h("div", {}, formulario, metadados);
  }

  if (aba === "logs") {
    return h("section", { class: "card" },
      h("div", { class: "card-head" },
        h("div", {},
          h("h3", { class: "title" }, "Execuções deste plugin"),
          h("p", { class: "muted small", style: "margin-top: 2px" }, "As 10 mais recentes. Abra uma para ver o log completo.")),
        h("button", { class: "btn btn-sm", type: "button", onclick: () => navigate("historico") }, "Ver histórico completo")),
      meusRuns.length ? runsTable(meusRuns.slice(0, 10)) : emptyState("Nenhuma execução ainda", "Quando este plugin rodar, o registro aparece aqui."));
  }

  /* visao geral (padrão) */
  const valorTaxa = taxa === null ? "—" : `${taxa}%`;
  const avaliadas = meusRuns.filter((run) => TERMINAL.has(String(run.status))).length;
  // com poucas execuções, uma falha derruba a porcentagem: não dá para julgar ainda
  const estado = taxa === null ? "ainda sem execuções"
    : avaliadas < 5 ? `poucas execuções para avaliar (${avaliadas})`
    : taxa >= 90 ? "Funcionando bem" : taxa >= 70 ? "Vale ficar de olho" : "Falhando bastante";
  const podeExecutar = plugin.state === "ENABLED" && minhasAutomacoes.length > 0;

  return h("div", { class: "plugin-grid" },
    h("div", {},
      h("section", { class: "mint-hero" },
        h("p", { class: "eyebrow" }, h("span", { class: "status-dot", "aria-hidden": "true" }), podeExecutar ? "Ligado" : "Desligado"),
        h("h3", {}, podeExecutar ? "Pronto para usar." : "Este plugin está desligado."),
        h("p", {},
          podeExecutar
            ? "Abra a tela, escolha o que executar e acompanhe o resultado ali mesmo."
            : "Ligue o plugin em Configurações para voltar a usar as rotinas dele."),
        h("div", { class: "mint-orb", "aria-hidden": "true" }, icone(ICONE_PLUGIN))),
      h("section", { class: "card", style: "margin-top: 16px" },
        h("div", { class: "card-head" },
          h("div", {},
            h("div", { class: "eyebrow" }, "Rotina principal"),
            h("h3", { class: "title", style: "margin-top: 6px" }, minhasAutomacoes[0] ? (minhasAutomacoes[0].name || minhasAutomacoes[0].id) : "Nenhuma")),
          h("span", { class: "faint small" }, ultima && ultima.startedAt ? `última vez ${tempoAtras(ultima.startedAt)}` : "ainda não foi executada")),
        minhasAutomacoes.length
          ? h("div", { class: "row", style: "justify-content: flex-end" },
              h("button", {
                class: "btn btn-sm btn-primary",
                type: "button",
                disabled: plugin.state !== "ENABLED",
                onclick: () => abrirPlugin(plugin.id, "painel", String(minhasAutomacoes[0].id)),
              }, "Abrir a tela"))
          : null)),
    h("section", { class: "card" },
      h("p", { class: "eyebrow" }, "Resumo"),
      h("h3", { class: "title", style: "margin-top: 6px" }, "Quanto tem dado certo"),
      h("div", { style: "margin-top: 14px" },
        h("span", { class: "health-value" }, valorTaxa.replace("%", ""),
          valorTaxa === "—" ? null : h("small", {}, "%")),
        h("span", { class: "health-state" }, estado)),
      h("div", { class: "progress", role: "progressbar", "aria-label": "Execuções que deram certo",
        "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(taxa === null ? 0 : taxa) },
        h("span", { style: `width: ${taxa === null ? 0 : taxa}%` })),
      h("div", { class: "mini-stats" },
        h("div", {}, h("span", {}, "Execuções"), h("strong", {}, String(meusRuns.length))),
        h("div", {}, h("span", {}, "Tempo médio"), h("strong", {}, tempoMedio)),
        h("div", {}, h("span", {}, "Falharam"), h("strong", {}, String(falhas.length))))));
}
