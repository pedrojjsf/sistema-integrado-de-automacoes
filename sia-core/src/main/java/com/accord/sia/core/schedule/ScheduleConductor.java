package com.accord.sia.core.schedule;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.logging.Level;
import java.util.logging.Logger;

/**
 * Conduz cada disparo de agenda segundo as regras dela.
 *
 * <ul>
 *   <li><b>não sobrepor</b>: se o disparo anterior desta agenda ainda roda, o novo é pulado;
 *   <li><b>tentar de novo</b>: falhou, espera e tenta outra vez (até 3);
 *   <li><b>execução em partes</b>: se a rotina devolve a saída {@value #CONTINUAR} (JSON com os
 *       parâmetros a trocar), o SIA dispara a próxima parte sozinho até a rotina não pedir mais.
 * </ul>
 *
 * <p>O SIA só sabe "quando" e "com quais regras"; quem executa é o {@link Executor}.
 */
public final class ScheduleConductor {

  /** Saída que a rotina devolve para pedir a próxima parte: {@code {"loteAcao":"continuar"}}. */
  public static final String CONTINUAR = "sia.continuar";

  /**
   * Saída opcional junto de {@value #CONTINUAR}: segundos até a próxima parte (ex.: empresas que
   * falharam por instabilidade e serão tentadas de novo mais tarde). Enquanto espera, a agenda
   * fica "aguardando" e as outras agendas rodam normalmente.
   */
  public static final String CONTINUAR_APOS = "sia.continuarApos";

  /** Maior espera aceita entre partes. */
  static final Duration MAX_ESPERA = Duration.ofHours(3);

  static final int MAX_PARTES = 500;
  static final Duration PAUSA_ENTRE_PARTES = Duration.ofSeconds(5);

  private static final Logger LOG = Logger.getLogger(ScheduleConductor.class.getName());
  private static final ObjectMapper JSON = new ObjectMapper();

  /** Roda uma vez o alvo da agenda (rotina ou fluxo) e diz como foi. */
  @FunctionalInterface
  public interface Executor {
    Result run(Schedule schedule, Map<String, String> params);
  }

  /** Espera entre tentativas/partes (trocável nos testes). */
  @FunctionalInterface
  public interface Sleeper {
    void sleep(Duration duration) throws InterruptedException;
  }

  /**
   * Resultado de uma execução.
   *
   * @param status {@code SUCCESS}, {@code FAILURE}, {@code SKIPPED}, {@code PARTIAL}...
   * @param failed se conta como falha (para "tentar de novo")
   * @param outputs saídas em memória (só {@value #CONTINUAR} interessa aqui)
   */
  public record Result(String status, boolean failed, String message, Map<String, Object> outputs) {
    public Result {
      outputs = outputs == null ? Map.of() : outputs;
    }
  }

  /** Onde o estado de cada agenda fica gravado (no SIA, a tabela {@code schedule_state}). */
  public interface StateStore {
    /** {@code pending}: parâmetros da próxima parte, quando a execução em partes não terminou. */
    void save(String scheduleId, LastResult result, Map<String, String> pending);

    Map<String, Stored> loadAll();

    void delete(String scheduleId);

    StateStore NONE =
        new StateStore() {
          @Override
          public void save(String scheduleId, LastResult result, Map<String, String> pending) {}

          @Override
          public Map<String, Stored> loadAll() {
            return Map.of();
          }

          @Override
          public void delete(String scheduleId) {}
        };
  }

  /** Estado gravado de uma agenda. */
  public record Stored(LastResult result, Map<String, String> pending) {
    public Stored {
      pending = pending == null ? Map.of() : Map.copyOf(pending);
    }
  }

  /** Mensagem de quem estava rodando quando o SIA parou e não dá para retomar. */
  static final String INTERROMPIDA =
      "o SIA foi encerrado durante a execução; a agenda roda de novo no próximo horário";

  /**
   * Como terminou o último disparo de uma agenda (gravado pelo {@link StateStore}: sobrevive ao
   * reinício do SIA).
   *
   * @param status {@code RUNNING}, {@code SUCCESS}, {@code FAILURE}, {@code SKIPPED}, {@code PARTIAL}
   * @param parts quantas partes rodaram
   * @param attempts quantas tentativas extras foram feitas
   */
  public record LastResult(
      String status, String message, Instant at, int parts, int attempts) {}

