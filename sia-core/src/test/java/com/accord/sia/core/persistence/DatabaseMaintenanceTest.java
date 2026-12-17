package com.accord.sia.core.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.accord.sia.api.Actor;
import com.accord.sia.core.config.SiaConfig;
import com.accord.sia.core.run.RunRepository;
import com.accord.sia.core.run.RunStatus;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class DatabaseMaintenanceTest {

  @TempDir Path temp;

  private static final Instant T0 = Instant.parse("2026-12-17T10:00:00Z");
  private static final ZoneId SP = ZoneId.of("America/Sao_Paulo");

  private Path banco;
  private Database database;
  private SingleWriter writer;

  @BeforeEach
  void setUp() throws Exception {
    banco = temp.resolve("data").resolve("sia.db");
    Files.createDirectories(banco.getParent());
    database = Database.open(banco);
    new SchemaMigrator().migrate(database);
    writer = new SingleWriter();
  }

  @AfterEach
  void tearDown() {
    writer.close();
  }

  private DatabaseMaintenance manutencao(Instant agora, SiaConfig.Maintenance cfg) {
    Clock clock = Clock.fixed(agora, ZoneOffset.UTC);
    return new DatabaseMaintenance(database, banco, cfg, new RunRepository(database, writer, clock), clock, SP);
  }

  @Test
  void fazUmaCopiaPorDiaLegivelEGuardaSoAsMaisRecentes() throws Exception {
    var cfg = new SiaConfig.Maintenance(2, null, 0);
    var runs = new RunRepository(database, writer, Clock.fixed(T0, ZoneOffset.UTC));
    var id = runs.start("p", "p.run", Actor.system("teste", null), "api", List.of());
    runs.finish(id, RunStatus.SUCCESS, null, "ok", List.of());

    var primeira = manutencao(T0, cfg).runOnce();
    assertThat(primeira.backup()).isEqualTo(banco.getParent().resolve("backups").resolve("sia-20261217.db"));
    assertThat(manutencao(T0, cfg).runOnce().backup()).isNull(); // mesmo dia: não repete

    try (Connection c = Database.open(primeira.backup()).connection();
        Statement s = c.createStatement();
        ResultSet r = s.executeQuery("SELECT COUNT(*) FROM run")) {
      r.next();
      assertThat(r.getInt(1)).isEqualTo(1);
    }

    manutencao(T0.plus(Duration.ofDays(1)), cfg).runOnce();
    var terceira = manutencao(T0.plus(Duration.ofDays(2)), cfg).runOnce();
    assertThat(terceira.backupsRemoved()).isEqualTo(1);
    try (var arquivos = Files.list(primeira.backup().getParent())) {
      assertThat(arquivos.map(p -> p.getFileName().toString()).sorted().toList())
          .containsExactly("sia-20261218.db", "sia-20261219.db");
    }
  }

  @Test
  void limpaExecucoesAntigasESemBackupQuandoDesligado() throws Exception {
    var runs = new RunRepository(database, writer, Clock.fixed(T0, ZoneOffset.UTC));
    var id = runs.start("p", "p.run", Actor.system("teste", null), "api", List.of());
    runs.finish(id, RunStatus.SUCCESS, null, "ok", List.of());

    var r = manutencao(T0.plus(Duration.ofDays(31)), new SiaConfig.Maintenance(0, null, 30)).runOnce();

    assertThat(r.backup()).isNull();
    assertThat(r.runsPurged()).isEqualTo(1);
    assertThat(Files.exists(banco.getParent().resolve("backups"))).isFalse();
  }

  @Test
  void padroesDaConfiguracao() {
    var padrao = SiaConfig.defaults().maintenance();
    assertThat(padrao.backupKeep()).isEqualTo(7);
    assertThat(padrao.runsKeepDays()).isEqualTo(180);
    assertThat(SiaConfig.defaults().notifications().emailEnabled()).isFalse();
  }
}
