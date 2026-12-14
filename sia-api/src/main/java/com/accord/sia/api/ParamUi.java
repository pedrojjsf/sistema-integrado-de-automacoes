package com.accord.sia.api;

import java.util.List;
import java.util.Objects;

/**
 * Como o console deve mostrar um parametro nos formularios genericos (agendas, "Executar uma
 * rotina"). So muda a tela: o valor continua sendo texto e a automacao valida do mesmo jeito.
 *
 * <ul>
 *   <li>{@link #FILE}: caminho de arquivo no computador do SIA, com botao "Selecionar arquivo"
 *       ({@code accept} filtra extensoes, ex.: {@code ".pfx,.p12"}). O texto continua editavel.
 *   <li>{@link #FOLDER}: caminho de pasta no computador do SIA, com botao "Selecionar pasta".
 *   <li>{@link #MONTH} ({@code AAAA-MM}) e {@link #DATE} ({@code AAAA-MM-DD}): calendario.
 *   <li>{@link #PERIOD}: periodo de consulta, gravado como texto: vazio (mes da execucao),
 *       {@code mes_anterior}, {@code AAAA-MM}, {@code AAAA-MM-DD}, {@code AAAA-MM-DD..AAAA-MM-DD}
 *       ou {@code todos}. A automacao interpreta esses formatos.
 *   <li>{@link #CHOICE}: uma opcao da lista; {@link #CHOICES}: varias, gravadas separadas por
 *       virgula.
 * </ul>
 *
 * @param kind um dos tipos acima
 * @param choices opcoes de {@link #CHOICE} e {@link #CHOICES}
 * @param accept extensoes aceitas por {@link #FILE} (vazio: qualquer arquivo)
 * @param advanced fica recolhido em "Opcoes avancadas" (campos tecnicos)
 */
public record ParamUi(String kind, List<Choice> choices, String accept, boolean advanced) {

  public static final String TEXT = "text";
  public static final String FILE = "file";
  public static final String FOLDER = "folder";
  public static final String MONTH = "month";
  public static final String DATE = "date";
  public static final String PERIOD = "period";
  public static final String CHOICE = "choice";
  public static final String CHOICES = "choices";

  public ParamUi {
    kind = kind == null || kind.isBlank() ? TEXT : kind;
    choices = choices == null ? List.of() : List.copyOf(choices);
    accept = accept == null ? "" : accept;
  }

  public static final ParamUi PADRAO = new ParamUi(TEXT, List.of(), "", false);

  ParamUi withKind(String newKind) {
    return new ParamUi(newKind, choices, accept, advanced);
  }

  /** Uma opcao de lista: o valor gravado e o texto que a pessoa le. */
  public record Choice(String value, String label) {
    public Choice {
      Objects.requireNonNull(value, "value");
      label = label == null || label.isBlank() ? value : label;
    }
  }

  public static Choice choice(String value, String label) {
    return new Choice(value, label);
  }
}
