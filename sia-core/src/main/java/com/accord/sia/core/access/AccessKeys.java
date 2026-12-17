package com.accord.sia.core.access;

import com.accord.sia.core.persistence.DataAccessException;
import com.accord.sia.core.persistence.Database;
import com.accord.sia.core.persistence.SingleWriter;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Chaves de acesso por pessoa: cada uma com nome, papel, ultimo uso e revogacao.
 *
 * <p>A chave ({@code sia_...}, 256 bits aleatorios) e mostrada uma unica vez, ao criar. No banco
 * fica so o hash SHA-256 e o comeco dela, para quem administra reconhecer qual e qual. Revogar vale
 * na hora.
 */
public final class AccessKeys {

  /** Papeis aceitos (os mesmos do SIA, em minusculas). */
  public static final Set<String> ROLES = Set.of("viewer", "operator", "admin");

  static final String PREFIXO = "sia_";
  private static final SecureRandom RANDOM = new SecureRandom();
  private static final Duration GRAVAR_USO_A_CADA = Duration.ofMinutes(5);

  /** Uma chave (sem o valor). */
  public record AccessKey(
      String id,
      String name,
      String role,
      String prefix,
      Instant createdAt,
      String createdBy,
      Instant lastUsedAt,
      Instant revokedAt) {
    public boolean active() {
      return revokedAt == null;
    }
  }

  /** Chave recem-criada: o valor so existe aqui. */
  public record Created(AccessKey key, String secret) {}

  private final Database database;
  private final SingleWriter writer;
  private final Clock clock;
  private final Map<String, Instant> ultimoUsoGravado = new ConcurrentHashMap<>();

  public AccessKeys(Database database, SingleWriter writer, Clock clock) {
    this.database = database;
    this.writer = writer;
    this.clock = clock;
  }

  public Created create(String name, String role, String createdBy) {
    String nome = name == null ? "" : name.trim();
    if (nome.isEmpty() || nome.length() > 80) {
      throw new IllegalArgumentException("informe o nome de quem vai usar a chave (ate 80 letras)");
    }
    String papel = role == null ? "" : role.trim().toLowerCase(Locale.ROOT);
    if (!ROLES.contains(papel)) {
      throw new IllegalArgumentException("papel invalido: use viewer, operator ou admin");
    }
    byte[] bytes = new byte[32];
    RANDOM.nextBytes(bytes);
    String secret = PREFIXO + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    byte[] idBytes = new byte[6];
    RANDOM.nextBytes(idBytes);
    String id = "k_" + HexFormat.of().formatHex(idBytes);
    String prefix = secret.substring(0, PREFIXO.length() + 6);
    Instant agora = clock.instant();
    writer.writeVoid(() -> {
      try (Connection connection = database.connection();
          PreparedStatement statement =
              connection.prepareStatement(
                  "INSERT INTO access_key (id, name, role, hash, prefix, created_at, created_by)"
                      + " VALUES (?, ?, ?, ?, ?, ?, ?)")) {
        statement.setString(1, id);
        statement.setString(2, nome);
        statement.setString(3, papel);
        statement.setString(4, hash(secret));
        statement.setString(5, prefix);
        statement.setLong(6, agora.toEpochMilli());
        statement.setString(7, createdBy);
        statement.executeUpdate();
      }
      return null;
    });
    return new Created(new AccessKey(id, nome, papel, prefix, agora, createdBy, null, null), secret);
  }

  /** A chave ativa que corresponde ao valor informado (e anota o uso). */
  public Optional<AccessKey> authenticate(String secret) {
    if (secret == null || !secret.startsWith(PREFIXO) || secret.length() > 200) {
      return Optional.empty();
    }
    Optional<AccessKey> found =
        query("SELECT * FROM access_key WHERE hash = ? AND revoked_at IS NULL", hash(secret)).stream()
            .findFirst();
    found.ifPresent(this::anotarUso);
    return found;
  }

  public List<AccessKey> list() {
    return query("SELECT * FROM access_key ORDER BY revoked_at IS NOT NULL, created_at DESC", null);
  }

  public Optional<AccessKey> find(String id) {
    return query("SELECT * FROM access_key WHERE id = ?", id).stream().findFirst();
  }

  /** @return true se a chave existia e estava ativa */
  public boolean revoke(String id) {
    return writer.write(() -> {
      try (Connection connection = database.connection();
          PreparedStatement statement =
              connection.prepareStatement(
                  "UPDATE access_key SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")) {
        statement.setLong(1, clock.millis());
        statement.setString(2, id);
        return statement.executeUpdate() == 1;
      }
    });
  }

  public long activeAdmins() {
    return list().stream().filter(k -> k.active() && "admin".equals(k.role())).count();
  }

  private void anotarUso(AccessKey key) {
    Instant agora = clock.instant();
    Instant anterior = ultimoUsoGravado.get(key.id());
    if (anterior != null && anterior.plus(GRAVAR_USO_A_CADA).isAfter(agora)) {
      return;
    }
    ultimoUsoGravado.put(key.id(), agora);
    try {
      writer.writeVoid(() -> {
        try (Connection connection = database.connection();
            PreparedStatement statement =
                connection.prepareStatement("UPDATE access_key SET last_used_at = ? WHERE id = ?")) {
          statement.setLong(1, agora.toEpochMilli());
          statement.setString(2, key.id());
          statement.executeUpdate();
        }
        return null;
      });
    } catch (RuntimeException ignored) {
      // anotar o uso nunca impede o acesso
    }
  }

  private List<AccessKey> query(String sql, String param) {
    List<AccessKey> out = new ArrayList<>();
    try (Connection connection = database.connection();
        PreparedStatement statement = connection.prepareStatement(sql)) {
      if (param != null) {
        statement.setString(1, param);
      }
      try (ResultSet row = statement.executeQuery()) {
        while (row.next()) {
          out.add(
              new AccessKey(
                  row.getString("id"),
                  row.getString("name"),
                  row.getString("role"),
                  row.getString("prefix"),
                  instant(row, "created_at"),
                  row.getString("created_by"),
                  instant(row, "last_used_at"),
                  instant(row, "revoked_at")));
        }
      }
      return out;
    } catch (SQLException error) {
      throw new DataAccessException("falha ao ler as chaves de acesso", error);
    }
  }

  private static Instant instant(ResultSet row, String column) throws SQLException {
    long value = row.getLong(column);
    return row.wasNull() ? null : Instant.ofEpochMilli(value);
  }

  static String hash(String secret) {
    try {
      return HexFormat.of()
          .formatHex(MessageDigest.getInstance("SHA-256").digest(secret.getBytes(StandardCharsets.UTF_8)));
    } catch (NoSuchAlgorithmException impossible) {
      throw new IllegalStateException(impossible);
    }
  }
}
