-- Back-office state for src/admin.js. totp_step = the last authenticator time step used to sign in, so each code works once.
CREATE TABLE admin_state (
  key   TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
