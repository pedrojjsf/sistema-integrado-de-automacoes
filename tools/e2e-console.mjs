// E2E do console para o CI, sem dependências: dirige um Chrome/Edge headless por CDP contra um SIA
// recém-subido. Falha se qualquer tela quebrar ou se o navegador registrar exceção/erro de script.
//
// Uso:  node tools/e2e-console.mjs
// Ambiente:
//   SIA_URL    (padrão http://127.0.0.1:18080)  SIA já no ar
//   SIA_TOKEN  (obrigatório)                     chave com papel admin
//   CDP_URL    (padrão http://127.0.0.1:9333)   navegador com --remote-debugging-port
//   HELLO_JAR  (opcional)                        jar do examples/hello-plugin para instalar antes
// Precisa de Node 22+ (WebSocket global).

const SIA = (process.env.SIA_URL || "http://127.0.0.1:18080").replace(/\/$/, "");
const TOKEN = process.env.SIA_TOKEN || "";
const CDP = (process.env.CDP_URL || "http://127.0.0.1:9333").replace(/\/$/, "");
const HELLO_JAR = process.env.HELLO_JAR || "";

for (const evento of ["unhandledRejection", "uncaughtException"]) {
  process.on(evento, (erro) => {
    console.error("\nE2E ERRO: " + (erro?.stack || erro));
    process.exit(1);
  });
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const falhas = [];
const ok = (msg) => console.log("  ok  " + msg);
function confere(condicao, msg) {
  if (condicao) ok(msg);
  else {
    falhas.push(msg);
    console.log("  FALHOU  " + msg);
  }
}

if (!TOKEN) {
  console.error("defina SIA_TOKEN");
  process.exit(2);
}
if (typeof WebSocket === "undefined") {
  console.error("este script precisa de Node 22+ (WebSocket global)");
  process.exit(2);
}

async function api(path, options = {}) {
  const resposta = await fetch(SIA + path, {
    ...options,
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const texto = await resposta.text();
  if (!resposta.ok) throw new Error(`${options.method || "GET"} ${path}: HTTP ${resposta.status} ${texto}`);
  return texto ? JSON.parse(texto) : null;
}

async function aguardaSia() {
  for (let i = 0; i < 120; i++) {
    try {
      return await api("/api/health");
    } catch {
      await esperar(500);
    }
  }
  throw new Error(`SIA não respondeu em ${SIA}`);
}

async function abreAba() {
  for (let i = 0; i < 60; i++) {
    try {
      const criada = await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" });
      if (criada.ok) return await criada.json();
    } catch {}
    await esperar(500);
  }
  throw new Error(`navegador não respondeu em ${CDP}`);
}

function sessao(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let seq = 0;
  const pendentes = new Map();
  const ouvintes = [];
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pendentes.has(msg.id)) {
      const { resolve, reject } = pendentes.get(msg.id);
      pendentes.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    } else if (msg.method) {
      ouvintes.forEach((f) => f(msg));
    }
  });
  return {
    pronto: new Promise((r, j) => {
      ws.addEventListener("open", r);
      ws.addEventListener("error", j);
    }),
    enviar(method, params = {}) {
      const id = ++seq;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => pendentes.set(id, { resolve, reject }));
    },
    ouvir: (f) => ouvintes.push(f),
    fechar: () => ws.close(),
  };
}

// ---------- preparo pela API ----------
console.log(`SIA em ${SIA}`);
const saude = await aguardaSia();
ok(`SIA no ar (auth=${saude.auth})`);

let rotina = null;
if (HELLO_JAR) {
  const instalado = await api("/api/plugins/install", { method: "POST", body: JSON.stringify({ path: HELLO_JAR }) });
  ok(`plugin ${instalado.id} instalado`);
  const feita = await api("/api/runs?wait=true", {
    method: "POST",
    body: JSON.stringify({ automation: "hello.say", params: { nome: "CI" } }),
  });
  confere(feita.status === "SUCCESS", `rotina hello.say executada (${feita.status})`);
  rotina = feita.runId;
}

