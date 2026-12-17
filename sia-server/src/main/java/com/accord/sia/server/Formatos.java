package com.accord.sia.server;

import com.accord.sia.api.RunId;
import com.accord.sia.core.run.RunRecord;
import io.javalin.http.Context;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

/** Como execucoes e horarios saem na API (horarios no fuso configurado). */
final class Formatos {

  private final java.time.ZoneId zone;

  Formatos(java.time.ZoneId zone) {
    this.zone = zone;
  }

  static RunId runId(Context ctx) {
    return RunId.of(ctx.pathParam("id"));
  }

  Map<String, Object> runView(RunRecord record) {
    Map<String, Object> view = new LinkedHashMap<>();
    view.put("id", record.id().value());
    view.put("plugin", record.pluginId());
    view.put("automation", record.automationId());
    view.put("actor", record.actor());
    view.put("status", record.status().name());
    view.put("startedAt", instant(record.startedAt()));
    view.put("finishedAt", instant(record.finishedAt()));
    view.put("trigger", record.trigger());
    view.put("errorCode", record.errorCode());
    view.put("message", record.message());
    view.put("params", record.paramsKeys());
    view.put("outputs", record.outputsKeys());
    return view;
  }

  /** Instantes saem com o deslocamento do fuso configurado (Brasilia por padrao). */
  String instant(Instant instant) {
    return instant == null ? null : java.time.OffsetDateTime.ofInstant(instant, zone).toString();
  }

  static int parseInt(String value, int fallback) {
    try {
      return value == null ? fallback : Integer.parseInt(value);
    } catch (NumberFormatException error) {
      return fallback;
    }
  }
}
