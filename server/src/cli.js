#!/usr/bin/env node
// Operator CLI:  node server/src/cli.js <command>
//   generate-key                 print a new 32-byte encryption key
//   rotate-keys                  re-encrypt all secrets with the PRIMARY key (first in FORXFLOW_ENCRYPTION_KEYS)
//   backup <file>                consistent online SQLite backup (safe while running)
//   reset-password <email>       set a new random password and print it
//   create-admin <email> <name>  create an instance admin (prints a temporary password)
//   stats                        print counts
import crypto from 'node:crypto';
import { openDb, getDb } from './db.js';
import { decrypt, encrypt, keyIdOf, loadKeyring, hashPassword } from './crypto.js';

const [cmd, ...args] = process.argv.slice(2);
const tempPassword = () => `Ff-${crypto.randomBytes(9).toString('base64url')}9!`;

switch (cmd) {
  case 'generate-key': console.log(`k${Date.now().toString(36)}:${crypto.randomBytes(32).toString('base64')}`); break;
  case 'rotate-keys': {
    openDb(); const { primaryId } = loadKeyring(); const db = getDb(); let n = 0;
    db.transaction(() => {
      for (const r of db.prepare('SELECT id, data_enc FROM connections').all()) if (keyIdOf(r.data_enc) !== primaryId) { db.prepare('UPDATE connections SET data_enc = ? WHERE id = ?').run(encrypt(decrypt(r.data_enc)), r.id); n++; }
      for (const r of db.prepare('SELECT id, value_enc FROM variables').all()) if (keyIdOf(r.value_enc) !== primaryId) { db.prepare('UPDATE variables SET value_enc = ? WHERE id = ?').run(encrypt(decrypt(r.value_enc)), r.id); n++; }
    })();
    console.log(`Re-encrypted ${n} secrets with key "${primaryId}". You can now remove old keys from FORXFLOW_ENCRYPTION_KEYS.`); break;
  }
  case 'backup': {
    if (!args[0]) { console.error('usage: backup <file>'); process.exit(2); }
    openDb(); await getDb().backup(args[0]); console.log(`Backup written to ${args[0]}`); break;
  }
  case 'reset-password': {
    openDb(); const pw = tempPassword();
    const r = getDb().prepare('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE email = ?').run(hashPassword(pw), String(args[0] || '').toLowerCase());
    if (!r.changes) { console.error('No such user'); process.exit(1); }
    getDb().prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ?)').run(String(args[0]).toLowerCase());
    console.log(`Temporary password: ${pw}\nAsk the user to change it under Settings → Account.`); break;
  }
  case 'create-admin': {
    openDb(); const { createUser } = await import('./routes/auth.js'); const pw = tempPassword();
    createUser({ email: args[0], name: args.slice(1).join(' ') || 'Admin', password: pw, isAdmin: true });
    console.log(`Admin created. Temporary password: ${pw}`); break;
  }
  case 'stats': {
    openDb(); const db = getDb();
    for (const t of ['users', 'workspaces', 'workflows', 'connections', 'executions']) console.log(t.padEnd(12), db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c);
    break;
  }
  default:
    console.log('Commands: generate-key | rotate-keys | backup <file> | reset-password <email> | create-admin <email> <name> | stats');
}
