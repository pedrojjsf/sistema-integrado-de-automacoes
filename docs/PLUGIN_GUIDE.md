# Guia do autor de plugin — SIA

Este guia é o caminho completo: gerar, implementar, testar, validar e operar um plugin no
**Sistema Integrado de Automações**. O exemplo de referência é o
[`hello-plugin`](../examples/hello-plugin), mínimo e executável.

---

## 1. Antes de escrever código: escolha o modo

| | `kind: java` | `kind: process` |
|---|---|---|
| Depende de `sia-api`? | sim | não — só do protocolo JSON Lines |
| Linguagem | Java 23+ | qualquer (Python, Node, Go, shell) |
| Isolamento de falha | bulkhead (divide a JVM do daemon) | total: crash fica no filho |
| Latência por execução | ~0 | start do processo |
| Paralelismo | até 4 runs simultâneos | **1 run por vez** (protocolo v1) |
| Melhor para | automação de negócio em Java | wrapper de ferramenta externa, script, protótipo |

Regra prática: **a automação já é um CLI?** → `process`. **Vai usar `Storage`, `Secrets` e
`ProcessRunner` com frequência?** → `java`. Um adaptador `java` sobre uma CLI é o padrão quando a
automação já existe como executável (ADR-0002).

---

## 2. Gerar o esqueleto

```bash
mvn archetype:generate -DinteractiveMode=false \
  -DarchetypeGroupId=com.accord \
  -DarchetypeArtifactId=sia-plugin-archetype \
  -DarchetypeVersion=1.1.0-SNAPSHOT \
  -DgroupId=com.accord.plugins \
  -DartifactId=meu-plugin \
  -Dversion=1.0.0 \
  -DpluginId=meu-plugin \
  -Dpackage=com.accord.plugins.meu
```

Saída:

```
meu-plugin/
├── pom.xml
├── plugin.yml
└── src/main/java/com/accord/plugins/meu/
    ├── SamplePlugin.java
    └── SampleAutomation.java
    └── src/test/java/.../SamplePluginTest.java
```

O projeto já compila e o teste passa **sem edição**: `cd meu-plugin && mvn test`.

---

## 3. O manifesto (`plugin.yml`)

```yaml
id: meu-plugin                # ^[a-z][a-z0-9-]{2,63}$ — minúsculo, com hífen
name: Meu Plugin
version: 1.0.0                # SemVer do plugina
api-version: "1.0"            # major precisa casar com o Core
requires-sia: 1.1.0           # opcional: versão mínima do SIA (x.y.z)
author: Time de Automação
description: Uma frase sobre o que o plugin faz
kind: java                    # java | process
main: com.accord.plugins.meu.SamplePlugin   # só no kind=java
ui:                           # OBRIGATÓRIO: a tela do plugin
  entry: ui/panel.html
  width: 560
  height: 460
permissions: [storage]        # mínimo necessário — deny-by-default
settings:                     # opcional: campos da aba "Configurações" (seção 12)
  - key: api.usuario
    label: Usuário
```

No modo `process` troque `main` por:

```yaml
kind: process
command: ["python", "main.py"]   # caminho relativo ao pacote, ou nome no PATH
ui:
  entry: ui/panel.html
```

O validador recusa: campo desconhecido, id fora do formato, versão fora de SemVer, `api-version`
incompatível, `requires-sia` maior que a versão do SIA (a mensagem diz qual SIA instalar), `kind` ausente, `main` faltando (java) ou `command` faltando (process), caminho
absoluto, `..`, protocolo diferente de `stdio-jsonl-v1`, permissão desconhecida, dependência
inexistente, `requires-os` inválido, **`ui` ausente** e `settings` inválido (chave, tipo, `select` sem
opções, `password` com `default`).

---

## 4. O contrato

