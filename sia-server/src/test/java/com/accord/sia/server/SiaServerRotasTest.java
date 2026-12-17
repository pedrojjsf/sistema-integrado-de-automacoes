package com.accord.sia.server;

import static org.assertj.core.api.Assertions.assertThat;

import com.accord.sia.core.config.SiaConfig;
import com.accord.sia.core.plugin.PluginFixtures;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * Rotas do servidor com plugins de verdade carregados: plugins, configuracoes, tela, ponte,
 * execucoes (com espera, assincrona e ao vivo), agendas e fluxos.
 */
class SiaServerRotasTest {

  private static final int PORTA_DA_PONTE = 47613;
  private static final ObjectMapper JSON = new ObjectMapper();

  @TempDir static Path temp;

  private static SiaServer server;
  private static HttpClient http;
  private static String base;
  private static Path plugins;

  @BeforeAll
  static void sobeComPlugins() throws Exception {
    plugins = temp.resolve("plugins");
    PluginFixtures.packagePlugin(temp, "alpha", plugins);
    PluginFixtures.packagePlugin(temp, "rotas", plugins);
    SiaConfig config =
        new SiaConfig(
            new SiaConfig.Server("127.0.0.1", 0),
            new SiaConfig.Database(temp.resolve("sia.db").toString()),
            new SiaConfig.Plugins(plugins.toString()),
            new SiaConfig.Auth(
                "dev",
                Map.of(
                    "admin-token",
                    new SiaConfig.Auth.Token("sub-admin", "Admin", List.of("admin")),
                    "operador-token",
                    new SiaConfig.Auth.Token("sub-op", "Operador", List.of("operator")))),
            Map.of());
    server = SiaServer.create(config).start("127.0.0.1", 0);
    base = "http://127.0.0.1:" + server.port();
    http = HttpClient.newHttpClient();
  }

  @AfterAll
  static void derruba() {
    server.close();
  }

  @Test
  void listaEDetalhaPlugins() throws Exception {
    JsonNode lista = json(get("/api/plugins"));
    assertThat(lista.findValuesAsText("id")).contains("alpha-plugin", "rotas-plugin");

    JsonNode rotas = json(get("/api/plugins/rotas-plugin"));
    assertThat(rotas.path("version").asText()).isEqualTo("2.1.0");
    assertThat(rotas.path("state").asText()).isEqualTo("ENABLED");
    assertThat(rotas.path("hasSettings").asBoolean()).isTrue();
    assertThat(rotas.path("automations").toString()).contains("rotas.eco");
    assertThat(rotas.path("ui").path("bridge").asBoolean()).isTrue();
    assertThat(rotas.path("ui").path("width").asInt()).isEqualTo(480);

    assertThat(get("/api/plugins/nao-existe").statusCode()).isEqualTo(400);
  }

  @Test
  void catalogoDeRotinasEscondeOPadraoDeCampoSigiloso() throws Exception {
    JsonNode catalogo = json(get("/api/automations"));
    JsonNode eco = null;
    for (JsonNode item : catalogo) {
      if (item.path("id").asText().equals("rotas.eco")) {
        eco = item;
      }
    }
    assertThat(eco).isNotNull();
    assertThat(eco.path("params").findValuesAsText("name")).containsExactly("nome", "senha", "falhar");
    JsonNode senha = eco.path("params").get(1);
    assertThat(senha.path("sensitive").asBoolean()).isTrue();
    assertThat(senha.path("defaultValue").isNull()).isTrue();
    assertThat(eco.path("params").get(2).path("defaultValue").asText()).isEqualTo("nao");
    assertThat(eco.path("params").get(0).path("ui").path("kind").isMissingNode()).isFalse();
  }

