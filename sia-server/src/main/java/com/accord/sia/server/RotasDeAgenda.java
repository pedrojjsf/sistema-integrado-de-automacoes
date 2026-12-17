package com.accord.sia.server;

import com.accord.sia.auth.Principal;
import com.accord.sia.core.SiaCore;
import io.javalin.http.Context;
import java.util.LinkedHashMap;
import java.util.Map;

/** Rotas das agendas e do "Selecionar arquivo/pasta" delas. */
final class RotasDeAgenda {

  private final SiaCore core;
  private final Formatos formatos;
  private final NavegadorDeArquivos.Limites limitesDeArquivos;

  RotasDeAgenda(SiaCore core, Formatos formatos, NavegadorDeArquivos.Limites limitesDeArquivos) {
    this.core = core;
    this.formatos = formatos;
    this.limitesDeArquivos = limitesDeArquivos;
  }

  void schedules(Context ctx) {
    ctx.json(core.schedules().stream().map(this::scheduleView).toList());
  }

  /** "Selecionar arquivo/pasta" das agendas: nomes no computador do SIA (nunca conteudo). */
  void browseFiles(Context ctx) {
    ctx.json(
        NavegadorDeArquivos.listar(
            ctx.queryParam("path"),
            "folder".equals(ctx.queryParam("mode")),
            ctx.queryParam("accept"),
            limitesDeArquivos));
  }

  void createSchedule(Context ctx) {
    var payload = ctx.bodyAsClass(SiaServer.SchedulePayload.class);
    Principal principal = ctx.attribute("principal");
    var schedule =
        core.createSchedule(
            payload.name(),
            payload.alvo(),
            payload.trigger(),
            payload.params() == null ? Map.of() : payload.params(),
            payload.opcoes(),
            principal.subject());
    ctx.status(201).json(scheduleView(schedule));
  }

  void updateSchedule(Context ctx) {
    var payload = ctx.bodyAsClass(SiaServer.SchedulePayload.class);
    var schedule =
        core.updateSchedule(
            ctx.pathParam("id"),
            payload.name(),
            payload.alvo(),
            payload.trigger(),
            payload.params() == null ? Map.of() : payload.params(),
            payload.opcoes());
    ctx.json(scheduleView(schedule));
  }

  void runScheduleNow(Context ctx) {
    boolean started = core.runScheduleNow(ctx.pathParam("id"));
    ctx.status(started ? 202 : 409)
        .json(
            started
                ? Map.of("started", true)
                : Map.of("started", false, "error", "a execucao anterior desta agenda ainda esta rodando"));
  }

  void setScheduleState(Context ctx, boolean enabled) {
    core.setScheduleEnabled(ctx.pathParam("id"), enabled);
    var schedule =
        core.schedules().stream()
            .filter(item -> item.id().equals(ctx.pathParam("id")))
            .findFirst()
            .orElseThrow();
    ctx.json(scheduleView(schedule));
  }

  void deleteSchedule(Context ctx) {
    boolean deleted = core.deleteSchedule(ctx.pathParam("id"));
    ctx.json(Map.of("deleted", deleted));
  }

  Map<String, Object> scheduleView(com.accord.sia.core.schedule.Schedule schedule) {
    Map<String, Object> view = new LinkedHashMap<>();
    view.put("id", schedule.id());
    view.put("name", schedule.name());
    view.put("kind", schedule.options().kind());
    view.put("automation", schedule.target());
    view.put("trigger", schedule.trigger());
    view.put("params", schedule.params());
    view.put("rules", schedule.options().rules());
    view.put("summary", schedule.options().summary());
    view.put("origin", schedule.options().origin());
    view.put("enabled", schedule.enabled());
    view.put("nextFireAt", schedule.nextFireAt() == null ? null : formatos.instant(schedule.nextFireAt()));
    view.put("owner", schedule.owner());
    view.put("running", core.scheduleRunning(schedule.id()));
    view.put(
        "lastResult",
        core.scheduleLastResult(schedule.id())
            .map(
                last -> {
                  Map<String, Object> l = new LinkedHashMap<>();
                  l.put("status", last.status());
                  l.put("message", last.message());
                  l.put("at", formatos.instant(last.at()));
                  l.put("parts", last.parts());
                  l.put("attempts", last.attempts());
                  return l;
                })
            .orElse(null));
    return view;
  }
}