```java
public final class MeuPlugin implements AutomationPlugin {
  public PluginMetadata metadata() { ... }              // estável durante toda a vida
  public List<Automation> automations() { ... }         // declarativo, sem IO
  public void initialize(PluginContext ctx) { ... }     // 1x, após carga
  public void shutdown() { ... }                        // idempotente
}

public final class MinhaAutomacao implements Automation {
  public AutomationDescriptor describe() { ... }        // nome, params, persistOutputs
  public AutomationResult execute(AutomationContext ctx) { ... }
}
```

`describe()` e `execute()` ficam no **mesmo objeto** de propósito: o catálogo não pode divergir do
código.

### Parâmetros e dado sensível

```java
ParamSpec.optional("smtpSenha", ParamType.STRING, "senha do SMTP").asSensitive()
```

`sensitive` é o que faz o Core redigir o valor em log, mensagem de erro e saída de processo — e
proibir `defaultValue`. Marque **sempre** que o valor for senha, token, PIN, CPF ou dado pessoal.

### Como o campo aparece nas agendas (`ParamUi`)

Os formulários genéricos do console (Agendas) montam o campo conforme a marca do parâmetro. O valor
continua sendo texto; só a tela muda:

```java
ParamSpec.optional("certificado", ParamType.STRING, "Certificado A1 (.pfx ou .p12)").asFile(".pfx,.p12"),
ParamSpec.optional("pasta", ParamType.STRING, "Pasta de destino").asFolder(),
ParamSpec.optional("competencia", ParamType.STRING, "Competência: vazio usa o mês atual").asMonth(),
ParamSpec.optional("periodo", ParamType.STRING, "Período").asPeriod(), // "", mes_anterior, AAAA-MM, AAAA-MM-DD, A..B, todos
ParamSpec.optional("rotinas", ParamType.STRING, "Rotinas", "a,b")
    .withChoices(ParamUi.choice("a", "Rotina A"), ParamUi.choice("b", "Rotina B")), // várias, "a,b"
ParamSpec.optional("origem", ParamType.STRING, "Empresas", "todas")
    .withChoice(ParamUi.choice("todas", "Todas"), ParamUi.choice("ativas", "Só ativas")), // uma
ParamSpec.optional("configJson", ParamType.STRING, "Configuração técnica").asAdvanced()   // recolhido
```

- `asFile`/`asFolder` abrem um navegador do **computador do SIA** (é ele quem usa o caminho na hora
  de rodar), não o explorador de quem clicou. O texto continua editável.
- O rótulo é o trecho da descrição antes de `.`, `(` ou `:`; o resto vira a ajuda embaixo do campo.
- Plugin que usa essas marcas exige o SIA com `ParamUi` (SIA antigo não carrega o plugin).

### Saída

```java
return AutomationResult.success(Map.of("protocolo", protocolo), "enviado");
```

O histórico guarda apenas as **chaves** de saída. Para encadear passos de workflow, os valores
existem em memória durante a execução.

---

## 5. Serviços disponíveis

Tudo vem do contexto — o plugin nunca recebe o Core:

| Serviço | Permissão | Uso |
|---|---|---|
| `ctx.log()` | — | log estruturado; **sem interpolação de valores** |
| `ctx.config()` | — | configuração do plugin: o que o usuário salvou na aba "Configurações" (seção 12), senão o `default` do manifesto, senão o `config.yml` |
| `ctx.storage()` | `storage` | chave-valor namespaced por plugin |
| `ctx.secrets()` | `secrets` | segredo resolvido por nome, escopado ao plugin (inclui os campos `password` da aba "Configurações") |
| `ctx.events()` | — | eventos para outros plugins (não persistidos) |
| `ctx.processes()` | `process` | executar processo pela allowlist do Core |
| `ctx.progress()` | — | progresso (vira SSE no daemon) |
| `ctx.cancellation()` | — | cancelamento cooperativo |

**Proibido no plugin:** `static` mutável, `System.out`, `ExecutorService` próprio,
`ProcessBuilder` direto e credencial literal no código.

---

## 6. Testar com o `PluginTestKit`

