# Interface própria do plugin

Até a versão anterior, o console gerava um formulário a partir dos parâmetros da automação. Isso
serve para automação simples, mas não para fluxo de verdade: escolher arquivo, ver prévia, acompanhar
etapas, decidir no meio.

Agora **o plugin pode trazer a própria tela** — como a janela de um plugin de áudio. O SIA abre a
moldura, entrega os dados e recebe o pedido de execução; o desenho é do plugin.

```
┌─────────────── console do SIA ───────────────┐
│  Automações › Hello                          │
│  ┌────────────────────────────────────────┐  │
│  │  iframe (sandbox) — ui/panel.html      │  │
│  │  Saudação                              │  │
│  │  [ Camila        ]  [ Saudar ]         │  │
│  │  Ola, Camila                           │  │
│  └────────────────────────────────────────┘  │
└──────────────────────────────────────────────┘
```

## Obrigatória desde a v1

Todo plugin declara `ui`. Não existe mais o formulário gerado pelo console: se o plugin não trouxer
a página, o manifesto é recusado no carregamento com

```
ui: obrigatorio: declare ui.entry com a pagina do plugin (ex.: ui/panel.html)
```

| Situação | Interface |
|---|---|
| 1–3 campos, sem decisão | painel próprio simples (como o `hello-plugin`) |
| escolher arquivo, prévia, tabela, etapas | painel próprio completo |
| automação disparada só por agenda | painel mínimo, só para execução manual |

## Declarar no manifesto

```yaml
id: meu-plugin
kind: java
ui:
  entry: ui/panel.html   # caminho relativo dentro do pacote (obrigatório)
  width: 560             # opcional, informativo (a página usa a largura toda)
  height: 460            # opcional, informativo (ver fit)
  fit: content           # content (padrão) | area
  bridge: 18080          # opcional: porta do servidor local do plugin (ver "Ponte local")
```

`ui.fit` decide como o painel ocupa a área do console:

- **`content`** (padrão) — o painel **cresce com o conteúdo** e a **página** rola (nada é cortado).
  Precisa incluir `/panel-client.js` (ver abaixo). É o modo certo para formulários e páginas de
  documento.
- **`area`** — o painel preenche a tela disponível e **rola por dentro**. Use só quando a tela
  realmente precisa de altura cheia (abas, listas, painéis densos).

Em nenhum dos dois existe barra dupla, e nada é cortado: se a janela for curta demais para o
cabeçalho + painel, o console deixa a página rolar e o painel recebe altura útil.

Regras validadas no carregamento:

- `entry` é **relativo**, com `/`, terminando em `.html`;
- nada de `..`, caminho absoluto, `:` (drive), query ou fragmento;
- o arquivo tem de existir dentro do pacote (JAR do plugin ou pasta do plugin `kind: process`);
- `fit` só aceita `area` ou `content`;
- o plugin só serve arquivos da pasta declarada (`ui/` no exemplo). Pedir `plugin.yml` ou
  `../qualquer` é recusado com 400 antes de tocar no disco.

## Como o SIA serve esses arquivos

```
GET /api/plugins/{id}/ui/{caminho}
```

Resposta com o tipo certo (`text/html`, `text/css`, `text/javascript`, `image/png`, …), `Cache-Control:
no-cache` e limite de 5 MB por arquivo. Funciona para plugin carregado de JAR e de pasta.

## O protocolo do painel (postMessage)

O painel roda em um `iframe` com `sandbox="allow-scripts allow-forms"` — sem acesso ao `localStorage`
do console, sem `top.location`, sem cookie. A conversa é só por mensagens.

### Console → painel

| Mensagem | Quando | Conteúdo |
|---|---|---|
| `sia:init` | ao abrir | `plugin: {id, name, version}`, `automation` (a que foi clicada, ou `null`), `automations` (todas as do plugin), `bridge` (há ponte local), `local` (console aberto no próprio PC do SIA), `agenda` (`{id, name, automation, params}` quando aberto por "Ajustar os dados no painel"; senão `null`) |
| `sia:bridge-result` | resposta de `sia:bridge` | `id`, `status`, `body` (texto) |
| `sia:started` | execução aceita | `automation` |
| `sia:result` | execução terminou | `status`, `errorCode`, `message`, `outputs` **com valores**, `durationMillis`, `runId` |

### Painel → console

