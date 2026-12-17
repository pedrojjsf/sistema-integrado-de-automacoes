package com.accord.sia.server;

import com.accord.sia.api.Actor;
import com.accord.sia.api.Parameters;
import com.accord.sia.api.RunId;
import com.accord.sia.auth.Principal;
import com.accord.sia.core.SiaCore;
import com.accord.sia.core.run.RunRecord;
import io.javalin.http.Context;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Rotas de execucoes (rotinas avulsas e eventos ao vivo) e de fluxos. */
final class RotasDeExecucao {

  private final SiaCore core;
  private final Formatos formatos;

  RotasDeExecucao(SiaCore core, Formatos formatos) {
    this.core = core;
    this.formatos = formatos;
  }

  void createRun(Context ctx) {
    SiaServer.RunRequestPayload payload =
        ctx.bodyValidator(SiaServer.RunRequestPayload.class)
            .check(request -> request.automation() != null, "automation e obrigatorio")
            .get();
    Principal principal = ctx.attribute("principal");
    Actor actor = Actor.user(principal.subject(), principal.displayName());
    Parameters params = Parameters.of(payload.params() == null ? Map.of() : payload.params());

    // wait=true: executa e devolve o resultado com os valores de saida em memoria.
    // Usado pelo painel do plugin; o historico continua guardando apenas as chaves.
    if ("true".equalsIgnoreCase(ctx.queryParam("wait"))) {
      var outcome = core.execute(payload.automation(), params, actor);
      Map<String, Object> body = new LinkedHashMap<>();
      body.put("runId", outcome.runId().value());
      body.put("automation", payload.automation());
      body.put("status", outcome.status().name());
      body.put("errorCode", outcome.errorCode());
      body.put("message", outcome.message());
      body.put("outputs", outcome.outputs());
      body.put("durationMillis", outcome.duration() == null ? null : outcome.duration().toMillis());
      ctx.json(body);
      return;
    }

    String idempotencyKey = ctx.header("Idempotency-Key");
    RunId runId =
        core.submit(
            payload.automation(), params, actor, SiaServer.RunRequestPayload.TRIGGER_API, idempotencyKey);
    if (idempotencyKey != null && !idempotencyKey.isBlank()) {
      ctx.header("Idempotent-Replay", "true");
    }
    ctx.status(202).json(Map.of("runId", runId.value()));
  }

  void runs(Context ctx) {
    int limit = Formatos.parseInt(ctx.queryParam("limit"), 20);
    List<Map<String, Object>> view = core.runs(limit).stream().map(formatos::runView).toList();
    ctx.json(view);
  }

  void run(Context ctx) {
    RunId runId = Formatos.runId(ctx);
    RunRecord record =
        core.run(runId)
            .orElseThrow(() -> new IllegalArgumentException("execucao desconhecida: " + runId));
    ctx.json(formatos.runView(record));
  }

  void logs(Context ctx) {
    ctx.json(core.logs(Formatos.runId(ctx)));
  }

  void cancel(Context ctx) {
    boolean cancelled = core.cancel(Formatos.runId(ctx));
    ctx.json(Map.of("cancelled", cancelled));
  }

  void events(Context ctx) {
    RunId runId = Formatos.runId(ctx);
    core.run(runId)
        .orElseThrow(() -> new IllegalArgumentException("execucao desconhecida: " + runId));
    ctx.header("Content-Type", "text/event-stream");
    ctx.header("Cache-Control", "no-cache");
    ctx.header("X-Accel-Buffering", "no");
    try {
      java.io.OutputStream output = ctx.res().getOutputStream();
      java.util.concurrent.atomic.AtomicBoolean closed =
          new java.util.concurrent.atomic.AtomicBoolean();
      try (AutoCloseable subscription =
          core.runEvents()
              .subscribe(
                  runId.value(),
                  event -> {
                    if (closed.get()) {
                      return;
                    }
                    try {
                      SseWriter.write(output, event);
                    } catch (java.io.IOException error) {
                      closed.set(true);
                    }
                  })) {
        SseWriter.frame(output, "ready", "{}");
        long deadline = System.nanoTime() + 600_000_000_000L;
        while (!closed.get() && System.nanoTime() < deadline) {
          RunRecord record = core.run(runId).orElseThrow();
          if (record.status().isFinished()) {
            SseWriter.finished(output, record.status().name());
            break;
          }
          SseWriter.frame(output, "ping", "{}");
          Thread.sleep(500);
        }
      }
    } catch (java.lang.Exception error) {
      if (error instanceof InterruptedException) {
        Thread.currentThread().interrupt();
      }
    }
  }

  void workflows(Context ctx) {
    try {
      ctx.json(core.workflowNames());
    } catch (java.io.IOException error) {
      throw new IllegalStateException("falha ao listar workflows", error);
    }
  }

  void runWorkflow(Context ctx) {
    String name = ctx.pathParam("name");
    SiaServer.WorkflowInputsPayload payload = ctx.bodyAsClass(SiaServer.WorkflowInputsPayload.class);
    try {
      var run = core.runWorkflow(name, payload.inputs() == null ? Map.of() : payload.inputs());
      ctx.status(202).json(workflowView(run));
    } catch (java.io.IOException error) {
      throw new IllegalArgumentException("workflow invalido: " + name);
    }
  }

  void workflowRuns(Context ctx) {
    int limit = Formatos.parseInt(ctx.queryParam("limit"), 20);
    ctx.json(core.workflowRuns(limit).stream().map(this::workflowView).toList());
  }

  void workflowRun(Context ctx) {
    ctx.json(workflowView(core.workflowRun(ctx.pathParam("id"))));
  }

  void resumeWorkflow(Context ctx) {
    try {
      ctx.json(workflowView(core.resumeWorkflow(ctx.pathParam("id"))));
    } catch (java.io.IOException error) {
      throw new IllegalArgumentException("nao foi possivel retomar: " + error.getMessage());
    }
  }

  Map<String, Object> workflowView(
      com.accord.sia.core.workflow.WorkflowEngine.WorkflowRun run) {
    Map<String, Object> view = new LinkedHashMap<>();
    view.put("id", run.id());
    view.put("name", run.name());
    view.put("status", run.status());
    view.put("nodes", run.nodeStatuses());
    return view;
  }
}