```java
try (PluginTestKit kit = PluginTestKit.start(new MeuPlugin(), Permissions.all())) {
  kit.run("meu-plugin.enviar", Map.of("destino", "x"))
     .assertSuccess()
     .assertNoSensitiveData("senha");
}
```

| Método | Para que serve |
|---|---|
| `Permissions.none()` | prova que o plugin só funciona com a permissão declarada |
| `Permissions.of(STORAGE)` | testa cada permissão isoladamente |
| `result.assertSuccess()` | falha com status, `errorCode` e mensagem |
| `result.assertFailure("CODE")` | caminho de erro esperado |
| `result.assertNoSensitiveData(valor)` | garante que o valor não vazou para o log |

O kit sobe SQLite temporário, engine e contexto — sem daemon, sem HTTP, sem tocar `data/sia.db`.

---

## 7. Validar e instalar

O JAR precisa conter o `plugin.yml` (o archetype já coloca em `src/main/resources`).

```bash
# 1. valida sem instalar
curl -s -X POST localhost:8080/api/plugins/validate \
  -H "Authorization: Bearer $SIA_TOKEN" -H "Content-Type: application/json" \
  -d '{"path":"/caminho/meu-plugin-1.0.0.jar"}'
# {"id":"meu-plugin","version":"1.0.0","kind":"java","mainClassPresent":true}

# 2. instala (copia, extrai manifesto, carrega e habilita)
curl -s -X POST localhost:8080/api/plugins/install \
  -H "Authorization: Bearer $SIA_TOKEN" -H "Content-Type: application/json" \
  -d '{"path":"/caminho/meu-plugin-1.0.0.jar"}'

# 3. executa
java -jar sia-cli/target/sia-cli-1.1.0-SNAPSHOT-all.jar --token $SIA_TOKEN run meu-plugin.enviar -p destino=x
```

### Operação do dia a dia

```bash
sia-cli plugins                      # estado e automações por plugin
sia-cli automations                  # catálogo com parâmetros
sia-cli runs --limit 20              # histórico (ator, trigger, status)
sia-cli logs <runId>                 # log da execução
sia-cli cancel <runId>               # cancelamento cooperativo
```

Agendar:

```bash
curl -X POST localhost:8080/api/schedules -H "Authorization: Bearer $SIA_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"automation":"meu-plugin.enviar","trigger":{"type":"cron","expression":"0 0 3 * * *"},"params":{}}'
```

Encadear em workflow (`workflows/meu-processo.yml`):

```yaml
name: meu-processo
steps:
  - id: baixar
    use: demo.baixar
  - id: avisar
    use: meu-plugin.enviar
    needs: [baixar]
    with:
      destino: "${steps.baixar.outputs.arquivo}"
```

---

## 8. Problemas comuns

| Sintoma | Causa provável | Solução |
|---|---|---|
| `PERMISSION_DENIED` | serviço usado sem permissão no manifesto | declarar em `permissions` e republicar |
| `metadata.apiVersion incompativel` | plugin compilado contra outra major | recompilar contra a API 1.x atual |
| `handshake falhou` (process) | plugin não respondeu `describe` em 15 s | conferir se o processo lê `stdin` e escreve JSON por linha |
| `RECURSO_OCUPADO` (exemplo do plugin) | o programa externo está aberto e usa o mesmo arquivo/porta | fechar o programa antes de rodar |
| `PLUGIN_TIMEOUT` | plugin passou do tempo do passo | reduzir trabalho ou aumentar timeout na automação |
| `ClassNotFoundException` no plugin | classe faltando no JAR (fora do shade) | empacotar dependências no artefato |

---

## 9. Definition of Done de um plugin

