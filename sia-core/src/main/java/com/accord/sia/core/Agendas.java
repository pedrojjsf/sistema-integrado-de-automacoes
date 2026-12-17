package com.accord.sia.core;

import com.accord.sia.api.AutomationDescriptor;
import com.accord.sia.core.config.SiaConfig;
import com.accord.sia.core.event.InProcessEventBus;
import com.accord.sia.core.persistence.Database;
import com.accord.sia.core.persistence.SingleWriter;
import com.accord.sia.core.run.RunOutcome;
import com.accord.sia.core.schedule.Schedule;
import com.accord.sia.core.schedule.ScheduleConductor;
import com.accord.sia.core.schedule.ScheduleOptions;
import com.accord.sia.core.schedule.ScheduleRepository;
import com.accord.sia.core.schedule.ScheduleStateRepository;
import com.accord.sia.core.schedule.SchedulerService;
import com.accord.sia.core.schedule.Trigger;
import com.accord.sia.core.workflow.WorkflowEngine;
import java.io.IOException;
import java.time.Clock;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.logging.Level;
import java.util.logging.Logger;

/**
 * As agendas do SIA: sobe o agendador e o condutor, valida e grava agendas, avisa quando uma falha
 * e guarda o estado delas sem campo sigiloso. O {@link SiaCore} so repassa para ca.
 */
final class Agendas {

  private static final Logger LOG = Logger.getLogger(Agendas.class.getName());

  private final SiaCore core;
  private final Database database;
  private final SingleWriter writer;
  private final SiaConfig config;
  private final InProcessEventBus events;
  private volatile SchedulerService scheduler;
  private volatile ScheduleConductor conductor;

  Agendas(SiaCore core, Database database, SingleWriter writer, SiaConfig config, InProcessEventBus events) {
    this.core = core;
    this.database = database;
    this.writer = writer;
    this.config = config;
    this.events = events;
  }

  void start() {
    ScheduleRepository schedules = new ScheduleRepository(database, writer, Clock.systemUTC());
    var estados = new ScheduleStateRepository(database, writer, Clock.systemUTC());
    if (config.notifications().emailEnabled()) {
      this.mailer =
          new com.accord.sia.core.notify.ScheduleFailureMailer(
              config.notifications().email(), config.scheduler().zoneId());
    }
    ScheduleConductor.StateStore semSigilo =
        new ScheduleConductor.StateStore() {
          @Override
          public void save(String id, ScheduleConductor.LastResult result, Map<String, String> pending) {
            estados.save(id, result, semCamposSigilosos(schedules.find(id).map(Schedule::target).orElse(""), pending));
          }

          @Override
          public Map<String, ScheduleConductor.Stored> loadAll() {
            return estados.loadAll();
          }

          @Override
          public void delete(String id) {
            estados.delete(id);
          }
        };
    this.conductor =
        new ScheduleConductor(
            this::executeScheduled,
            schedules::find,
            null,
            Clock.systemUTC(),
            this::agendaFalhou,
            semSigilo);
    this.scheduler =
        new SchedulerService(
            schedules,
            conductor::launch,
            events,
            Clock.systemUTC(),
            config.scheduler().zoneId());
    scheduler.start();
    int retomadas = conductor.resumeInterrupted();
    if (retomadas > 0) {
      LOG.log(Level.INFO, "{0} agenda(s) em partes retomada(s) de onde pararam", retomadas);
    }
  }

  private volatile com.accord.sia.core.notify.ScheduleFailureMailer mailer;

  /** Agenda que falhou de vez: evento interno e, se configurado, e-mail ao escritorio. */
  private void agendaFalhou(Map<String, Object> payload) {
    events.publish("schedule.failed", payload);
    if (!config.notifications().emailEnabled()) {
      return;
    }
    var aviso = mailer;
    if (aviso == null) {
      return;
    }
    Thread.ofVirtual().name("sia-aviso-email").start(() -> aviso.notify(payload));
  }

  /** Continuação de um lote fica gravada; campo sigiloso da rotina nunca (regra da casa). */
  private Map<String, String> semCamposSigilosos(String target, Map<String, String> pending) {
    if (pending == null || pending.isEmpty()) {
      return pending;
    }
    Map<String, String> limpo = new LinkedHashMap<>(pending);
    core.automations().stream()
        .filter(item -> item.id().equals(target))
        .findFirst()
        .ifPresent(
            descriptor ->
                descriptor.params().stream()
                    .filter(spec -> spec.sensitive())
                    .forEach(spec -> limpo.remove(spec.name())));
    return limpo;
  }


