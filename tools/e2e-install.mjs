// Verificação E2E da instalação de plugin pela interface (CDP).
// Uso: node e2e-install.mjs <caminho-do-jar> [porta-cdp]

const jar = process.argv[2];
const porta = process.argv[3] || "9372";
const base = "http://127.0.0.1:8080";

if (!jar) {
  console.error("uso: node e2e-install.mjs <caminho-do-jar>");
  process.exit(2);
}

async function alvo() {
  for (let i = 0; i < 40; i++) {
    try {
      const lista = await (await fetch(`http://127.0.0.1:${porta}/json/list`)).json();
      const pagina = lista.find((t) => t.type === "page");
      if (pagina) return pagina;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("nenhuma página no CDP");
}

const pagina = await alvo();
const ws = new WebSocket(pagina.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });

let seq = 0;
const pendentes = new Map();
ws.onmessage = (evento) => {
  const msg = JSON.parse(evento.data);
  if (msg.id && pendentes.has(msg.id)) {
    pendentes.get(msg.id)(msg);
    pendentes.delete(msg.id);
  }
};
function comando(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve) => {
    pendentes.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function avaliar(expr) {
  const r = await comando("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text);
  return r.result?.result?.value;
}

await comando("Page.enable");
await comando("Runtime.enable");
await comando("Page.navigate", { url: `${base}/#/plugins` });
// espera a tela de plugins renderizar (o card de instalação vem do fetch)
for (let i = 0; i < 40; i++) {
  const pronto = await avaliar("!!document.querySelector('#install-path')");
  if (pronto) break;
  await new Promise((r) => setTimeout(r, 250));
}
const temCampo = await avaliar("!!document.querySelector('#install-path')");
if (!temCampo) {
  console.log('tela de plugins nao renderizou; hash atual:', await avaliar('location.hash'));
  process.exit(1);
}

const antes = await avaliar("document.querySelectorAll('.card-grid article').length");
const resultado = await avaliar(`
  (async () => {
    const campo = document.querySelector('#install-path');
    campo.value = ${JSON.stringify(jar)};
    const botoes = [...document.querySelectorAll('button')];
    botoes.find((b) => b.textContent.trim() === 'Validar').click();
    await new Promise((r) => setTimeout(r, 1200));
    const feedback = document.querySelector('.feedback');
    return feedback ? feedback.textContent.trim() : '(sem feedback)';
  })()
`);
console.log("cards antes:", antes);
console.log("feedback do validar:", resultado);

const instalado = await avaliar(`
  (async () => {
    const botoes = [...document.querySelectorAll('button')];
    botoes.find((b) => b.textContent.trim() === 'Instalar').click();
    await new Promise((r) => setTimeout(r, 2500));
    return {
      cards: document.querySelectorAll('.card-grid article').length,
      toast: document.querySelector('#toast')?.textContent?.trim() || '',
    };
  })()
`);
console.log("instalado:", JSON.stringify(instalado));

ws.close();
const ok = /válido|automação/.test(resultado) && instalado.cards >= antes;
console.log(ok ? "E2E OK" : "E2E FALHOU");
process.exit(ok ? 0 : 1);