  private final Executor executor;
  private final Function<String, Optional<Schedule>> lookup;
  private final Sleeper sleeper;
  private final Clock clock;
  private final Consumer<Map<String, Object>> onFailure;
  private final Set<String> busy = ConcurrentHashMap.newKeySet();
  private final Map<String, LastResult> last = new ConcurrentHashMap<>();
  private final StateStore store;
  private final Map<String, Stored> pendentesDaSubida = new ConcurrentHashMap<>();

  public ScheduleConductor(
      Executor executor,
      Function<String, Optional<Schedule>> lookup,
      Sleeper sleeper,
      Clock clock,
      Consumer<Map<String, Object>> onFailure) {
    this.executor = executor;
    this.lookup = lookup;
    this.sleeper = sleeper == null ? duration -> Thread.sleep(duration.toMillis()) : sleeper;
    this.clock = clock == null ? Clock.systemUTC() : clock;
    this.onFailure = onFailure == null ? payload -> {} : onFailure;
    this.store = StateStore.NONE;
  }

  /** Com estado gravado: recarrega o último resultado de cada agenda (ver {@link #resumeInterrupted}). */
  public ScheduleConductor(
      Executor executor,
      Function<String, Optional<Schedule>> lookup,
      Sleeper sleeper,
      Clock clock,
      Consumer<Map<String, Object>> onFailure,
      StateStore store) {
    this.executor = executor;
    this.lookup = lookup;
    this.sleeper = sleeper == null ? duration -> Thread.sleep(duration.toMillis()) : sleeper;
    this.clock = clock == null ? Clock.systemUTC() : clock;
    this.onFailure = onFailure == null ? payload -> {} : onFailure;
    this.store = store == null ? StateStore.NONE : store;
    try {
      this.store
          .loadAll()
          .forEach(
              (id, stored) -> {
                last.put(id, stored.result());
                if (emAndamento(stored.result().status())) {
                  pendentesDaSubida.put(id, stored);
                }
              });
    } catch (RuntimeException error) {
      LOG.log(Level.WARNING, "estado das agendas não carregado", error);
    }
  }

  private static boolean emAndamento(String status) {
    return "RUNNING".equals(status) || "WAITING".equals(status) || "RETRYING".equals(status);
  }

  /**
   * Na subida do SIA: o que estava rodando quando ele parou. Uma execução em partes (lote) que
   * ainda tinha partes a fazer continua de onde parou, respeitando a espera que faltava; o resto é
   * marcado como interrompido e roda no próximo horário.
   *
   * @return quantas agendas foram retomadas
   */
  public int resumeInterrupted() {
    int retomadas = 0;
    for (var entry : Map.copyOf(pendentesDaSubida).entrySet()) {
      String id = entry.getKey();
      Stored stored = entry.getValue();
      pendentesDaSubida.remove(id);
      Optional<Schedule> agenda = lookup.apply(id).filter(Schedule::enabled);
      boolean retomar =
          agenda.isPresent()
              && !stored.pending().isEmpty()
              && agenda.get().options().rules().continueParts();
      if (!retomar) {
        record(id, new LastResult("INTERRUPTED", INTERROMPIDA, clock.instant(), stored.result().parts(), 0), null);
        continue;
      }
      Schedule schedule = agenda.get();
      if (!busy.add(id)) {
        continue;
      }
      Duration espera = Duration.ZERO;
      Instant quando = stored.result().at();
      if ("WAITING".equals(stored.result().status()) && quando != null && quando.isAfter(clock.instant())) {
        espera = Duration.between(clock.instant(), quando);
      }
      Duration esperaFinal = espera;
      int parts = Math.max(1, stored.result().parts());
      LOG.info(() -> "agenda " + id + ": retomando a execução em partes (parte " + (parts + 1) + ")");
      Thread.ofVirtual()
          .name("sia-agenda-" + id)
          .start(() -> conductFrom(schedule, stored.pending(), parts, esperaFinal));
      retomadas++;
    }
    return retomadas;
  }