| Mensagem | Efeito |
|---|---|
| `sia:ready` | painel carregado (o console pode enviar `sia:init` de novo) |
| `sia:execute` | `{automation, params}` — o console executa e responde com `sia:result` |
| `sia:height` | `{height}` — opcional: o plugin prefere crescer e deixar a **página** rolar |
| `sia:close` | fecha o painel |
| `sia:bridge` | `{id, method, path, body}` — o console chama a ponte local do plugin com a chave de quem entrou |
| `sia:schedule` | `{automation, params, name, summary, replace}` — abre a tela de Agendas já preenchida (veja abaixo) |

## Ocupar a área de conteúdo (sem cortar, sem barra dupla)

O painel **não é um pop-up**: ele é o conteúdo da página do plugin. Com `ui.fit: content`, o painel
informa a altura real do próprio conteúdo e a página rola junto. Com `ui.fit: area` (padrão), o
painel preenche a área disponível e rola por dentro. Em qualquer dos dois: uma barra só e nada
cortado.

Inclua o cliente do Core — ele cuida da altura (só age no modo `content`) e dos eventos:

```html
<script src="/panel-client.js"></script>
```

Com ele:

- as mensagens do console chegam como eventos de DOM: `sia:init`, `sia:started`, `sia:result`;
- `window.sia.execute("meu-plugin.rodar", { x: 1 })` executa e o resultado vem em `sia:result`;
- `window.sia.reportarAltura()` recalcula na hora (ex.: depois de abrir um acordeão);
- `window.sia.close()` fecha o painel;
- `window.sia.schedule({...})` manda a consulta montada para a tela de Agendas (veja abaixo).

Regras de layout:

- **Deixe o conteúdo definir a altura**: nada de `height: 100vh` nem de área rolável em volta de
  tudo. O cliente mede e avisa o console.
- Se tiver uma parte que rola por dentro (uma tabela longa com cabeçalho fixo, por exemplo), dê a
  ela `overflow-y: auto` e um `max-height` — o resto da página continua crescendo normalmente.
- Sem o cliente, o painel continua abrindo: o Core usa uma altura de reserva e a página rola. Você
  perde só o ajuste fino.

Quem não pode (ou não quer) incluir o cliente pode reportar na mão:

```js
const reportar = () =>
  parent.postMessage({ type: "sia:height", height: document.documentElement.scrollHeight }, "*");
new ResizeObserver(reportar).observe(document.documentElement);
reportar();
```

> Regra de ouro: **o painel cresce, a página rola.** Se você vir duas barras, é porque o painel
> fixou altura (ou pôs `overflow` em volta de tudo) e o ajuste automático não conseguiu medir.

### Exemplo mínimo

```html
<button id="go">Executar</button>
<script>
  document.getElementById("go").onclick = () =>
    parent.postMessage({ type: "sia:execute", automation: "meu-plugin.rodar", params: { modo: "rapido" } }, "*");

  addEventListener("message", (event) => {
    const msg = event.data || {};
    if (msg.type === "sia:result") {
      console.log(msg.status, msg.outputs);   // outputs vem com valores
    }
  });
</script>
```

## Ponte local (painel usado de outro PC)

Um plugin pode ter um servidor HTTP próprio em `127.0.0.1` (por exemplo, para falar com uma extensão
do navegador). Chamá-lo direto do painel só funciona no PC do SIA: em outro computador, `127.0.0.1`
é a máquina de quem abriu. Declare `ui.bridge: <porta>` e use `window.sia.bridge(método, rota, corpo)`:

```js
const r = await window.sia.bridge("GET", "/status");         // { status, ok, json(), text() }
const dados = await r.json();
```

O console repassa a chamada para `/api/plugins/{id}/bridge/<rota>`; o SIA confere a chave
(`GET` pede leitura de execuções, `POST` pede permissão de executar) e só então fala com
`http://127.0.0.1:<porta>`. A ponte continua fechada para a rede. Arquivos escolhidos no navegador
de outro PC vão no corpo (base64; limite de 32 MB por requisição). `sia:init` traz `local`: com
`true`, abrir uma janela no PC do SIA (como o explorador do Windows) aparece para quem clicou.

### Proteja a ponte com o token do SIA

A ponte escuta em `127.0.0.1`, mas **qualquer site aberto no navegador do PC do SIA alcança
`127.0.0.1`**. Por isso o SIA manda, em toda chamada repassada, o header `X-SIA-Ponte` com um token
que só ele e o plugin conhecem (novo a cada subida). O plugin recebe o token na configuração:

```java
String token = context.config().get("sia.ponte.token").orElse(null); // null: SIA antigo
```

