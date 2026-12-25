-- Extend only the built-in UUID allowlist. Preserve all existing assets,
-- including picked PNGs referenced by contacts and the private digest index.
CREATE TABLE avatar_assets_v2(
  id TEXT PRIMARY KEY CHECK(length(id)=36 AND id=lower(id)
    AND substr(id,9,1)='-' AND substr(id,14,1)='-' AND substr(id,19,1)='-' AND substr(id,24,1)='-'
    AND length(replace(id,'-',''))=32 AND replace(id,'-','') NOT GLOB '*[^0-9a-f]*'),
  kind TEXT NOT NULL CHECK(kind IN ('preset','picked')), png BLOB,
  CHECK((kind='preset' AND png IS NULL AND id IN
    ('00000000-0000-4000-8000-000000000033','00000000-0000-4000-8000-000000000034',
     '00000000-0000-4000-8000-000000000035','00000000-0000-4000-8000-000000000036',
     '00000000-0000-4000-8000-000000000037','00000000-0000-4000-8000-000000000038'))
    OR (kind='picked' AND png IS NOT NULL AND length(png) BETWEEN 9 AND 524288
        AND substr(png,1,8)=X'89504E470D0A1A0A'))
) STRICT;
INSERT INTO avatar_assets_v2 SELECT id,kind,png FROM avatar_assets;
INSERT INTO avatar_assets_v2(id,kind) VALUES
  ('00000000-0000-4000-8000-000000000035','preset'),
  ('00000000-0000-4000-8000-000000000036','preset'),
  ('00000000-0000-4000-8000-000000000037','preset'),
  ('00000000-0000-4000-8000-000000000038','preset');
DROP TABLE avatar_assets;
ALTER TABLE avatar_assets_v2 RENAME TO avatar_assets;
PRAGMA user_version=2;
