ALTER TABLE task_text_chunks ADD COLUMN kind text NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'reasoning'));
