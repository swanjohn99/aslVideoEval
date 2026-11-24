-- Favorites belong to each owner's saved entry in either teaching library.
ALTER TABLE teaching_library_entries ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0,1));
