package com.accord.sia.core;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.accord.sia.core.config.SiaConfig;
import com.accord.sia.core.plugin.PluginFixtures;
import com.accord.sia.core.schedule.Schedule;
import com.accord.sia.core.schedule.ScheduleConductor;
import com.accord.sia.core.schedule.ScheduleOptions;
import com.accord.sia.core.schedule.Trigger;
import java.nio.file.Path;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Agendas pelo SiaCore: validação, edição, "executar agora" e o último resultado. */
class SiaCoreAgendasTest {

  @TempDir Path temp;

  private SiaCore core;

  @BeforeEach
  void setUp() throws Exception {
    Path plugins = temp.resolve("plugins");
    PluginFixtures.packagePlugin(temp, "alpha", plugins);
    core =
        SiaCore.start(
            new SiaConfig(
                new SiaConfig.Server("127.0.0.1", 0),
                new SiaConfig.Database(temp.resolve("sia.db").toString()),
                new SiaConfig.Plugins(plugins.toString()),
                new SiaConfig.Auth("dev", Map.of()),
                Map.of()));
  }

  @AfterEach
  void tearDown() {
    if (core != null) {
      core.close();
    }
  }

  private static final Trigger UMA_HORA = new Trigger.Interval(Duration.ofHours(1));

  private ScheduleConductor.LastResult esperarResultado(String id) throws InterruptedException {
    for (int i = 0; i < 250; i++) {
      var r = core.scheduleLastResult(id);
      if (r.isPresent() && !core.scheduleRunning(id)) {
        return r.get();
      }
      Thread.sleep(20);
    }
    throw new AssertionError("a agenda não terminou a tempo");
  }

  @Test
  void criaEditaDesligaEApagaAgenda() {
    Map<String, String> params = new HashMap<>();
    params.put("arquivo", "cnpjs.txt");
    params.put(" ", "ignorado");
    params.put("vazio", null);
    ScheduleOptions opcoes =
        new ScheduleOptions(
            ScheduleOptions.AUTOMATION,
            new ScheduleOptions.Rules(true, 2, 15, true),
            List.of(new ScheduleOptions.SummaryItem("Empresas", "cnpjs.txt")),
            "panel");

    Schedule criada = core.createSchedule("Carteira", "alpha.run", UMA_HORA, params, opcoes, "dono");

    assertThat(criada.params()).containsOnlyKeys("arquivo");
    assertThat(core.schedules()).extracting(Schedule::id).contains(criada.id());
    assertThat(core.scheduleLastResult(criada.id())).isEmpty();
    assertThat(core.scheduleRunning(criada.id())).isFalse();

    Schedule editada =
        core.updateSchedule(criada.id(), "Carteira mensal", "alpha.run", UMA_HORA, Map.of("arquivo", "b.txt"), null);
    assertThat(editada.params()).containsEntry("arquivo", "b.txt");
    assertThat(editada.options().rules().retries()).isZero();

    core.setScheduleEnabled(criada.id(), false);
    assertThat(core.scheduler().find(criada.id())).get().extracting(Schedule::enabled).isEqualTo(false);

    assertThat(core.deleteSchedule(criada.id())).isTrue();
    assertThat(core.schedules()).extracting(Schedule::id).doesNotContain(criada.id());
  }

  @Test
  void recusaAgendaSemAlvoValido() {
    assertThatThrownBy(() -> core.createSchedule(" ", UMA_HORA, Map.of(), "dono"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> core.createSchedule("nao.existe", UMA_HORA, Map.of(), "dono"))
        .hasMessageContaining("automacao desconhecida");
    ScheduleOptions fluxo = new ScheduleOptions(ScheduleOptions.WORKFLOW, null, null, null);
    assertThatThrownBy(() -> core.createSchedule("", "fluxo-x", UMA_HORA, Map.of(), fluxo, "dono"))
        .hasMessageContaining("fluxo desconhecido");
    assertThatThrownBy(() -> core.runScheduleNow("nao-existe"))
        .hasMessageContaining("agendamento desconhecido");
  }

  @Test
  void executarAgoraRodaARotinaEGuardaOResultado() throws Exception {
    Schedule s = core.createSchedule("alpha.run", UMA_HORA, Map.of(), "dono");

    assertThat(core.runScheduleNow(s.id())).isTrue();

    ScheduleConductor.LastResult r = esperarResultado(s.id());
    assertThat(r.status()).isEqualTo("SUCCESS");
    assertThat(r.parts()).isEqualTo(1);
  }

  @Test
  void rotinaQueNaoRodaFicaComoFalha() throws Exception {
    Schedule s = core.createSchedule("alpha.run", UMA_HORA, Map.of(), "dono");
    core.disablePlugin("alpha-plugin");

    core.runScheduleNow(s.id());

    assertThat(esperarResultado(s.id()).status()).isNotEqualTo("SUCCESS");
  }

  @Test
  void semPastaDeFluxosNaoHaFluxos() throws Exception {
    assertThat(core.workflowNames()).isEmpty();
    assertThatThrownBy(() -> core.runWorkflow("nenhum", Map.of()))
        .hasMessageContaining("workflow desconhecido");
  }
}
