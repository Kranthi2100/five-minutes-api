-- Settings shared by all of someone's magazines are kept once. A magazine stores only what differs from them.
ALTER TABLE users ADD COLUMN usual jsonb NOT NULL DEFAULT '{}';
-- The ready-made magazine this one came from, so subscribing twice cannot create a copy.
ALTER TABLE magazines ADD COLUMN catalog text;
CREATE UNIQUE INDEX magazines_catalog ON magazines (user_id, catalog);

-- Write out the old starting values first, so nothing changes for magazines that never stored them.
UPDATE magazines SET settings = '{"template": "poster", "font": "grotesk", "cover": "full", "turn": "slide", "length": "short", "voice": "tutor", "textSize": 18, "level": "beginner", "language": "English"}'::jsonb || settings;
-- Everyone's usual settings start as those of their first active magazine.
UPDATE users u SET usual = (
  SELECT jsonb_object_agg(k, m.settings->k)
  FROM (SELECT settings FROM magazines WHERE user_id = u.id ORDER BY active DESC, created_at, id LIMIT 1) m,
    unnest(ARRAY['template', 'font', 'cover', 'turn', 'length', 'voice', 'textSize', 'level', 'language']) k)
WHERE EXISTS (SELECT 1 FROM magazines WHERE user_id = u.id);
-- Template, font and cover make up one style, so they are kept or dropped together.
UPDATE magazines m SET settings = m.settings
  - CASE WHEN m.settings->'template' = u.usual->'template' AND m.settings->'font' = u.usual->'font' AND m.settings->'cover' = u.usual->'cover'
      THEN ARRAY['template', 'font', 'cover'] ELSE ARRAY[]::text[] END
  - ARRAY(SELECT k FROM unnest(ARRAY['turn', 'length', 'voice', 'textSize', 'level', 'language']) k WHERE m.settings->k = u.usual->k)
FROM users u WHERE u.id = m.user_id;
