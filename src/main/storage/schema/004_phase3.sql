CREATE TABLE app_state(
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  onboarding_completed_at INTEGER CHECK(onboarding_completed_at>=0),
  onboarding_version INTEGER NOT NULL DEFAULT 0 CHECK(onboarding_version>=0),
  CHECK((onboarding_completed_at IS NULL)=(onboarding_version=0))
) STRICT;
INSERT INTO app_state(singleton,onboarding_completed_at,onboarding_version)
SELECT 1, CASE WHEN used THEN CAST(unixepoch('subsec')*1000 AS INTEGER) END,
       CASE WHEN used THEN 1 ELSE 0 END
FROM (SELECT EXISTS(SELECT 1 FROM contacts)
          OR EXISTS(SELECT 1 FROM conversations) AS used);

CREATE TRIGGER onboarding_no_replace BEFORE INSERT ON app_state
WHEN EXISTS(SELECT 1 FROM app_state)
BEGIN SELECT RAISE(ABORT,'keep onboarding state'); END;
CREATE TRIGGER onboarding_once BEFORE UPDATE ON app_state
WHEN OLD.onboarding_completed_at IS NOT NULL AND
  (NEW.onboarding_completed_at IS NOT OLD.onboarding_completed_at
   OR NEW.onboarding_version<>OLD.onboarding_version)
BEGIN SELECT RAISE(ABORT,'onboarding already complete'); END;
CREATE TRIGGER onboarding_keep BEFORE DELETE ON app_state
BEGIN SELECT RAISE(ABORT,'keep onboarding state'); END;

CREATE TABLE api_endpoint_settings(
  endpoint_id TEXT PRIMARY KEY REFERENCES endpoints(id) ON DELETE RESTRICT,
  label TEXT NOT NULL CHECK(length(trim(label)) BETWEEN 1 AND 64),
  api_preset TEXT NOT NULL CHECK(api_preset IN
    ('openai','deepseek','anthropic','google-gemini','openrouter','ollama','custom')),
  family TEXT NOT NULL CHECK(family IN ('openai','anthropic','gemini')),
  access TEXT NOT NULL CHECK(access IN ('https-key','loopback-none')),
  secret_preview TEXT,
  archived_at INTEGER CHECK(archived_at>=0),
  CHECK(access='https-key' OR (family='openai' AND api_preset IN ('ollama','custom'))),
  CHECK(api_preset<>'ollama' OR access='loopback-none'),
  CHECK(api_preset='custom' OR
        (api_preset='anthropic' AND family='anthropic') OR
        (api_preset NOT IN ('custom','anthropic') AND family='openai')),
  CHECK((access='https-key' AND archived_at IS NULL AND secret_preview IS NOT NULL
         AND length(secret_preview)=5 AND secret_preview GLOB '…[!-~][!-~][!-~][!-~]')
     OR ((access='loopback-none' OR archived_at IS NOT NULL) AND secret_preview IS NULL))
) STRICT;
CREATE INDEX api_active_labels ON api_endpoint_settings(label,endpoint_id) WHERE archived_at IS NULL;
CREATE TRIGGER api_settings_target BEFORE INSERT ON api_endpoint_settings
WHEN NOT EXISTS(SELECT 1 FROM endpoints WHERE id=NEW.endpoint_id AND provider='api')
BEGIN SELECT RAISE(ABORT,'invalid api endpoint'); END;
CREATE TRIGGER api_settings_identity BEFORE UPDATE OF endpoint_id ON api_endpoint_settings
WHEN NEW.endpoint_id<>OLD.endpoint_id
BEGIN SELECT RAISE(ABORT,'immutable api binding'); END;
CREATE TRIGGER endpoint_provider_fixed BEFORE UPDATE OF provider ON endpoints
WHEN NEW.provider<>OLD.provider
BEGIN SELECT RAISE(ABORT,'immutable provider'); END;
CREATE TRIGGER api_settings_archived BEFORE UPDATE ON api_endpoint_settings
WHEN OLD.archived_at IS NOT NULL
BEGIN SELECT RAISE(ABORT,'archived api endpoint'); END;
CREATE TRIGGER api_archive_keep BEFORE DELETE ON api_endpoint_settings
WHEN OLD.archived_at IS NOT NULL OR EXISTS(SELECT 1 FROM contacts WHERE endpoint_id=OLD.endpoint_id)
BEGIN SELECT RAISE(ABORT,'archive referenced endpoint'); END;
CREATE TRIGGER api_no_replace BEFORE INSERT ON api_endpoint_settings
WHEN EXISTS(SELECT 1 FROM api_endpoint_settings WHERE endpoint_id=NEW.endpoint_id)
BEGIN SELECT RAISE(ABORT,'duplicate endpoint settings'); END;
PRAGMA user_version=4;