- [ ] manifesto válido (`plugin validate` verde)
- [ ] sem `static` mutável, `System.out` ou `ProcessBuilder`
- [ ] permissões mínimas declaradas
- [ ] `sensitive` marcado em senha, token, PIN e dado pessoal
- [ ] testes com `PluginTestKit`: caminho feliz **e** permissão negada
- [ ] `assertNoSensitiveData` no teste com dado sensível
- [ ] `shutdown()` idempotente, sem thread ou conexão vazando
- [ ] `mvn verify` do plugin verde
- [ ] `ui.entry` no manifesto e página testada em 520×460
- [ ] painel inclui `/panel-client.js` e cresce como conteúdo (a página rola, nada é cortado)
- [ ] conta, servidor e senha ficam em `settings` (aba "Configurações"), não em campo do painel
- [ ] nenhum segredo em `config.yml`, `default` ou arquivo do plugin: só em campo `password`

---

## 10. Interface própria do plugin (obrigatória)

Todo plugin entrega a **própria tela** — escolher arquivo, mostrar prévia, acompanhar etapas. É
obrigatório declarar no manifesto:

```yaml
ui:
  entry: ui/panel.html   # dentro do pacote
  width: 520
  height: 460
```

O console abre essa página num painel isolado e conversa por mensagens:

```js
parent.postMessage({ type: "sia:execute", automation: "meu-plugin.rodar", params: { x: 1 } }, "*");
addEventListener("message", (e) => { if (e.data.type === "sia:result") mostrar(e.data.outputs); });
```

