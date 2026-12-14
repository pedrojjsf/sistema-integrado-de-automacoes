package com.accord.sia.core.schedule;

import java.time.Instant;
import java.util.Map;

/**
 * Agendamento persistido.
 *
 * @param id identificador
 * @param trigger quando dispara
 * @param target automacao (ou fluxo, conforme {@code options.kind}) a executar
 * @param params parametros fixos; valores sensiveis nao sao aceitos
 * @param enabled se esta ativo
 * @param nextFireAt proximo disparo (nulo para gatilho de evento)
 * @param owner {@code sub} de quem criou; vira {@code onBehalfOf} no run
 * @param name nome dado por quem criou (vazio: a tela mostra o nome da rotina)
 * @param options tipo do alvo, regras de execucao e resumo legivel dos dados
 */
public record Schedule(
    String id,
    Trigger trigger,
    String target,
    Map<String, String> params,
    boolean enabled,
    Instant nextFireAt,
    String owner,
    String name,
    ScheduleOptions options) {

  public Schedule {
    params = params == null ? Map.of() : Map.copyOf(params);
    name = name == null ? "" : name.strip();
    options = options == null ? ScheduleOptions.padrao() : options;
  }

  /** Compatibilidade: agenda sem nome nem opcoes. */
  public Schedule(
      String id,
      Trigger trigger,
      String target,
      Map<String, String> params,
      boolean enabled,
      Instant nextFireAt,
      String owner) {
    this(id, trigger, target, params, enabled, nextFireAt, owner, "", null);
  }

  public Schedule withNextFireAt(Instant next) {
    return new Schedule(id, trigger, target, params, enabled, next, owner, name, options);
  }

  public Schedule withEnabled(boolean newEnabled) {
    return new Schedule(id, trigger, target, params, newEnabled, nextFireAt, owner, name, options);
  }
}
