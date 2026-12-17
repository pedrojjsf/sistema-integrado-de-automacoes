/* SIA Console — Historico de execucoes.
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

async function renderHistorico() {
  const content = $("#content");
  content.replaceChildren(skeleton(3));
  try {
    const runs = /** @type {Run[]} */ (await api("/api/runs?limit=80"));
    state.historicoRuns = runs || [];
    marcarHistoricoVisto();
    atualizarBadgeDeFalhas(state.historicoRuns);
    desenharHistorico();
  } catch (error) {
    content.replaceChildren(emptyState("Não consegui carregar o histórico", error.message,
      { rotulo: "Tentar de novo", ir: () => navigate("historico") }));
  }
}

/** Aplica busca/filtros sobre as execuções já carregadas (sem bater na API a cada tecla). */
function filtrarRuns(runs, filtro) {
  const texto = semAcento((filtro.busca || "").trim());
  const agora = Date.now();
  const janela = { HOJE: 24 * 3600e3, "7D": 7 * 24 * 3600e3, "30D": 30 * 24 * 3600e3 }[filtro.periodo];
  return runs.filter((run) => {
    if (filtro.status !== "TODOS" && run.status !== filtro.status) return false;
    if (janela && run.startedAt && agora - new Date(run.startedAt).getTime() > janela) return false;
    if (!texto) return true;
    const rotulo = (STATUS[run.status] || [])[1] || "";
    const alvo = semAcento(`${run.automation || ""} ${run.plugin || ""} ${origemDaExecucao(run)} ${run.id || ""} ${rotulo}`);
    // cada palavra precisa aparecer, em qualquer ordem: "falhou ecac" funciona
    return texto.split(/\s+/).every((parte) => alvo.includes(parte));
  });
}

function desenharHistorico() {
  const content = $("#content");
  const filtro = state.historicoFiltro;
  const todos = state.historicoRuns;
  const visiveis = filtrarRuns(todos, filtro);

  /** @type {Record<string, string>} */
  const params = {};
  if (filtro.busca) params.busca = filtro.busca;
  if (filtro.status !== "TODOS") params.status = filtro.status;
  if (filtro.periodo !== "TODOS") params.periodo = filtro.periodo;
  const hash = `#/historico${Object.keys(params).length ? "?" + new URLSearchParams(params).toString() : ""}`;
  if (location.hash !== hash) history.replaceState(null, "", hash);

  const busca = h("input", {
    type: "text",
    placeholder: "Buscar rotina, pessoa, resultado ou código",
    title: "Atalho: tecla /",
    "aria-label": "Buscar execuções",
    autocomplete: "off",
    value: filtro.busca,
    oninput: (event) => {
      filtro.busca = event.target.value;
      desenharHistorico();
      const input = $("#content .toolbar input");
      if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    },
  });

  const status = h("select", {
    "aria-label": "Filtrar por status",
    onchange: (event) => { filtro.status = event.target.value; desenharHistorico(); },
  }, ["TODOS", "SUCCESS", "FAILURE", "RUNNING", "CANCELLED", "SKIPPED"].map((valor) =>
    h("option", { value: valor, selected: filtro.status === valor }, valor === "TODOS" ? "Qualquer resultado" : STATUS[valor][1])));

  const periodo = h("select", {
    "aria-label": "Filtrar por período",
    onchange: (event) => { filtro.periodo = event.target.value; desenharHistorico(); },
  }, [["TODOS", "Qualquer data"], ["HOJE", "Últimas 24 horas"], ["7D", "Últimos 7 dias"], ["30D", "Últimos 30 dias"]]
      .map(([valor, rotulo]) => h("option", { value: valor, selected: filtro.periodo === valor }, rotulo)));

  const temFiltro = filtro.busca || filtro.status !== "TODOS" || filtro.periodo !== "TODOS";

  content.replaceChildren(
    h("div", { class: "card", style: "padding: 0; overflow: hidden" },
      h("div", { class: "toolbar" },
        h("div", { class: "search" }, busca),
        status,
        periodo,
        temFiltro ? h("button", {
          class: "link-btn limpar",
          type: "button",
          onclick: () => { state.historicoFiltro = { busca: "", status: "TODOS", periodo: "TODOS" }; desenharHistorico(); },
        }, "Limpar filtros") : null,
        h("span", { class: "contador", "aria-live": "polite" },
          temFiltro ? `${visiveis.length} de ${todos.length}` : `${todos.length} ${todos.length === 1 ? "execução" : "execuções"}`)),
      visiveis.length === 0
        ? h("div", { style: "padding: 16px" }, temFiltro
            ? emptyState("Nada encontrado com esses filtros", "Tente outra palavra ou um período maior.",
                { rotulo: "Limpar filtros", ir: () => { state.historicoFiltro = { busca: "", status: "TODOS", periodo: "TODOS" }; desenharHistorico(); } })
            : emptyState("Nenhuma execução ainda", "Tudo o que o SIA executar fica registrado aqui, com o resultado e o log.",
                { rotulo: "Escolher uma rotina", ir: () => navigate("automacoes") }))
        : runsTable(visiveis)),
  );
}

