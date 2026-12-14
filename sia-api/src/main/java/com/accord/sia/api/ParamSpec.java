package com.accord.sia.api;

import java.util.List;
import java.util.Objects;

/**
 * Declaracao de um parametro aceito por uma automacao.
 *
 * <p>{@code sensitive} e o ponto central da regra "nada sensivel no banco nem no log": o Core usa
 * essa marca para redigir o valor antes de persistir qualquer coisa e para impedir que ele apareca
 * em log ou no historico.
 *
 * @param name identificador em camelCase (ex.: {@code smtpPassword})
 * @param type tipo esperado
 * @param required se o parametro precisa estar presente na chamada
 * @param sensitive se o valor nunca pode ser persistido nem logado
 * @param description texto curto para a documentacao e a API
 * @param defaultValue valor padrao; proibido quando {@code sensitive}
 * @param ui como o console mostra o campo (arquivo, pasta, mes, lista...); nunca nulo
 */
public record ParamSpec(
    String name,
    ParamType type,
    boolean required,
    boolean sensitive,
    String description,
    String defaultValue,
    ParamUi ui) {

  public ParamSpec {
    Objects.requireNonNull(name, "name");
    Objects.requireNonNull(type, "type");
    ui = ui == null ? ParamUi.PADRAO : ui;
  }

  /** Forma anterior a {@link ParamUi}: campo de texto simples. */
  public ParamSpec(
      String name,
      ParamType type,
      boolean required,
      boolean sensitive,
      String description,
      String defaultValue) {
    this(name, type, required, sensitive, description, defaultValue, ParamUi.PADRAO);
  }

  public static ParamSpec required(String name, ParamType type, String description) {
    return new ParamSpec(name, type, true, false, description, null);
  }

  public static ParamSpec optional(String name, ParamType type, String description) {
    return new ParamSpec(name, type, false, false, description, null);
  }

  public static ParamSpec optional(
      String name, ParamType type, String description, String defaultValue) {
    return new ParamSpec(name, type, false, false, description, defaultValue);
  }

  /** Mesmo parametro, marcado como sensivel. */
  public ParamSpec asSensitive() {
    return new ParamSpec(name, type, required, true, description, defaultValue, ui);
  }

  public ParamSpec describedAs(String newDescription) {
    return new ParamSpec(name, type, required, sensitive, newDescription, defaultValue, ui);
  }

  /** Caminho de arquivo no computador do SIA; {@code accept}: ex. {@code ".pfx,.p12"}. */
  public ParamSpec asFile(String accept) {
    return withUi(new ParamUi(ParamUi.FILE, ui.choices(), accept, ui.advanced()));
  }

  /** Caminho de pasta no computador do SIA. */
  public ParamSpec asFolder() {
    return withUi(ui.withKind(ParamUi.FOLDER));
  }

  /** Mes ({@code AAAA-MM}) com calendario. */
  public ParamSpec asMonth() {
    return withUi(ui.withKind(ParamUi.MONTH));
  }

  /** Data ({@code AAAA-MM-DD}) com calendario. */
  public ParamSpec asDate() {
    return withUi(ui.withKind(ParamUi.DATE));
  }

  /**
   * Periodo de consulta (mes da execucao, mes anterior, competencia, data unica, de/ate ou todos);
   * formatos em {@link ParamUi#PERIOD}.
   */
  public ParamSpec asPeriod() {
    return withUi(ui.withKind(ParamUi.PERIOD));
  }

  /** Uma opcao da lista. */
  public ParamSpec withChoice(ParamUi.Choice... choices) {
    return withUi(new ParamUi(ParamUi.CHOICE, List.of(choices), ui.accept(), ui.advanced()));
  }

  /** Varias opcoes da lista, gravadas separadas por virgula. */
  public ParamSpec withChoices(ParamUi.Choice... choices) {
    return withUi(new ParamUi(ParamUi.CHOICES, List.of(choices), ui.accept(), ui.advanced()));
  }

  /** Campo tecnico: fica recolhido em "Opcoes avancadas". */
  public ParamSpec asAdvanced() {
    return withUi(new ParamUi(ui.kind(), ui.choices(), ui.accept(), true));
  }

  private ParamSpec withUi(ParamUi newUi) {
    return new ParamSpec(name, type, required, sensitive, description, defaultValue, newUi);
  }
}
