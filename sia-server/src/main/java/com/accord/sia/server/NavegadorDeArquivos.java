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

  private NavegadorDeArquivos() {}

  /**
   * @param caminho pasta a listar; vazio lista as unidades (C:\, D:\...). Um arquivo lista a pasta
   *     dele.
   * @param soPastas esconde arquivos (campo de pasta)
   * @param aceitar extensoes aceitas, ex. ".pfx,.p12" (vazio: todas)
   */
  static Map<String, Object> listar(String caminho, boolean soPastas, String aceitar) {
    Map<String, Object> view = new LinkedHashMap<>();
    List<Map<String, Object>> itens = new ArrayList<>();
    if (caminho == null || caminho.isBlank()) {
      for (File raiz : File.listRoots()) {
        itens.add(item(raiz.getPath(), raiz.getPath(), true));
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
          pastas.add(p);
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
    view.put("parent", pasta.getParent() == null ? "" : pasta.getParent().toString());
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