O painel **é o conteúdo** da página do plugin (não é pop-up): inclua `<script src="/panel-client.js"></script>`
e o Core ajusta a altura sozinho — o painel cresce e a página rola, sem cortar e sem barra dupla.
Regra completa e exemplo em [PLUGIN_UI.md](PLUGIN_UI.md#ocupar-a-área-de-conteúdo-sem-cortar-sem-barra-dupla).

O resultado chega **com valores** (execução `wait=true`), mas o histórico continua guardando apenas as
chaves. Guia completo do painel e do protocolo: [PLUGIN_UI.md](PLUGIN_UI.md).

## 11. Versionamento

- **Versão do plugin** (`version`): SemVer. `fix` → patch, automação nova → minor, mudança
  incompatível em parâmetro ou saída → major.
- **Versão da API** (`api-version`): o Core rejeita major diferente. Deprecação de método público usa
  `@Deprecated(forRemoval = true)` com uma minor de aviso antes da remoção.
- Compatibilidade binária é verificada compilando os plugins de exemplo contra a API publicada.

---

## 12. Configurações do plugin (aba "Configurações")

Conta, servidor, senha e outros dados que **mudam pouco e são técnicos** não pertencem ao painel
do plugin: ali o usuário se confunde e a senha fica exposta. O plugin declara esses campos em
`settings` e o console desenha o formulário na aba **Plugins › (plugin) › Configurações**, acima dos
dados do plugin. O painel continua para o trabalho do dia a dia.

```yaml
permissions: [secrets]          # necessário para ler os campos password
settings:
  - key: smtp.usuario           # ^[a-z][a-z0-9._-]{0,63}$, única no manifesto
    group: E-mails aos clientes # campos com o mesmo group ficam juntos, na ordem do manifesto
    label: E-mail que envia
    type: email
    help: A caixa do escritório usada para enviar.
  - key: smtp.senha
    group: E-mails aos clientes
    label: Senha desse e-mail
    type: password              # vai para o cofre; nunca volta para a tela
  - key: smtp.porta
    group: Servidor de envio (técnico)
    label: Porta
    type: number
    default: "465"              # texto entre aspas
  - key: smtp.seguranca
    group: Servidor de envio (técnico)
    label: Segurança
    type: select
    default: ssl
    options:
      - { value: ssl, label: "SSL (porta 465)" }
      - { value: starttls, label: "STARTTLS (porta 587)" }
```

| Campo | Obrigatório | Observação |
|---|---|---|
| `key` | sim | chave lida pelo plugin |
| `label` | não | texto do campo (sem ele, aparece a `key`) |
| `type` | não | `text` (padrão), `email`, `number`, `select` ou `password` |
| `group` | não | título do bloco; sem ele, "Configurações" |
| `help` | não | linha de ajuda abaixo do campo |
| `default` | não | valor usado enquanto o usuário não salvar outro; **proibido** em `password` |
| `options` | só em `select` | lista de `{value, label}` |
| `required` | não | `true` recusa salvar o campo vazio |

### Validação ao salvar

O Core valida antes de gravar e devolve 400 com a mensagem:

- `number`: inteiro (até 9 dígitos);
- `email`: um ou mais e-mails separados por vírgula, ponto e vírgula ou espaço;
- `select`: só um dos `options[].value`;
- qualquer campo: até 2000 caracteres e, com `required: true`, não vazio.

Validação do **sentido** do valor (servidor que responde, porta que combina com a segurança) é do
plugin: avise no painel ou no resultado da automação.

### Como o plugin lê

```java
@Override
public void initialize(PluginContext ctx) {
  this.config = ctx.config();      // guarde a referência: ela lê o valor atual a cada chamada
  this.segredos = ctx.secrets();
}

String host = config.get("smtp.host", "");
int porta = Integer.parseInt(config.get("smtp.porta", "465"));
String senha = segredos.get("smtp.senha");  // campo password: mesma key, pelo cofre
```

- `ctx.config()` devolve o que o usuário salvou; senão o `default` do manifesto; senão o
  `config.yml`. Valor vazio conta como "não informado".
- A mudança vale **na hora**, sem reiniciar o plugin: não copie o valor para um campo no
  `initialize`. Guarde a `Configuration` e leia quando for usar.
- `AutomationContext` não tem `config()`. Se a automação precisa da configuração, o plugin a guarda
  no `initialize` e a repassa.

### Senhas (`type: password`)

- O valor vai para o **cofre** do SIA (`ctx.secrets()`, mesma `key`) e nunca para o JSON de
  configurações, para o log ou para a resposta da API.
- No Windows, o cofre grava a variável de ambiente **do usuário** `SIA_SECRET_<PLUGIN>_<KEY>`
  (sem administrador; o valor vai pela entrada padrão do PowerShell, nunca pela linha de comando).
  Ela vale na hora e continua valendo depois de reiniciar o SIA. Se não der para gravar, a resposta
  traz `secretsPersisted: false` e a tela avisa que a senha vale só até reiniciar.
- A tela mostra apenas se a senha **já está definida**. Deixar o campo vazio mantém a atual.
- Uma variável `SIA_SECRET_...` criada antes (por `setx`, por exemplo) continua valendo: a tela
  mostra "já definida".

### Onde fica

| O quê | Onde |
|---|---|
| campos comuns | `<pasta do banco>/plugin-settings/<plugin>.json` (ex.: `data/plugin-settings/meu-plugin.json`) |
| senhas | cofre: variável de usuário `SIA_SECRET_<PLUGIN>_<KEY>` (ex.: `SIA_SECRET_MEU_PLUGIN_SMTP_SENHA`) |

### API

```
GET  /api/plugins/{id}/settings
POST /api/plugins/{id}/settings   {"values": {"smtp.usuario": "a@b.com", "smtp.senha": "..."}}
```

A resposta traz `fields` com `key`, `label`, `type`, `help`, `group`, `required`, `options` e:

- `value` nos campos comuns;
- `defined` (`true`/`false`) nos campos `password`, nunca o valor.

O `POST` só altera as chaves enviadas. A lista de plugins (`GET /api/plugins`) traz `hasSettings`
para o console saber se mostra o formulário.

### Quando usar `settings` e quando usar o painel

| Dado | Onde |
|---|---|
| conta, servidor, porta, senha, token | `settings` |
| nome do escritório, assinatura padrão | `settings` |
| o que consultar agora, filtros, período, lista de CNPJs | painel |
| decisões do dia a dia (aprovar, revisar, enviar) | painel |

Exemplo real: o plugin `ecac-automacao-fiscal` tirou a conta de envio de e-mail do painel e a
declarou em `settings`. O painel só mostra um resumo ("Envia como ... pelo servidor ...") e o
caminho até a aba Configurações.
