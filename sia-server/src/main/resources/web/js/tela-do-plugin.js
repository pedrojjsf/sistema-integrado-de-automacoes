/* SIA Console — Tela propria do plugin (iframe isolado) e conversa com ela.
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

/**
 * Tela do plugin em pagina cheia: o console entrega a area e o plugin desenha o proprio painel.
 * A troca continua por postMessage (sia:init / sia:execute / sia:result) — nada de pop-up.
 *
 * @param {PluginInfo} plugin
 * @param {Automation | null} automation
 */
async function montarTelaDoPlugin(plugin, automation) {
  const frame = /** @type {HTMLIFrameElement | null} */ ($("#panel-frame"));
  if (!frame) return;
  state.panel = { plugin, frame, automation };
  document.body.style.overflow = "";

  // quem decide e o manifesto: area (preenche e rola por dentro) ou content (cresce, pagina rola)
  const modo = plugin.ui && plugin.ui.fit === "area" ? "area" : "content";
  const tela = $(".plugin-screen");
  if (tela) tela.dataset.modo = modo;
  window.scrollTo({ top: 0 });
  ajustarAlturaDaTela();

  // o painel recebe todas as automacoes do plugin para montar a propria tela
  let automations = [];
  try {
    const all = /** @type {Automation[]} */ (await api("/api/automations"));
    automations = (all || []).filter((candidate) => plugin.automations.includes(String(candidate.id)));
  } catch {
    automations = automation ? [automation] : [];
  }

  const pedida = state.agendaParaPainel;
  state.agendaParaPainel = null;
  const agendaParaEstePainel = pedida && plugin.automations.includes(pedida.automation) ? pedida : null;
  frame.onload = () => {
    ajustarAlturaDaTela();
    sendToPanel({
      type: "sia:init",
      plugin: { id: plugin.id, name: plugin.name, version: plugin.version },
      fit: modo,
      automation,
      automations,
      // o painel fala com a ponte do plugin pelo console (vale de qualquer PC da rede)
      bridge: Boolean(plugin.ui && plugin.ui.bridge),
      // console aberto no proprio computador do SIA: o explorador do Windows aparece para quem clicou
      local: ["127.0.0.1", "localhost", "[::1]", "::1"].includes(location.hostname),
      // aberto por "Ajustar os dados no painel": o painel se preenche com a agenda e, ao
      // agendar de novo, atualiza esta mesma agenda
      agenda: agendaParaEstePainel,
    });
  };
  frame.src = `/api/plugins/${encodeURIComponent(plugin.id)}/ui/${plugin.ui.entry}`;
}

/**
 * Modo area: o painel sempre preenche a tela e a pagina nunca rola (a barra e a do painel).
 * Modo content: o painel cresce com o conteudo e a pagina rola. Nada de meia-medida.
 */
function ajustarAlturaDaTela() {
  const tela = $(".plugin-screen");
  if (!tela) return;
  if (tela.dataset.modo === "content") {
    if (!tela.dataset.alturaFixa) tela.style.height = "480px";
    document.body.classList.remove("painel-cheio");
    return;
  }
  // area (padrao): trava a pagina e deixa o flex preencher a altura disponivel
  tela.style.height = "";
  document.body.classList.add("painel-cheio");
}

/** O plugin informou a altura (modo content): a partir daqui quem rola e a pagina. */
function usarAlturaDoConteudo(altura) {
  const tela = $(".plugin-screen");
  if (!tela || tela.dataset.modo !== "content") return;
  tela.dataset.alturaFixa = "1";
  // A moldura tem borda (box-sizing: border-box): sem somar a borda, o iframe ficava 1-2px
  // menor que o conteudo e aparecia uma barra interna, alem da barra da pagina.
  const bordas = tela.offsetHeight - tela.clientHeight;
  const nova = Math.max(320, Math.ceil(altura) + bordas) + "px";
  document.body.classList.remove("painel-cheio");
  if (tela.style.height === nova) return; // nada mudou: nao pede nova conferencia (evita vaivem)
  tela.style.height = nova;
  sendToPanel({ type: "sia:fit" });
}

function liberarTelaCheia() {
  document.body.classList.remove("painel-cheio");
}

/**
 * O painel montou uma consulta e pediu "Agendar": abre o editor de agenda já preenchido. Só
 * texto simples passa; o resumo é o que a pessoa vai ler na lista de agendas.
 */
