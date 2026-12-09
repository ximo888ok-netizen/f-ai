-- Cloud Beta Invite System, Everything-is-a-Plugin Registry, Entitlements & Cloud Model Vault

ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_verified_identity;

CREATE TABLE IF NOT EXISTS beta_invite_codes (
  code text PRIMARY KEY,
  credits integer NOT NULL DEFAULT 90000 CHECK (credits >= 0 AND credits <= 100000000),
  max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses >= 1 AND max_uses <= 100000),
  used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0 AND used_count <= max_uses),
  allowed_models jsonb NOT NULL DEFAULT '["*"]'::jsonb,
  unlocked_plugins jsonb NOT NULL DEFAULT '["image","video"]'::jsonb,
  note text NOT NULL DEFAULT '',
  revoked boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES accounts(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS beta_invite_redemptions (
  id uuid PRIMARY KEY,
  code text NOT NULL REFERENCES beta_invite_codes(code) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  credits_granted integer NOT NULL,
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, account_id)
);

CREATE TABLE IF NOT EXISTS cloud_plugin_catalog (
  id text PRIMARY KEY,
  name text NOT NULL,
  category text NOT NULL DEFAULT 'module',
  description text NOT NULL DEFAULT '',
  icon text NOT NULL DEFAULT 'spark',
  tier text NOT NULL DEFAULT 'paid' CHECK (tier IN ('free', 'paid')),
  default_unlocked boolean NOT NULL DEFAULT false,
  price_label text NOT NULL DEFAULT '付费解锁',
  sort_order integer NOT NULL DEFAULT 100,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS account_plugin_entitlements (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  plugin_id text NOT NULL REFERENCES cloud_plugin_catalog(id) ON DELETE CASCADE,
  unlocked boolean NOT NULL DEFAULT true,
  source text NOT NULL DEFAULT 'admin',
  granted_by uuid REFERENCES accounts(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, plugin_id)
);

CREATE TABLE IF NOT EXISTS account_cloud_policies (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  is_beta_personal boolean NOT NULL DEFAULT true,
  allowed_models jsonb NOT NULL DEFAULT '["*"]'::jsonb,
  invite_code text,
  note text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cloud_model_registry (
  id text PRIMARY KEY,
  label text NOT NULL,
  protocol text NOT NULL,
  model text NOT NULL,
  base_url text NOT NULL,
  api_key_cipher text,
  key_hint text NOT NULL DEFAULT '',
  stream_text boolean NOT NULL DEFAULT true,
  vision boolean NOT NULL DEFAULT false,
  reasoning text NOT NULL DEFAULT 'off',
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO cloud_plugin_catalog (id, name, category, description, icon, tier, default_unlocked, price_label, sort_order, active)
VALUES
  ('image', '图片生成', 'creative', 'AI 主图精修、场景替换、局部重绘与高清放大，素材默认存储于本地', 'image', 'free', true, '免费内置', 10, true),
  ('video', '视频生成', 'creative', '文生视频、图生视频、分镜脚本与多比例成片导出，本地落盘渲染', 'video', 'free', true, '免费内置', 20, true),
  ('copywriting', '全域文案', 'commerce', '多平台营销文案、卖点提炼、多语言翻译与合规违禁词审校', 'doc', 'paid', false, '¥99/月 · 付费解锁', 30, true),
  ('customer-service', 'AI 客服', 'commerce', '多轮知识库智能问答、三平台店铺聚合接待与人工转接协同', 'chat', 'paid', false, '¥199/月 · 付费解锁', 40, true),
  ('operations', '店铺运营', 'commerce', '多店铺运营诊断、商品标题优化、评价管理与自动上架工作流', 'chart', 'paid', false, '¥299/月 · 付费解锁', 50, true),
  ('enterprise-kb', '企业知识大脑', 'enterprise', '跨部门企业级知识资产、细粒度成员授权与团队共享检索', 'book', 'paid', false, '¥399/月 · 付费解锁', 60, true),
  ('harness', '智能体自动化', 'automation', '技能市场扩展、多智能体定时编排与跨系统桌面自动执行', 'bolt', 'paid', false, '¥499/月 · 付费解锁', 70, true)
ON CONFLICT (id) DO NOTHING;