  @Test
  void configuracoesGuardamTextoESoInformamSeOSegredoExiste() throws Exception {
    JsonNode antes = json(get("/api/plugins/rotas-plugin/settings"));
    assertThat(antes.path("plugin").asText()).isEqualTo("rotas-plugin");
    assertThat(antes.path("fields").findValuesAsText("key"))
        .containsExactly("pasta.saida", "portal.senha", "modo");
    JsonNode modo = antes.path("fields").get(2);
    assertThat(modo.path("value").asText()).isEqualTo("rapido");
    assertThat(modo.path("options").get(1).path("label").asText()).isEqualTo("completo");

    HttpResponse<String> salvo =
        post(
            "/api/plugins/rotas-plugin/settings",
            "{\"values\":{\"pasta.saida\":\"C:/saida\",\"portal.senha\":\"\",\"desconhecido\":1}}");
    assertThat(salvo.statusCode()).isEqualTo(200);
    JsonNode depois = json(salvo);
    assertThat(depois.path("fields").get(0).path("value").asText()).isEqualTo("C:/saida");
    assertThat(depois.path("fields").get(0).path("group").asText()).isEqualTo("Arquivos");
    // senha vazia mantem a atual: nada foi gravado no cofre, entao nada a informar
    assertThat(depois.has("secretsPersisted")).isFalse();
    assertThat(depois.path("fields").get(1).has("value")).isFalse();
    assertThat(depois.path("fields").get(1).has("defined")).isTrue();

    assertThat(post("/api/plugins/rotas-plugin/settings", "{}").statusCode()).isEqualTo(400);
  }

  @Test
  void servaATelaDoPluginSoDeDentroDaPasta() throws Exception {
    HttpResponse<String> tela = get("/api/plugins/rotas-plugin/ui/ui/panel.html");
    assertThat(tela.statusCode()).isEqualTo(200);
    assertThat(tela.body()).contains("painel de teste das rotas");
    assertThat(tela.headers().firstValue("Cache-Control")).hasValue("no-cache");

    assertThat(get("/api/plugins/rotas-plugin/ui/ui/nao-existe.html").statusCode()).isEqualTo(400);
  }

