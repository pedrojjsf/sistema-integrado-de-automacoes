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

  /**
   * Como terminou o último disparo de uma agenda (só em memória: some ao reiniciar o SIA).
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
      last.put(schedule.id(), new LastResult("FAILURE", describe(error), clock.instant(), 0, 0));
    } finally {
      busy.remove(schedule.id());
    }
  }

  private void run(Schedule schedule) {
    ScheduleOptions.Rules rules = schedule.options().rules();
    Map<String, String> params = new LinkedHashMap<>(schedule.params());
    int parts = 0;
    int attempts = 0;
    while (true) {
      last.put(schedule.id(), new LastResult("RUNNING", null, clock.instant(), parts + 1, attempts));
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
          last.put(
              schedule.id(),
              new LastResult(
                  "RETRYING", result.message(), clock.instant(), parts + 1, attempts));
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
        Duration espera = waitOf(result);
        if (espera.compareTo(PAUSA_ENTRE_PARTES) > 0) {
          last.put(
              schedule.id(),
              new LastResult("WAITING", result.message(), clock.instant().plus(espera), parts, 0));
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
    last.put(
        schedule.id(),
        new LastResult(result.status(), result.message(), clock.instant(), parts, attempts));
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
