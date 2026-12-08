package com.accord.sia.core.config;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.Map;

/**
 * Configuracao do daemon ({@code config.yml}).
 *
 * <p>Um arquivo so, com defaults seguros: bind local, banco em {@code data/}, plugins em {@code
 * plugins/} e autenticacao em modo {@code dev} (que o daemon recusa em producao).
 */
public record SiaConfig(
    Server server,
    Database database,
    Plugins plugins,
    Auth auth,
    Scheduler scheduler,
    Execution execution,
    Map<String, ProcessSpec> processes) {

  /** Compatibilidade: sem a secao {@code scheduler}, o fuso padrao e o de Brasilia. */
  public SiaConfig(
      Server server,
      Database database,
      Plugins plugins,
      Auth auth,
      Map<String, ProcessSpec> processes) {
    this(server, database, plugins, auth, null, null, processes);
  }

  /** Compatibilidade: sem a secao {@code execution}, o limite padrao de 5 minutos. */
  public SiaConfig(
      Server server,
      Database database,
      Plugins plugins,
      Auth auth,
      Scheduler scheduler,
      Map<String, ProcessSpec> processes) {
    this(server, database, plugins, auth, scheduler, null, processes);
  }

  public record Server(String host, int port, Tls tls) {

    public Server {
      host = host == null || host.isBlank() ? "127.0.0.1" : host;
      port = port <= 0 ? 8080 : port;
    }

    /** Compatibilidade: sem {@code tls}, HTTP puro. */
    public Server(String host, int port) {
      this(host, port, null);
    }

    public boolean https() {
      return tls != null && tls.keystore() != null && !tls.keystore().isBlank();
    }
  }

  /**
   * HTTPS do daemon. O certificado fica num arquivo PKCS#12; a senha dele nunca vai no YAML: vem
   * da variavel de ambiente indicada (padrao {@code SIA_TLS_SENHA}).
   *
   * @param keystore caminho do arquivo .p12 (relativo a raiz do SIA ou absoluto)
   * @param passwordEnv nome da variavel de ambiente com a senha do .p12
   */
  public record Tls(String keystore, @JsonProperty("password-env") String passwordEnv) {

    public Tls {
      passwordEnv = passwordEnv == null || passwordEnv.isBlank() ? "SIA_TLS_SENHA" : passwordEnv;
    }
  }

  public record Database(String path) {

    public Database {
      path = path == null || path.isBlank() ? "data/sia.db" : path;
    }
  }

  public record Plugins(String directory) {

    public Plugins {
      directory = directory == null || directory.isBlank() ? "plugins" : directory;
    }
  }

  public record Auth(String mode, Map<String, Token> tokens) {

    public Auth {
      mode = mode == null || mode.isBlank() ? "dev" : mode;
      tokens = tokens == null ? Map.of() : Map.copyOf(tokens);
    }

    public record Token(String subject, String name, List<String> roles) {

      public Token {
        roles = roles == null ? List.of() : List.copyOf(roles);
      }
    }
  }

  /**
   * Fuso do SIA. Usado para avaliar cron e para devolver horarios na API, para que a agenda das
   * 03:00 signifique 03:00 de Brasilia em qualquer maquina — servidor em UTC inclusive.
   *
   * @param zone identificador IANA; padrao {@code America/Sao_Paulo}
   */
  public record Scheduler(String zone) {

    public Scheduler {
      zone = zone == null || zone.isBlank() ? "America/Sao_Paulo" : zone;
      java.time.ZoneId.of(zone); // valida cedo, em vez de falhar no meio de um disparo
    }

    public java.time.ZoneId zoneId() {
      return java.time.ZoneId.of(zone);
    }
  }

  /**
   * Limite de tempo de cada execucao de automacao. Antes era fixo em 5 minutos no codigo, o que
   * cortava automacoes legitimamente longas (consultas com varias etapas no navegador, lotes).
   *
   * @param timeoutMinutes minutos por execucao; padrao 5, minimo 1, maximo 1440 (24 h)
   */
  public record Execution(@JsonProperty("timeout-minutes") Integer timeoutMinutes) {

    public Execution {
      if (timeoutMinutes == null || timeoutMinutes <= 0) {
        timeoutMinutes = 5;
      }
      timeoutMinutes = Math.min(timeoutMinutes, 24 * 60);
    }

    public java.time.Duration timeout() {
      return java.time.Duration.ofMinutes(timeoutMinutes);
    }
  }

  /** Comando base de um executavel permitido, resolvido por nome logico. */
  public record ProcessSpec(
      List<String> command, @JsonProperty("timeout-minutes") Integer timeoutMinutes) {

    public ProcessSpec {
      command = command == null ? List.of() : List.copyOf(command);
      timeoutMinutes = timeoutMinutes == null || timeoutMinutes <= 0 ? 10 : timeoutMinutes;
    }
  }

  public SiaConfig {
    server = server == null ? new Server(null, 0) : server;
    database = database == null ? new Database(null) : database;
    plugins = plugins == null ? new Plugins(null) : plugins;
    auth = auth == null ? new Auth(null, Map.of()) : auth;
    scheduler = scheduler == null ? new Scheduler(null) : scheduler;
    execution = execution == null ? new Execution(null) : execution;
    processes = processes == null ? Map.of() : Map.copyOf(processes);
  }

  public static SiaConfig defaults() {
    return new SiaConfig(null, null, null, null, null, null, Map.of());
  }
}
