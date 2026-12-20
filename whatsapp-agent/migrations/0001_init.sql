-- Histórico de cada conversa, uma linha por mensagem.
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wa_id TEXT NOT NULL,              -- número do cliente (só dígitos, com DDI)
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL       -- epoch em ms
);
CREATE INDEX messages_wa_id ON messages (wa_id, id);

-- Mensagens já processadas: a Meta pode reenviar o mesmo webhook.
CREATE TABLE seen_messages (
  message_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- Conversas passadas para um humano: o agente para de responder até ser retomado.
CREATE TABLE handoffs (
  wa_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
