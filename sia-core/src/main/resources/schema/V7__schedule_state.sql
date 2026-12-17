-- Estado de cada agenda (ultimo resultado e, numa execucao em partes, o que falta): sobrevive ao
-- reinicio do SIA. "pending" guarda so' os parametros de continuacao pedidos pela rotina
-- (ex.: {"loteAcao":"continuar"}), nunca campo sigiloso.
CREATE TABLE IF NOT EXISTS schedule_state (
    schedule_id TEXT PRIMARY KEY,
    status      TEXT NOT NULL,
    message     TEXT,
    at          INTEGER,
    parts       INTEGER NOT NULL DEFAULT 0,
    attempts    INTEGER NOT NULL DEFAULT 0,
    pending     TEXT,
    updated_at  INTEGER NOT NULL
);
