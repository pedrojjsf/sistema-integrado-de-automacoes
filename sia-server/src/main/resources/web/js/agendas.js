/* SIA Console — Agendas: lista, formulario e regras.
 * Scripts classicos, sem build, carregados em ordem pelo index.html; dividem o mesmo escopo. */
"use strict";

/** [sigla Quartz, nome, artigo] — "toda segunda", "todo sábado". */
const DIAS_SEMANA = [["MON", "segunda", "toda"], ["TUE", "terça", "toda"], ["WED", "quarta", "toda"],
  ["THU", "quinta", "toda"], ["FRI", "sexta", "toda"], ["SAT", "sábado", "todo"], ["SUN", "domingo", "todo"]];

/** Cron Quartz (6 campos, segundos primeiro) para "todo dia"/"toda semana" no horário HH:MM. */
function cronDoHorario(horario, diaSemana) {
  const [hh, mm] = String(horario || "03:00").split(":").map((n) => Number(n) || 0);
  return diaSemana ? `0 ${mm} ${hh} ? * ${diaSemana}` : `0 ${mm} ${hh} * * ?`;
}

/** Texto em português para o gatilho; cron fora dos formatos conhecidos aparece cru. */
function describeTrigger(trigger) {
  if (!trigger) return "—";
  if (trigger.expression) {
    const p = String(trigger.expression).trim().split(/\s+/);
    const hora = (h, m) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    const numero = (v) => /^\d+$/.test(v);
    if (p.length === 6 && p[0] === "0" && numero(p[1]) && numero(p[2]) && p[3] === "*" && p[4] === "*" && p[5] === "?") {
      return `todo dia às ${hora(p[2], p[1])}`;
    }
    const dia = DIAS_SEMANA.find(([sigla]) => sigla === String(p[5]).toUpperCase());
    if (p.length === 6 && p[0] === "0" && numero(p[1]) && numero(p[2]) && p[3] === "?" && p[4] === "*" && dia) {
      return `${dia[2]} ${dia[1]} às ${hora(p[2], p[1])}`;
    }
    if (trigger.expression === "0 0 * * * ?") return "a cada hora";
    return `regra avançada (${trigger.expression})`;
  }
  if (trigger.every) {
    const segundos = Number(trigger.every);
    if (Number.isFinite(segundos)) {
      if (segundos % 3600 === 0) return segundos === 3600 ? "a cada hora" : `a cada ${segundos / 3600} horas`;
      return segundos % 60 === 0 ? `a cada ${segundos / 60} minutos` : `a cada ${segundos} segundos`;
    }
    return `a cada ${trigger.every}`;
  }
  if (trigger.type && typeof trigger.type === "string") return trigger.type.toLowerCase();
  return JSON.stringify(trigger);
}

async function renderAgendas() {
  const content = $("#content");
  content.replaceChildren(skeleton(3));
  try {
    const [schedules, automations, workflows, plugins] = await Promise.all([
      api("/api/schedules"), api("/api/automations"), api("/api/workflows").catch(() => []), api("/api/plugins").catch(() => [])]);
    state.agendaCatalogo = { automations, workflows, plugins };
    const lista = schedules.length === 0
      ? emptyState("Nada agendado ainda",
        "Crie uma agenda aqui ou, no painel de um plugin, monte a consulta do jeito que quiser e clique em Agendar.",
        { rotulo: "Nova agenda", ir: () => abrirEditorDeAgenda(null) })
      : h("div", { class: "agendas" }, schedules.map((schedule) => cartaoDeAgenda(schedule)));
    content.replaceChildren(
      h("div", { class: "card" },
        h("div", { class: "card-head" },
          h("div", {},
            h("h3", { class: "title" }, "Agendas"),
            h("p", { class: "muted small" }, "Cada agenda diz o que rodar, com quais dados, quando e o que fazer se algo der errado.")),
          h("button", { class: "btn btn-primary", type: "button", onclick: (ev) => abrirEditorDeAgenda(null, null, ev.currentTarget) }, "Nova agenda")),
        lista));
    // veio do painel de um plugin com "Agendar": abre o editor já preenchido
    if (state.agendaRascunho) {
      const rascunho = state.agendaRascunho;
      state.agendaRascunho = null;
      const existente = rascunho.replace ? schedules.find((s) => s.id === rascunho.replace) : null;
      abrirEditorDeAgenda(existente || null, rascunho);
    }
    // atualiza sozinho enquanto alguma agenda estiver rodando
    clearTimeout(state.agendaTimer);
    if (schedules.some((s) => s.running) && state.view === "agendas") {
      state.agendaTimer = setTimeout(() => { if (state.view === "agendas" && $("#drawer").hidden) renderAgendas(); }, 5000);
    }
  } catch (error) {
    content.replaceChildren(emptyState("Não consegui carregar as agendas", error.message,
      { rotulo: "Tentar de novo", ir: () => navigate("agendas") }));
  }
}

/** Nome da rotina ou do fluxo para mostrar (nunca o id técnico, se houver nome). */
function nomeDoAlvo(schedule) {
  if (schedule.kind === "workflow") return `Fluxo ${schedule.automation}`;
  const cat = state.agendaCatalogo || { automations: [] };
  const a = (cat.automations || []).find((x) => x.id === schedule.automation);
  return a ? a.name || a.id : schedule.automation;
}

function nomeDoPluginDa(automationId) {
  const cat = state.agendaCatalogo || { plugins: [] };
  const p = (cat.plugins || []).find((x) => (x.automations || []).includes(automationId));
  return p ? p.name : "";
}

