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
    Map<String, ProcessSpec> processes,
    Maintenance maintenance,
    Notifications notifications,
    Files files) {

  /** Compatibilidade: sem a secao {@code files}, todas as unidades (menos as pastas protegidas). */
  public SiaConfig(
      Server server,
      Database database,
      Plugins plugins,
      Auth auth,
      Scheduler scheduler,
      Execution execution,
      Map<String, ProcessSpec> processes,
      Maintenance maintenance,
      Notifications notifications) {
    this(server, database, plugins, auth, scheduler, execution, processes, maintenance, notifications, null);
  }

  /** Compatibilidade: sem as secoes {@code maintenance} e {@code notifications}, os padroes. */
  public SiaConfig(
      Server server,
      Database database,
      Plugins plugins,
      Auth auth,
      Scheduler scheduler,
      Execution execution,
      Map<String, ProcessSpec> processes) {
    this(server, database, plugins, auth, scheduler, execution, processes, null, null, null);
  }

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
    maintenance = maintenance == null ? new Maintenance(null, null, null) : maintenance;
    notifications = notifications == null ? new Notifications(null) : notifications;
    files = files == null ? new Files(null) : files;
  }

  /**
   * O que o botao "Selecionar arquivo/pasta" das agendas pode mostrar do computador do SIA.
   *
   * @param roots pastas liberadas (ex.: {@code C:/accord}, {@code D:/clientes}); vazio mostra
   *     todas as unidades. Em qualquer caso, pastas do sistema e as do proprio SIA (banco,
   *     configuracao) ficam de fora.
   */
  public record Files(List<String> roots) {
    public Files {
      roots = roots == null ? List.of() : roots.stream().filter(r -> r != null && !r.isBlank()).toList();
    }
  }

  /**
   * Manutencao diaria do banco.
   *
   * @param backupKeep quantas copias diarias do banco guardar; padrao 7, {@code 0} desliga o backup
   * @param backupDirectory onde gravar as copias; padrao {@code backups/} ao lado do banco
   * @param runsKeepDays apaga execucoes terminadas ha mais dias que isto; padrao 180, {@code 0}
   *     guarda tudo
   */
  public record Maintenance(
      @JsonProperty("backup-keep") Integer backupKeep,
      @JsonProperty("backup-directory") String backupDirectory,
      @JsonProperty("runs-keep-days") Integer runsKeepDays) {
    public Maintenance {
      backupKeep = backupKeep == null || backupKeep < 0 ? 7 : Math.min(backupKeep, 365);
      runsKeepDays = runsKeepDays == null || runsKeepDays < 0 ? 180 : runsKeepDays;
    }
  }

  /** Avisos do proprio SIA (hoje: agenda que falhou). */
  public record Notifications(Email email) {
    public boolean emailEnabled() {
      return email != null && email.configured();
    }
  }

  /**
   * Servidor de e-mail dos avisos do SIA. A senha nunca vai no YAML: vem da variavel de ambiente
   * indicada (padrao {@code SIA_SMTP_SENHA}).
   *
   * @param security {@code ssl} (porta 465, padrao) ou {@code starttls} (587)
   * @param to quem recebe os avisos (o escritorio)
   */
  public record Email(
      String host,
      Integer port,
      String security,
      String user,
      @JsonProperty("password-env") String passwordEnv,
      String from,
      List<String> to) {
    public Email {
      security = "starttls".equalsIgnoreCase(security) ? "starttls" : "ssl";
      port = port == null || port <= 0 ? ("ssl".equals(security) ? 465 : 587) : port;
      passwordEnv = passwordEnv == null || passwordEnv.isBlank() ? "SIA_SMTP_SENHA" : passwordEnv;
      from = from == null || from.isBlank() ? user : from;
      to = to == null ? List.of() : to.stream().filter(e -> e != null && !e.isBlank()).toList();
    }

    public boolean configured() {
      return host != null && !host.isBlank() && from != null && !from.isBlank() && !to.isEmpty();
    }
  }

  public static SiaConfig defaults() {
    return new SiaConfig(null, null, null, null, null, null, Map.of());
  }
}