  private void conductFrom(
      Schedule schedule, Map<String, String> continuacao, int parts, Duration espera) {
    try {
      if (!espera.isZero()) {
        record(
            schedule.id(),
            new LastResult("WAITING", "retomada depois do reinício do SIA", clock.instant().plus(espera), parts, 0),
            continuacao);
        if (!pause(espera) || !stillActive(schedule)) {
          record(schedule.id(), new LastResult("INTERRUPTED", INTERROMPIDA, clock.instant(), parts, 0), null);
          return;
        }
      }
      run(schedule, continuacao, parts);
    } catch (RuntimeException error) {
      LOG.log(Level.WARNING, "agenda " + schedule.id() + " falhou", error);
      record(schedule.id(), new LastResult("FAILURE", describe(error), clock.instant(), parts, 0), null);
    } finally {
      busy.remove(schedule.id());
    }
  }

  /** Atualiza o último resultado em memória e no {@link StateStore}. */
  private void record(String scheduleId, LastResult result, Map<String, String> pending) {
    last.put(scheduleId, result);
    try {
      store.save(scheduleId, result, pending);
    } catch (RuntimeException error) {
      LOG.log(Level.WARNING, "estado da agenda " + scheduleId + " não gravado", error);
    }
  }

  /** Chamado pelo agendador: roda em segundo plano e volta na hora. */
  public void launch(Schedule schedule, Instant fireTime) {
    if (!claim(schedule)) {
      return;
    }
    Thread.ofVirtual().name("sia-agenda-" + schedule.id()).start(() -> conduct(schedule));
  }

  /** Mesmo fluxo, na thread de quem chamou (testes e "executar agora" síncrono). */
  void launchNow(Schedule schedule) {
    if (claim(schedule)) {
      conduct(schedule);
    }
  }

  public Optional<LastResult> lastResult(String scheduleId) {
    return Optional.ofNullable(last.get(scheduleId));
  }

  public boolean running(String scheduleId) {
    return busy.contains(scheduleId);
  }

  public void forget(String scheduleId) {
    last.remove(scheduleId);
    pendentesDaSubida.remove(scheduleId);
    try {
      store.delete(scheduleId);
    } catch (RuntimeException error) {
      LOG.log(Level.FINE, "estado da agenda não apagado", error);
    }
  }

  private boolean claim(Schedule schedule) {
    ScheduleOptions.Rules rules = schedule.options().rules();
    if (!busy.add(schedule.id())) {
      if (rules.skipIfRunning()) {
        LOG.info(() -> "agenda " + schedule.id() + ": anterior ainda rodando, disparo pulado");
        // não sobrescreve o RUNNING: quem está rodando continua sendo o estado verdadeiro
        return false;
      }
      // sem a regra, roda junto (comportamento antigo); a marca de ocupado continua da anterior
      Thread.ofVirtual().start(() -> conductUnclaimed(schedule));
      return false;
    }
    return true;
  }

  private void conductUnclaimed(Schedule schedule) {
    try {
      run(schedule);
    } catch (RuntimeException error) {
      LOG.log(Level.WARNING, "agenda " + schedule.id() + " falhou", error);
    }
  }

  private void conduct(Schedule schedule) {
    try {
      run(schedule);
    } catch (RuntimeException error) {
      LOG.log(Level.WARNING, "agenda " + schedule.id() + " falhou", error);
      record(schedule.id(), new LastResult("FAILURE", describe(error), clock.instant(), 0, 0), null);
    } finally {
      busy.remove(schedule.id());
    }
  }

  private void run(Schedule schedule) {
    run(schedule, Map.of(), 0);
  }

