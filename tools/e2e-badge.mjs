// Verifica o selo de falhas: aparece, some ao abrir o Histórico e não volta sem falha nova.
const porta = process.argv[2] || "9377";
const base = "http://127.0.0.1:8080";

async function alvo() {
  for (let i = 0; i < 40; i++) {
    try {
      const lista = await (await fetch(`http://127.0.0.1:${porta}/json/list`)).json();
      const pagina = lista.find((t) => t.type === "page");
      if (pagina) return pagina;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("sem pagina no CDP");
}

const pagina = await alvo();
const ws = new WebSocket(pagina.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const pendentes = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pendentes.has(m.id)) { pendentes.get(m.id)(m); pendentes.delete(m.id); }
};
const comando = (method, params = {}) => {
  const id = ++seq;
  return new Promise((resolve) => { pendentes.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
};
async function avaliar(expr) {
  const r = await comando("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text);
  return r.result?.result?.value;
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

await comando("Page.enable");
await comando("Runtime.enable");

// estado limpo: sem "visto", o selo deve considerar as últimas 24h
await comando("Page.navigate", { url: `${base}/#/painel` });
await esperar(3500);
await avaliar("localStorage.removeItem('sia.historico.visto')");
await comando("Page.reload", {});
await esperar(3500);

const inicial = await avaliar(`(() => {
  const b = document.querySelector('#history-badge');
  return { texto: b.textContent, oculto: b.hidden, title: b.title };
})()`);
console.log("painel, sem visita anterior:", JSON.stringify(inicial));

await avaliar("location.hash = '#/historico'");
await esperar(2500);
const noHistorico = await avaliar(`(() => {
  const b = document.querySelector('#history-badge');
  return { texto: b.textContent, oculto: b.hidden };
})()`);
console.log("dentro do histórico:", JSON.stringify(noHistorico));

await avaliar("location.hash = '#/painel'");
await esperar(2500);
const voltou = await avaliar(`(() => {
  const b = document.querySelector('#history-badge');
  return { texto: b.textContent, oculto: b.hidden };
})()`);
console.log("de volta ao painel:", JSON.stringify(voltou));

ws.close();
const ok = inicial.oculto === false && noHistorico.oculto === true && voltou.oculto === true;
console.log(ok ? "SELO OK" : "SELO FALHOU");
process.exit(ok ? 0 : 1);