  /** Uma execucao do alvo da agenda (rotina ou fluxo), sincrona: o condutor decide o resto. */
  private ScheduleConductor.Result executeScheduled(Schedule schedule, Map<String, String> params) {
    Map<String, Object> valores = new LinkedHashMap<>(params);
    if (schedule.options().workflow()) {
      try {
        WorkflowEngine.WorkflowRun run = core.runWorkflow(schedule.target(), valores);
        boolean ok = "SUCCESS".equals(run.status());
        return new ScheduleConductor.Result(
            run.status(),
            "FAILURE".equals(run.status()),
            ok ? null : "o fluxo terminou como " + run.status(),
            Map.of());
      } catch (IOException | RuntimeException error) {
        return new ScheduleConductor.Result("FAILURE", true, error.getMessage(), Map.of());
      }
    }
    RunOutcome outcome = core.executarAgendada(schedule.target(), valores, schedule.owner());
    boolean failed =
        switch (outcome.status()) {
          case FAILURE, TIMED_OUT, INTERRUPTED, REJECTED -> true;
          default -> false;
        };
    return new ScheduleConductor.Result(
        outcome.status().name(), failed, outcome.message(), outcome.outputs());
  }

  public List<Schedule> schedules() {
    return scheduler.list();
  }

  public Schedule createSchedule(
      String target, Trigger trigger, Map<String, String> params, String owner) {
    return createSchedule("", target, trigger, params, null, owner);
  }

  /** Agenda com nome, dados, regras e alvo (rotina ou fluxo), validados antes de gravar. */
  public Schedule createSchedule(
      String name,
      String target,
      Trigger trigger,
      Map<String, String> params,
      ScheduleOptions options,
      String owner) {
    ScheduleOptions opcoes = options == null ? ScheduleOptions.padrao() : options;
    Map<String, String> limpos = validateSchedule(target, params, opcoes);
    return scheduler.create(name, target, trigger, limpos, opcoes, owner);
  }

  public Schedule updateSchedule(
      String id,
      String name,
      String target,
      Trigger trigger,
      Map<String, String> params,
      ScheduleOptions options) {
    ScheduleOptions opcoes = options == null ? ScheduleOptions.padrao() : options;
    Map<String, String> limpos = validateSchedule(target, params, opcoes);
    return scheduler.update(id, name, target, trigger, limpos, opcoes);
  }

  /** Dispara a agenda agora, com as mesmas regras (sem mexer no proximo horario). */
  public boolean runScheduleNow(String id) {
    Schedule schedule =
        scheduler
            .find(id)
            .orElseThrow(() -> new IllegalArgumentException("agendamento desconhecido: " + id));
    if (conductor.running(id) && schedule.options().rules().skipIfRunning()) {
      return false;
    }
    conductor.launch(schedule, java.time.Instant.now());
    return true;
  }

  public Optional<ScheduleConductor.LastResult> scheduleLastResult(String id) {
    return conductor == null ? Optional.empty() : conductor.lastResult(id);
  }

  public boolean scheduleRunning(String id) {
    return conductor != null && conductor.running(id);
  }

  /**
   * O alvo precisa existir e nenhum dado sensivel (senha, token) pode ficar gravado na agenda: na
   * hora de rodar, a rotina busca no cofre de segredos.
   */
  private Map<String, String> validateSchedule(
      String target, Map<String, String> params, ScheduleOptions options) {
    if (target == null || target.isBlank()) {
      throw new IllegalArgumentException("escolha o que a agenda vai executar");
    }
    Map<String, String> limpos = new LinkedHashMap<>();
    if (params != null) {
      params.forEach(
          (key, value) -> {
            if (key != null && !key.isBlank() && value != null) {
              limpos.put(key, value);
            }
          });
    }
    if (options.workflow()) {
      try {
        if (!core.workflowNames().contains(target)) {
          throw new IllegalArgumentException("fluxo desconhecido: " + target);
        }
      } catch (IOException error) {
        throw new IllegalStateException("nao foi possivel listar os fluxos", error);
      }
      return limpos;
    }
    AutomationDescriptor descriptor =
        core.automations().stream()
            .filter(item -> item.id().equals(target))
            .findFirst()
            .orElseThrow(() -> new IllegalArgumentException("automacao desconhecida: " + target));
    for (var spec : descriptor.params()) {
      String valor = limpos.get(spec.name());
      if (spec.sensitive() && valor != null && !valor.isBlank()) {
        throw new IllegalArgumentException(
            "o campo "
                + spec.name()
                + " e sigiloso e nao fica gravado na agenda: deixe vazio (a rotina usa o cofre de"
                + " segredos do SIA)");
      }
      if (spec.sensitive()) {
        limpos.remove(spec.name());
      }
    }
    return limpos;
  }

  public void setScheduleEnabled(String id, boolean enabled) {
    scheduler.setEnabled(id, enabled);
  }

  public boolean deleteSchedule(String id) {
    if (conductor != null) {
      conductor.forget(id);
    }
    return scheduler.delete(id);
  }

  SchedulerService scheduler() {
    return scheduler;
  }

  void close() {
    if (scheduler != null) {
      scheduler.close();
    }
  }
}
