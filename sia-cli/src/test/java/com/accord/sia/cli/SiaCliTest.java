package com.accord.sia.cli;

import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import picocli.CommandLine;

/** CLI contra um daemon falso: o que ele pede ao /api e o que mostra no terminal. */
class SiaCliTest {

  private HttpServer daemon;
  private String url;
  /** Respostas por "METODO caminho"; varias na fila = uma por chamada (a ultima se repete). */
  private final Map<String, Deque<Resposta>> respostas = new ConcurrentHashMap<>();
  private final List<String> pedidos = new CopyOnWriteArrayList<>();
  private final List<String> corpos = new CopyOnWriteArrayList<>();
  private final List<String> autorizacoes = new CopyOnWriteArrayList<>();

  private record Resposta(int status, String corpo) {}

  @BeforeEach
  void sobeDaemonFalso() throws IOException {
    daemon = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    daemon.createContext("/", this::atender);
    daemon.start();
    url = "http://127.0.0.1:" + daemon.getAddress().getPort();
  }

  @AfterEach
  void derrubaDaemon() {
    daemon.stop(0);
  }

  private void atender(HttpExchange troca) throws IOException {
    String chave = troca.getRequestMethod() + " " + troca.getRequestURI();
    pedidos.add(chave);
    corpos.add(new String(troca.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
    autorizacoes.add(String.valueOf(troca.getRequestHeaders().getFirst("Authorization")));
    Deque<Resposta> fila = respostas.get(chave);
    Resposta resposta =
        fila == null ? new Resposta(404, "{\"error\":\"sem rota: " + chave + "\"}")
            : fila.size() > 1 ? fila.poll() : fila.peek();
    byte[] corpo = resposta.corpo().getBytes(StandardCharsets.UTF_8);
    troca.getResponseHeaders().add("Content-Type", "application/json");
    troca.sendResponseHeaders(resposta.status(), corpo.length == 0 ? -1 : corpo.length);
    if (corpo.length > 0) {
      troca.getResponseBody().write(corpo);
    }
    troca.close();
  }

  private void responde(String chave, int status, String... corpos) {
    Deque<Resposta> fila = new ArrayDeque<>();
    for (String corpo : corpos) {
      fila.add(new Resposta(status, corpo));
    }
    respostas.put(chave, fila);
  }

  private record Saida(int codigo, String out, String err) {}

  private Saida roda(String... args) {
    PrintStream outOriginal = System.out;
    PrintStream errOriginal = System.err;
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    ByteArrayOutputStream err = new ByteArrayOutputStream();
    try {
      System.setOut(new PrintStream(out, true, StandardCharsets.UTF_8));
      System.setErr(new PrintStream(err, true, StandardCharsets.UTF_8));
      String[] completos = new String[args.length + 4];
      completos[0] = "--url";
      completos[1] = url + "/";
      completos[2] = "--token";
      completos[3] = "tk-teste";
      System.arraycopy(args, 0, completos, 4, args.length);
      // opcoes da raiz (--url, --token) vem antes do subcomando
      int codigo = new CommandLine(new SiaCli()).execute(completos);
      return new Saida(
          codigo, out.toString(StandardCharsets.UTF_8), err.toString(StandardCharsets.UTF_8));
    } finally {
      System.setOut(outOriginal);
      System.setErr(errOriginal);
    }
  }

  @Test
  void doctorMostraResumoEFalhasDeCarga() {
    responde(
        "GET /api/health",
        200,
        "{\"status\":\"ok\",\"version\":\"1.0.0\",\"auth\":\"chaves\",\"plugins\":2,"
            + "\"running\":1,\"failures\":[\"plugin-x: manifesto invalido\"]}");

    Saida saida = roda("doctor");

    assertThat(saida.codigo()).isZero();
    assertThat(saida.out())
        .contains("status   : ok")
        .contains("auth     : chaves")
        .contains("plugins  : 2")
        .contains("executando: 1")
        .contains("  - plugin-x: manifesto invalido");
    assertThat(autorizacoes).containsExactly("Bearer tk-teste");
  }

  @Test
  void barraNoFimDaUrlNaoDobraNoCaminho() {
    responde("GET /api/health", 200, "{\"status\":\"ok\",\"failures\":[]}");

    roda("doctor");

    assertThat(pedidos).containsExactly("GET /api/health");
  }

  @Test
  void pluginsListaTabelaOuAvisaQueNaoHa() {
    responde("GET /api/plugins", 200, "[]");
    assertThat(roda("plugins").out()).contains("nenhum plugin carregado");

    responde(
        "GET /api/plugins",
        200,
        "[{\"id\":\"ecac\",\"version\":\"1.2.0\",\"state\":\"ENABLED\","
            + "\"automations\":[\"ecac.a\",\"ecac.b\"]}]");
    Saida saida = roda("plugins");

    assertThat(saida.out()).contains("ID").contains("ecac").contains("1.2.0").contains("ENABLED");
    assertThat(saida.out().lines().filter(l -> l.startsWith("ecac")).findFirst().orElseThrow())
        .endsWith("2");
  }

  @Test
  void automationsMostraCamposObrigatoriosESensiveis() {
    responde(
        "GET /api/automations",
        200,
        "[{\"id\":\"hello.say\",\"name\":\"Diz ola\",\"params\":["
            + "{\"name\":\"nome\",\"type\":\"STRING\",\"required\":true,\"sensitive\":false},"
            + "{\"name\":\"senha\",\"type\":\"STRING\",\"required\":false,\"sensitive\":true}]}]");

    Saida saida = roda("automations");

    assertThat(saida.out())
        .contains("hello.say - Diz ola")
        .contains("nome (STRING) obrigatorio")
        .contains("senha (STRING) [sensivel]");
  }

  @Test
  void runEsperaTerminarEMostraSaidas() {
    responde("POST /api/runs", 202, "{\"runId\":\"r-1\"}");
    responde(
        "GET /api/runs/r-1",
        200,
        "{\"status\":\"RUNNING\"}",
        "{\"status\":\"SUCCESS\",\"finishedAt\":\"2026-12-17T10:00:00-03:00\","
            + "\"errorCode\":null,\"outputs\":[\"arquivo\"]}");

    Saida saida = roda("run", "hello.say", "-p", "nome=Ana", "-p", "ano=2026");

    assertThat(saida.codigo()).isZero();
    assertThat(saida.out()).contains("run r-1").contains("status SUCCESS").contains("saidas");
    assertThat(pedidos).filteredOn(p -> p.equals("GET /api/runs/r-1")).hasSize(2);
    assertThat(corpos.getFirst())
        .contains("\"automation\":\"hello.say\"")
        .contains("\"nome\":\"Ana\"")
        .contains("\"ano\":\"2026\"");
  }

  @Test
  void runQueFalhaDevolveCodigo2ComOErro() {
    responde("POST /api/runs", 202, "{\"runId\":\"r-2\"}");
    responde(
        "GET /api/runs/r-2",
        200,
        "{\"status\":\"FAILURE\",\"errorCode\":\"PORTAL_FORA\",\"message\":\"e-CAC fora do ar\","
            + "\"outputs\":[]}");

    Saida saida = roda("run", "ecac.cnd");

    assertThat(saida.codigo()).isEqualTo(2);
    assertThat(saida.out()).contains("status FAILURE").contains("erro   PORTAL_FORA: e-CAC fora do ar");
  }

  @Test
  void runSemEsperarSoMostraOId() {
    responde("POST /api/runs", 202, "{\"runId\":\"r-3\"}");

    Saida saida = roda("run", "hello.say", "--no-wait");

    assertThat(saida.codigo()).isZero();
    assertThat(saida.out()).contains("run r-3");
    assertThat(pedidos).containsExactly("POST /api/runs");
  }

  @Test
  void runsLogsECancel() {
    responde(
        "GET /api/runs?limit=5",
        200,
        "[{\"id\":\"r-9\",\"automation\":\"hello.say\",\"status\":\"SUCCESS\",\"actor\":\"ana\"}]");
    responde("GET /api/runs/r-9/logs", 200, "[\"linha 1\",\"linha 2\"]");
    responde("POST /api/runs/r-9/cancel", 200, "{\"cancelled\":true}");

    assertThat(roda("runs", "--limit", "5").out()).contains("r-9").contains("hello.say").contains("ana");
    assertThat(roda("logs", "r-9").out()).contains("linha 1").contains("linha 2");
    assertThat(roda("cancel", "r-9").out()).contains("cancelado: true");
  }

  @Test
  void chaveRecusadaViraMensagemClaraECodigo1() {
    responde("GET /api/health", 401, "{\"error\":\"chave invalida\"}");

    Saida saida = roda("doctor");

    assertThat(saida.codigo()).isEqualTo(1);
    assertThat(saida.err()).contains("erro: nao autenticado: chave invalida");
  }

  @Test
  void erroSemCorpoMostraOStatusHttp() {
    responde("GET /api/plugins", 500, "");

    Saida saida = roda("plugins");

    assertThat(saida.codigo()).isEqualTo(1);
    assertThat(saida.err()).contains("erro: HTTP 500");
  }

  @Test
  void daemonForaDoArExplicaOndeTentou() {
    daemon.stop(0);

    Saida saida = roda("doctor");

    assertThat(saida.codigo()).isEqualTo(1);
    assertThat(saida.err()).contains("daemon inacessivel em " + url);
  }

  @Test
  void versaoVemDoBuild() {
    Saida saida = roda("--version");

    assertThat(saida.codigo()).isZero();
    assertThat(saida.out().trim()).matches("sia-cli \\d+\\.\\d+\\.\\d+(-.+)?");
  }

  @Test
  void semSubcomandoMostraAjuda() {
    Saida saida = roda();

    assertThat(saida.codigo()).isZero();
    // a ajuda pode vir colorida (depende do terminal): compara sem os codigos ANSI
    String texto = saida.out().replaceAll("\u001B\\[[0-9;]*m", "");
    assertThat(texto).contains("Usage: sia-cli").contains("doctor").contains("run");
  }
}
