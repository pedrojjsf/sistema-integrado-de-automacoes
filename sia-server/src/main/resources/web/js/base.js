/* SIA Console — Base do console: tipos do contrato, estado, chamadas a API e utilidades de tela.
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

const TOKEN_KEY = "sia.token";
const CHAVE_VISTO = "sia.historico.visto";
const TERMINAL = new Set(["SUCCESS", "FAILURE", "SKIPPED", "CANCELLED"]);

/**
 * Tipos do contrato, gerados de openapi.yaml em types/api.d.ts (globais entre os scripts;
 * `PluginInfo` porque `Plugin` ja existe no DOM).
 * @typedef {import("@tipos/api").Health} Health
 * @typedef {import("@tipos/api").Plugin} PluginInfo
 * @typedef {import("@tipos/api").Automation} Automation
 * @typedef {import("@tipos/api").Run} Run
 * @typedef {import("@tipos/api").Schedule} Schedule
 * @typedef {import("@tipos/api").Trigger} Trigger
 * @typedef {import("@tipos/api").RunRequest} RunRequest
 * @typedef {import("@tipos/api").RunAccepted} RunAccepted
 * @typedef {import("@tipos/api").RunWaited} RunWaited
 * @typedef {import("@tipos/api").ScheduleRequest} ScheduleRequest
 * @typedef {import("@tipos/api").WorkflowRunRequest} WorkflowRunRequest
 */

/**
 * @type {{
 *   token: string,
 *   view: string,
 *   health: Health | null,
 *   timer: number,
 *   panel: null | { plugin: PluginInfo, frame: HTMLIFrameElement, automation: Automation | null },
 *   historicoRuns: Run[],
 *   historicoFiltro: { busca: string, status: string, periodo: string },
 *   recentFailures: number,
 *   agendaCatalogo: null | { automations: Automation[], workflows: any[], plugins: PluginInfo[] },
 *   agendaRascunho: null | { automation: string, params: Record<string, string>, summary: {label: string, value: string}[], name: string, replace: string | null },
 *   agendaParaPainel: null | { id: string, name: string, automation: string, params: Record<string, string> },
 *   agendaTimer: number
 * }}
 */
const state = {
  token: localStorage.getItem(TOKEN_KEY) || "",
  view: "painel",
  health: null,
  timer: 0,
  panel: null,
  historicoRuns: [],
  historicoFiltro: { busca: "", status: "TODOS", periodo: "TODOS" },
  recentFailures: 0,
  agendaCatalogo: null,
  agendaRascunho: null,
  agendaParaPainel: null,
  agendaTimer: 0,
};
let authMode = null;
let autoRefresh = 0;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "html") node.innerHTML = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "dataset") Object.assign(node.dataset, value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

/**
 * Chamada HTTP tipada pelo contrato. O `body` é sempre um payload declarado em
 * types/api.d.ts, para o `tsc` conferir os campos de entrada tambem.
 *
 * @template [T=any]
 * @param {string} path
 * @param {{ method?: string, body?: RunRequest | ScheduleRequest | WorkflowRunRequest | object, headers?: Record<string, string> }} [options]
 * @returns {Promise<T>}
 */
async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(path, {
      ...options,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new Error("Não consegui falar com o SIA. Confira se ele está aberto e se a rede está funcionando.");
  }
  if (response.status === 401 || response.status === 403) {
    // auth.mode=none nao tem login: 403 ali e permissao de papel, nao sessao
    if (response.status === 401 && authMode !== "none") {
      state.token = "";
      localStorage.removeItem(TOKEN_KEY);
      showLogin("Sua sessão terminou. Entre de novo com a chave de acesso.");
    }
    throw new Error(response.status === 401
      ? "Sua sessão terminou. Entre de novo com a chave de acesso."
      : "Sua chave de acesso não permite fazer isso. Peça a quem cuida do SIA.");
  }
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) throw new Error(mensagemDoServidor(response.status, data));
  return data;
}

/** Traduz a resposta de erro do daemon para algo que dá para agir. */
function mensagemDoServidor(status, data) {
  const bruto = String((data && (data.error || data.message || data.mensagem)) || "").trim();
  if (status >= 500 || bruto === "erro interno") {
    return "Algo deu errado do lado do SIA. Tente de novo em instantes; se continuar, veja o Histórico.";
  }
  if (bruto === "corpo da requisicao invalido" || bruto.startsWith("JSON invalido")) {
    return "Alguns dados não vieram no formato esperado. Revise os campos e tente de novo.";
  }
  if (bruto) return bruto.charAt(0).toUpperCase() + bruto.slice(1);
  return status === 404 ? "Não encontrei isso no SIA. Talvez tenha sido removido." : "Não deu certo desta vez. Tente de novo.";
}

