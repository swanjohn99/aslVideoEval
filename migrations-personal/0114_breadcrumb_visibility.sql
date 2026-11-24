ALTER TABLE classes ADD COLUMN breadcrumb_hidden INTEGER NOT NULL DEFAULT 0 CHECK (breadcrumb_hidden IN (0,1));
ALTER TABLE units ADD COLUMN breadcrumb_hidden INTEGER NOT NULL DEFAULT 0 CHECK (breadcrumb_hidden IN (0,1));
