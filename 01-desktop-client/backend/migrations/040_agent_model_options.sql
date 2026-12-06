ALTER TABLE workspace_model_configs
  ADD COLUMN tool_calls boolean,
  ADD COLUMN vision boolean NOT NULL DEFAULT false,
  ADD COLUMN context_chars integer NOT NULL DEFAULT 24000 CHECK (context_chars BETWEEN 4000 AND 48000),
  ADD COLUMN reasoning text NOT NULL DEFAULT 'off' CHECK (reasoning IN ('off', 'native', 'chat-completions-flag')),
  ADD COLUMN reasoning_flag text CHECK (reasoning_flag ~ '^[a-z][a-z0-9_]{0,47}$'),
  ADD CONSTRAINT workspace_model_reasoning_flag CHECK ((reasoning = 'chat-completions-flag') = (reasoning_flag IS NOT NULL));
