/* SIA Console — Fluxos.
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

async function renderWorkflows() {
  const content = $("#content");
  content.replaceChildren(skeleton(3));
  try {
    const [names, runs] = await Promise.all([api("/api/workflows"), api("/api/workflows/runs?limit=10")]);
    content.replaceChildren(
      h("div", { class: "card" },
        h("h3", { class: "title" }, "Fluxos disponíveis"),
        h("p", { class: "muted small", style: "margin-top: 2px" }, "Cada fluxo roda várias rotinas em sequência. Se uma etapa falha, as seguintes esperam."),
        names.length === 0
          ? emptyState("Nenhum fluxo criado ainda", "Fluxos são montados por quem cuida do SIA, na pasta workflows.")
          : h("div", { class: "lista" }, names.map((name) =>
              h("div", { class: "lista-item" },
                h("div", {},
                  h("div", { class: "title", style: "font-size: 14.5px" }, name),
                  h("div", { class: "card-meta mono" }, `workflows/${name}.yml`)),
                h("button", { class: "btn btn-sm", type: "button", onclick: () => runWorkflow(name) }, "Executar")))),
      ),
      h("div", { class: "card" },
        h("h3", { class: "title" }, "Fluxos executados"),
        runs.length === 0
          ? emptyState("Nenhum fluxo executado ainda", "Quando um fluxo rodar, você vê aqui como foi cada etapa.")
          : h("table", { class: "table", style: "margin-top:12px" },
              h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Fluxo"), h("th", { scope: "col" }, "Resultado"), h("th", { scope: "col" }, "Etapas"))),
              h("tbody", {}, runs.map((run) =>
                h("tr", {},
                  h("td", { class: "mono" }, String(run.name || "—")),
                  h("td", {}, statusPill(run.status || "—")),
                  h("td", { class: "muted" },
                    Object.entries(run.nodes || {}).map(([id, status]) => `${id}: ${(STATUS[status] || [])[1] || status}`).join(" · ") || "—")))))),
    );
  } catch (error) {
    content.replaceChildren(emptyState("Não consegui carregar os fluxos", error.message,
      { rotulo: "Tentar de novo", ir: () => navigate("workflows") }));
  }
}

async function runWorkflow(name) {
  try {
    const run = await postWorkflowRun(name, { inputs: {} });
    toast(`O fluxo ${name} começou.`);
    openDrawer({
      eyebrow: "Fluxo",
      title: name,
      body: h("div", { class: "stack" },
        h("div", { class: "row" }, statusPill(String(run.status))),
        h("dl", { class: "kv" }, Object.entries(run.nodes || {}).flatMap(([id, status]) =>
          [h("dt", {}, id), h("dd", {}, statusPill(String(status)))])),
        h("p", { class: "faint small" }, h("span", {}, "Código "), h("span", { class: "mono" }, String(run.id)))),
      foot: h("button", { class: "btn", type: "button", "data-close": "drawer" }, "Fechar"),
    });
    renderWorkflows();
  } catch (error) {
    toast(error.message, "error");
  }
}
