package com.accord.sia.server;

import static org.assertj.core.api.Assertions.assertThat;

import com.accord.sia.core.config.SiaConfig;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Modo {@code chaves}: uma chave por pessoa, so o hash no banco, revogavel. */
class SiaServerChavesTest {

  @TempDir static Path temp;

  private static final ObjectMapper JSON = new ObjectMapper();
  private static SiaServer server;
  private static HttpClient http;
  private static String base;
  private static String admin;

  @BeforeAll
  static void startDaemon() throws Exception {
    SiaConfig config =
        new SiaConfig(
            new SiaConfig.Server("127.0.0.1", 0),
            new SiaConfig.Database(temp.resolve("data").resolve("sia.db").toString()),
            new SiaConfig.Plugins(temp.resolve("plugins").toString()),
            new SiaConfig.Auth("chaves", Map.of()),
            Map.of());
    Files.createDirectories(temp.resolve("data"));
    server = SiaServer.create(config).start("127.0.0.1", 0);
    base = "http://127.0.0.1:" + server.port();
    http = HttpClient.newHttpClient();
    String arquivo = Files.readString(temp.resolve("data").resolve("chave-inicial.txt"));
    admin = arquivo.lines().filter(l -> l.startsWith("sia_")).findFirst().orElseThrow();
  }

  @AfterAll
  static void stopDaemon() {
    server.close();
  }

  private static HttpResponse<String> call(String method, String path, String token, String body)
      throws Exception {
    var req = HttpRequest.newBuilder(URI.create(base + path));
    if (token != null) {
      req.header("Authorization", "Bearer " + token);
    }
    if (body != null) {
      req.header("Content-Type", "application/json");
    }
    req.method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(body));
    return http.send(req.build(), HttpResponse.BodyHandlers.ofString());
  }

  private static JsonNode json(HttpResponse<String> response) throws Exception {
    return JSON.readTree(response.body());
  }

  @Test
  void chaveInicialEntraEMostraQuemE() throws Exception {
    assertThat(call("GET", "/api/health", null, null).statusCode()).isEqualTo(401);
    var me = call("GET", "/api/me", admin, null);
    assertThat(me.statusCode()).isEqualTo(200);
    assertThat(json(me).get("role").asText()).isEqualTo("admin");
    assertThat(json(me).get("canManageAccess").asBoolean()).isTrue();
    assertThat(json(me).get("auth").asText()).isEqualTo("chaves");
  }

  @Test
  void chaveDeOperadorRodaMasNaoAdministraEPodeSerRevogada() throws Exception {
    var criada = call("POST", "/api/access-keys", admin, "{\"name\":\"Camila\",\"role\":\"operator\"}");
    assertThat(criada.statusCode()).isEqualTo(201);
    String segredo = json(criada).get("secret").asText();
    String id = json(criada).get("id").asText();
    assertThat(segredo).startsWith("sia_").startsWith(json(criada).get("prefix").asText());

    assertThat(call("GET", "/api/runs", segredo, null).statusCode()).isEqualTo(200);
    assertThat(call("GET", "/api/access-keys", segredo, null).statusCode()).isEqualTo(403);
    assertThat(json(call("GET", "/api/me", segredo, null)).get("name").asText()).isEqualTo("Camila");

    // a lista nunca devolve o valor da chave
    var lista = call("GET", "/api/access-keys", admin, null);
    assertThat(lista.body()).doesNotContain(segredo).contains("Camila");

    var revogada = call("POST", "/api/access-keys/" + id + "/revoke", admin, null);
    assertThat(json(revogada).get("active").asBoolean()).isFalse();
    assertThat(call("GET", "/api/runs", segredo, null).statusCode()).isEqualTo(401);
  }

  @Test
  void naoRevogaAPropriaNemAUltimaDeAdministrador() throws Exception {
    String idAdmin = null;
    for (JsonNode k : json(call("GET", "/api/access-keys", admin, null))) {
      if (k.get("active").asBoolean() && admin.startsWith(k.get("prefix").asText())) {
        idAdmin = k.get("id").asText();
      }
    }
    assertThat(idAdmin).isNotNull();
    assertThat(call("POST", "/api/access-keys/" + idAdmin + "/revoke", admin, null).statusCode()).isEqualTo(409);

    var outro = json(call("POST", "/api/access-keys", admin, "{\"name\":\"Luiz\",\"role\":\"admin\"}"));
    // com outro administrador, o segundo pode revogar a chave inicial
    String segundo = outro.get("secret").asText();
    assertThat(call("POST", "/api/access-keys/" + idAdmin + "/revoke", segundo, null).statusCode()).isEqualTo(200);
    assertThat(call("GET", "/api/me", admin, null).statusCode()).isEqualTo(401);
    // agora o segundo e o unico administrador: nao pode ficar sem nenhum
    admin = segundo;
    assertThat(call("POST", "/api/access-keys/" + outro.get("id").asText() + "/revoke", admin, null).statusCode())
        .isEqualTo(409);
  }

  @Test
  void pedidoInvalido() throws Exception {
    assertThat(call("POST", "/api/access-keys", admin, "{\"name\":\"\",\"role\":\"operator\"}").statusCode())
        .isEqualTo(400);
    assertThat(call("POST", "/api/access-keys", admin, "{\"name\":\"X\",\"role\":\"dono\"}").statusCode())
        .isEqualTo(400);
    assertThat(call("POST", "/api/access-keys/k_nao_existe/revoke", admin, null).statusCode()).isEqualTo(400);
    assertThat(call("GET", "/api/me", "sia_chave_inventada", null).statusCode()).isEqualTo(401);
  }
}
