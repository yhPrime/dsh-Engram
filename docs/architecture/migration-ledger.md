# Migration ledger

`sqlite-store` has one global numeric migration sequence in `schema_migrations`. Allocate the next number here before adding a migration; never reuse a version or edit an applied SQL string.

| version | name | owner | status |
|---:|---|---|---|
| 1 | gam-core-v0 | gam-graph | planned in K2 |
| 2 | write-gate-v0 | write-gate | planned in K2 |

Future system plugins append a new row before adding the migration. K1's `schema_migrations` table is storage bootstrap, not a versioned migration.
