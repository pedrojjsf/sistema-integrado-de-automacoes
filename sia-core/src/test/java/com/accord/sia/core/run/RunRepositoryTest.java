package com.accord.sia.core.run;

import static org.assertj.core.api.Assertions.assertThat;

import com.accord.sia.api.Actor;
import com.accord.sia.api.RunId;
import com.accord.sia.core.persistence.Database;
import com.accord.sia.core.persistence.SchemaMigrator;
import com.accord.sia.core.persistence.SingleWriter;
import com.accord.sia.core.schedule.ScheduleConductor;
import com.accord.sia.core.schedule.ScheduleStateRepository;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** O que o SIA grava e precisa sobreviver (ou sumir) entre uma vida e outra. */
class RunRepositoryTest {

  @TempDir Path temp;

  private static final Instant T0 = Instant.parse("2026-12-17T10:00:00Z");

  private Database database;
  private SingleWriter writer;

  @BeforeEach
  void setUp() throws Exception {
    database = Database.open(temp.resolve("sia.db"));
    new SchemaMigrator().migrate(database);
    writer = new SingleWriter();
  }

  @AfterEach
  void tearDown() {
    writer.close();
  }

  private RunRepository em(Instant quando) {
    return new RunRepository(database, writer, Clock.fixed(quando, ZoneOffset.UTC));
  }

  private RunId iniciar(RunRepository repo) {
    return repo.start("p", "p.run", Actor.system("teste", null), "api", List.of("arquivo"));
  }

  @Test
  void execucaoQueFicouRodandoViraInterrompidaNaSubida() {
    RunRepository antes = em(T0);
    RunId orfa = iniciar(antes);
    RunId terminada = iniciar(antes);
    antes.finish(terminada, RunStatus.SUCCESS, null, "ok", List.of());

    assertThat(em(T0.plusSeconds(60)).interruptOrphans()).isEqualTo(1);

    RunRecord r = antes.find(orfa).orElseThrow();
    assertThat(r.status()).isEqualTo(RunStatus.INTERRUPTED);
    assertThat(r.errorCode()).isEqualTo("SIA_RESTARTED");
    assertThat(antes.find(terminada).orElseThrow().status()).isEqualTo(RunStatus.SUCCESS);
  }

  @Test
  void limpezaApagaSoExecucaoTerminadaEAntiga() {
    RunRepository velho = em(T0);
    RunId antiga = iniciar(velho);
    velho.appendLog(antiga, "INFO", null, "linha");
    velho.finish(antiga, RunStatus.SUCCESS, null, "ok", List.of());
    RunId rodando = iniciar(velho);
    RunRepository novo = em(T0.plus(Duration.ofDays(100)));
    RunId recente = iniciar(novo);
    novo.finish(recente, RunStatus.FAILURE, "X", "falhou", List.of());

    int apagadas = novo.purgeFinishedBefore(T0.plus(Duration.ofDays(10)));

    assertThat(apagadas).isEqualTo(1);
    assertThat(novo.find(antiga)).isEmpty();
    assertThat(novo.logs(antiga)).isEmpty();
    assertThat(novo.find(rodando)).isPresent();
    assertThat(novo.find(recente)).isPresent();
  }

  @Test
  void estadoDaAgendaVaiEVoltaDoBanco() {
    var repo = new ScheduleStateRepository(database, writer, Clock.fixed(T0, ZoneOffset.UTC));
    var aguardando = new ScheduleConductor.LastResult("WAITING", "lote", T0.plusSeconds(900), 2, 0);

    repo.save("a1", aguardando, Map.of("loteAcao", "continuar"));
    repo.save("a2", new ScheduleConductor.LastResult("SUCCESS", null, null, 1, 0), null);

    var lido = repo.loadAll();
    assertThat(lido.get("a1").result()).isEqualTo(aguardando);
    assertThat(lido.get("a1").pending()).containsEntry("loteAcao", "continuar");
    assertThat(lido.get("a2").result().at()).isNull();
    assertThat(lido.get("a2").pending()).isEmpty();

    repo.save("a1", new ScheduleConductor.LastResult("SUCCESS", "fim", T0, 3, 0), null);
    assertThat(repo.loadAll().get("a1").pending()).isEmpty();
    repo.delete("a1");
    assertThat(repo.loadAll()).doesNotContainKey("a1");
  }
}
