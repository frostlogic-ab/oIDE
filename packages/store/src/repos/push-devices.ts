import type { PushDevice, PushSubscriptionInput } from '@oide/protocol';
import type { Database } from '../db.js';
import { newId, num, type Row } from '../util.js';

/** A device with what a send needs. `endpoint` and the keys stay on the server: never in an IPC answer or a log. */
export interface PushDeviceRecord extends PushDevice, PushSubscriptionInput {}

function toRecord(r: Row): PushDeviceRecord {
  const last = num(r.last_success_at);
  return {
    id: String(r.id),
    name: String(r.name),
    endpoint: String(r.endpoint),
    keys: { p256dh: String(r.p256dh), auth: String(r.auth) },
    createdAt: num(r.created_at) ?? 0,
    vaultAlerts: num(r.vault_alerts) !== 0,
    ...(last !== undefined ? { lastSuccessAt: last } : {}),
  };
}

/** Browsers that get notifications from the web server (`push_devices`, migration 21, ADR 0069). */
export class PushDevicesRepo {
  constructor(private readonly d: Database) {}

  list(): PushDeviceRecord[] {
    return (this.d.db.prepare('SELECT * FROM push_devices ORDER BY created_at, id').all() as Row[]).map(toRecord);
  }

  get(id: string): PushDeviceRecord | undefined {
    const r = this.d.db.prepare('SELECT * FROM push_devices WHERE id = ?').get(id) as Row | undefined;
    return r && toRecord(r);
  }

  byEndpoint(endpoint: string): PushDeviceRecord | undefined {
    const r = this.d.db.prepare('SELECT * FROM push_devices WHERE endpoint = ?').get(endpoint) as Row | undefined;
    return r && toRecord(r);
  }

  /** Adds a device. The same push address again (turned on twice) takes the new name and keys and stays one device. */
  put(name: string, s: PushSubscriptionInput, now = Date.now()): PushDeviceRecord {
    this.d.db
      .prepare(
        `INSERT INTO push_devices (id, name, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (endpoint) DO UPDATE SET name = excluded.name, p256dh = excluded.p256dh, auth = excluded.auth`,
      )
      .run(`push-${newId()}`, name, s.endpoint, s.keys.p256dh, s.keys.auth, now);
    return this.byEndpoint(s.endpoint)!;
  }

  succeeded(id: string, at: number): void {
    this.d.db.prepare('UPDATE push_devices SET last_success_at = ? WHERE id = ?').run(at, id);
  }

  setVaultAlerts(id: string, on: boolean): boolean {
    return this.d.db.prepare('UPDATE push_devices SET vault_alerts = ? WHERE id = ?').run(on ? 1 : 0, id).changes > 0;
  }

  remove(id: string): boolean {
    return this.d.db.prepare('DELETE FROM push_devices WHERE id = ?').run(id).changes > 0;
  }

  clear(): void {
    this.d.db.exec('DELETE FROM push_devices');
  }
}
