package com.accord.sia.core.schedule;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.util.List;

/**
 * O que acompanha um agendamento além do horário.
 *
 * @param kind {@code automation} (uma rotina de plugin) ou {@code workflow} (um fluxo inteiro)
 * @param rules como o SIA conduz cada disparo
 * @param summary resumo legível dos dados usados (montado por quem criou, ex.: o painel do plugin)
 * @param origin {@code form} (tela de Agendas) ou {@code panel} (botão "Agendar" do painel do plugin)
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record ScheduleOptions(String kind, Rules rules, List<SummaryItem> summary, String origin) {

  public static final String AUTOMATION = "automation";
  public static final String WORKFLOW = "workflow";

  public ScheduleOptions {
    kind = WORKFLOW.equals(kind) ? WORKFLOW : AUTOMATION;
    rules = rules == null ? Rules.PADRAO : rules;
    summary =
        summary == null
            ? List.of()
            : summary.stream().filter(item -> item != null && item.label() != null).limit(30).toList();
    origin = "panel".equals(origin) ? "panel" : "form";
  }

  public static ScheduleOptions padrao() {
    return new ScheduleOptions(AUTOMATION, Rules.PADRAO, List.of(), "form");
  }

  public boolean workflow() {
    return WORKFLOW.equals(kind);
  }

  /**
   * Regras de execução.
   *
   * @param skipIfRunning não começa se o disparo anterior desta agenda ainda estiver rodando
   * @param retries quantas vezes tentar de novo quando falhar (0 a 3)
   * @param retryDelayMinutes espera entre as tentativas (1 a 120 minutos)
   * @param continueParts quando a rotina avisa que ficou trabalho para depois (execução em partes),
   *     o SIA segue sozinho até terminar
   */
  @JsonIgnoreProperties(ignoreUnknown = true)
  public record Rules(
      Boolean skipIfRunning, Integer retries, Integer retryDelayMinutes, Boolean continueParts) {

    static final Rules PADRAO = new Rules(true, 0, 10, true);

    public Rules {
      skipIfRunning = skipIfRunning == null || skipIfRunning;
      retries = retries == null ? 0 : Math.max(0, Math.min(3, retries));
      retryDelayMinutes =
          retryDelayMinutes == null ? 10 : Math.max(1, Math.min(120, retryDelayMinutes));
      continueParts = continueParts == null || continueParts;
    }
  }

  /** Uma linha do resumo: "Empresas" → "Carteira ativa (128)". */
  @JsonIgnoreProperties(ignoreUnknown = true)
  public record SummaryItem(String label, String value) {

    public SummaryItem {
      label = label == null ? null : cut(label, 60);
      value = value == null ? "" : cut(value, 300);
    }

    private static String cut(String text, int max) {
      String clean = text.strip();
      return clean.length() <= max ? clean : clean.substring(0, max - 1) + "…";
    }
  }
}