async function openRun(runId, origem) {
  openDrawer({ eyebrow: "Execução", title: "Carregando…", body: skeleton(3), foot: null, origem });
  try {
    const [run, logs] = await Promise.all([api(`/api/runs/${runId}`), api(`/api/runs/${runId}/logs`)]);
    const body = h("div", { class: "stack" },
      h("div", { class: "row" }, statusPill(run.status), h("span", { class: "faint" }, dateTime(run.startedAt)),
        h("span", { class: "faint" }, duration(run))),
      run.message || run.errorCode ? h("div", { class: "card", style: "background:var(--surface)" },
        h("p", { class: "field-label" }, run.status === "FAILURE" ? "O que aconteceu" : "Resultado"),
        h("p", {}, explainRun(run))) : null,
      h("dl", { class: "kv" },
        dt("Rotina"), dd(run.automation),
        dt("Plugin"), dd(run.plugin),
        dt("Quem executou"), dd(origemDaExecucao(run)),
        dt("Informações usadas"), dd(run.params && run.params.length ? run.params.join(", ") : "nenhuma"),
        dt("O que gerou"), dd(run.outputs && run.outputs.length ? run.outputs.join(", ") : "nada registrado"),
        dt("Código"), dd(h("span", { class: "mono" }, String(run.id)))),
      h("div", {}, h("p", { class: "field-label", style: "margin-bottom:8px" }, "Log"),
        (logs || []).length
          ? h("div", { class: "log", tabindex: "0", "aria-label": "Log da execução" }, (logs || []).join("\n"))
          : h("p", { class: "muted small" }, "Esta execução não registrou mensagens.")));
    const foot = h("div", { class: "row", style: "justify-content:space-between;width:100%" },
      h("div", { class: "row", style: "gap: 8px" },
        h("button", {
          class: "btn btn-sm",
          type: "button",
          title: "Abre a tela do plugin nesta rotina",
          onclick: () => repetirExecucao(run),
        }, "Executar de novo"),
        h("button", {
          class: "btn btn-sm btn-ghost",
          type: "button",
          onclick: () => copiar(String(run.id), "Código da execução"),
        }, "Copiar código"),
        h("button", {
          class: "btn btn-sm btn-ghost",
          type: "button",
          onclick: () => copiar((logs || []).join("\n"), "Log"),
        }, "Copiar log")),
      h("div", { class: "row", style: "gap: 8px" },
        run.status === "RUNNING"
          ? h("button", { class: "btn btn-danger btn-sm", type: "button", onclick: () => cancelRun(runId) }, "Interromper execução")
          : null,
        h("button", { class: "btn btn-sm", type: "button", "data-close": "drawer" }, "Fechar")));
    openDrawer({ eyebrow: "Execução", title: run.automation, body, foot });
  } catch (error) {
    toast(error.message, "error");
    closeDrawer();
  }
}

const dt = (label) => h("dt", {}, label);
const dd = (value) => h("dd", {}, value || "—");

async function cancelRun(runId) {
  const ok = await confirmar({
    titulo: "Interromper esta execução?",
    texto: "O que já foi feito até aqui fica salvo, mas a rotina não termina. Dá para executar de novo depois.",
    sim: "Interromper",
    nao: "Deixar rodando",
    perigo: true,
  });
  if (!ok) return;
  try {
    // a rota é POST /cancel (antes chamava DELETE, que o SIA não tem, e nada acontecia)
    await api(`/api/runs/${runId}/cancel`, { method: "POST" });
    toast("Pedido enviado. A execução para em instantes.");
    closeDrawer();
    navigate(state.view);
  } catch (error) {
    toast(error.message, "error");
  }
}

/** Copia para a área de transferência e confirma no toast. */
async function copiar(texto, rotulo) {
  try {
    await navigator.clipboard.writeText(texto || "");
    toast(`${rotulo} copiado.`);
  } catch {
    toast("O navegador não deixou copiar. Selecione o texto e use Ctrl+C.", "error");
  }
}

/** Reabre o painel do plugin na mesma automação, para repetir sem digitar tudo de novo. */
async function repetirExecucao(run) {
  try {
    const [plugins, automations] = /** @type {[PluginInfo[], Automation[]]} */ (
      await Promise.all([api("/api/plugins"), api("/api/automations")])
    );
    const plugin = (plugins || []).find((item) => (item.automations || []).includes(run.automation));
    const automation = (automations || []).find((item) => item.id === run.automation);
    if (!plugin || !automation) {
      toast("Essa rotina não está mais disponível. O plugin pode ter sido removido.", "error");
      return;
    }
    closeDrawer();
    await abrirPlugin(plugin.id, "painel", String(automation.id));
  } catch (error) {
    toast(error.message, "error");
  }
}
