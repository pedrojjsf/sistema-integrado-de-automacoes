# SIA — Sistema Integrado de Automações

Plataforma de automação extensível: um **Core** pequeno que descobre, autoriza e executa **plugins**,
agenda execuções e orquestra tudo em **workflows** — sem conhecer a lógica de nenhuma automação.

- **Core:** Java 23, SQLite, daemon HTTP com REST, CLI cliente, permissões deny-by-default.
- **Plugins:** em Java (`kind: java`) ou em qualquer linguagem (`kind: process`, JSON Lines).
- **Regra da casa:** nada sensível em banco ou log — só *quem*, *quando* e *o quê*.

## Instalar em outro computador (pacote com Java embutido)

Para usar o SIA num PC do escritório não precisa de Java nem do código: baixe o
`sia-<versão>-windows-x64.zip` (Releases do GitHub, ou o artefato `sia-windows-x64` do CI),
descompacte numa pasta como `C:\SIA` e siga o `LEIA-ME.txt` de dentro. Em resumo:
`bin\iniciar-sia.cmd`, abrir `http://127.0.0.1:8080` e instalar os plugins pelo console.
Os scripts usam o Java do próprio pacote (`runtime\`), feito com `jlink`.

Para montar o pacote a partir do código (precisa de JDK 23+ em `JAVA_HOME`):

```bat
mvnw.cmd -DskipTests package
powershell -NoProfile -ExecutionPolicy Bypass -File tools\empacotar.ps1
:: -> dist\sia-<versão>-windows-x64.zip (~60 MB)
```

**Versão.** A versão do `pom.xml` raiz é a única fonte: o build grava ela no SIA (`/api/health`,
rodapé do console, `sia.cmd --version`) e no nome do pacote. Para trocar em todo o projeto:
`powershell -File tools\nova-versao.ps1 1.2.0`. Para **publicar** uma versão, envie a tag
(`git tag v1.2.0` + `git push origin v1.2.0`): o workflow `release` roda os testes, monta o
pacote e cria a Release com o zip.

**Atualizar um SIA instalado:** pare o SIA, descompacte a versão nova em outra pasta e copie para
ela `data`, `plugins` e `config` (e `workflows`, se tiver fluxos seus).

## Rodar a partir do código

Requer **JDK 23** (o enforcer confere; JDK 25 LTS também passa). Os scripts `sia.cmd`/`siad.cmd`
usam `%JAVA_HOME%` quando existe, então funcionam mesmo com outro `java` no PATH.

```bat
:: empacota os jars do daemon e do CLI; -DskipTests pula a suíte na primeira vez
:: (rode ./mvnw clean verify uma vez quando quiser o gate de cobertura + testes)
mvnw.cmd -DskipTests package

:: iniciar (abre uma janela com o daemon; fechá-la encerra o SIA)
sia.cmd start

:: conferir / parar
sia.cmd status
sia.cmd stop

:: usar
sia.cmd plugins
sia.cmd run hello.say
```

No Linux/macOS: `bin/sia start|stop|status` e `bin/siad` (equivalentes `.sh`).

### Manter no ar (sem administrador)

`sia.cmd start` abre uma janela: fechá-la derruba o SIA. Para uso contínuo, use o supervisor, que
roda sem janela e sobe o SIA de novo se ele cair (esperando cada vez mais se ele cair logo ao subir):

```bat
:: liga o início automático (atalho na pasta Inicializar do usuário) e já sobe o SIA
bin\inicio-automatico.cmd agora

:: parar de verdade (o supervisor vê o aviso e não reinicia)
bin\parar-sia.cmd

:: desligar o início automático
bin\inicio-automatico.cmd remover
```

O supervisor usa `config\lan.yml` se existir, senão `config\local.yml`, e registra cada subida e
queda em `logs\supervisor.log`. Variáveis de ambiente (ex.: `SIA_TLS_SENHA`) definidas com `setx`
valem para ele.

### O que o SIA faz sozinho

- **Execução interrompida**: se o SIA cair com execuções rodando, ao subir elas ficam como
  `INTERRUPTED` (código `SIA_RESTARTED`) no histórico, em vez de "rodando" para sempre.
- **Agendas**: o último resultado de cada agenda fica no banco e volta depois de reiniciar. Um lote
  em partes (`sia.continuar`) que estava no meio continua de onde parou, respeitando a espera que
  faltava; uma execução simples interrompida roda de novo só no próximo horário. Campo sigiloso da
  rotina nunca é gravado.
- **Cópia do banco**: uma por dia em `data\backups\sia-AAAAMMDD.db` (as 7 mais recentes ficam).
  Para restaurar: pare o SIA e copie o arquivo por cima de `data\sia.db`.
- **Limpeza**: execuções terminadas há mais de 180 dias (e o log delas) são apagadas.
- **Aviso de agenda com falha por e-mail** (opcional): depois de esgotar as novas tentativas, no
  máximo um e-mail por agenda por hora. Só vai o nome da agenda, a rotina, o motivo e a hora.

```yaml
maintenance:
  backup-keep: 7          # 0 desliga a cópia
  runs-keep-days: 180     # 0 guarda tudo
  # backup-directory: D:/copias-sia

notifications:
  email:
    host: smtp.seudominio.com.br
    security: ssl         # ssl (465) ou starttls (587)
    user: avisos@seudominio.com.br
    to: [escritorio@seudominio.com.br]
    # a senha nunca vai no YAML: setx SIA_SMTP_SENHA "..." (ou password-env: OUTRA_VARIAVEL)
```

### Adicionar um plugin

Pelo console: **Plugins → Escolher arquivo .jar** (ou arraste o arquivo para o cartão). Funciona de
qualquer PC da rede: o arquivo vai do navegador para o SIA. Se o plugin já estiver instalado, o
console mostra as duas versões e só troca depois da confirmação — **sem reiniciar o SIA**, mantendo
configurações e senhas do plugin; se a versão nova não carregar, a anterior volta a funcionar.
Plugin que pede um SIA mais novo (`requires-sia`) é recusado com a versão que falta.

Por API (o mesmo do console, ou com um caminho que já está no computador do SIA):

```bash
curl -X POST "localhost:8080/api/plugins/upload?atualizar=true" \
  -H "Content-Type: application/java-archive" --data-binary @meu-plugin-1.0.0.jar

curl -X POST localhost:8080/api/plugins/install \
  -H "Content-Type: application/json" \
  -d '{"path":"C:/build/meu-plugin-1.0.0.jar"}'
```

Depois é só executar: `sia.cmd plugins` e abrir o painel do plugin no console. Para **criar** o
JAR a partir do zero, veja [Escrever um plugin](#escrever-um-plugin).

## Interface web

O daemon serve a interface em **http://127.0.0.1:8080** (sem build, sem Node):

| Tela | Para quê |
|---|---|
| Painel | execuções em andamento, plugins ativos, falhas recentes |
| Automações | **um cartão por plugin** (não por automação): abre o painel do plugin, onde a operação é escolhida |
| Histórico | últimas execuções com status, duração, ator e log |
| Agendas | criar/pausar/remover execuções automáticas |
| Fluxos | executar workflows e ver o status por etapa |
| Plugins | habilitar, desabilitar e remover |

Por padrão (`auth.mode: none`) a interface abre direto: a autenticação de verdade acontece dentro de
cada automação — certificado digital, por exemplo. Para exigir chave de acesso, use `auth.mode: dev`
com `auth.tokens` preenchido; aí a primeira visita pede a chave.

Agendas e horários usam o fuso de `scheduler.zone` (`America/Sao_Paulo` por padrão), então "03:00"
significa 03:00 de Brasília mesmo com o servidor em UTC.

A linguagem visual está em [DESIGN.md](DESIGN.md). **Todo plugin traz a própria tela**
([docs/PLUGIN_UI.md](docs/PLUGIN_UI.md)): o console abre a página dele num painel isolado e conversa
por mensagens — o resultado volta com valores, mas o histórico continua guardando só as chaves.

### Acessar de outro dispositivo da rede

Dá para abrir o console no celular ou em outro PC da mesma rede. O SIA **não** sobe aberto assim:
`auth.mode: none` só é aceito em loopback, então para sair da máquina é preciso uma chave.

1. Copie o exemplo:

   ```bat
   copy config\lan.example.yml config\lan.yml
   ```

2. Edite `config\lan.yml`: `server.host: 0.0.0.0` e `auth.mode: chaves` (sem `auth.tokens`). Na
   primeira subida, o SIA grava uma chave de administrador em `data\chave-inicial.txt`.

3. Suba com esse config:

   ```bat
   siad.cmd config\lan.yml
   ```

4. Descubra o IP da máquina (`ipconfig`) e libere a porta no firewall **só para a rede privada**
   — em um PowerShell **como administrador**:

   ```powershell
   New-NetFirewallRule -DisplayName "SIA 8080 (rede local)" -Direction Inbound -Protocol TCP `
     -LocalPort 8080 -Action Allow -Profile Private
   ```

5. Abra `http://SEU-IP:8080` no outro dispositivo e entre com a chave inicial. Em **Acessos**, crie
   uma chave para cada pessoa (Acompanha, Opera ou Administra), entregue a cada uma e **apague**
   `data\chave-inicial.txt`. Para quem sair do escritório ou perder a chave: **Revogar**, que vale
   na hora.

No banco fica só o hash de cada chave; o histórico mostra o nome de quem executou. O modo antigo
(`auth.mode: dev`, chaves fixas em `auth.tokens`) continua funcionando, e as chaves criadas em
Acessos valem junto: dá para migrar aos poucos e depois trocar para `chaves`.

O computador onde o SIA roda é o servidor: as automações, o certificado e o navegador com a
extensão ficam nele. Painéis de plugin com ponte local (`ui.bridge`) funcionam de qualquer PC — o
SIA repassa as chamadas — e um arquivo escolhido em outro PC (certificado, planilha de CNPJs) é
enviado pelo navegador. Captchas que aparecerem numa consulta abrem no navegador do servidor.

#### HTTPS na rede

Em HTTP puro a chave de acesso trafega em texto aberto. Com a seção `server.tls` o próprio SIA
serve HTTPS (TLS 1.2/1.3), sem proxy:

1. Gere um certificado PKCS#12 com o nome e o IP da máquina no SAN (o `keytool` vem no JDK). A
   senha fica numa variável de ambiente do usuário, nunca no YAML:

   ```powershell
   setx SIA_TLS_SENHA "<senha longa e aleatória>"
   # abra um PowerShell novo para a variável valer
   keytool -genkeypair -alias sia -keyalg RSA -keysize 3072 -validity 1825 -storetype PKCS12 `
     -keystore config\tls\sia.p12 -storepass $env:SIA_TLS_SENHA -dname "CN=NOME-DA-MAQUINA" `
     -ext "SAN=dns:NOME-DA-MAQUINA,dns:localhost,ip:SEU-IP,ip:127.0.0.1" -ext "EKU=serverAuth"
   keytool -exportcert -alias sia -keystore config\tls\sia.p12 -storepass $env:SIA_TLS_SENHA -rfc -file config\tls\sia.cer
   ```

   `config/tls/` fica fora do git.

2. Em `config\lan.yml`: `port: 8443` e
   `tls: { keystore: config/tls/sia.p12, password-env: SIA_TLS_SENHA }`. Libere a porta 8443 no
   firewall (como no passo 4, trocando 8080 por 8443).

3. Em cada PC que vai acessar, copie `sia.cer` e `confiar-no-certificado.cmd` (da pasta
   `config\tls`) e dê dois cliques no `.cmd`: ele instala o certificado só para o usuário, sem
   administrador. Chrome e Edge passam a abrir `https://NOME-DA-MAQUINA:8443` sem aviso; o
   Firefox usa um repositório próprio (importe o `sia.cer` em Configurações → Certificados).

Se o arquivo não existir ou a senha estiver errada/ausente, o SIA não sobe e diz o que falta.
Para expor fora da rede, continue preferindo um reverse proxy e tokens fortes.

### Telas do console (v1.1.1)

**Painel** — o que o SIA fez e o que pede atenção:

![Painel](docs/screenshots/painel.png)

**Automações** — as rotinas de cada plugin instalado:

![Automações](docs/screenshots/automacoes.png)

**Página do plugin** e a **tela do plugin** aberta dentro do console:

![Página do plugin](docs/screenshots/plugin-page.png)
![Tela do plugin](docs/screenshots/plugin-panel.png)

**Histórico**, **Agendas** e **Fluxos**:

![Histórico](docs/screenshots/historico.png)
![Agendas](docs/screenshots/agendas.png)
![Fluxos](docs/screenshots/fluxos.png)

**Plugins** — instalar ou atualizar enviando o `.jar`:

![Plugins](docs/screenshots/plugins.png)

## Escrever um plugin

Guia completo: [docs/PLUGIN_GUIDE.md](docs/PLUGIN_GUIDE.md).

```bash
mvn archetype:generate -DinteractiveMode=false \
  -DarchetypeGroupId=com.accord -DarchetypeArtifactId=sia-plugin-archetype \
  -DarchetypeVersion=1.1.1 \
  -DgroupId=com.accord.plugins -DartifactId=meu-plugin -Dversion=1.0.0 \
  -DpluginId=meu-plugin -Dpackage=com.accord.plugins.meu
```

O projeto gerado compila, testa com o `PluginTestKit` e já traz a `ui/panel.html` (interface
obrigatória) sem edição.

## Verificação de tipos do frontend (opcional)

O console não tem build: os scripts de `sia-server/src/main/resources/web/js/` (um por tela,
carregados em ordem pelo `index.html`) são servidos como estão. Para pegar erro de nome de campo, uso
indevido de `null` e divergência com a API antes de abrir o navegador, há checagem de tipos com
JSDoc + TypeScript.

```bat
npm install          :: uma vez (só typescript)
npm run check        :: tsc -p tsconfig.json
```

Os tipos vêm do contrato: [types/api.d.ts](types/api.d.ts) é **gerado** de
[sia-server/src/main/resources/openapi.yaml](sia-server/src/main/resources/openapi.yaml) por um
gerador Java — sem Node no build. Se o `openapi.yaml` mudar, o teste `ApiTypesUpToDateTest` falha e
pede a regeração:

```bat
npm run types
```

`mvnw clean verify` continua sem precisar de Node — o Node só é necessário para essa verificação.

## Segurança

- **Sem login (`auth.mode: none`) só em loopback**, e com proteção contra CSRF/DNS rebinding:
  requisições que mudam estado exigem `Host` loopback e rejeitam `Origin` cross-origin.
- **O painel de cada plugin roda em `iframe` sandbox** (`allow-scripts` sem `allow-same-origin`),
  conversando por `postMessage` com validação de origem.
- **Processos filhos não herdam segredos**: o ambiente é sanitizado (variáveis `SIA_SECRET_*`
  são removidas) antes de subir qualquer executável.
- Permissões por papel e deny-by-default para `storage`, `secrets` e `process`.
- **Chave por pessoa** (`auth.mode: chaves`): só o hash SHA-256 fica no banco; revogar vale na hora;
  não dá para revogar a própria chave nem ficar sem administrador.
- **Segredos cifrados com DPAPI**: o que é definido pelo console vai para `data\segredos.dpapi`,
  que só o mesmo usuário do Windows, nesta máquina, consegue abrir (copiar o arquivo para outro PC
  não revela nada). A variável de ambiente antiga do mesmo segredo, em texto puro, é removida.
- **Selecionar arquivo/pasta** nunca mostra as pastas do Windows nem as do SIA (`data`, `config`).
  Para limitar a pastas específicas:

  ```yaml
  files:
    roots: [C:/accord, D:/clientes]
  ```

- **Ponte local do plugin**: o SIA manda um token (header `X-SIA-Ponte`, novo a cada subida) em toda
  chamada que repassa; a ponte que confere o token não atende sites abertos no navegador do PC do
  SIA, mesmo escutando em `127.0.0.1`.

## Módulos

| Módulo | Papel |
|---|---|
| `sia-api` | contratos públicos do plugin (única dependência: `slf4j-api`) |
| `sia-core` | loader, engine, scheduler, workflow, persistência, permissões |
| `sia-auth` | papéis, autorização e tokens (OIDC pendente) |
| `sia-server` | daemon HTTP (Javalin) |
| `sia-cli` | cliente do daemon |
| `sia-testkit` | harness para autores de plugin |
| `sia-plugin-archetype` | geração de projeto de plugin |
| `examples/hello-plugin` | plugin mínimo de referência |

## Verificar

```bash
./mvnw clean verify     # 300+ testes + gate de cobertura de linhas ≥ 80% (core, servidor e CLI)
```

Há CI em [.github/workflows/ci.yml](.github/workflows/ci.yml) (matriz Windows + Linux) que roda
`./mvnw clean verify` e `npm run check` a cada push e pull request. No Linux, roda também o
**e2e do console** ([tools/e2e-console.mjs](tools/e2e-console.mjs)): sobe um SIA com banco novo,
instala o `examples/hello-plugin` pela API, executa uma rotina e dirige um Chrome headless por
CDP — entra com a chave, abre todas as telas, o formulário de agenda e sai. Falha se alguma tela
não abrir ou se o navegador registrar erro de script.

Para rodar o e2e na sua máquina (Node 22+, sem dependências), com o SIA e um Chrome/Edge no ar:

```bat
msedge --headless=new --remote-debugging-port=9333 --user-data-dir=%TEMP%\sia-e2e about:blank
set SIA_URL=http://127.0.0.1:8080
set SIA_TOKEN=<chave de administrador>
node tools\e2e-console.mjs
```

Decisões registradas em [docs/adr/](docs/adr/README.md); plano de execução em
[docs/sia-core-plan.md](docs/sia-core-plan.md).
