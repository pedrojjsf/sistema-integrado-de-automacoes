package com.accord.sia.core.schedule;

import com.accord.sia.core.persistence.DataAccessException;
import com.accord.sia.core.persistence.Database;
import com.accord.sia.core.persistence.SingleWriter;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

/** Grava o estado de cada agenda ({@code schedule_state}) para o SIA retomar depois de reiniciar. */
public final class ScheduleStateRepository implements ScheduleConductor.StateStore {

  private static final ObjectMapper JSON = new ObjectMapper();
  private static final TypeReference<Map<String, String>> MAPA = new TypeReference<>() {};

  private final Database database;
  private final SingleWriter writer;
  private final Clock clock;

  public ScheduleStateRepository(Database database, SingleWriter writer, Clock clock) {
    this.database = database;
    this.writer = writer;
    this.clock = clock;
  }

  @Override
  public void save(String scheduleId, ScheduleConductor.LastResult result, Map<String, String> pending) {
    String sql =
        """
        INSERT INTO schedule_state (schedule_id, status, message, at, parts, attempts, pending, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (schedule_id) DO UPDATE SET
            status = excluded.status, message = excluded.message, at = excluded.at,
            parts = excluded.parts, attempts = excluded.attempts, pending = excluded.pending,
            updated_at = excluded.updated_at
        """;
    writer.writeVoid(() -> {
      try (Connection connection = database.connection();
          PreparedStatement statement = connection.prepareStatement(sql)) {
        statement.setString(1, scheduleId);
        statement.setString(2, result.status());
        statement.setString(3, result.message());
        if (result.at() == null) {
          statement.setNull(4, java.sql.Types.INTEGER);
        } else {
          statement.setLong(4, result.at().toEpochMilli());
        }
        statement.setInt(5, result.parts());
        statement.setInt(6, result.attempts());
        statement.setString(7, pending == null || pending.isEmpty() ? null : json(pending));
        statement.setLong(8, clock.millis());
        statement.executeUpdate();
      }
      return null;
    });
  }

  @Override
  public Map<String, ScheduleConductor.Stored> loadAll() {
    String sql = "SELECT schedule_id, status, message, at, parts, attempts, pending FROM schedule_state";
    Map<String, ScheduleConductor.Stored> out = new LinkedHashMap<>();
    try (Connection connection = database.connection();
        PreparedStatement statement = connection.prepareStatement(sql);
        ResultSet row = statement.executeQuery()) {
      while (row.next()) {
        long at = row.getLong("at");
        Instant quando = row.wasNull() ? null : Instant.ofEpochMilli(at);
        var result =
            new ScheduleConductor.LastResult(
                row.getString("status"),
                row.getString("message"),
                quando,
                row.getInt("parts"),
                row.getInt("attempts"));
        out.put(row.getString("schedule_id"), new ScheduleConductor.Stored(result, pending(row.getString("pending"))));
      }
      return out;
    } catch (SQLException error) {
      throw new DataAccessException("falha ao ler o estado das agendas", error);
    }
  }

  @Override
  public void delete(String scheduleId) {
    writer.writeVoid(() -> {
      try (Connection connection = database.connection();
          PreparedStatement statement =
              connection.prepareStatement("DELETE FROM schedule_state WHERE schedule_id = ?")) {
        statement.setString(1, scheduleId);
        statement.executeUpdate();
      }
      return null;
    });
  }

  private static String json(Map<String, String> value) {
    try {
      return JSON.writeValueAsString(value);
    } catch (Exception error) {
      return null;
    }
  }

  private static Map<String, String> pending(String raw) {
    if (raw == null || raw.isBlank()) {
      return Map.of();
    }
    try {
      return JSON.readValue(raw, MAPA);
    } catch (Exception invalid) {
      return Map.of();
    }
  }
}
