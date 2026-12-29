-- Seed library of shaders. Safe to run more than once.
CREATE TABLE IF NOT EXISTS shaders (
  shader_id             text PRIMARY KEY,
  source                text NOT NULL,
  source_url            text,
  title                 text NOT NULL,
  author_username       text,
  author_url            text,
  description           text NOT NULL DEFAULT '',
  tags                  text[] NOT NULL DEFAULT '{}',
  license               text NOT NULL,
  -- 'declared' in the code, or 'default' when the author stated nothing.
  license_source        text NOT NULL,
  -- True only when the code license plainly allows commercial use. The dataset's own
  -- captions and rendered images are CC BY-NC-SA 4.0 even when this is true.
  allows_commercial_use boolean NOT NULL DEFAULT false,
  is_multipass          boolean NOT NULL,
  has_external_inputs   boolean NOT NULL,
  glsl_code             text NOT NULL,
  renderpasses          jsonb NOT NULL,
  captions              jsonb NOT NULL DEFAULT '{}',
  thumbnail_path        text,
  likes_count           integer NOT NULL DEFAULT 0,
  views_count           integer NOT NULL DEFAULT 0,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS shaders_tags_idx ON shaders USING gin (tags);
CREATE INDEX IF NOT EXISTS shaders_license_idx ON shaders (license);
CREATE INDEX IF NOT EXISTS shaders_likes_idx ON shaders (likes_count DESC);
