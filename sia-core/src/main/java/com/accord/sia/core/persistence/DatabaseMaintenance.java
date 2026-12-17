package com.accord.sia.core.persistence;

import com.accord.sia.core.config.SiaConfig;
import com.accord.sia.core.run.RunRepository;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Clock;
import java.time.Duration;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.logging.Level;
import java.util.logging.Logger;
import java.util.stream.Stream;

/**
 * Manutencao diaria do banco: uma copia por dia (as {@code backup-keep} mais recentes ficam) e a
 * limpeza das execucoes terminadas ha mais de {@code runs-keep-days} dias.
 *
 * <p>A copia usa {@code VACUUM INTO}: o SQLite grava um arquivo novo e consistente sem parar o
 * SIA, mesmo com escritas acontecendo.
 */
public final class DatabaseMaintenance implements AutoCloseable {

  private static final Logger LOG = Logger.getLogger(DatabaseMaintenance.class.getName());
  private static final DateTimeFormatter DIA = DateTimeFormatter.ofPattern("yyyyMMdd");
  static final String PREFIXO = "sia-";
  static final String SUFIXO = ".db";

  /** O que uma rodada fez. */
  public record Report(Path backup, int backupsRemoved, int runsPurged) {}

  private final Database database;
  private final Path backupDirectory;
  private final SiaConfig.Maintenance config;
  private final RunRepository runs;
  private final Clock clock;
  private final ZoneId zone;
  private volatile Thread loop;

  public DatabaseMaintenance(
      Database database,
      Path databasePath,
      SiaConfig.Maintenance config,
      RunRepository runs,
      Clock clock,
      ZoneId zone) {
    this.database = database;
    this.config = config;
    this.runs = runs;
    this.clock = clock;
    this.zone = zone;
    Path pasta =
        config.backupDirectory() == null || config.backupDirectory().isBlank()
            ? databasePath.toAbsolutePath().getParent().resolve("backups")
            : Path.of(config.backupDirectory());
    this.backupDirectory = pasta.toAbsolutePath();
  }

  public Path backupDirectory() {
    return backupDirectory;
  }

  /** Roda em segundo plano: pouco depois de subir e depois a cada 6 horas (uma copia por dia). */
  public void start(Duration firstDelay) {
    loop =
        Thread.ofVirtual()
            .name("sia-manutencao")
            .start(
                () -> {
                  Duration espera = firstDelay;
                  while (!Thread.currentThread().isInterrupted()) {
                    try {
                      Thread.sleep(espera);
                    } catch (InterruptedException parar) {
                      return;
                    }
                    try {
                      Report r = runOnce();
                      if (r.backup() != null || r.runsPurged() > 0) {
                        LOG.info(
                            () ->
                                "manutencao: copia "
                                    + (r.backup() == null ? "ja feita hoje" : r.backup().getFileName())
                                    + ", "
                                    + r.backupsRemoved()
                                    + " copia(s) antiga(s) apagada(s), "
                                    + r.runsPurged()
                                    + " execucao(oes) antiga(s) apagada(s)");
                      }
                    } catch (RuntimeException | IOException | SQLException error) {
                      LOG.log(Level.WARNING, "manutencao do banco falhou", error);
                    }
                    espera = Duration.ofHours(6);
                  }
                });
  }

  /** Uma rodada: copia do dia (se ainda nao existe), rodizio das copias e limpeza das execucoes. */
  public Report runOnce() throws IOException, SQLException {
    Path feito = null;
    int removidas = 0;
    if (config.backupKeep() > 0) {
      Files.createDirectories(backupDirectory);
      Path hoje = backupDirectory.resolve(PREFIXO + LocalDate.now(clock.withZone(zone)).format(DIA) + SUFIXO);
      if (!Files.exists(hoje)) {
        backupTo(hoje);
        feito = hoje;
      }
      removidas = rotate(config.backupKeep());
    }
    int apagadas = 0;
    if (config.runsKeepDays() > 0) {
      apagadas = runs.purgeFinishedBefore(clock.instant().minus(Duration.ofDays(config.runsKeepDays())));
    }
    return new Report(feito, removidas, apagadas);
  }

  void backupTo(Path destino) throws IOException, SQLException {
    Path temporario = destino.resolveSibling(destino.getFileName() + ".tmp");
    Files.deleteIfExists(temporario);
    String caminho = temporario.toAbsolutePath().toString().replace("'", "''");
    try (Connection connection = database.connection();
        Statement statement = connection.createStatement()) {
      statement.execute("VACUUM INTO '" + caminho + "'");
    }
    Files.move(temporario, destino, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
  }

  int rotate(int keep) throws IOException {
    List<Path> copias = new ArrayList<>();
    try (Stream<Path> files = Files.list(backupDirectory)) {
      files
          .filter(path -> {
            String nome = path.getFileName().toString();
            return nome.startsWith(PREFIXO) && nome.endsWith(SUFIXO);
          })
          .sorted(Comparator.comparing((Path path) -> path.getFileName().toString()).reversed())
          .forEach(copias::add);
    }
    int removidas = 0;
    for (int i = keep; i < copias.size(); i++) {
      if (Files.deleteIfExists(copias.get(i))) {
        removidas++;
      }
    }
    return removidas;
  }

  @Override
  public void close() {
    Thread t = loop;
    if (t != null) {
      t.interrupt();
    }
  }
}
