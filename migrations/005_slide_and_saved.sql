-- Issues can be saved, to find them again in the library.
ALTER TABLE issues ADD COLUMN saved boolean NOT NULL DEFAULT false;

-- Pages now fit the screen and slide. Curl was only the old starting value, and can be picked again.
UPDATE magazines SET settings = settings || '{"turn": "slide"}'::jsonb WHERE settings->>'turn' = 'curl';
