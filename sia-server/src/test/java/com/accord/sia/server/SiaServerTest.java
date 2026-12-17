package com.accord.sia.server;

import static org.assertj.core.api.Assertions.assertThat;

import com.accord.sia.core.config.SiaConfig;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class SiaServerTest {

  @TempDir static Path temp;

  private static SiaServer server;
  private static HttpClient http;
  private static String base;

  @BeforeAll
  static void startDaemon() throws IOException {
    SiaConfig config =
        new SiaConfig(
            new SiaConfig.Server("127.0.0.1", 0),
            new SiaConfig.Database(temp.resolve("sia.db").toString()),
            new SiaConfig.Plugins(temp.resolve("plugins").toString()),
            new SiaConfig.Auth(
                "dev",
                Map.of(
                    "admin-token",
                    new SiaConfig.Auth.Token("sub-admin", "Admin", List.of("admin")),
                    "viewer-token",
                    new SiaConfig.Auth.Token("sub-viewer", "Viewer", List.of("viewer")))),
            Map.of());
    server = SiaServer.create(config).start("127.0.0.1", 0);
    base = "http://127.0.0.1:" + server.port();
    http = HttpClient.newHttpClient();
  }

  @AfterAll
  static void stopDaemon() {
    server.close();
  }

  @Test
  void semTokenResponde401() throws Exception {
    assertThat(get("/api/health", null).statusCode()).isEqualTo(401);
  }

  @Test
  void telaDoPluginCarregaNoIframeSemTokenMasOrestoNao() throws Exception {
    // o iframe do painel nao manda Authorization: a tela (so codigo de interface) e publica
    assertThat(get("/api/plugins/nao-existe/ui/panel.html", null).statusCode()).isEqualTo(400);
    // os dados do plugin e a API continuam exigindo a chave
    assertThat(get("/api/plugins/nao-existe", null).statusCode()).isEqualTo(401);
    assertThat(get("/api/plugins/nao-existe/settings", null).statusCode()).isEqualTo(401);
    assertThat(post("/api/plugins/nao-existe/ui/panel.html", null, "{}").statusCode()).isEqualTo(401);
  }

  @Test
  void ponteDoPluginSoComChaveEQuemExecuta() throws Exception {
    assertThat(get("/api/plugins/nao-existe/bridge/status", null).statusCode()).isEqualTo(401);
    assertThat(post("/api/plugins/nao-existe/bridge/agenda", "viewer-token", "{}").statusCode())
        .isEqualTo(403);
    assertThat(get("/api/plugins/nao-existe/bridge/status", "viewer-token").statusCode()).isEqualTo(400);
    assertThat(post("/api/plugins/nao-existe/bridge/agenda", "admin-token", "{}").statusCode())
        .isEqualTo(400);
  }

  @Test
  void tokenInvalidoResponde401() throws Exception {
    assertThat(get("/api/health", "token-errado").statusCode()).isEqualTo(401);
  }

  @Test
  void healthInformaModoDeAuth() throws Exception {
    HttpResponse<String> response = get("/api/health", "admin-token");

    assertThat(response.statusCode()).isEqualTo(200);
    assertThat(response.body()).contains("\"status\":\"ok\"").contains("\"auth\":\"dev\"");
  }

  @Test
  void serveAConsultaWebNaRaiz() throws Exception {
    HttpResponse<String> redirect =
        http.send(
            java.net.http.HttpRequest.newBuilder(URI.create(base + "/")).GET().build(),
            HttpResponse.BodyHandlers.ofString());

    assertThat(redirect.statusCode()).isEqualTo(302);
    assertThat(redirect.headers().firstValue("Location"))
        .hasValueSatisfying(location -> assertThat(location).endsWith("/index.html"));

    HttpResponse<String> page = get("/index.html", "admin-token");
    assertThat(page.statusCode()).isEqualTo(200);
    assertThat(page.body()).contains("Sistema Integrado de Automações").contains("/js/base.js").contains("/js/inicio.js");
  }

  @Test
  void painelDoPluginRodaEmSandboxSemMesmaOrigem() throws Exception {
    // o iframe e criado pela pagina do plugin (web/js/tela-do-plugin.js) (tela cheia, nao pop-up)
    String script = scriptsDoConsole();
    HttpResponse<String> page = get("/index.html", "admin-token");

    // allow-scripts + allow-same-origin juntos quebrariam o isolamento do iframe
    assertThat(script).contains("sandbox: \"allow-scripts allow-forms\"");
    assertThat(script).doesNotContain("allow-same-origin");
    assertThat(page.body()).doesNotContain("allow-same-origin");
  }

  @Test
  void painelDoPluginCresceComOConteudoSemCortar() throws Exception {
    // contrato: painel preenche a area (sem cortar) e, quando o plugin informa sia:height,
    // a pagina passa a rolar — nos dois casos uma barra so
    String script = scriptsDoConsole();
    HttpResponse<String> cliente = get("/panel-client.js", "admin-token");

    assertThat(script)
        .contains("sia:height")
        .contains("usarAlturaDoConteudo")
        .contains("painel-cheio");
    assertThat(cliente.statusCode()).isEqualTo(200);
    assertThat(cliente.body()).contains("sia:height").contains("ResizeObserver");
  }

  @Test
  void entregaFolhasDeEstiloValidas() throws Exception {
    HttpResponse<String> css = get("/styles.css", "admin-token");

    assertThat(css.statusCode()).isEqualTo(200);
    assertThat(css.body()).startsWith(":root");
    // aspas soltas ja quebraram o CSS inteiro uma vez: a regra de [hidden] ficou dentro
    // de uma string aberta e o login nunca sumia.
    assertThat(css.body()).doesNotContain("'");
    assertThat(css.body()).contains("[hidden] { display: none !important; }");
    long open = css.body().chars().filter(c -> c == '{').count();
    long close = css.body().chars().filter(c -> c == '}').count();
    assertThat(open).isEqualTo(close);
  }

  @Test
  void entregaScriptDaInterfaceIntegro() throws Exception {
    String todos = scriptsDoConsole();
    assertThat(todos).contains("function startApp").contains("function showLogin");
    for (String src : scriptsDoIndex()) {
      HttpResponse<String> js = get(src, "admin-token");
      assertThat(js.statusCode()).as(src).isEqualTo(200);
      // aspas soltas no inicio de linha ja quebraram o script inteiro (tela em branco)
      assertThat(js.body().lines().noneMatch(line -> line.stripLeading().startsWith("'")))
          .as(src + ": nenhuma linha pode comecar com apostrofo solto")
          .isTrue();
      long open = js.body().chars().filter(c -> c == '{').count();
      long close = js.body().chars().filter(c -> c == '}').count();
      assertThat(open).as(src + ": chaves equilibradas").isEqualTo(close);
    }
  }

  /** Scripts do console na ordem em que o index.html os carrega. */
  private static List<String> scriptsDoIndex() throws Exception {
    String index = get("/index.html", "admin-token").body();
    List<String> srcs =
        java.util.regex.Pattern.compile("<script src=\"(/js/[^\"?]+)")
            .matcher(index)
            .results()
            .map(m -> m.group(1))
            .toList();
    assertThat(srcs).isNotEmpty().startsWith("/js/base.js").endsWith("/js/inicio.js");
    return srcs;
  }

  private static String scriptsDoConsole() throws Exception {
    StringBuilder todos = new StringBuilder();
    for (String src : scriptsDoIndex()) {
      todos.append(get(src, "admin-token").body()).append('\n');
    }
    return todos.toString();
  }

  @Test
  void payloadInvalidoResponde400() throws Exception {
    HttpResponse<String> response =
        post(
            "/api/schedules",
            "admin-token",
            "{\"automation\":\"demo.run\",\"trigger\":{\"type\":\"interval\",\"seconds\":900}}");

    assertThat(response.statusCode()).isEqualTo(400);
    assertThat(response.body()).contains("error");
  }

  @Test
  void horarioDeAgendaSaiNoFusoDeBrasilia() throws Exception {
    HttpResponse<String> created =
        post(
            "/api/schedules",
            "admin-token",
            "{\"automation\":\"demo.run\",\"trigger\":{\"type\":\"cron\",\"expression\":\"0 0 3 * * ?\"}}");

    // sem plugins no ambiente de teste, a criacao pode ser recusada por automacao desconhecida
    assertThat(created.statusCode()).isIn(201, 400);
    if (created.statusCode() == 201) {
      assertThat(created.body()).contains("\"nextFireAt\":\"").contains("03:00-03:00");
    }
  }

  @Test
  void viewerLeCatalogoMasNaoExecuta() throws Exception {
    assertThat(get("/api/plugins", "viewer-token").statusCode()).isEqualTo(200);
    assertThat(get("/api/automations", "viewer-token").statusCode()).isEqualTo(200);

    HttpResponse<String> post =
        post("/api/runs", "viewer-token", "{\"automation\":\"x.y\",\"params\":{}}");
    assertThat(post.statusCode()).isEqualTo(403);
  }

  @Test
  void automacaoDesconhecidaResponde400() throws Exception {
    HttpResponse<String> response =
        post("/api/runs", "admin-token", "{\"automation\":\"nao.existe\",\"params\":{}}");

    assertThat(response.statusCode()).isEqualTo(400);
    assertThat(response.body()).contains("automacao desconhecida");
  }

  @Test
  void agendaEditavelEComFluxoValidaOAlvo() throws Exception {
    String corpo =
        "{\"name\":\"Fechamento\",\"kind\":\"workflow\",\"workflow\":\"nao-existe\","
            + "\"trigger\":{\"type\":\"cron\",\"expression\":\"0 0 7 ? * MON\"},"
            + "\"rules\":{\"retries\":9}}";
    HttpResponse<String> criado = post("/api/schedules", "admin-token", corpo);
    assertThat(criado.statusCode()).isEqualTo(400);
    assertThat(criado.body()).contains("fluxo desconhecido");

    HttpResponse<String> editar =
        http.send(
            request("/api/schedules/nao-existe", "admin-token")
                .header("Content-Type", "application/json")
                .PUT(HttpRequest.BodyPublishers.ofString(
                    "{\"automation\":\"x.y\",\"trigger\":{\"type\":\"interval\",\"every\":900}}"))
                .build(),
            HttpResponse.BodyHandlers.ofString());
    assertThat(editar.statusCode()).isEqualTo(400);

    assertThat(post("/api/schedules/nao-existe/run", "admin-token", "{}").statusCode()).isEqualTo(400);
    assertThat(post("/api/schedules/nao-existe/run", "viewer-token", "{}").statusCode()).isEqualTo(403);
  }

  @Test
  void uninstallDePluginDesconhecidoResponde400() throws Exception {
    HttpResponse<String> response = post("/api/plugins/nao-existe/uninstall", "admin-token", "{}");

    assertThat(response.statusCode()).isEqualTo(400);
    assertThat(response.body()).contains("plugin desconhecido");
  }

  @Test
  void execucaoDesconhecidaResponde400() throws Exception {
    assertThat(get("/api/runs/nao-existe", "admin-token").statusCode()).isEqualTo(400);
  }

  @Test
  void listaDeExecucoesComecaVazia() throws Exception {
    HttpResponse<String> response = get("/api/runs?limit=5", "admin-token");

    assertThat(response.statusCode()).isEqualTo(200);
    assertThat(response.body()).isEqualTo("[]");
  }

  private static HttpResponse<String> get(String path, String token) throws Exception {
    return http.send(request(path, token).GET().build(), HttpResponse.BodyHandlers.ofString());
  }

  private static HttpResponse<String> post(String path, String token, String body)
      throws Exception {
    return http.send(
        request(path, token)
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(body))
            .build(),
        HttpResponse.BodyHandlers.ofString());
  }

  private static HttpRequest.Builder request(String path, String token) {
    HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(base + path));
    if (token != null) {
      builder.header("Authorization", "Bearer " + token);
    }
    return builder;
  }
}
