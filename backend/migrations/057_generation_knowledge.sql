ALTER TABLE knowledge_bases ADD COLUMN purpose text NOT NULL DEFAULT 'customer'
  CHECK (purpose IN ('customer','creation','general'));
CREATE TABLE kb_profiles (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  id uuid NOT NULL,
  pack_id uuid NOT NULL REFERENCES industry_packs(id),
  pack_revision integer NOT NULL CHECK (pack_revision > 0),
  base_id uuid,
  created_by uuid NOT NULL,
  subject_id uuid,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  fields jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,id),
  FOREIGN KEY(workspace_id,created_by) REFERENCES memberships(workspace_id,account_id),
  FOREIGN KEY(workspace_id,base_id) REFERENCES knowledge_bases(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX kb_profiles_lookup ON kb_profiles(workspace_id,pack_id,updated_at DESC);
CREATE INDEX kb_profiles_subject ON kb_profiles(workspace_id,subject_id) WHERE subject_id IS NOT NULL;
CREATE TABLE generation_knowledge_traces (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  id uuid NOT NULL,
  account_id uuid,
  surface text NOT NULL CHECK (surface IN ('product-image','video-storyboard','template-market','chat')),
  subject_id uuid,
  pack_id uuid NOT NULL REFERENCES industry_packs(id),
  pack_revision integer NOT NULL CHECK (pack_revision > 0),
  profile_id uuid,
  profile_revision integer,
  prompt text NOT NULL,
  used jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,id)
);
CREATE INDEX generation_traces_subject ON generation_knowledge_traces(workspace_id,surface,subject_id);
CREATE INDEX generation_traces_created ON generation_knowledge_traces(created_at);
ALTER TABLE product_image_plans
  ADD COLUMN pack_id uuid REFERENCES industry_packs(id), ADD COLUMN pack_revision integer,
  ADD COLUMN profile_id uuid, ADD COLUMN trace_id uuid;
ALTER TABLE studio_video_storyboards
  ADD COLUMN pack_id uuid REFERENCES industry_packs(id), ADD COLUMN pack_revision integer,
  ADD COLUMN profile_id uuid, ADD COLUMN trace_id uuid;