/** @param {RunRequest} payload @returns {Promise<RunAccepted>} */
const submitRun = (payload) => api("/api/runs", { method: "POST", body: payload });

/** @param {RunRequest} payload @returns {Promise<RunWaited>} */
const runAndWait = (payload) => api("/api/runs?wait=true", { method: "POST", body: payload });

/** @param {ScheduleRequest} payload @returns {Promise<Schedule>} */
const postSchedule = (payload) => api("/api/schedules", { method: "POST", body: payload });

/**
 * @param {string} name
 * @param {WorkflowRunRequest} payload
 * @returns {Promise<import("@tipos/api").WorkflowRun>}
 */
const postWorkflowRun = (name, payload) =>
  api(`/api/workflows/${encodeURIComponent(name)}/runs`, { method: "POST", body: payload });

/**
 * Aviso curto no canto da tela. Com `acao`, mostra um botão (ex.: Desfazer) e fica mais tempo;
 * passar o mouse ou o foco segura o aviso na tela.
 * @param {string} message
 * @param {"info" | "error"} [kind]
 * @param {{ rotulo: string, executar: () => void, aoSumir?: () => void }} [acao]
 */
function toast(message, kind = "info", acao) {
  const node = $("#toast");
  const botao = /** @type {HTMLButtonElement} */ ($("#toast-action"));
  if (node._aoSumir) { const anterior = node._aoSumir; node._aoSumir = null; anterior(); }
  $("#toast-msg").textContent = message;
  node.className = `toast${kind === "error" ? " error" : ""}`;
  node.setAttribute("role", kind === "error" ? "alert" : "status");
  node.hidden = false;
  botao.hidden = !acao;
  botao.onclick = null;
  node._aoSumir = acao && acao.aoSumir ? acao.aoSumir : null;
  if (acao) {
    botao.textContent = acao.rotulo;
    botao.onclick = () => {
      node._aoSumir = null;
      esconder();
      acao.executar();
    };
  }
  const tempo = acao ? 7000 : kind === "error" ? 6500 : 4200;
  function esconder() {
    clearTimeout(node._timer);
    node.hidden = true;
    if (node._aoSumir) { const fim = node._aoSumir; node._aoSumir = null; fim(); }
  }
  const agendar = () => { clearTimeout(node._timer); node._timer = setTimeout(esconder, tempo); };
  node.onmouseenter = () => clearTimeout(node._timer);
  node.onmouseleave = agendar;
  node.onfocusin = () => clearTimeout(node._timer);
  node.onfocusout = agendar;
  agendar();
}

/** Se há uma ação esperando o "Desfazer" expirar, conclui agora (troca de tela, aba fechando). */
function concluirPendente() {
  const node = $("#toast");
  if (!node || !node._aoSumir) return;
  const fim = node._aoSumir;
  node._aoSumir = null;
  clearTimeout(node._timer);
  node.hidden = true;
  fim();
}
window.addEventListener("pagehide", concluirPendente);

/**
 * Confirmação dentro do SIA (no lugar do confirm() do navegador), com o nome da ação no botão.
 * @param {{ titulo: string, texto: string, sim: string, nao?: string, perigo?: boolean }} opcoes
 * @returns {Promise<boolean>}
 */
function confirmar({ titulo, texto, sim, nao = "Cancelar", perigo = false }) {
  const dialogo = /** @type {HTMLDialogElement} */ ($("#confirmacao"));
  $("#confirmacao-titulo").textContent = titulo;
  $("#confirmacao-texto").textContent = texto;
  const botaoSim = $("#confirmacao-sim");
  botaoSim.textContent = sim;
  botaoSim.className = "btn " + (perigo ? "btn-danger-solid" : "btn-primary");
  $("#confirmacao-nao").textContent = nao;
  dialogo.returnValue = "";
  return new Promise((resolve) => {
    dialogo.addEventListener("close", () => resolve(dialogo.returnValue === "sim"), { once: true });
    dialogo.showModal();
    /** @type {HTMLElement} */ ($("#confirmacao-nao")).focus(); // o padrão é o caminho seguro
  });
}