// ---------- navegador ----------
const aba = await abreAba();
const cdp = sessao(aba.webSocketDebuggerUrl);
await cdp.pronto;
const errosDoNavegador = [];
cdp.ouvir((msg) => {
  if (msg.method === "Runtime.exceptionThrown") {
    const d = msg.params.exceptionDetails;
    errosDoNavegador.push(`exceção: ${d.exception?.description || d.text} (${d.url || ""}:${d.lineNumber})`);
  }
  if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
    errosDoNavegador.push("console.error: " + msg.params.args.map((a) => a.value ?? a.description).join(" "));
  }
  if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") {
    // 401 do /api antes do login é esperado; o resto (404 de script, CSP) não
    const e = msg.params.entry;
    if (!/401/.test(e.text)) errosDoNavegador.push(`log: ${e.text} ${e.url || ""}`);
  }
});
await cdp.enviar("Page.enable");
await cdp.enviar("Runtime.enable");
await cdp.enviar("Log.enable");
await cdp.enviar("Emulation.setDeviceMetricsOverride", { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });

async function avaliar(expressao) {
  const r = await cdp.enviar("Runtime.evaluate", { expression: expressao, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}

async function aguarda(expressao, ms = 8000) {
  const limite = Date.now() + ms;
  while (Date.now() < limite) {
    try {
      if (await avaliar(expressao)) return true;
    } catch {}
    await esperar(150);
  }
  return false;
}

// começa sem sessão salva
await cdp.enviar("Page.navigate", { url: `${SIA}/index.html` });
await aguarda("document.readyState === 'complete'");
await avaliar("localStorage.clear()");
await cdp.enviar("Page.reload", {});
await esperar(500);
await aguarda("document.readyState === 'complete'");

confere(await aguarda("!document.querySelector('#login').hidden"), "tela de entrada aparece sem chave");
confere(
  (await avaliar("[...document.scripts].filter(s => s.src.includes('/js/')).length")) >= 10,
  "scripts do console carregados",
);

await avaliar(`(() => {
  document.querySelector('#token-input').value = ${JSON.stringify(TOKEN)};
  document.querySelector('#login-form').requestSubmit();
})()`);
confere(await aguarda("document.querySelector('#login').hidden"), "entrou com a chave");

const telas = [
  ["painel", null],
  ["automacoes", "O que o SIA sabe fazer"],
  ["historico", "Histórico de execuções"],
  ["agendas", "Rotinas agendadas"],
  ["workflows", "Fluxos"],
  ["plugins", "Plugins"],
  ["acessos", null],
];
for (const [tela, titulo] of telas) {
  await avaliar(`location.hash = '#/${tela}'`);
  const carregou = await aguarda(
    `(() => { const t = document.querySelector('main h1')?.textContent || '';
       return location.hash === '#/${tela}' && t.trim().length > 0 && !document.querySelector('main .skeleton')
         && ${titulo ? `t.includes(${JSON.stringify(titulo)})` : "true"}; })()`,
  );
  const visto = await avaliar("(document.querySelector('main h1')?.textContent || '').trim()");
  confere(carregou, `tela ${tela} abriu ("${visto}")`);
}

if (HELLO_JAR) {
  await avaliar("location.hash = '#/plugins'");
  confere(await aguarda("document.querySelector('main').innerText.includes('hello-plugin') || document.querySelector('main').innerText.includes('Hello')"), "plugin instalado aparece em Plugins");
  await avaliar("location.hash = '#/historico'");
  confere(
    await aguarda("/hello\\.say|Dizer ola/i.test(document.querySelector('main').innerText)"),
    `execução ${rotina?.slice(0, 8)} aparece no Histórico`,
  );
}

await avaliar("location.hash = '#/agendas'");
const botaoNovaAgenda = "[...document.querySelectorAll('main button')].find(b => /nova agenda/i.test(b.textContent))";
confere(await aguarda(`!!${botaoNovaAgenda}`), "botão Nova agenda disponível");
await avaliar(`${botaoNovaAgenda}.click()`);
confere(await aguarda("/Agendar uma rotina/.test(document.querySelector('#drawer')?.innerText || '')"), "formulário de nova agenda abre");
await avaliar("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");

await avaliar("document.querySelector('#logout').click()");
confere(await aguarda("!document.querySelector('#login').hidden"), "sair volta para a tela de entrada");

confere(errosDoNavegador.length === 0, "nenhum erro de script no navegador");
errosDoNavegador.forEach((e) => console.log("    " + e));

cdp.fechar();
await fetch(`${CDP}/json/close/${aba.id}`).catch(() => {});
console.log(falhas.length ? `\nE2E FALHOU (${falhas.length})` : "\nE2E OK");
process.exit(falhas.length ? 1 : 0);