  @Test
  void ponteRepassaComOTokenDoSiaEAvisaQuandoNaoResponde() throws Exception {
    HttpResponse<String> fora = get("/api/plugins/rotas-plugin/bridge/status");
    assertThat(fora.statusCode()).isEqualTo(502);
    assertThat(fora.body()).contains("porta " + PORTA_DA_PONTE);

    AtomicReference<String> visto = new AtomicReference<>();
    HttpServer ponte = HttpServer.create(new InetSocketAddress("127.0.0.1", PORTA_DA_PONTE), 0);
    ponte.createContext(
        "/",
        troca -> {
          String corpo = new String(troca.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
          visto.set(
              troca.getRequestMethod()
                  + " "
                  + troca.getRequestURI()
                  + " token="
                  + (troca.getRequestHeaders().getFirst("X-SIA-Ponte") != null)
                  + " corpo="
                  + corpo);
          byte[] resposta = "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
          troca.getResponseHeaders().add("Content-Type", "application/json");
          troca.sendResponseHeaders(201, resposta.length);
          troca.getResponseBody().write(resposta);
          troca.close();
        });
    ponte.start();
    try {
      HttpResponse<String> lida = get("/api/plugins/rotas-plugin/bridge/lote/status?id=7");
      assertThat(lida.statusCode()).isEqualTo(201);
      assertThat(lida.body()).isEqualTo("{\"ok\":true}");
      assertThat(lida.headers().firstValue("Cache-Control")).hasValue("no-store");
      assertThat(visto.get()).isEqualTo("GET /lote/status?id=7 token=true corpo=");

      HttpResponse<String> enviada =
          post("/api/plugins/rotas-plugin/bridge/agenda", "{\"cnpj\":\"1\"}");
      assertThat(enviada.statusCode()).isEqualTo(201);
      assertThat(visto.get()).isEqualTo("POST /agenda token=true corpo={\"cnpj\":\"1\"}");

      assertThat(get("/api/plugins/rotas-plugin/bridge/a/..%5Cb").statusCode()).isEqualTo(400);
      assertThat(get("/api/plugins/alpha-plugin/bridge/status").statusCode()).isEqualTo(400);
    } finally {
      ponte.stop(0);
    }
  }

  @Test
  void execucaoComEsperaDevolveSaidasEmMemoria() throws Exception {
    JsonNode feita =
        json(post("/api/runs?wait=true", "{\"automation\":\"rotas.eco\",\"params\":{\"nome\":\"Ana\"}}"));
    assertThat(feita.path("status").asText()).isEqualTo("SUCCESS");
    assertThat(feita.path("outputs").path("eco").asText()).isEqualTo("ola Ana");
    assertThat(feita.path("durationMillis").isNumber()).isTrue();

    String id = feita.path("runId").asText();
    JsonNode registro = json(get("/api/runs/" + id));
    assertThat(registro.path("automation").asText()).isEqualTo("rotas.eco");
    assertThat(registro.path("plugin").asText()).isEqualTo("rotas-plugin");
    // o historico guarda so as chaves, nunca os valores
    assertThat(registro.path("outputs").toString()).contains("eco").doesNotContain("ola Ana");
    assertThat(registro.path("startedAt").asText()).endsWith("-03:00");

    assertThat(get("/api/runs/" + id + "/logs").statusCode()).isEqualTo(200);
    assertThat(json(get("/api/runs?limit=50")).findValuesAsText("id")).contains(id);
    assertThat(json(post("/api/runs/" + id + "/cancel", "{}")).path("cancelled").asBoolean())
        .isFalse();
  }

  @Test
  void falhaDaRotinaChegaComCodigoEMensagem() throws Exception {
    JsonNode falha =
        json(
            post(
                "/api/runs?wait=true",
                "{\"automation\":\"rotas.eco\",\"params\":{\"nome\":\"x\",\"falhar\":\"sim\"}}"));
    assertThat(falha.path("status").asText()).isEqualTo("FAILURE");
    assertThat(falha.path("errorCode").asText()).isEqualTo("FALHA_PEDIDA");
    assertThat(falha.path("message").asText()).isEqualTo("falhou porque pediram");

    assertThat(post("/api/runs", "{\"params\":{}}").statusCode()).isEqualTo(400);
  }

  @Test
  void execucaoAssincronaRespeitaIdempotencyKeyEFechaOStreamAoTerminar() throws Exception {
    HttpRequest pedido =
        HttpRequest.newBuilder(URI.create(base + "/api/runs"))
            .header("Authorization", "Bearer admin-token")
            .header("Content-Type", "application/json")
            .header("Idempotency-Key", "lote-42")
            .POST(HttpRequest.BodyPublishers.ofString("{\"automation\":\"alpha.run\"}"))
            .build();
    HttpResponse<String> primeira = http.send(pedido, HttpResponse.BodyHandlers.ofString());
    HttpResponse<String> segunda = http.send(pedido, HttpResponse.BodyHandlers.ofString());

    assertThat(primeira.statusCode()).isEqualTo(202);
    assertThat(primeira.headers().firstValue("Idempotent-Replay")).hasValue("true");
    String id = json(primeira).path("runId").asText();
    assertThat(json(segunda).path("runId").asText()).isEqualTo(id);

    HttpResponse<String> eventos =
        http.send(
            HttpRequest.newBuilder(URI.create(base + "/api/runs/" + id + "/events"))
                .header("Authorization", "Bearer admin-token")
                .timeout(Duration.ofSeconds(20))
                .GET()
                .build(),
            HttpResponse.BodyHandlers.ofString());
    assertThat(eventos.headers().firstValue("Content-Type").orElse(""))
        .startsWith("text/event-stream");
    assertThat(eventos.body()).contains("event: ready").contains("SUCCESS");

    assertThat(get("/api/runs/nao-existe/events").statusCode()).isEqualTo(400);
  }

  @Test
  void validaDesligaLigaERecarregaPlugin() throws Exception {
    String jar = plugins.resolve("alpha").resolve("plugin.jar").toString().replace('\\', '/');
    JsonNode validacao = json(post("/api/plugins/validate", "{\"path\":\"" + jar + "\"}"));
    assertThat(validacao.path("id").asText()).isEqualTo("alpha-plugin");
    assertThat(validacao.path("mainClassPresent").asBoolean()).isTrue();

    assertThat(json(post("/api/plugins/alpha-plugin/disable", "{}")).path("state").asText())
        .isEqualTo("DISABLED");
    assertThat(json(post("/api/plugins/alpha-plugin/enable", "{}")).path("state").asText())
        .isEqualTo("ENABLED");
    assertThat(json(post("/api/plugins/alpha-plugin/reload", "{}")).path("id").asText())
        .isEqualTo("alpha-plugin");

    // operador executa, mas nao gerencia plugins
    assertThat(post("/api/plugins/alpha-plugin/disable", "{}", "operador-token").statusCode())
        .isEqualTo(403);
  }

  @Test
  void instalaERemovePluginPeloCaminhoDoPacote() throws Exception {
    Path fora = temp.resolve("pacotes");
    Path pacote = PluginFixtures.packagePlugin(temp.resolve("trabalho-beta"), "beta", fora);
    String jar = pacote.resolve("plugin.jar").toString().replace('\\', '/');

    HttpResponse<String> instalado = post("/api/plugins/install", "{\"path\":\"" + jar + "\"}");
    assertThat(instalado.statusCode()).isEqualTo(201);
    assertThat(json(instalado).path("id").asText()).isEqualTo("beta-plugin");

    HttpResponse<String> removido = post("/api/plugins/beta-plugin/uninstall", "{}");
    assertThat(removido.statusCode()).isEqualTo(200);
    assertThat(json(removido).path("uninstalled").asText()).isEqualTo("beta-plugin");
    assertThat(get("/api/plugins/beta-plugin").statusCode()).isEqualTo(400);
  }

  @Test
  void enviaJarPeloConsolePedeConfirmacaoParaAtualizar() throws Exception {
    Path pacote =
        PluginFixtures.packagePlugin(temp.resolve("trabalho-envio"), "beta", temp.resolve("envio"))
            .resolve("plugin.jar");
    byte[] jar = Files.readAllBytes(pacote);

    HttpResponse<String> novo = upload("/api/plugins/upload", jar);
    assertThat(novo.statusCode()).as(novo.body()).isEqualTo(201);
    assertThat(json(novo).path("id").asText()).isEqualTo("beta-plugin");
    assertThat(json(novo).path("previousVersion").isNull()).isTrue();

    HttpResponse<String> deNovo = upload("/api/plugins/upload", jar);
    assertThat(deNovo.statusCode()).isEqualTo(409);
    JsonNode conflito = JSON.readTree(deNovo.body());
    assertThat(conflito.path("needsConfirmation").asBoolean()).isTrue();
    assertThat(conflito.path("installedVersion").asText()).isEqualTo("1.0.0");
    assertThat(conflito.path("error").asText()).contains("confirme");

    HttpResponse<String> confirmado = upload("/api/plugins/upload?atualizar=true", jar);
    assertThat(confirmado.statusCode()).as(confirmado.body()).isEqualTo(200);
    assertThat(json(confirmado).path("previousVersion").asText()).isEqualTo("1.0.0");

    HttpResponse<String> lixo = upload("/api/plugins/upload", "nao sou um jar".getBytes(StandardCharsets.UTF_8));
    assertThat(lixo.statusCode()).isEqualTo(400);
    assertThat(lixo.body()).contains("nao e um .jar valido");
    assertThat(upload("/api/plugins/upload", new byte[0]).statusCode()).isEqualTo(400);

    // operador executa rotinas, mas nao instala plugin
    HttpResponse<String> semPermissao =
        http.send(
            request("/api/plugins/upload", "operador-token")
                .POST(HttpRequest.BodyPublishers.ofByteArray(jar))
                .build(),
            HttpResponse.BodyHandlers.ofString());
    assertThat(semPermissao.statusCode()).isEqualTo(403);

    assertThat(post("/api/plugins/beta-plugin/uninstall", "{}").statusCode()).isEqualTo(200);
  }

  @Test
  void pluginInvalidoExplicaOMotivoEmVezDeErroInterno() throws Exception {
    HttpResponse<String> sumiu =
        post("/api/plugins/validate", "{\"path\":\"" + temp.resolve("nao-existe.jar").toString().replace('\\', '/') + "\"}");
    assertThat(sumiu.statusCode()).isEqualTo(400);
    assertThat(sumiu.body()).contains("nao encontrado");
  }

  @Test
  void healthMostraAVersaoDoBuild() throws Exception {
    JsonNode saude = json(get("/api/health"));
    assertThat(saude.path("version").asText())
        .isEqualTo(com.accord.sia.core.SiaVersion.atual())
        .matches("\\d+\\.\\d+\\.\\d+(-.+)?");
    assertThat(saude.has("builtAt")).isTrue();
  }

  @Test
  void agendaDoComecoAoFim() throws Exception {
    HttpResponse<String> criada =
        post(
            "/api/schedules",
            "{\"name\":\"Eco diario\",\"automation\":\"rotas.eco\","
                + "\"trigger\":{\"type\":\"interval\",\"every\":\"PT1H\"},"
                + "\"params\":{\"nome\":\"Ana\"},\"origin\":\"panel\"}");
    assertThat(criada.statusCode()).isEqualTo(201);
    JsonNode agenda = json(criada);
    String id = agenda.path("id").asText();
    assertThat(agenda.path("name").asText()).isEqualTo("Eco diario");
    assertThat(agenda.path("owner").asText()).isEqualTo("sub-admin");
    assertThat(agenda.path("enabled").asBoolean()).isTrue();
    assertThat(agenda.path("origin").asText()).isEqualTo("panel");

    // campo sigiloso nunca fica gravado na agenda
    HttpResponse<String> comSenha =
        put(
            "/api/schedules/" + id,
            "{\"name\":\"Eco\",\"automation\":\"rotas.eco\","
                + "\"trigger\":{\"type\":\"interval\",\"every\":\"PT1H\"},"
                + "\"params\":{\"nome\":\"Ana\",\"senha\":\"123\"}}");
    assertThat(comSenha.statusCode()).isEqualTo(400);
    assertThat(comSenha.body()).contains("sigiloso");

    HttpResponse<String> editada =
        put(
            "/api/schedules/" + id,
            "{\"name\":\"Eco semanal\",\"automation\":\"rotas.eco\","
                + "\"trigger\":{\"type\":\"interval\",\"every\":\"PT2H\"},"
                + "\"params\":{\"nome\":\"Bia\"}}");
    assertThat(editada.statusCode()).isEqualTo(200);
    assertThat(json(editada).path("params").path("nome").asText()).isEqualTo("Bia");

    assertThat(post("/api/schedules/" + id + "/run", "{}").statusCode()).isIn(202, 409);
    esperaAgendaParar(id);
    JsonNode depoisDeRodar = agenda(id);
    assertThat(depoisDeRodar.path("lastResult").path("status").asText()).isEqualTo("SUCCESS");
    assertThat(depoisDeRodar.path("lastResult").path("at").asText()).endsWith("-03:00");

    assertThat(json(post("/api/schedules/" + id + "/disable", "{}")).path("enabled").asBoolean())
        .isFalse();
    assertThat(json(post("/api/schedules/" + id + "/enable", "{}")).path("enabled").asBoolean())
        .isTrue();

    HttpResponse<String> apagada = delete("/api/schedules/" + id);
    assertThat(json(apagada).path("deleted").asBoolean()).isTrue();
    assertThat(json(get("/api/schedules")).findValuesAsText("id")).doesNotContain(id);
  }

  @Test
  void selecionarArquivoComecaNasRaizesERecusaPastaDeSistema() throws Exception {
    // detalhes das regras ficam no NavegadorDeArquivosTest; aqui, a rota e os limites do servidor
    HttpResponse<String> raiz = get("/api/schedules/browse?mode=folder");
    assertThat(raiz.statusCode()).isEqualTo(200);

    // a pasta de dados do SIA (aqui, a temporaria do teste) nunca aparece para escolha
    String dados = temp.toString().replace('\\', '/');
    HttpResponse<String> protegida =
        get(
            "/api/schedules/browse?accept=.csv&path="
                + java.net.URLEncoder.encode(dados, StandardCharsets.UTF_8));
    assertThat(protegida.statusCode()).isEqualTo(400);
    assertThat(protegida.body()).containsAnyOf("protegida", "fora das pastas liberadas");
  }

  @Test
  void fluxosSemPastaListamVazioEDesconhecidoResponde400() throws Exception {
    assertThat(get("/api/workflows").statusCode()).isEqualTo(200);
    assertThat(json(get("/api/workflows/runs?limit=5")).isArray()).isTrue();
    assertThat(post("/api/workflows/nao-existe/runs", "{\"inputs\":{}}").statusCode())
        .isEqualTo(400);
    assertThat(get("/api/workflows/runs/nao-existe").statusCode()).isGreaterThanOrEqualTo(400);
    assertThat(post("/api/workflows/runs/nao-existe/resume", "{}").statusCode())
        .isGreaterThanOrEqualTo(400);
  }

  @Test
  void contratoOpenApiEstaPublicado() throws Exception {
    HttpResponse<String> contrato = get("/openapi.yaml");
    assertThat(contrato.statusCode()).isEqualTo(200);
    assertThat(contrato.body()).startsWith("openapi:");
  }

  private static JsonNode agenda(String id) throws Exception {
    for (JsonNode item : json(get("/api/schedules"))) {
      if (item.path("id").asText().equals(id)) {
        return item;
      }
    }
    throw new AssertionError("agenda sumiu: " + id);
  }

  private static void esperaAgendaParar(String id) throws Exception {
    long limite = System.nanoTime() + Duration.ofSeconds(20).toNanos();
    while (System.nanoTime() < limite) {
      JsonNode atual = agenda(id);
      if (!atual.path("running").asBoolean() && !atual.path("lastResult").isNull()) {
        return;
      }
      Thread.sleep(100);
    }
    throw new AssertionError("agenda nao terminou: " + id);
  }

  private static JsonNode json(HttpResponse<String> response) throws Exception {
    assertThat(response.statusCode()).as(response.body()).isLessThan(400);
    return JSON.readTree(response.body());
  }

  private static HttpResponse<String> get(String path) throws Exception {
    return http.send(request(path, "admin-token").GET().build(), HttpResponse.BodyHandlers.ofString());
  }

  private static HttpResponse<String> delete(String path) throws Exception {
    return http.send(
        request(path, "admin-token").DELETE().build(), HttpResponse.BodyHandlers.ofString());
  }

  private static HttpResponse<String> post(String path, String body) throws Exception {
    return post(path, body, "admin-token");
  }

  private static HttpResponse<String> post(String path, String body, String token)
      throws Exception {
    return http.send(
        request(path, token)
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(body))
            .build(),
        HttpResponse.BodyHandlers.ofString());
  }

  private static HttpResponse<String> upload(String path, byte[] corpo) throws Exception {
    return http.send(
        request(path, "admin-token")
            .header("Content-Type", "application/java-archive")
            .POST(HttpRequest.BodyPublishers.ofByteArray(corpo))
            .build(),
        HttpResponse.BodyHandlers.ofString());
  }

  private static HttpResponse<String> put(String path, String body) throws Exception {
    return http.send(
        request(path, "admin-token")
            .header("Content-Type", "application/json")
            .PUT(HttpRequest.BodyPublishers.ofString(body))
            .build(),
        HttpResponse.BodyHandlers.ofString());
  }

  private static HttpRequest.Builder request(String path, String token) {
    return HttpRequest.newBuilder(URI.create(base + path))
        .timeout(Duration.ofSeconds(30))
        .header("Authorization", "Bearer " + token);
  }
}
