package com.accord.sia.core;

import java.io.IOException;
import java.io.InputStream;
import java.util.Properties;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Versao do SIA em execucao, gravada pelo build ({@code sia-versao.properties}, a partir do pom).
 *
 * <p>Comparacoes olham so {@code major.minor.patch}: {@code 1.1.0-SNAPSHOT} atende quem pede
 * {@code 1.1.0} (e o build de desenvolvimento dessa versao).
 */
public final class SiaVersion {

  /** Quando o recurso nao foi filtrado (ex.: rodando direto da IDE sem o Maven). */
  public static final String DESCONHECIDA = "0.0.0-dev";

  private static final Pattern SEMVER = Pattern.compile("^(\\d+)\\.(\\d+)\\.(\\d+)(?:-[0-9A-Za-z.-]+)?$");
  private static final String ATUAL;
  private static final String COMPILADO_EM;

  static {
    Properties props = new Properties();
    try (InputStream in = SiaVersion.class.getResourceAsStream("/sia-versao.properties")) {
      if (in != null) {
        props.load(in);
      }
    } catch (IOException ignored) {
      // sem o arquivo, a versao fica "desconhecida"
    }
    ATUAL = valido(props.getProperty("versao")) ? props.getProperty("versao") : DESCONHECIDA;
    String quando = props.getProperty("compilado-em", "");
    COMPILADO_EM = quando.isBlank() || quando.startsWith("${") ? null : quando;
  }

  private SiaVersion() {}

  /** Versao deste SIA, ex.: {@code 1.1.0} ou {@code 1.1.0-SNAPSHOT}. */
  public static String atual() {
    return ATUAL;
  }

  /** Data/hora (UTC, ISO) do build, ou {@code null} se nao gravada. */
  public static String compiladoEm() {
    return COMPILADO_EM;
  }

  /** {@code x.y.z} com qualificador opcional. */
  public static boolean valido(String versao) {
    return versao != null && SEMVER.matcher(versao.trim()).matches();
  }

  /** Negativo, zero ou positivo, comparando so {@code major.minor.patch}. */
  public static int compara(String a, String b) {
    int[] x = partes(a);
    int[] y = partes(b);
    for (int i = 0; i < 3; i++) {
      if (x[i] != y[i]) {
        return Integer.compare(x[i], y[i]);
      }
    }
    return 0;
  }

  /** {@code versao} e igual ou mais nova que {@code minimo}? Sem minimo, sempre atende. */
  public static boolean atende(String minimo, String versao) {
    if (minimo == null || minimo.isBlank()) {
      return true;
    }
    return compara(versao, minimo) >= 0;
  }

  /** Este SIA atende o minimo pedido? */
  public static boolean atende(String minimo) {
    return DESCONHECIDA.equals(ATUAL) || atende(minimo, ATUAL);
  }

  private static int[] partes(String versao) {
    Matcher m = versao == null ? null : SEMVER.matcher(versao.trim());
    if (m == null || !m.matches()) {
      throw new IllegalArgumentException("versao invalida: " + versao);
    }
    return new int[] {
      Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3))
    };
  }
}