Na ponte, atenda as rotas do painel só quando o header bate com o token (compare em tempo
constante), não responda com `Access-Control-Allow-Origin: *` e recuse `Origin` desconhecido.
Rotas chamadas por uma extensão do navegador podem aceitar a origem `chrome-extension://...` dela.
O plugin e-CAC (`EcacSessionBridgeServer`) é o exemplo de referência.

## Agendar pelo painel

Plugins com muitas opções não cabem num formulário genérico. O painel monta a consulta (como faria
no "Executar") e chama:

```js
window.sia.schedule({
  automation: "meu-plugin.rodar",
  params: { rotinas: "a,b", pasta: "C:\\saida" },        // só texto; NUNCA senhas
  name: "Rotina A e B",                                   // sugestão; a pessoa pode trocar
  summary: [{ label: "Empresas", value: "Carteira ativa" }], // o que aparece no cartão da agenda
  replace: agendaRecebida ? agendaRecebida.id : null,     // atualiza em vez de criar outra
});
```

O SIA abre a tela de Agendas com esses dados e pergunta só **quando** e as **regras** (não sobrepor,
tentar de novo, seguir em partes). Campos sigilosos são recusados: a rotina deve buscar a senha no
cofre de segredos quando o parâmetro vier vazio.

Em "Editar", a pessoa pode clicar em **Ajustar os dados no painel**: o painel abre com
`sia:init.agenda = {id, name, automation, params}`. Preencha os campos com `params` e mande `replace: agenda.id`.

### Seguir em partes (`sia.continuar`)

Rotinas que cortam o trabalho em partes (ex.: uma fila de empresas) podem devolver a saída
`sia.continuar` com um JSON de parâmetros. Na agenda com a regra "seguir em partes" (padrão), o SIA
roda de novo na hora com esses parâmetros por cima dos originais, até a saída não vir mais (limite
de 500 partes, 5 s entre elas):

```java
if (!fila.concluida()) {
  outputs.put("sia.continuar", "{\"acao\":\"continuar\"}");
}
```

Para voltar só **mais tarde** (ex.: empresas que falharam por instabilidade e serão tentadas de novo
em 15 min), devolva também `sia.continuarApos` com os segundos de espera (até 3 h). Enquanto isso a
agenda aparece como "Aguardando nova tentativa às HH:mm" e as outras agendas rodam normalmente:

```java
outputs.put("sia.continuar", "{\"acao\":\"continuar\"}");
outputs.put("sia.continuarApos", "900");
```

## Por que os valores vêm para o painel

O histórico do SIA guarda apenas as **chaves** de saída — nunca os valores. Mas uma tela precisa
mostrar o resultado. A solução: a execução pedida pelo painel usa `POST /api/runs?wait=true`, que
devolve as saídas **em memória** para quem chamou, sem gravá-las:

```
POST /api/runs?wait=true
{"runId":"9ac2…","status":"SUCCESS","outputs":{"saudacao":"Ola, Camila"},"durationMillis":594}

GET /api/runs?limit=1      → outputs: ["saudacao"]   (só a chave, como sempre)
```

Isso mantém a decisão D8 (nada sensível em banco) e ainda permite tela rica.

## O que o painel **não** pode

- ler ou gravar dados fora do que recebe nas mensagens;
- acessar `localStorage`/cookies do console (sandbox);
- abrir janela, navegar o topo ou rodar plugin de terceiro;
- executar automação sem permissão: o pedido passa pelo Core, que aplica as mesmas regras.

## Conta, servidor e senha não vão no painel

Dados técnicos que mudam pouco (conta, servidor, porta, senha, token) ficam na aba
**Configurações** do plugin, declarados em `settings` no manifesto. O console desenha o formulário,
valida e guarda as senhas no cofre; o painel só lê o resultado. Veja
[PLUGIN_GUIDE.md, seção 12](PLUGIN_GUIDE.md#12-configurações-do-plugin-aba-configurações).

## Checklist de um painel

- [ ] `ui.entry` no manifesto e arquivo dentro do pacote
- [ ] funciona em 520×460 (tamanho padrão) e em tela estreita
- [ ] trata `sia:result` com `status`, `errorCode` e `outputs` vazios
- [ ] desabilita o botão enquanto executa (evita duplo clique)
- [ ] não depende de recurso externo (CDN, fonte remota)
- [ ] testado com `hello-plugin` como referência

## Referência

[examples/hello-plugin](https://github.com/pedrojjsf/sistema-integrado-de-automacoes/tree/main/examples/hello-plugin)
tem um painel completo (formulário, botão, resultado e mensagens de erro).