const RESULTADO_AGENDA = {
  SUCCESS: ["pill-success", "Deu certo"],
  PARTIAL: ["pill-warning", "Em parte"],
  FAILURE: ["pill-danger", "Falhou"],
  TIMED_OUT: ["pill-danger", "Tempo esgotado"],
  REJECTED: ["pill-danger", "Recusada"],
  INTERRUPTED: ["pill-danger", "Interrompida"],
  CANCELLED: ["pill-neutral", "Cancelada"],
  SKIPPED: ["pill-neutral", "Pulada"],
  RUNNING: ["pill-warning", "Rodando"],
  RETRYING: ["pill-warning", "Tentando de novo"],
  WAITING: ["pill-warning", "Aguardando nova tentativa"],
};

function ultimoResultado(schedule) {
  const r = schedule.lastResult;
  if (schedule.running && (!r || r.status === "RUNNING" || r.status === "RETRYING")) {
    const parte = r && r.parts > 1 ? `, parte ${r.parts}` : "";
    const tentativa = r && r.status === "RETRYING" ? ` (tentativa ${r.attempts + 1})` : "";
    return h("span", { class: "agenda-ultima" }, statusPill("RUNNING", "Rodando agora" + parte + tentativa));
  }
  if (!r) return h("span", { class: "muted small" }, "Ainda não rodou.");
  if (schedule.running && r.status === "WAITING") {
    // algumas empresas falharam por instabilidade: a agenda volta nelas no horário (r.at)
    const hora = new Date(r.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
    return h("span", { class: "agenda-ultima" },
      statusPill("RUNNING", `Aguardando nova tentativa às ${hora}`),
      r.message ? h("span", { class: "agenda-msg" }, r.message) : null);
  }
  const [classe, rotulo] = RESULTADO_AGENDA[r.status] || ["pill-neutral", r.status];
  const extras = [];
  if (r.parts > 1) extras.push(`${r.parts} partes`);
  if (r.attempts > 0) extras.push(`${r.attempts} tentativa${r.attempts > 1 ? "s" : ""} extra${r.attempts > 1 ? "s" : ""}`);
  return h("span", { class: "agenda-ultima" },
    h("span", { class: `pill ${classe}` }, rotulo),
    h("span", { class: "muted small" }, ` ${tempoAtras(r.at)}${extras.length ? " · " + extras.join(", ") : ""}`),
    r.message && r.status !== "SUCCESS" ? h("span", { class: "agenda-msg" }, r.message) : null);
}

function descreverRegras(rules) {
  const r = rules || {};
  const partes = [];
  if (r.retries > 0) partes.push(`tenta de novo ${r.retries}x (a cada ${r.retryDelayMinutes} min)`);
  if (r.skipIfRunning === false) partes.push("pode sobrepor");
  if (r.continueParts === false) partes.push("só a primeira parte");
  return partes.join(" · ");
}

function cartaoDeAgenda(schedule) {
  const resumo = schedule.summary || [];
  const visiveis = resumo.slice(0, 5);
  const plugin = schedule.kind === "workflow" ? "" : nomeDoPluginDa(schedule.automation);
  const regras = descreverRegras(schedule.rules);
  const titulo = schedule.name || nomeDoAlvo(schedule);
  return h("article", { class: "agenda" + (schedule.enabled ? "" : " pausada"), "data-agenda": schedule.id },
    h("div", { class: "agenda-topo" },
      h("div", { class: "agenda-titulo" },
        h("h4", {}, titulo),
        h("p", { class: "muted small" },
          schedule.name ? nomeDoAlvo(schedule) + (plugin ? ` · ${plugin}` : "") : (plugin || (schedule.kind === "workflow" ? "Fluxo" : "")))),
      schedule.enabled ? null : statusPill("DISABLED", "Pausada")),
    h("dl", { class: "agenda-quando" },
      h("div", {}, h("dt", {}, "Quando"), h("dd", {}, describeTrigger(schedule.trigger))),
      h("div", {}, h("dt", {}, "Próxima vez"), h("dd", {}, schedule.enabled ? dateTime(schedule.nextFireAt) : "pausada")),
      h("div", {}, h("dt", {}, "Última vez"), h("dd", {}, ultimoResultado(schedule)))),
    visiveis.length
      ? h("ul", { class: "agenda-dados", "aria-label": "Dados usados" },
        visiveis.map((item) => h("li", {}, h("span", {}, item.label), " ", h("strong", {}, item.value))),
        resumo.length > visiveis.length ? h("li", { class: "muted" }, `e mais ${resumo.length - visiveis.length}`) : null)
      : null,
    regras ? h("p", { class: "muted small agenda-regras" }, regras) : null,
    h("div", { class: "agenda-acoes" },
      h("button", { class: "btn btn-sm", type: "button", disabled: !schedule.enabled || schedule.running,
        title: schedule.running ? "Ainda está rodando" : "", onclick: () => executarAgendaAgora(schedule) }, "Executar agora"),
      h("button", { class: "btn btn-sm", type: "button", onclick: (ev) => abrirEditorDeAgenda(schedule, null, ev.currentTarget) }, "Editar"),
      h("button", { class: "link-btn", type: "button", onclick: () => toggleSchedule(schedule) }, schedule.enabled ? "Pausar" : "Retomar"),
      h("button", { class: "link-btn perigo", type: "button", onclick: () => deleteSchedule(schedule) }, "Remover")));
}

async function executarAgendaAgora(schedule) {
  try {
    await api(`/api/schedules/${schedule.id}/run`, { method: "POST" });
    toast(`Começou: ${schedule.name || nomeDoAlvo(schedule)}. Acompanhe aqui ou no Histórico.`);
    renderAgendas();
  } catch (error) {
    toast(error.message, "error");
  }
}

/** Lê um gatilho existente de volta para os campos do formulário. */
function camposDoGatilho(trigger) {
  const padrao = { frequency: "daily", time: "03:00", weekday: "MON", cron: "", minutes: "15 min" };
  if (!trigger) return padrao;
  if (trigger.every) {
    const min = Math.round(Number(trigger.every) / 60);
    return { ...padrao, frequency: "interval", minutes: min >= 60 && min % 60 === 0 ? `${min / 60}h` : `${min} min` };
  }
  const p = String(trigger.expression || "").trim().split(/\s+/);
  const hora = (hh, mm) => `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  if (p.length === 6 && p[0] === "0" && p[1] === "0" && p[2] === "*" && p[3] === "*" && p[4] === "*" && p[5] === "?") {
    return { ...padrao, frequency: "hourly" };
  }
  if (p.length === 6 && p[0] === "0" && /^\d+$/.test(p[1]) && /^\d+$/.test(p[2]) && p[3] === "*" && p[4] === "*" && p[5] === "?") {
    return { ...padrao, frequency: "daily", time: hora(p[2], p[1]) };
  }
  if (p.length === 6 && p[0] === "0" && /^\d+$/.test(p[1]) && /^\d+$/.test(p[2]) && p[3] === "?" && p[4] === "*"
    && DIAS_SEMANA.some(([sigla]) => sigla === p[5])) {
    return { ...padrao, frequency: "weekly", time: hora(p[2], p[1]), weekday: p[5] };
  }
  return { ...padrao, frequency: "custom", cron: String(trigger.expression || "") };
}

/** Rótulo legível de um parâmetro (a descrição do plugin, sem o que vem entre parênteses). */
/**
 * Um campo do formulário genérico, conforme `param.ui` declarado pelo plugin: arquivo e pasta
 * (com navegador do computador do SIA), mês/data (calendário), lista de opções, sim/não ou texto.
 * Tudo grava texto em `valores[nome]`, como a rotina espera.
 *
 * @param {any} param
 * @param {Record<string, string>} valores
 */
function campoDoParam(param, valores) {
  const nome = String(param.name || "");
  const ui = param.ui || { kind: "text", choices: [], accept: "", advanced: false };
  const rotulo = rotuloDoParam(param);
  const id = `agenda-p-${nome}`;
  const ajuda = ajudaDoParam(param, rotulo);
  const valor = valores[nome] ?? "";
  const gravar = (v) => { valores[nome] = v; };
  const cabeca = h("span", { class: "field-label" }, rotulo, param.required ? " *" : "");
  const nota = ajuda ? h("span", { class: "muted small", id: id + "-ajuda" }, ajuda) : null;

  if (param.sensitive) {
    return h("p", { class: "agenda-sigilo small" },
      h("strong", {}, rotulo), ": sigiloso. Não fica na agenda; a rotina busca no cofre de segredos do SIA na hora de rodar.");
  }
  if (param.type === "BOOLEAN") {
    const marcado = String(valor || param.defaultValue || "false") === "true";
    if (!(nome in valores)) gravar(marcado ? "true" : "false");
    return h("label", { class: "check" },
      h("input", { type: "checkbox", id, checked: marcado, onchange: (ev) => gravar(ev.target.checked ? "true" : "false") }),
      h("span", {}, rotulo, param.required ? " *" : ""));
  }

  const opcoes = Array.isArray(ui.choices) ? ui.choices : [];
  if (ui.kind === "choice" && opcoes.length) {
    const padrao = param.defaultValue || "";
    return h("label", { class: "field" }, cabeca,
      h("select", { id, "aria-describedby": nota ? id + "-ajuda" : null, onchange: (ev) => gravar(ev.target.value) },
        param.required || opcoes.some((o) => o.value === "") ? null : h("option", { value: "" },
          padrao ? `Padrão (${(opcoes.find((o) => o.value === padrao) || { label: padrao }).label})` : "—"),
        opcoes.map((o) => h("option", { value: o.value, selected: o.value === valor }, o.label))),
      nota);
  }

  if (ui.kind === "choices" && opcoes.length) {
    const inicial = String(valor || param.defaultValue || "").split(",").map((x) => x.trim()).filter(Boolean);
    const marcados = new Set(inicial);
    const resumo = h("span", { class: "multi-resumo" });
    const atualizar = () => {
      const nomes = opcoes.filter((o) => marcados.has(o.value)).map((o) => o.label);
      resumo.textContent = nomes.length ? nomes.join(", ") : "Nenhuma escolhida";
    };
    const lista = h("div", { class: "multi-lista", role: "group", "aria-label": rotulo },
      opcoes.map((o) => h("label", { class: "check" },
        h("input", { type: "checkbox", value: o.value, checked: marcados.has(o.value), onchange: (ev) => {
          if (ev.target.checked) marcados.add(o.value); else marcados.delete(o.value);
          // mantém a ordem declarada pelo plugin
          gravar(opcoes.filter((x) => marcados.has(x.value)).map((x) => x.value).join(","));
          atualizar();
        } }),
        h("span", {}, o.label))));
    atualizar();
    return h("div", { class: "field" }, cabeca,
      h("details", { class: "multi", id },
        h("summary", { "aria-describedby": nota ? id + "-ajuda" : null }, resumo),
        lista),
      nota);
  }

  if (ui.kind === "period") {
    return campoDePeriodo(param, valores, rotulo, id, nota);
  }
  if (ui.kind === "month" || ui.kind === "date") {
    const input = h("input", { id, type: ui.kind, value: valor, "aria-describedby": nota ? id + "-ajuda" : null,
      oninput: (ev) => gravar(ev.target.value), onchange: (ev) => gravar(ev.target.value) });
    return h("div", { class: "field" }, h("label", { for: id, class: "field-label" }, rotulo, param.required ? " *" : ""),
      h("div", { class: "campo-com-botao" }, input,
        h("button", { class: "btn btn-sm", type: "button", onclick: () => { input.value = ""; gravar(""); } }, "Limpar")),
      nota);
  }

  const texto = h("input", {
    id, type: param.type === "INTEGER" ? "number" : "text", value: valor,
    placeholder: param.defaultValue ? `padrão: ${param.defaultValue}` : "",
    "aria-describedby": nota ? id + "-ajuda" : null, spellcheck: "false",
    oninput: (ev) => gravar(ev.target.value),
    onblur: (ev) => { ev.target.value = ev.target.value.trim(); gravar(ev.target.value); },
  });
  if (ui.kind === "file" || ui.kind === "folder") {
    const pasta = ui.kind === "folder";
    const lugar = h("div", { class: "navegador-lugar" });
    const botao = h("button", { class: "btn btn-sm", type: "button", "aria-expanded": "false",
      onclick: () => {
        if (lugar.firstChild) { lugar.replaceChildren(); botao.setAttribute("aria-expanded", "false"); return; }
        botao.setAttribute("aria-expanded", "true");
        abrirNavegador(lugar, texto.value.trim(), pasta, ui.accept || "", (escolhido) => {
          texto.value = escolhido;
          gravar(escolhido);
          lugar.replaceChildren();
          botao.setAttribute("aria-expanded", "false");
          texto.focus();
        });
      } }, pasta ? "Selecionar pasta" : "Selecionar arquivo");
    return h("div", { class: "field" }, h("label", { for: id, class: "field-label" }, rotulo, param.required ? " *" : ""),
      h("div", { class: "campo-com-botao" }, texto, botao), lugar, nota);
  }
  return h("label", { class: "field" }, cabeca, texto, nota);
}

/**
 * Período de consulta com os mesmos modos do painel. Grava texto: "" (mês da execução),
 * "mes_anterior", "AAAA-MM", "AAAA-MM-DD", "AAAA-MM-DD..AAAA-MM-DD" ou "todos".
 *
 * @param {any} param
 * @param {Record<string, string>} valores
 * @param {string} rotulo
 * @param {string} id
 * @param {HTMLElement | null} nota
 */
function campoDePeriodo(param, valores, rotulo, id, nota) {
  const nome = String(param.name || "");
  const atual = String(valores[nome] ?? "").trim();
  const modoDe = (v) => {
    if (!v) return "corrente";
    if (v === "mes_anterior") return "anterior";
    if (v === "todos") return "todos";
    if (v.includes("..")) return "periodo";
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return "data";
    return "competencia";
  };
  const [ini, fim] = atual.includes("..") ? atual.split("..") : ["", ""];
  const mes = h("input", { type: "month", "aria-label": "Competência", value: modoDe(atual) === "competencia" ? atual : "" });
  const dia = h("input", { type: "date", "aria-label": "Data", value: modoDe(atual) === "data" ? atual : "" });
  const de = h("input", { type: "date", "aria-label": "De", value: ini });
  const ate = h("input", { type: "date", "aria-label": "Até", value: fim });
  const blocos = {
    competencia: h("div", { class: "periodo-extra" }, mes),
    data: h("div", { class: "periodo-extra" }, dia),
    periodo: h("div", { class: "periodo-extra" }, de, h("span", { class: "muted small" }, "até"), ate),
  };
  const modo = h("select", { id, "aria-describedby": nota ? id + "-ajuda" : null },
    [["corrente", "Mês da execução"], ["anterior", "Mês anterior à execução"], ["competencia", "Competência (mês/ano)"],
      ["data", "Data única"], ["periodo", "Período (de / até)"], ["todos", "Todos os períodos"]]
      .map(([v, t]) => h("option", { value: v, selected: v === modoDe(atual) }, t)));
  const gravar = () => {
    const m = modo.value;
    for (const [k, el] of Object.entries(blocos)) el.hidden = k !== m;
    valores[nome] = m === "corrente" ? "" : m === "anterior" ? "mes_anterior" : m === "todos" ? "todos"
      : m === "competencia" ? mes.value : m === "data" ? dia.value : (de.value || ate.value ? `${de.value}..${ate.value}` : "");
  };
  for (const el of [modo, mes, dia, de, ate]) { el.addEventListener("change", gravar); el.addEventListener("input", gravar); }
  gravar();
  return h("div", { class: "field" }, h("label", { for: id, class: "field-label" }, rotulo, param.required ? " *" : ""),
    h("div", { class: "periodo" }, modo, blocos.competencia, blocos.data, blocos.periodo), nota);
}

/**
 * Navegador de pastas do computador do SIA (é ele quem abre o arquivo na hora de rodar, não o
 * navegador de quem clicou). Começa na pasta do valor atual, se existir.
 *
 * @param {HTMLElement} lugar
 * @param {string} inicio
 * @param {boolean} soPastas
 * @param {string} aceitar
 * @param {(caminho: string) => void} escolher
 */
async function abrirNavegador(lugar, inicio, soPastas, aceitar, escolher) {
  const carregar = async (caminho, tentarRaiz) => {
    lugar.replaceChildren(h("div", { class: "navegador" }, h("p", { class: "muted small" }, "Abrindo...")));
    const q = new URLSearchParams({ path: caminho, mode: soPastas ? "folder" : "file", accept: aceitar });
    let dados;
    try {
      dados = await api(`/api/schedules/browse?${q}`);
    } catch (error) {
      if (tentarRaiz && caminho) return carregar("", false);
      lugar.replaceChildren(h("div", { class: "navegador" }, h("p", { class: "agenda-sigilo small" }, error.message)));
      return;
    }
    const entradas = dados.entries || [];
    const lista = h("ul", { class: "navegador-lista", role: "list" },
      entradas.length
        ? entradas.map((e) => h("li", {},
          h("button", { type: "button", class: "navegador-item" + (e.dir ? " pasta" : ""),
            title: e.path,
            onclick: () => (e.dir ? carregar(e.path, false) : escolher(e.path)) },
          h("span", { class: "navegador-icone", "aria-hidden": "true" }, e.dir ? "📁" : "📄"), e.name)))
        : h("li", { class: "muted small" }, soPastas ? "Nenhuma subpasta." : `Nenhum arquivo${aceitar ? " " + aceitar : ""} aqui.`));
    lugar.replaceChildren(h("div", { class: "navegador", role: "dialog", "aria-label": soPastas ? "Escolher pasta" : "Escolher arquivo" },
      h("div", { class: "navegador-topo" },
        h("span", { class: "navegador-caminho mono" }, dados.path || "Este computador (SIA)"),
        dados.path
          ? h("button", { class: "link-btn", type: "button", onclick: () => carregar(dados.parent || "", false) }, "Subir")
          : null),
      lista,
      dados.truncated ? h("p", { class: "muted small" }, "Pasta grande: mostrando os primeiros 500 itens.") : null,
      h("div", { class: "navegador-acoes" },
        soPastas && dados.path
          ? h("button", { class: "btn btn-sm btn-primary", type: "button", onclick: () => escolher(dados.path) }, "Usar esta pasta")
          : null,
        h("span", { class: "muted small" }, "Arquivos do computador onde o SIA roda."))));
    const primeiro = /** @type {HTMLElement | null} */ (lista.querySelector("button"));
    if (primeiro) primeiro.focus();
  };
  await carregar(inicio, true);
}

/** O que a descrição diz além do rótulo (sem repetir o nome do campo). */
function ajudaDoParam(param, rotulo) {
  let resto = String(param.description || "").trim();
  if (!resto || resto === rotulo) return "";
  if (resto.startsWith(rotulo)) resto = resto.slice(rotulo.length).replace(/^[\s:.,-]+/, "");
  resto = resto.replace(/^\((.*)\)$/, "$1").trim();
  return resto ? resto.charAt(0).toUpperCase() + resto.slice(1) : "";
}

function rotuloDoParam(param) {
  const d = String(param.description || "").trim();
  if (!d) return param.name;
  const curto = d.split(/[.(:]/)[0].trim();
  return curto.length > 3 && curto.length < 70 ? curto : param.name;
}

/**
 * Editor de agenda (criar ou editar). Com `rascunho` (vindo do painel do plugin), os dados já
 * chegam montados e o resumo legível aparece no lugar dos campos técnicos.
 *
 * @param {any} existente agenda a editar, ou null para criar
 * @param {any} [rascunho] { automation, params, name, summary } enviado pelo painel
 * @param {any} [origemDoFoco]
 */
function abrirEditorDeAgenda(existente, rascunho = null, origemDoFoco = undefined) {
  const cat = state.agendaCatalogo || { automations: [], workflows: [], plugins: [] };
  const base = existente || {};
  const doPainel = Boolean(rascunho) || base.origin === "panel";
  const ed = {
    kind: rascunho ? "automation" : base.kind || "automation",
    automation: rascunho ? rascunho.automation : base.automation || "",
    params: { ...(rascunho ? rascunho.params || {} : base.params || {}) },
    summary: rascunho ? rascunho.summary || [] : base.summary || [],
    origin: doPainel ? "panel" : "form",
  };
  const gatilho = camposDoGatilho(base.trigger);
  const regras = { skipIfRunning: true, retries: 0, retryDelayMinutes: 10, continueParts: true, ...(base.rules || {}) };
  const nomeInicial = (rascunho && rascunho.name && !base.name ? rascunho.name : base.name) || "";

  const grupos = new Map();
  for (const a of cat.automations || []) {
    const plugin = nomeDoPluginDa(a.id) || "Outras";
    if (!grupos.has(plugin)) grupos.set(plugin, []);
    grupos.get(plugin).push(a);
  }

  const camposDados = h("div", { class: "stack-sm", id: "agenda-dados" });
  const montarDados = () => {
    camposDados.replaceChildren();
    if (ed.kind === "workflow") {
      camposDados.append(h("p", { class: "muted small" }, "O fluxo usa os dados definidos nele, etapa por etapa."));
      return;
    }
    if (ed.origin === "panel") {
      const plugin = (cat.plugins || []).find((p) => (p.automations || []).includes(ed.automation));
      camposDados.append(
        ed.summary.length
          ? h("dl", { class: "agenda-resumo" }, ed.summary.map((item) => h("div", {}, h("dt", {}, item.label), h("dd", {}, item.value))))
          : h("p", { class: "muted small" }, "Dados montados no painel do plugin."),
        h("p", { class: "muted small" }, "Estes dados foram montados no painel do plugin. Para mudar empresas, rotinas ou período, abra o painel, ajuste e clique em Agendar de novo: a agenda é atualizada, sem criar outra."),
        plugin && existente
          ? h("button", { class: "btn btn-sm", type: "button", onclick: () => editarDadosNoPainel(existente, plugin) }, "Ajustar os dados no painel")
          : null,
        h("details", { class: "agenda-tecnico" },
          h("summary", {}, "Ver dados técnicos"),
          h("pre", { class: "mono" }, Object.entries(ed.params).map(([k, v]) => `${k} = ${v}`).join("\n") || "(nenhum)")));
      return;
    }
    const automacao = (cat.automations || []).find((a) => a.id === ed.automation);
    const params = automacao ? automacao.params || [] : [];
    if (!automacao) {
      camposDados.append(h("p", { class: "muted small" }, "Escolha a rotina para ver os dados que ela usa."));
      return;
    }
    if (!params.length) {
      camposDados.append(h("p", { class: "muted small" }, "Esta rotina não pede dados."));
      return;
    }
    // Plugin com tela própria: montar lá é mais fácil que preencher os campos técnicos aqui
    const comPainel = (cat.plugins || []).find((x) => (x.automations || []).includes(ed.automation) && x.ui && x.ui.entry);
    if (comPainel) {
      camposDados.append(h("p", { class: "agenda-dica small" },
        "Este plugin tem tela própria. O jeito mais fácil: abra a tela, monte a consulta e clique em ",
        h("strong", {}, "Agendar isto"), ". ",
        h("button", { class: "link-btn", type: "button", onclick: () => { closeDrawer(); abrirPlugin(comPainel.id, "painel", ed.automation); } },
          "Abrir a tela do plugin")));
    }
    const avancados = params.filter((p) => p.ui && p.ui.advanced && !p.sensitive);
    for (const param of params) {
      if (!param.name || avancados.includes(param)) continue;
      camposDados.append(campoDoParam(param, ed.params));
    }
    if (avancados.length) {
      camposDados.append(h("details", { class: "agenda-avancado" },
        h("summary", {}, `Opções avançadas (${avancados.length})`),
        h("div", { class: "stack-sm" }, avancados.map((param) => campoDoParam(param, ed.params)))));
    }
  };

  const seletorRotina = h("select", { name: "automation", required: true, disabled: ed.origin === "panel",
    onchange: (ev) => { ed.automation = ev.target.value; ed.params = {}; montarDados(); } },
    h("option", { value: "" }, "Escolha uma rotina"),
    [...grupos.entries()].map(([plugin, lista]) => h("optgroup", { label: plugin },
      lista.map((a) => h("option", { value: a.id, selected: a.id === ed.automation }, a.name || a.id)))));
  const seletorFluxo = h("select", { name: "workflow",
    onchange: (ev) => { ed.automation = ev.target.value; } },
    h("option", { value: "" }, (cat.workflows || []).length ? "Escolha um fluxo" : "Nenhum fluxo criado"),
    (cat.workflows || []).map((nome) => h("option", { value: nome, selected: ed.kind === "workflow" && nome === ed.automation }, nome)));
  const campoRotina = h("label", { class: "field", hidden: ed.kind === "workflow" }, h("span", { class: "field-label" }, "Rotina"), seletorRotina);
  const campoFluxo = h("label", { class: "field", hidden: ed.kind !== "workflow" }, h("span", { class: "field-label" }, "Fluxo"), seletorFluxo);
  const trocarTipo = (tipo) => {
    ed.kind = tipo;
    ed.automation = tipo === "workflow" ? seletorFluxo.value : seletorRotina.value;
    campoRotina.hidden = tipo === "workflow";
    campoFluxo.hidden = tipo !== "workflow";
    montarDados();
  };

  const feedback = h("p", { class: "feedback", id: "agenda-feedback", "aria-live": "polite" });
  const form = h("form", { class: "stack agenda-form", novalidate: true, onsubmit: (ev) => salvarAgenda(ev, existente, ed) },
    h("label", { class: "field" },
      h("span", { class: "field-label" }, "Nome"),
      h("input", { name: "name", type: "text", value: nomeInicial, maxlength: "80",
        placeholder: "Ex.: Situação fiscal dos clientes do Simples" }),
      h("span", { class: "muted small" }, "Opcional. Sem nome, a lista mostra o nome da rotina.")),

    h("fieldset", { class: "agenda-secao" },
      h("legend", {}, "O que executar"),
      ed.origin === "panel" ? null : h("div", { class: "segmentado", role: "radiogroup", "aria-label": "Tipo" },
        h("label", {}, h("input", { type: "radio", name: "kind", value: "automation", checked: ed.kind !== "workflow", onchange: () => trocarTipo("automation") }), " Uma rotina"),
        h("label", {}, h("input", { type: "radio", name: "kind", value: "workflow", checked: ed.kind === "workflow", onchange: () => trocarTipo("workflow") }), " Um fluxo")),
      campoRotina, campoFluxo),

    h("fieldset", { class: "agenda-secao" },
      h("legend", {}, "Com quais dados"),
      camposDados),

    h("fieldset", { class: "agenda-secao" },
      h("legend", {}, "Quando"),
      h("div", { class: "form-grid" },
        h("label", { class: "field" }, h("span", { class: "field-label" }, "Frequência"),
          h("select", { name: "frequency", onchange: syncFrequency },
            [["daily", "Todo dia, num horário"], ["weekly", "Uma vez por semana"], ["hourly", "A cada hora"],
              ["interval", "A cada tantos minutos"], ["custom", "Regra avançada (cron)"]]
              .map(([v, t]) => h("option", { value: v, selected: v === gatilho.frequency }, t)))),
        h("label", { class: "field", id: "time-field", hidden: !(gatilho.frequency === "daily" || gatilho.frequency === "weekly") },
          h("span", { class: "field-label" }, "Horário"),
          h("input", { name: "time", type: "time", value: gatilho.time })),
        h("label", { class: "field", id: "weekday-field", hidden: gatilho.frequency !== "weekly" },
          h("span", { class: "field-label" }, "Dia da semana"),
          h("select", { name: "weekday" }, DIAS_SEMANA.map(([sigla, nome]) => h("option", { value: sigla, selected: sigla === gatilho.weekday }, nome)))),
        h("label", { class: "field", id: "cron-field", hidden: gatilho.frequency !== "custom" },
          h("span", { class: "field-label" }, "Regra cron"),
          h("input", { name: "cron", type: "text", value: gatilho.cron, placeholder: "0 0 3 * * ?", spellcheck: "false", "aria-describedby": "cron-ajuda" }),
          h("span", { class: "muted small", id: "cron-ajuda" }, "Aceita o formato de 5 campos (como no Linux) ou o de 6 campos.")),
        h("label", { class: "field", id: "minutes-field", hidden: gatilho.frequency !== "interval" },
          h("span", { class: "field-label" }, "De quanto em quanto tempo"),
          h("input", { name: "minutes", type: "text", inputmode: "numeric", value: gatilho.minutes, "aria-describedby": "intervalo-ajuda" }),
          h("span", { class: "muted small", id: "intervalo-ajuda" }, "Ex.: 15, 30 min, 1h, 1h30.")))),

    h("fieldset", { class: "agenda-secao" },
      h("legend", {}, "Se algo acontecer"),
      h("label", { class: "check" },
        h("input", { type: "checkbox", name: "skipIfRunning", checked: regras.skipIfRunning !== false }),
        h("span", {}, "Não começar se a anterior ainda estiver rodando")),
      h("label", { class: "check" },
        h("input", { type: "checkbox", name: "continueParts", checked: regras.continueParts !== false }),
        h("span", {}, "Se a rotina rodar em partes (muitas empresas), seguir sozinho até terminar")),
      h("div", { class: "form-grid" },
        h("label", { class: "field" }, h("span", { class: "field-label" }, "Se falhar"),
          h("select", { name: "retries" },
            [[0, "Não tentar de novo"], [1, "Tentar de novo 1 vez"], [2, "Tentar de novo 2 vezes"], [3, "Tentar de novo 3 vezes"]]
              .map(([v, t]) => h("option", { value: String(v), selected: Number(regras.retries) === v }, t)))),
        h("label", { class: "field" }, h("span", { class: "field-label" }, "Esperar entre as tentativas"),
          h("input", { name: "retryDelay", type: "text", inputmode: "numeric", value: `${regras.retryDelayMinutes} min` }))),
      h("p", { class: "muted small" }, "Quando falha de vez, a agenda fica marcada em vermelho aqui e no Histórico.")),
    feedback);

  montarDados();
  const salvar = h("button", { class: "btn btn-primary", type: "submit", form: "agenda-form" }, existente ? "Salvar alterações" : "Criar agenda");
  form.id = "agenda-form";
  openDrawer({
    eyebrow: existente ? "Editar agenda" : "Nova agenda",
    title: existente ? existente.name || nomeDoAlvo(existente) : rascunho ? "Agendar o que você montou" : "Agendar uma rotina",
    body: form,
    foot: h("div", { class: "drawer-acoes" },
      h("button", { class: "btn", type: "button", "data-close": "drawer" }, "Cancelar"),
      salvar),
    origem: origemDoFoco,
  });
  const primeiro = /** @type {HTMLElement | null} */ (form.querySelector("input[name=name]"));
  if (primeiro) primeiro.focus();
}

/** Abre o painel do plugin já com os dados da agenda, para ajustar e "Agendar" de novo. */
function editarDadosNoPainel(schedule, plugin) {
  state.agendaParaPainel = { id: schedule.id, name: schedule.name, automation: schedule.automation, params: schedule.params || {} };
  closeDrawer();
  abrirPlugin(plugin.id, "painel", schedule.automation);
}

function gatilhoDoFormulario(data, problema) {
  const frequency = data.get("frequency");
  if (frequency === "interval") {
    const minutes = minutosDoTexto(String(data.get("minutes") || ""));
    if (minutes === null) return problema("Não entendi o intervalo. Use algo como 15, 30 min ou 1h30.", "minutes");
    if (minutes < 1) return problema("O intervalo precisa ser de pelo menos 1 minuto.", "minutes");
    return { type: "interval", every: minutes * 60 };
  }
  if (frequency === "hourly") return { type: "cron", expression: "0 0 * * * ?" };
  if (frequency === "custom") {
    const expression = cronDoTexto(String(data.get("cron") || ""));
    if (!expression) return problema("A regra cron precisa de 5 ou 6 partes separadas por espaço, como 0 3 * * *.", "cron");
    return { type: "cron", expression };
  }
  const weekday = frequency === "weekly" ? String(data.get("weekday") || "MON") : null;
  return { type: "cron", expression: cronDoHorario(String(data.get("time") || "03:00"), weekday) };
}

async function salvarAgenda(event, existente, ed) {
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form);
  const feedback = $("#agenda-feedback");
  /** @returns {null} */
  const problema = (texto, campo) => {
    feedback.className = "feedback err";
    feedback.textContent = texto;
    const alvo = campo ? form.querySelector(`[name="${campo}"]`) : null;
    if (alvo) /** @type {HTMLElement} */ (alvo).focus();
    return null;
  };
  if (!ed.automation) {
    return problema(ed.kind === "workflow" ? "Escolha qual fluxo vai ser agendado." : "Escolha qual rotina vai ser agendada.",
      ed.kind === "workflow" ? "workflow" : "automation");
  }
  if (ed.kind !== "workflow" && ed.origin !== "panel") {
    const cat = state.agendaCatalogo || { automations: [] };
    const automacao = (cat.automations || []).find((a) => a.id === ed.automation);
    const faltando = (automacao ? automacao.params || [] : [])
      .find((p) => p.required && !p.sensitive && !String(ed.params[p.name || ""] ?? "").trim() && !p.defaultValue);
    if (faltando) {
      const campo = /** @type {HTMLElement | null} */ (form.querySelector(`#agenda-p-${CSS.escape(faltando.name || "")}`));
      if (campo) campo.focus();
      return problema(`Preencha "${rotuloDoParam(faltando)}": a rotina precisa dele.`);
    }
  }
  const trigger = gatilhoDoFormulario(data, problema);
  if (!trigger) return;
  const espera = minutosDoTexto(String(data.get("retryDelay") || "10"));
  if (espera === null || espera < 1 || espera > 120) return problema("A espera entre tentativas vai de 1 a 120 minutos.", "retryDelay");

  /** @type {Record<string, string>} */
  const params = {};
  for (const [k, v] of Object.entries(ed.params)) {
    const texto = String(v ?? "").trim();
    if (texto !== "") params[k] = texto;
  }
  const corpo = {
    name: String(data.get("name") || "").trim(),
    kind: ed.kind,
    automation: ed.automation,
    workflow: ed.kind === "workflow" ? ed.automation : undefined,
    trigger,
    params: ed.kind === "workflow" ? {} : params,
    rules: {
      skipIfRunning: data.get("skipIfRunning") !== null,
      continueParts: data.get("continueParts") !== null,
      retries: Number(data.get("retries") || 0),
      retryDelayMinutes: espera,
    },
    summary: ed.summary,
    origin: ed.origin,
  };
  const botao = /** @type {HTMLButtonElement | null} */ (document.querySelector("#drawer-foot button[type=submit]"));
  if (botao) { botao.disabled = true; botao.classList.add("ocupado"); }
  feedback.textContent = "";
  try {
    if (existente) await api(`/api/schedules/${existente.id}`, { method: "PUT", body: corpo });
    else await postSchedule(corpo);
    closeDrawer();
    toast(existente ? "Agenda atualizada." : `Pronto. Vai rodar ${describeTrigger(trigger)}.`);
    renderAgendas();
  } catch (error) {
    problema(error.message);
    if (botao) { botao.disabled = false; botao.classList.remove("ocupado"); }
  }
}

