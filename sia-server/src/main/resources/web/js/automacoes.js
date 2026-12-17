/* SIA Console — Lista de rotinas.
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

async function renderAutomacoes() {
  const content = $("#content");
  content.replaceChildren(skeleton(2));
  try {
    const [plugins, runs] = /** @type {[PluginInfo[], Run[]]} */ (
      await Promise.all([api("/api/plugins"), api("/api/runs?limit=30")])
    );
    const comOperacoes = (plugins || []).filter((plugin) => (plugin.automations || []).length > 0);
    if (comOperacoes.length === 0) {
      content.replaceChildren(emptyState("Ainda não há rotinas por aqui",
        "As rotinas vêm dos plugins. Instale ou ligue um plugin para começar.",
        { rotulo: "Ir para Plugins", ir: () => navigate("plugins") }));
      return;
    }

    // ultima execucao por plugin, para o cartao mostrar algo util
    const ultima = new Map();
    for (const run of runs || []) {
      const alvo = String(run.automation || "");
      const dono = (plugins || []).find((plugin) => (plugin.automations || []).includes(alvo));
      if (dono && !ultima.has(dono.id)) ultima.set(dono.id, run);
    }

    content.replaceChildren(
      h("div", { class: "card-grid" },
        comOperacoes.map((plugin) => pluginCard(plugin, ultima.get(plugin.id)))),
    );
  } catch (error) {
    content.replaceChildren(emptyState("Não consegui carregar as rotinas", error.message,
      { rotulo: "Tentar de novo", ir: () => navigate("automacoes") }));
  }
}

/**
 * Um cartão por plugin. O cartão inteiro abre o painel; as operações ficam dentro dele.
 *
 * @param {PluginInfo} plugin
 * @param {Run | undefined} ultima
 */
function pluginCard(plugin, ultima) {
  const disabled = plugin.state !== "ENABLED";
  const operations = plugin.automations || [];
  const partes = operations.map((id) => id.split(".").pop());

  const abrir = () => {
    if (!disabled) abrirPlugin(plugin.id);
  };

  return h("article", {
    class: "card plugin-card" + (disabled ? " is-off" : ""),
    role: "button",
    tabindex: disabled ? "-1" : "0",
    "aria-label": disabled ? `${plugin.name} (desligado)` : `Abrir a tela de ${plugin.name}`,
    "aria-disabled": disabled ? "true" : null,
    onclick: abrir,
    onkeydown: (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        abrir();
      }
    },
  },
    h("div", { class: "card-head" },
      h("div", { style: "min-width: 0" },
        h("h3", { class: "title" }, plugin.name),
        h("p", { class: "card-meta mono" }, `${plugin.id} · v${plugin.version}`)),
      h("span", { class: "card-count" }, `${operations.length} ${operations.length > 1 ? "rotinas" : "rotina"}`)),
    h("p", { class: "muted small", style: "margin-top: 10px" }, plugin.description || "Este plugin não tem descrição."),
    h("p", { class: "card-ops" }, partes.join(" · ")),
    h("div", { class: "card-foot" },
      ultima
        ? h("span", { class: "row", style: "gap: 6px" },
            statusPill(ultima.status),
            h("span", { class: "faint small" }, dateTime(ultima.startedAt)))
        : h("span", { class: "faint small" }, disabled ? "desligado" : "ainda não foi executado"),
      h("span", { class: "link-btn" }, disabled ? "Ligue em Plugins" : "Abrir a tela →")));
}
