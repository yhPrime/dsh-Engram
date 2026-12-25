# Migration ledger

`sqlite-store` has one global numeric migration sequence in `schema_migrations`. Allocate the next number here before adding a migration; never reuse a version or edit an applied SQL string.

| version | name | owner | status |
|---:|---|---|---|
| 1 | gam-core-v0 | gam-graph | applied in K2 (451463f) |
| 2 | write-gate-v0 | write-gate | applied in K2 (451463f) |
| 3 | feature-switch-v0 | feature-switch-hub | applied in K3 (94663c8) |
| 4 | governance-v0 | governance | applied in K3 (94663c8) |
| 5 | index-projection-v0 | index-engine | applied in M1a (0de6829) |
| 6 | background-jobs-v0 | background-jobs | reserved for M5-3a (package-local migration; host wiring pending) |

Future system plugins append a new row before adding the migration. K1's `schema_migrations` table is storage bootstrap, not a versioned migration.