function receberAgendaDoPainel(panel, message) {
  const automation = String(message.automation || (panel.automation && panel.automation.id) || "");
  if (!automation || !panel.plugin || !(panel.plugin.automations || []).includes(automation)) {
    toast("O painel pediu para agendar uma rotina que não é dele.", "error");
    return;
  }
  /** @type {Record<string, string>} */
  const params = {};
  for (const [k, v] of Object.entries(message.params || {})) {
    if (v !== null && v !== undefined && typeof v !== "object") params[k] = String(v);
  }
  const summary = (Array.isArray(message.summary) ? message.summary : [])
    .filter((item) => item && item.label)
    .slice(0, 30)
    .map((item) => ({ label: String(item.label), value: String(item.value ?? "") }));
  state.agendaRascunho = {
    automation, params, summary,
    name: String(message.name || ""),
    replace: message.replace ? String(message.replace) : null,
  };
  navigate("agendas");
}

function sendToPanel(message) {
  const frame = state.panel && state.panel.frame;
  if (frame && frame.contentWindow) frame.contentWindow.postMessage(message, "*");
}

async function runFromPanel(automationId, params) {
  const automation = automationId || (state.panel && state.panel.automation && state.panel.automation.id);
  if (!automation) {
    sendToPanel({ type: "sia:result", status: "FAILURE", errorCode: "AUTOMATION_UNDEFINED", message: "Escolha qual rotina executar." });
    return;
  }
  try {
    sendToPanel({ type: "sia:started", automation });
    // wait=true devolve as saídas em memória para o painel exibir (o histórico guarda só chaves)
    const result = await runAndWait({ automation, params: params || {} });
    sendToPanel({
      type: "sia:result",
      automation,
      runId: result.runId,
      status: result.status,
      errorCode: result.errorCode,
      message: result.message || EXPLAIN[result.errorCode] || "",
      outputs: result.outputs || {},
      durationMillis: result.durationMillis,
    });
    loadConnection();
  } catch (error) {
    sendToPanel({ type: "sia:result", automation, status: "FAILURE", message: error.message });
  }
}

async function waitRun(runId) {
  for (let attempt = 0; attempt < 600; attempt++) {
    const run = await api(`/api/runs/${runId}`);
    if (TERMINAL.has(run.status)) return run;
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  throw new Error("a execução não terminou no tempo esperado");
}

/** Chamada do painel a ponte do plugin, repassada pelo SIA com a chave de quem esta logado. */
async function chamarPonte(panel, message) {
  const responder = (dados) => {
    if (panel.frame && panel.frame.contentWindow) {
      panel.frame.contentWindow.postMessage({ type: "sia:bridge-result", id: message.id, ...dados }, "*");
    }
  };
  const rota = String(message.path || "").replace(/^\/+/, "");
  if (!panel.plugin || !rota || rota.includes("..")) {
    responder({ status: 400, body: JSON.stringify({ ok: false, mensagem: "rota invalida" }) });
    return;
  }
  /** @type {Record<string, string>} */
  const headers = {};
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const metodo = message.method === "POST" ? "POST" : "GET";
  if (metodo === "POST") headers["Content-Type"] = "application/json";
  try {
    const resposta = await fetch(`/api/plugins/${encodeURIComponent(panel.plugin.id)}/bridge/${rota}`, {
      method: metodo,
      headers,
      body: metodo === "POST" ? (typeof message.body === "string" ? message.body : JSON.stringify(message.body ?? {})) : undefined,
    });
    responder({ status: resposta.status, body: await resposta.text() });
  } catch (error) {
    responder({ status: 0, erro: String((error && error.message) || error) });
  }
}

window.addEventListener("message", (event) => {
  const panel = state.panel;
  if (!panel || !panel.frame || event.source !== panel.frame.contentWindow) return;
  const message = event.data || {};
  switch (message.type) {
    case "sia:execute":
      runFromPanel(message.automation, message.params);
      break;
    case "sia:log":
      break; // o log oficial é o do Core
    case "sia:height":
      // o painel informa a altura do proprio conteudo (via /panel-client.js); a pagina rola
      if (typeof message.height === "number" && message.height > 0) {
        usarAlturaDoConteudo(message.height);
      }
      break;
    case "sia:bridge":
      chamarPonte(panel, message);
      break;
    case "sia:schedule":
      receberAgendaDoPainel(panel, message);
      break;
    case "sia:close":
      // a tela vive numa aba da pagina do plugin: fechar = voltar para a visao geral
      if (panel.plugin) abrirPlugin(panel.plugin.id, "visao");
      break;
    default:
      break;
  }
});
