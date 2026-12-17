-- Chaves de acesso por pessoa. A chave em si nunca fica no banco: so o hash SHA-256 dela
-- (a chave tem 256 bits aleatorios, entao um hash rapido basta) e o comeco, para reconhecer.
CREATE TABLE IF NOT EXISTS access_key (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    role         TEXT NOT NULL,
    hash         TEXT NOT NULL UNIQUE,
    prefix       TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    created_by   TEXT,
    last_used_at INTEGER,
    revoked_at   INTEGER
);
