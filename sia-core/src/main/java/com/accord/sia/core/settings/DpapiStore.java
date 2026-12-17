package com.accord.sia.core.settings;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.logging.Level;
import java.util.logging.Logger;

/**
 * Segredos do SIA criptografados com o DPAPI do Windows (escopo do usuario).
 *
 * <p>O arquivo guarda, por chave, o valor cifrado em base64: so o mesmo usuario do Windows, na
 * mesma maquina, consegue abrir. Copiar o arquivo para outro computador nao revela nada. A cifra e
 * feita pelo PowerShell ({@code ProtectedData}); valores vao e voltam pela entrada e saida padrao,
 * nunca pela linha de comando.
 */
public final class DpapiStore {

  private static final Logger LOG = Logger.getLogger(DpapiStore.class.getName());
  private static final ObjectMapper JSON = new ObjectMapper();
  private static final TypeReference<Map<String, String>> MAPA = new TypeReference<>() {};

  /** Cifra e decifra (trocavel nos testes). */
  public interface Cipher {
    /** @return cifrados, na mesma ordem das chaves */
    Map<String, String> protect(Map<String, String> plain) throws IOException;

    Map<String, String> unprotect(Map<String, String> cipher) throws IOException;
  }

  private final Path file;
  private final Cipher cipher;

  public DpapiStore(Path file) {
    this(file, new PowerShellDpapi());
  }

  public DpapiStore(Path file, Cipher cipher) {
    this.file = file;
    this.cipher = cipher;
  }

  public static boolean available() {
    return System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win");
  }

  /** Tudo o que esta guardado, ja decifrado (vazio se nao ha arquivo ou nao deu para abrir). */
  public synchronized Map<String, String> loadAll() {
    Map<String, String> cifrados = readFile();
    if (cifrados.isEmpty()) {
      return Map.of();
    }
    try {
      return cipher.unprotect(cifrados);
    } catch (IOException error) {
      LOG.log(Level.WARNING, "cofre de segredos nao pode ser aberto: " + error.getMessage());
      return Map.of();
    }
  }

  /** Guarda (ou troca) um segredo. */
  public synchronized boolean save(String key, String value) {
    try {
      Map<String, String> novo = cipher.protect(Map.of(key, value));
      Map<String, String> todos = new LinkedHashMap<>(readFile());
      todos.put(key, novo.get(key));
      writeFile(todos);
      return true;
    } catch (IOException | RuntimeException error) {
      LOG.log(Level.WARNING, "segredo nao gravado no cofre: " + error.getMessage());
      return false;
    }
  }

  private Map<String, String> readFile() {
    if (!Files.isRegularFile(file)) {
      return Map.of();
    }
    try {
      return JSON.readValue(file.toFile(), MAPA);
    } catch (IOException error) {
      LOG.log(Level.WARNING, "cofre de segredos ilegivel: " + file);
      return Map.of();
    }
  }

  private void writeFile(Map<String, String> todos) throws IOException {
    Path pasta = file.toAbsolutePath().getParent();
    if (pasta != null) {
      Files.createDirectories(pasta);
    }
    Path temporario = file.resolveSibling(file.getFileName() + ".tmp");
    Files.writeString(temporario, JSON.writerWithDefaultPrettyPrinter().writeValueAsString(todos), StandardCharsets.UTF_8);
    Files.move(temporario, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
  }

  /** DPAPI pelo PowerShell do Windows (sem administrador). */
  static final class PowerShellDpapi implements Cipher {
    private static final String SCRIPT =
        "$ErrorActionPreference='Stop';"
            + "Add-Type -AssemblyName System.Security;"
            + "$raw=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()));"
            + "$in=$raw|ConvertFrom-Json;"
            + "$out=@{};"
            + "foreach($p in $in.items.PSObject.Properties){"
            + "if($in.op -eq 'protect'){"
            + "$b=[Text.Encoding]::UTF8.GetBytes([string]$p.Value);"
            + "$c=[Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser');"
            + "$out[$p.Name]=[Convert]::ToBase64String($c)}"
            + "else{"
            + "$c=[Convert]::FromBase64String([string]$p.Value);"
            + "$b=[Security.Cryptography.ProtectedData]::Unprotect($c,$null,'CurrentUser');"
            + "$out[$p.Name]=[Text.Encoding]::UTF8.GetString($b)}};"
            + "$s=($out|ConvertTo-Json -Compress);"
            + "$o=[Console]::OpenStandardOutput();"
            + "$bytes=[Text.Encoding]::UTF8.GetBytes([string]$s);"
            + "$o.Write($bytes,0,$bytes.Length)";

    @Override
    public Map<String, String> protect(Map<String, String> plain) throws IOException {
      return run("protect", plain);
    }

    @Override
    public Map<String, String> unprotect(Map<String, String> cipher) throws IOException {
      return run("unprotect", cipher);
    }

    private static Map<String, String> run(String op, Map<String, String> items) throws IOException {
      if (!available()) {
        throw new IOException("DPAPI so existe no Windows");
      }
      Process process =
          new ProcessBuilder("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", SCRIPT)
              .redirectError(ProcessBuilder.Redirect.DISCARD)
              .start();
      try (OutputStream in = process.getOutputStream()) {
        // em base64: o PowerShell le a entrada na pagina de codigo do console, que estraga acentos
        in.write(java.util.Base64.getEncoder().encode(JSON.writeValueAsBytes(Map.of("op", op, "items", items))));
      }
      byte[] saida;
      try (InputStream out = process.getInputStream()) {
        saida = out.readAllBytes();
      }
      try {
        if (!process.waitFor(60, TimeUnit.SECONDS) || process.exitValue() != 0) {
          process.destroyForcibly();
          throw new IOException("o PowerShell nao conseguiu " + ("protect".equals(op) ? "cifrar" : "decifrar"));
        }
      } catch (InterruptedException interrupted) {
        Thread.currentThread().interrupt();
        throw new IOException("interrompido");
      }
      String texto = new String(saida, StandardCharsets.UTF_8).trim();
      if (texto.isEmpty()) {
        return Map.of();
      }
      return JSON.readValue(texto, MAPA);
    }
  }
}
