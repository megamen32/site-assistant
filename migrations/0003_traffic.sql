-- Reserve before POST. A lost response must be reconciled by listing sites.
CREATE TABLE IF NOT EXISTS traffic_sites (
    project TEXT REFERENCES projects(id) ON DELETE CASCADE,
    origin TEXT NOT NULL UNIQUE,
    organization TEXT NOT NULL,
    tracker TEXT UNIQUE,
    PRIMARY KEY (project, origin)
);
