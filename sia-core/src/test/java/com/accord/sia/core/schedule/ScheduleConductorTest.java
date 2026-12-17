package com.accord.sia.core.schedule;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class ScheduleConductorTest {

  private static Schedule agenda(ScheduleOptions.Rules rules) {
    return new Schedule(
        "a1",
        new Trigger.Interval(60),
        "x.y",
        Map.of("loteAcao", "iniciar"),
        true,
        null,
        "dono",
        "Teste",
        new ScheduleOptions("automation", rules, List.of(), "form"));
  }

  @Test
  void seguePartesAteARotinaNaoPedirMais() {
    List<Map<String, String>> chamadas = new ArrayList<>();
    List<Duration> pausas = new ArrayList<>();
    Schedule s = agenda(new ScheduleOptions.Rules(true, 0, 10, true));
    ScheduleConductor c =
        new ScheduleConductor(
            (schedule, params) -> {
              chamadas.add(new LinkedHashMap<>(params));
              return chamadas.size() < 3
                  ? new ScheduleConductor.Result(
                      "SUCCESS", false, null, Map.of(ScheduleConductor.CONTINUAR, "{\"loteAcao\":\"continuar\"}"))
                  : new ScheduleConductor.Result("SUCCESS", false, "fim", Map.of());
            },
            id -> Optional.of(s),
            pausas::add,
            null,
            null);

    c.launchNow(s);

    assertThat(chamadas).hasSize(3);
    assertThat(chamadas.get(0)).containsEntry("loteAcao", "iniciar");
    assertThat(chamadas.get(1)).containsEntry("loteAcao", "continuar");
    assertThat(pausas).containsOnly(ScheduleConductor.PAUSA_ENTRE_PARTES);
    assertThat(c.lastResult("a1")).get().extracting(ScheduleConductor.LastResult::parts).isEqualTo(3);
    assertThat(c.running("a1")).isFalse();
  }

  @Test
  void esperaOTempoPedidoAntesDaProximaParte() {
    List<Duration> pausas = new ArrayList<>();
    AtomicInteger n = new AtomicInteger();
    Schedule s = agenda(new ScheduleOptions.Rules(true, 0, 10, true));
    ScheduleConductor c =
        new ScheduleConductor(
            (schedule, params) ->
                n.incrementAndGet() == 1
                    ? new ScheduleConductor.Result(
                        "SUCCESS", false, "3 empresas aguardando nova tentativa",
                        Map.of(
                            ScheduleConductor.CONTINUAR, "{\"loteAcao\":\"continuar\"}",
                            ScheduleConductor.CONTINUAR_APOS, "900"))
                    : new ScheduleConductor.Result("SUCCESS", false, "fim", Map.of()),
            id -> Optional.of(s),
            pausas::add,
            null,
            null);

    c.launchNow(s);

    assertThat(n.get()).isEqualTo(2);
    assertThat(pausas).containsExactly(Duration.ofMinutes(15));
    var limite = new ScheduleConductor.Result(
        "SUCCESS", false, null, Map.of(ScheduleConductor.CONTINUAR_APOS, "999999"));
    assertThat(ScheduleConductor.waitOf(limite)).isEqualTo(ScheduleConductor.MAX_ESPERA);
  }

  @Test
  void semARegraDePartesRodaSoUmaVez() {
    AtomicInteger n = new AtomicInteger();
    Schedule s = agenda(new ScheduleOptions.Rules(true, 0, 10, false));
    ScheduleConductor c =
        new ScheduleConductor(
            (schedule, params) -> {
              n.incrementAndGet();
              return new ScheduleConductor.Result(
                  "SUCCESS", false, null, Map.of(ScheduleConductor.CONTINUAR, "{\"a\":\"b\"}"));
            },
            id -> Optional.of(s),
            d -> {},
            null,
            null);
    c.launchNow(s);
    assertThat(n).hasValue(1);
  }

  @Test
  void tentaDeNovoEAvisaQuandoDesiste() {
    AtomicInteger n = new AtomicInteger();
    List<Duration> pausas = new ArrayList<>();
    List<Map<String, Object>> avisos = new ArrayList<>();
    Schedule s = agenda(new ScheduleOptions.Rules(true, 2, 15, true));
    ScheduleConductor c =
        new ScheduleConductor(
            (schedule, params) -> {
              n.incrementAndGet();
              return new ScheduleConductor.Result("FAILURE", true, "e-CAC fora do ar", Map.of());
            },
            id -> Optional.of(s),
            pausas::add,
            null,
            avisos::add);

    c.launchNow(s);

    assertThat(n).hasValue(3);
    assertThat(pausas).containsExactly(Duration.ofMinutes(15), Duration.ofMinutes(15));
    assertThat(avisos).hasSize(1);
    assertThat(avisos.get(0)).containsEntry("name", "Teste").containsEntry("attempts", 2);
    assertThat(c.lastResult("a1")).get().extracting(ScheduleConductor.LastResult::status).isEqualTo("FAILURE");
  }

  @Test
  void agendaPausadaNoMeioNaoTentaDeNovo() {
    AtomicInteger n = new AtomicInteger();
    Schedule s = agenda(new ScheduleOptions.Rules(true, 3, 1, true));
    ScheduleConductor c =
        new ScheduleConductor(
            (schedule, params) -> {
              n.incrementAndGet();
              return new ScheduleConductor.Result("FAILURE", true, "x", Map.of());
            },
            id -> Optional.of(s.withEnabled(false)),
            d -> {},
            null,
            null);
    c.launchNow(s);
    assertThat(n).hasValue(1);
  }

  @Test
  void naoSobrepoeQuandoAAnteriorAindaRoda() throws Exception {
    CountDownLatch dentro = new CountDownLatch(1);
    CountDownLatch libera = new CountDownLatch(1);
    AtomicInteger n = new AtomicInteger();
    Schedule s = agenda(new ScheduleOptions.Rules(true, 0, 10, true));
    ScheduleConductor c =
        new ScheduleConductor(
            (schedule, params) -> {
              n.incrementAndGet();
              dentro.countDown();
              try {
                libera.await(5, TimeUnit.SECONDS);
              } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
              }
              return new ScheduleConductor.Result("SUCCESS", false, null, Map.of());
            },
            id -> Optional.of(s),
            d -> {},
            null,
            null);

    c.launch(s, java.time.Instant.now());
    assertThat(dentro.await(5, TimeUnit.SECONDS)).isTrue();
    c.launch(s, java.time.Instant.now()); // pulado
    assertThat(c.running("a1")).isTrue();
    libera.countDown();
    for (int i = 0; i < 50 && c.running("a1"); i++) {
      Thread.sleep(20);
    }
    assertThat(n).hasValue(1);
  }

  @Test
  void continuacaoInvalidaEIgnorada() {
    var r = new ScheduleConductor.Result("SUCCESS", false, null, Map.of(ScheduleConductor.CONTINUAR, "nao e json"));
    assertThat(ScheduleConductor.continuation(r)).isEmpty();
  }

  /** Estado gravado em memória, no lugar do banco. */
  private static final class EstadoEmMemoria implements ScheduleConductor.StateStore {
    final Map<String, ScheduleConductor.Stored> dados = new java.util.concurrent.ConcurrentHashMap<>();

    @Override
    public void save(String id, ScheduleConductor.LastResult result, Map<String, String> pending) {
      dados.put(id, new ScheduleConductor.Stored(result, pending));
    }

    @Override
    public Map<String, ScheduleConductor.Stored> loadAll() {
      return Map.copyOf(dados);
    }

    @Override
    public void delete(String id) {
      dados.remove(id);
    }
  }

  private static void esperarTerminar(ScheduleConductor c, String id) throws InterruptedException {
    for (int i = 0; i < 250 && c.running(id); i++) {
      Thread.sleep(20);
    }
    assertThat(c.running(id)).isFalse();
  }

  @Test
  void gravaOEstadoECadaParteSemSobrarPendencia() {
    EstadoEmMemoria estado = new EstadoEmMemoria();
    List<Map<String, String>> vistos = new ArrayList<>();
    AtomicInteger n = new AtomicInteger();
    Schedule s = agenda(new ScheduleOptions.Rules(true, 0, 10, true));
    ScheduleConductor c =
        new ScheduleConductor(
            (schedule, params) -> {
              if (n.incrementAndGet() == 1) {
                return new ScheduleConductor.Result(
                    "SUCCESS", false, null, Map.of(ScheduleConductor.CONTINUAR, "{\"loteAcao\":\"continuar\"}"));
              }
              vistos.add(Map.copyOf(estado.dados.get("a1").pending()));
              return new ScheduleConductor.Result("SUCCESS", false, "fim", Map.of());
            },
            id -> Optional.of(s),
            d -> {},
            null,
            null,
            estado);

    c.launchNow(s);

    // durante a 2a parte, a continuação estava gravada; no fim, não sobra nada pendente
    assertThat(vistos).containsExactly(Map.of("loteAcao", "continuar"));
    assertThat(estado.dados.get("a1").result().status()).isEqualTo("SUCCESS");
    assertThat(estado.dados.get("a1").pending()).isEmpty();
  }

  @Test
  void retomaLoteQueAguardavaQuandoOSiaParou() throws Exception {
    EstadoEmMemoria estado = new EstadoEmMemoria();
    java.time.Instant agora = java.time.Instant.parse("2026-12-17T10:00:00Z");
    estado.save(
        "a1",
        new ScheduleConductor.LastResult("WAITING", "aguardando", agora.plus(Duration.ofMinutes(10)), 3, 0),
        Map.of("loteAcao", "continuar"));
    List<Map<String, String>> chamadas = new ArrayList<>();
    List<Duration> pausas = new java.util.concurrent.CopyOnWriteArrayList<>();
    Schedule s = agenda(new ScheduleOptions.Rules(true, 0, 10, true));
    ScheduleConductor c =
        new ScheduleConductor(
            (schedule, params) -> {
              chamadas.add(new LinkedHashMap<>(params));
              return new ScheduleConductor.Result("SUCCESS", false, "fim", Map.of());
            },
            id -> Optional.of(s),
            pausas::add,
            java.time.Clock.fixed(agora, java.time.ZoneOffset.UTC),
            null,
            estado);

    // o último resultado volta mesmo antes de retomar
    assertThat(c.lastResult("a1")).get().extracting(ScheduleConductor.LastResult::status).isEqualTo("WAITING");

    assertThat(c.resumeInterrupted()).isEqualTo(1);
    esperarTerminar(c, "a1");

    assertThat(pausas).containsExactly(Duration.ofMinutes(10));
    assertThat(chamadas).hasSize(1);
    assertThat(chamadas.get(0)).containsEntry("loteAcao", "continuar");
    assertThat(c.lastResult("a1")).get().extracting(ScheduleConductor.LastResult::parts).isEqualTo(4);
    assertThat(estado.dados.get("a1").pending()).isEmpty();
  }

  @Test
  void execucaoSimplesInterrompidaNaoRodaDeNovoSozinha() {
    EstadoEmMemoria estado = new EstadoEmMemoria();
    estado.save("a1", new ScheduleConductor.LastResult("RUNNING", null, null, 1, 0), Map.of());
    estado.save(
        "desligada",
        new ScheduleConductor.LastResult("WAITING", null, null, 2, 0),
        Map.of("loteAcao", "continuar"));
    AtomicInteger n = new AtomicInteger();
    Schedule s = agenda(new ScheduleOptions.Rules(true, 0, 10, true));
    ScheduleConductor c =
        new ScheduleConductor(
            (schedule, params) -> {
              n.incrementAndGet();
              return new ScheduleConductor.Result("SUCCESS", false, null, Map.of());
            },
            id -> "a1".equals(id) ? Optional.of(s) : Optional.of(s.withEnabled(false)),
            d -> {},
            null,
            null,
            estado);

    assertThat(c.resumeInterrupted()).isZero();

    assertThat(n).hasValue(0);
    assertThat(c.lastResult("a1")).get().extracting(ScheduleConductor.LastResult::status).isEqualTo("INTERRUPTED");
    assertThat(c.lastResult("desligada")).get().extracting(ScheduleConductor.LastResult::status).isEqualTo("INTERRUPTED");
    c.forget("a1");
    assertThat(estado.dados).doesNotContainKey("a1");
  }
}
