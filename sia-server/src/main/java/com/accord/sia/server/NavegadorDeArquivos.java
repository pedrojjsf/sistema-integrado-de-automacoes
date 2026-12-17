package com.accord.sia.server;

import java.io.File;
import java.io.IOException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Lista pastas e arquivos do computador onde o SIA roda, para os campos "Selecionar arquivo" e
 * "Selecionar pasta" das agendas. So le nomes (nunca conteudo) e e a maquina do SIA que vai usar o
 * caminho na hora de rodar: por isso nao vale o explorador do navegador de quem clicou.
 */
final class NavegadorDeArquivos {

  static final int LIMITE = 500;

  /**
   * O que pode ser mostrado.
   *
   * @param raizes pastas liberadas; vazio libera as unidades
   * @param protegidas nunca listadas nem abertas (sistema, banco e configuracao do SIA)
   */
  record Limites(List<Path> raizes, List<Path> protegidas) {
    static final Limites LIVRE = new Limites(List.of(), List.of());

    Limites {
      raizes = raizes.stream().map(Limites::real).toList();
      protegidas = protegidas.stream().map(Limites::real).toList();
    }

    /** Padrao do SIA: pastas do Windows e as do proprio SIA ficam de fora. */
    static Limites doSia(List<String> raizes, List<Path> doSia) {
      List<Path> protegidas = new ArrayList<>(doSia);
      for (String variavel : List.of("SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "APPDATA", "LOCALAPPDATA")) {
        String valor = System.getenv(variavel);
        if (valor != null && !valor.isBlank()) {
          protegidas.add(Path.of(valor));
        }
      }
      return new Limites(raizes.stream().map(r -> Path.of(r.trim())).toList(), protegidas);
    }

    private static Path real(Path p) {
      Path absoluto = p.toAbsolutePath().normalize();
      try {
        return absoluto.toRealPath();
      } catch (IOException | SecurityException e) {
        return absoluto;
      }
    }

    boolean liberada(Path real) {
      return raizes.isEmpty() || raizes.stream().anyMatch(real::startsWith);
    }

    boolean protegida(Path real) {
      return protegidas.stream().anyMatch(real::startsWith);
    }

    boolean ehRaiz(Path real) {
      return raizes.stream().anyMatch(real::equals);
    }
  }

  private NavegadorDeArquivos() {}

  /**
   * @param caminho pasta a listar; vazio lista as unidades (C:\, D:\...). Um arquivo lista a pasta
   *     dele.
   * @param soPastas esconde arquivos (campo de pasta)
   * @param aceitar extensoes aceitas, ex. ".pfx,.p12" (vazio: todas)
   */
  static Map<String, Object> listar(String caminho, boolean soPastas, String aceitar) {
    return listar(caminho, soPastas, aceitar, Limites.LIVRE);
  }

  static Map<String, Object> listar(String caminho, boolean soPastas, String aceitar, Limites limites) {
    Map<String, Object> view = new LinkedHashMap<>();
    List<Map<String, Object>> itens = new ArrayList<>();
    if (caminho == null || caminho.isBlank()) {
      if (limites.raizes().isEmpty()) {
        for (File raiz : File.listRoots()) {
          itens.add(item(raiz.getPath(), raiz.getPath(), true));
        }
      } else {
        for (Path raiz : limites.raizes()) {
          if (Files.isDirectory(raiz)) {
            itens.add(item(raiz.toString(), raiz.toString(), true));
          }
        }
      }
      view.put("path", "");
      view.put("parent", null);
      view.put("entries", itens);
      view.put("truncated", false);
      return view;
    }
    Path pasta;
    try {
      pasta = Path.of(caminho.trim().replace("\"", "")).toAbsolutePath().normalize();
    } catch (InvalidPathException e) {
      throw new IllegalArgumentException("caminho invalido: " + caminho);
    }
    if (Files.isRegularFile(pasta)) {
      pasta = pasta.getParent();
    }
    if (pasta == null || !Files.isDirectory(pasta)) {
      throw new IllegalArgumentException("pasta nao encontrada: " + caminho);
    }
    // caminho real: um atalho (junction) nao leva para fora das pastas liberadas
    pasta = Limites.real(pasta);
    if (!limites.liberada(pasta)) {
      throw new IllegalArgumentException("essa pasta esta fora das pastas liberadas no SIA");
    }
    if (limites.protegida(pasta)) {
      throw new IllegalArgumentException("essa pasta e protegida (sistema ou dados do SIA)");
    }
    Set<String> extensoes =
        Arrays.stream((aceitar == null ? "" : aceitar).split(","))
            .map(x -> x.trim().toLowerCase(Locale.ROOT))
            .filter(x -> !x.isEmpty())
            .map(x -> x.startsWith(".") ? x : "." + x)
            .collect(Collectors.toSet());
    List<Path> pastas = new ArrayList<>();
    List<Path> arquivos = new ArrayList<>();
    boolean cortado = false;
    try (DirectoryStream<Path> ds = Files.newDirectoryStream(pasta)) {
      for (Path p : ds) {
        if (pastas.size() + arquivos.size() >= LIMITE) {
          cortado = true;
          break;
        }
        String nome = p.getFileName() == null ? p.toString() : p.getFileName().toString();
        if (nome.startsWith(".") || nome.startsWith("$") || oculto(p)) {
          continue;
        }
        if (Files.isDirectory(p)) {
          if (!limites.protegida(Limites.real(p))) {
            pastas.add(p);
          }
        } else if (!soPastas && aceito(nome, extensoes)) {
          arquivos.add(p);
        }
      }
    } catch (IOException | SecurityException e) {
      throw new IllegalArgumentException("sem acesso a pasta: " + pasta);
    }
    Comparator<Path> porNome =
        Comparator.comparing(p -> p.getFileName().toString().toLowerCase(Locale.ROOT));
    pastas.sort(porNome);
    arquivos.sort(porNome);
    pastas.forEach(p -> itens.add(item(p.getFileName().toString(), p.toString(), true)));
    arquivos.forEach(p -> itens.add(item(p.getFileName().toString(), p.toString(), false)));
    view.put("path", pasta.toString());
    boolean noTopo = limites.ehRaiz(pasta) || pasta.getParent() == null || !limites.liberada(pasta.getParent());
    view.put("parent", noTopo ? "" : pasta.getParent().toString());
    view.put("entries", itens);
    view.put("truncated", cortado);
    return view;
  }

  private static boolean aceito(String nome, Set<String> extensoes) {
    if (extensoes.isEmpty()) {
      return true;
    }
    String minusculo = nome.toLowerCase(Locale.ROOT);
    return extensoes.stream().anyMatch(minusculo::endsWith);
  }

  private static boolean oculto(Path p) {
    try {
      return Files.isHidden(p);
    } catch (IOException e) {
      return false;
    }
  }

  private static Map<String, Object> item(String nome, String caminho, boolean pasta) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("name", nome);
    m.put("path", caminho);
    m.put("dir", pasta);
    return m;
  }
}