const dateTime = (iso) => (iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—");

/** Busca sem se importar com acento nem maiúscula: "simples nacional" acha "Simples Nacional". */
const semAcento = (texto) => String(texto || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/* icones em linha (16x16, traco 1.5, cor herdada) */
const ICONE_PULSO = '<path d="M2 8h3l2-4 3 8 2-4h2"/>';
const ICONE_PLUGIN = '<path d="M9.5 2.5v2h2.2a1.6 1.6 0 0 1 0 3.2H9.5V10a3.4 3.4 0 0 1-3.4 3.4H4.5v-2h1.6A1.4 1.4 0 0 0 7.5 10V7.7H5.3a1.6 1.6 0 0 1 0-3.2h2.2v-2z"/>';
const ICONE_CAMADAS = '<path d="M8 2 14 5.2 8 8.4 2 5.2z"/><path d="m2 8.4 6 3.2 6-3.2"/><path d="m2 11.6 6 3.2 6-3.2"/>';
const ICONE_VERIFICA = '<circle cx="8" cy="8" r="6.2"/><path d="m5.2 8.2 2 2 3.6-4"/>';
const ICONE_RELOGIO = '<circle cx="8" cy="8" r="6.2"/><path d="M8 4.6V8l2.4 1.6"/>';
const ICONE_RAIO = '<path d="M9.5 1.5 5 9h3.2l-1.7 5.5L11 7H7.8z"/>';
const ICONE_SETA = '<path d="M2.5 8h11M9 3.5 13.5 8 9 12.5"/>';

/** Cria um svg inline a partir do caminho interno. */
function icone(caminho) {
  const envelope = document.createElement("span");
  envelope.innerHTML =
    "<svg viewBox=\"0 0 16 16\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\" aria-hidden=\"true\">" +
    caminho +
    "</svg>";
  return /** @type {SVGElement} */ (envelope.firstElementChild);
}

/** "agora há pouco", "há 5 minutos", "há 3 horas", "ontem", "há 4 dias". */
function tempoAtras(iso) {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (min < 1) return "agora há pouco";
  if (min < 60) return min === 1 ? "há 1 minuto" : `há ${min} minutos`;
  const horas = Math.round(min / 60);
  if (horas < 24) return horas === 1 ? "há 1 hora" : `há ${horas} horas`;
  const dias = Math.round(horas / 24);
  if (dias === 1) return "ontem";
  return `há ${dias} dias`;
}
const shortId = (id) => (id ? `${id.slice(0, 8)}…` : "—");
const duration = (run) => {
  if (!run.startedAt) return "—";
  const end = run.finishedAt ? new Date(run.finishedAt).getTime() : Date.now();
  const ms = Math.max(0, end - new Date(run.startedAt).getTime());
  if (ms < 1000) return "menos de 1 s";
  if (ms < 60000) return `${Math.round(ms / 1000)} s`;
  const min = Math.floor(ms / 60000);
  const seg = Math.round((ms % 60000) / 1000);
  return seg ? `${min} min ${seg} s` : `${min} min`;
};

/** [classe, rótulo] por status — a tela fala português, o código continua em inglês. */
const STATUS = {
  SUCCESS: ["pill-success", "Concluída"],
  DONE: ["pill-success", "Concluída"], // etapa de fluxo
  PENDING: ["pill-neutral", "Esperando"], // etapa de fluxo
  RUNNING: ["pill-warning", "Rodando"],
  QUEUED: ["pill-neutral", "Na fila"],
  FAILURE: ["pill-danger", "Falhou"],
  FAILED: ["pill-danger", "Falhou"],
  TIMEOUT: ["pill-danger", "Tempo esgotado"],
  CANCELLED: ["pill-neutral", "Cancelada"],
  SKIPPED: ["pill-neutral", "Pulada"],
  ENABLED: ["pill-success", "Ativo"],
  DISABLED: ["pill-neutral", "Desligado"],
};

function statusPill(status, rotulo) {
  const [classe, nome] = STATUS[status] || ["pill-neutral", status || "—"];
  return h("span", { class: `pill ${classe}` }, rotulo || nome);
}

/** "manual", "agenda"... — de onde veio a execução, quando não há uma pessoa. */
function origemDaExecucao(run) {
  if (run.actor) return run.actor;
  const mapa = { MANUAL: "manual", SCHEDULE: "agenda", SCHEDULED: "agenda", WORKFLOW: "fluxo", API: "integração" };
  return mapa[String(run.trigger || "").toUpperCase()] || run.trigger || "—";
}

const EXPLAIN = {
  PERMISSION_DENIED: "O plugin tentou usar algo que não foi liberado para ele. Fale com quem instalou o plugin.",
  BOT_BANCO_OCUPADO: "O programa externo está aberto. Feche-o e execute de novo.",
  BOT_TIMEOUT: "Demorou mais que o limite. Confira a internet e tente de novo.",
  TIMEOUT: "Demorou mais que o limite de tempo e foi interrompida.",
  PLUGIN_TIMEOUT: "O plugin não respondeu a tempo. Tente de novo em instantes.",
  PLUGIN_ERROR: "O plugin encontrou um problema.",
};

function explainRun(run) {
  const frase = (texto) => {
    const limpo = String(texto || "").trim();
    return limpo && !/[.!?]$/.test(limpo) ? limpo + "." : limpo;
  };
  if (!run.errorCode) return frase(run.message);
  // primeiro o que aconteceu (do plugin), depois o que fazer
  return [frase(run.message), EXPLAIN[run.errorCode] || `Código do erro: ${run.errorCode}.`].filter(Boolean).join(" ");
}