  /**
   * @param continuacao parâmetros de continuação já pedidos pela rotina (retomada de um lote)
   * @param partsFeitas partes que já rodaram antes
   */
  private void run(Schedule schedule, Map<String, String> continuacao, int partsFeitas) {
    ScheduleOptions.Rules rules = schedule.options().rules();
    Map<String, String> params = new LinkedHashMap<>(schedule.params());
    Map<String, String> pendente = new LinkedHashMap<>(continuacao);
    params.putAll(pendente);
    int parts = partsFeitas;
    int attempts = 0;
    while (true) {
      record(
          schedule.id(),
          new LastResult("RUNNING", null, clock.instant(), parts + 1, attempts),
          pendente);
      Result result;
      try {
        result = executor.run(schedule, params);
      } catch (RuntimeException error) {
        result = new Result("FAILURE", true, describe(error), Map.of());
      }

      if (result.failed()) {
        if (attempts < rules.retries() && stillActive(schedule)) {
          attempts++;
          int tentativa = attempts;
          LOG.info(() -> "agenda " + schedule.id() + ": falhou, nova tentativa " + tentativa);
          record(
              schedule.id(),
              new LastResult("RETRYING", result.message(), clock.instant(), parts + 1, attempts),
              pendente);
          if (!pause(Duration.ofMinutes(rules.retryDelayMinutes())) || !stillActive(schedule)) {
            finish(schedule, result, parts + 1, attempts);
            return;
          }
          continue;
        }
        finish(schedule, result, parts + 1, attempts);
        return;
      }

      attempts = 0;
      Map<String, String> next = continuation(result);
      if (rules.continueParts()
          && !next.isEmpty()
          && parts + 1 < MAX_PARTES
          && stillActive(schedule)) {
        parts++;
        params.putAll(next);
        pendente.putAll(next);
        Duration espera = waitOf(result);
        if (espera.compareTo(PAUSA_ENTRE_PARTES) > 0) {
          record(
              schedule.id(),
              new LastResult("WAITING", result.message(), clock.instant().plus(espera), parts, 0),
              pendente);
          if (!pause(espera) || !stillActive(schedule)) {
            finish(schedule, result, parts, attempts);
            return;
          }
        } else if (!pause(PAUSA_ENTRE_PARTES)) {
          finish(schedule, result, parts, attempts);
          return;
        }
        continue;
      }
      finish(schedule, result, parts + 1, attempts);
      return;
    }
  }

  private void finish(Schedule schedule, Result result, int parts, int attempts) {
    record(
        schedule.id(),
        new LastResult(result.status(), result.message(), clock.instant(), parts, attempts),
        null);
    if (result.failed()) {
      Map<String, Object> payload = new LinkedHashMap<>();
      payload.put("scheduleId", schedule.id());
      payload.put("name", schedule.name());
      payload.put("target", schedule.target());
      payload.put("status", result.status());
      payload.put("message", result.message() == null ? "" : result.message());
      payload.put("attempts", attempts);
      try {
        onFailure.accept(payload);
      } catch (RuntimeException error) {
        LOG.log(Level.FINE, "aviso de falha da agenda nao entregue", error);
      }
    }
  }

  private boolean stillActive(Schedule schedule) {
    return lookup.apply(schedule.id()).map(Schedule::enabled).orElse(false);
  }

  private boolean pause(Duration duration) {
    try {
      sleeper.sleep(duration);
      return true;
    } catch (InterruptedException interrupted) {
      Thread.currentThread().interrupt();
      return false;
    }
  }

  /** Lê {@value #CONTINUAR}: JSON objeto com os parâmetros a trocar na próxima parte. */
  @SuppressWarnings("unchecked")
  static Map<String, String> continuation(Result result) {
    Object raw = result.outputs().get(CONTINUAR);
    if (raw == null) {
      return Map.of();
    }
    try {
      Map<String, Object> parsed =
          raw instanceof Map<?, ?> map
              ? (Map<String, Object>) map
              : JSON.readValue(String.valueOf(raw), Map.class);
      Map<String, String> out = new LinkedHashMap<>();
      parsed.forEach((key, value) -> out.put(key, value == null ? "" : String.valueOf(value)));
      return out;
    } catch (Exception invalid) {
      return Map.of();
    }
  }

  /** Espera pedida pela rotina ({@value #CONTINUAR_APOS}, em segundos), limitada a 3 h. */
  static Duration waitOf(Result result) {
    Object raw = result.outputs().get(CONTINUAR_APOS);
    if (raw == null) {
      return Duration.ZERO;
    }
    try {
      long segundos = Long.parseLong(String.valueOf(raw).trim());
      if (segundos <= 0) {
        return Duration.ZERO;
      }
      Duration d = Duration.ofSeconds(segundos);
      return d.compareTo(MAX_ESPERA) > 0 ? MAX_ESPERA : d;
    } catch (NumberFormatException invalid) {
      return Duration.ZERO;
    }
  }

  private static String describe(Throwable error) {
    String message = error.getMessage();
    return message == null || message.isBlank() ? error.getClass().getSimpleName() : message;
  }
}