/** "15", "15 min", "1h", "1h30", "1:30", "90 minutos" → minutos; null se não der para entender. */
function minutosDoTexto(texto) {
  const t = semAcento(texto).replace(/,/g, ".").trim();
  if (!t) return null;
  let m = t.match(/^(\d+)\s*:\s*(\d{1,2})$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = t.match(/^(\d+(?:\.\d+)?)\s*h(?:oras?)?\s*(?:e\s*)?(\d+)?\s*(?:m(?:in(?:utos?)?)?)?$/);
  if (m) return Math.round(Number(m[1]) * 60 + Number(m[2] || 0));
  m = t.match(/^(\d+)\s*(?:m|min|mins|minutos?)?$/);
  if (m) return Number(m[1]);
  return null;
}

/** Aceita cron de 5 campos (Linux) e converte para o de 6 do SIA; null se não parecer cron. */
function cronDoTexto(texto) {
  const partes = String(texto || "").trim().split(/\s+/).filter(Boolean);
  if (partes.length === 5) {
    const [min, hora, dia, mes, semana] = partes;
    // no formato de 6, dia do mês e dia da semana não podem ser os dois "*"
    const diaSemana = semana === "*" ? "?" : semana;
    const diaMes = semana !== "*" && dia === "*" ? "?" : dia;
    return `0 ${min} ${hora} ${diaMes} ${mes} ${diaSemana}`;
  }
  if (partes.length === 6 || partes.length === 7) return partes.join(" ");
  return null;
}

function syncFrequency(event) {
  const value = event.target.value;
  const comHorario = value === "daily" || value === "weekly";
  $("#time-field").hidden = !comHorario;
  $("#time-field input").required = comHorario;
  $("#weekday-field").hidden = value !== "weekly";
  $("#cron-field").hidden = value !== "custom";
  $("#minutes-field").hidden = value !== "interval";
}

async function toggleSchedule(schedule, desfazendo = false) {
  try {
    await api(`/api/schedules/${schedule.id}/${schedule.enabled ? "disable" : "enable"}`, { method: "POST" });
    if (desfazendo) toast("Pronto, desfeito.");
    else toast(schedule.enabled ? "Agenda pausada. Ela não roda até você retomar." : "Agenda retomada.", "info", {
      rotulo: "Desfazer",
      executar: () => toggleSchedule({ ...schedule, enabled: !schedule.enabled }, true),
    });
    renderAgendas();
  } catch (error) {
    toast(error.message, "error");
  }
}

/**
 * Remover com "Desfazer": a linha some na hora, mas a exclusão só vai para o SIA quando o aviso
 * fecha. Clicar em Desfazer traz a agenda de volta sem perder nada.
 */
function deleteSchedule(schedule) {
  const linha = /** @type {HTMLElement | null} */ (document.querySelector(`[data-agenda="${CSS.escape(String(schedule.id))}"]`));
  if (linha) linha.hidden = true;
  let desfeito = false;
  toast(`Agenda "${schedule.name || nomeDoAlvo(schedule)}" removida.`, "info", {
    rotulo: "Desfazer",
    executar: () => {
      desfeito = true;
      if (linha) linha.hidden = false;
      toast("Pronto, a agenda continua.");
    },
    aoSumir: async () => {
      if (desfeito) return;
      try {
        await api(`/api/schedules/${schedule.id}`, { method: "DELETE" });
      } catch (error) {
        if (linha) linha.hidden = false;
        toast(`Não consegui remover a agenda: ${error.message}`, "error");
      }
    },
  });
}
