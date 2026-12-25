import { env } from '../config/env.js';
import { getSupabaseAdmin } from '../db/supabase.js';
import { TmsClient } from './client.js';
import { TmsSyncService } from './sync.js';

/**
 * P2.3 Sandbox Verification & Initial Sync Script:
 * 1. Uses TMS_API_KEY from env, or provisions a fresh tenant via POST /v1/sandbox/tenants.
 * 2. Verifies real paginated GET /v1/ndr, GET /v1/shipments/{awb}, and GET /v1/pincodes/{pincode}.
 * 3. If SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY are set, syncs and verifies deduplication in DB.
 */
async function main() {
  let apiKey = env.TMS_API_KEY;
  const bootstrapClient = new TmsClient({ apiKey: '' });

  if (!apiKey) {
    console.log('No TMS_API_KEY in .env; provisioning new sandbox tenant...');
    const tenant = await bootstrapClient.createSandboxTenant('resqship-pilot');
    apiKey = tenant.api_key;
    console.log(`Provisioned tenant_id=${tenant.tenant_id} (store api_key in .env TMS_API_KEY)`);
  }

  const client = new TmsClient({ apiKey });
  const page1 = await client.fetchNdrPage({ status: 'open', page: 1, perPage: 5 });
  console.log(`Live TMS page 1: count=${page1.data?.length}, total=${page1.total}, next_page=${page1.next_page}`);

  if (page1.data?.length > 0) {
    const sample = page1.data[0];
    const ship = await client.getShipment(sample.awb);
    const pin = await client.checkPincode(sample.address.pincode);
    console.log(`Verified shipment ${ship.awb} status=${ship.status}, pincode ${pin.pincode} serviceable=${pin.serviceable}`);
  }

  const db = getSupabaseAdmin();
  if (!db) {
    console.log('BLOCKED: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured in .env; skipping DB sync.');
    process.exit(0);
  }

  const sync = new TmsSyncService({ tmsClient: client, db });
  const res1 = await sync.syncOpenNdrs({ maxPages: 2 });
  console.log('Initial DB sync (2 pages):', res1);

  const res2 = await sync.syncOpenNdrs({ maxPages: 1 });
  console.log('Re-sync deduplication check (1 page):', res2);
}

main().catch((err) => {
  console.error('Provision/Sync failed:', err);
  process.exit(1);
});
