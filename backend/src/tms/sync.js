import { encryptPhone, hashPhone, maskPhone } from '../utils/crypto.js';

export class TmsSyncService {
  constructor({ tmsClient, db }) {
    this.tmsClient = tmsClient;
    this.db = db;
  }

  /**
   * Persists a single NDR event idempotently. Never silently skips failures.
   */
  async persistNdrEvent(ev, { authoritativeLanguage = false } = {}) {
    if (!ev?.ndr_id || !ev?.awb || !ev?.customer?.phone) {
      throw new Error(`Invalid NDR event payload: missing ndr_id, awb, or customer.phone`);
    }

    const phoneHash = hashPhone(ev.customer.phone);
    const { data: existingCustomer } = await this.db
      .from('customers')
      .select('id, preferred_language')
      .eq('phone_hash', phoneHash)
      .maybeSingle();

    const incomingPref = ev.customer.preferred_language || null;
    const resolvedPreferredLanguage =
      existingCustomer?.preferred_language && !authoritativeLanguage
        ? existingCustomer.preferred_language
        : incomingPref || existingCustomer?.preferred_language || null;

    const { data: customer, error: custErr } = await this.db
      .from('customers')
      .upsert(
        {
          phone_hash: phoneHash,
          phone_encrypted: encryptPhone(ev.customer.phone),
          phone_masked: maskPhone(ev.customer.phone),
          name: ev.customer.name || 'Customer',
          preferred_language: resolvedPreferredLanguage,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'phone_hash' }
      )
      .select('id')
      .single();
    if (custErr) throw new Error(`Customer upsert failed (${ev.ndr_id}): ${custErr.message}`);

    const { data: shipment, error: shipErr } = await this.db
      .from('shipments')
      .upsert(
        {
          awb: ev.awb,
          customer_id: customer.id,
          brand: ev.brand,
          payment_mode: ev.payment_mode || 'COD',
          cod_amount: ev.cod_amount || 0,
          current_address: ev.address || {},
          items: ev.items || [],
          tms_status: 'NDR',
          last_synced_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'awb' }
      )
      .select('id')
      .single();
    if (shipErr) throw new Error(`Shipment upsert failed (${ev.awb}): ${shipErr.message}`);

    const { error: attErr } = await this.db.from('delivery_attempts').upsert(
      {
        shipment_id: shipment.id,
        attempt_no: ev.attempt_no || 1,
        status: 'FAILED',
        courier_remark: ev.courier_remark || null,
        attempted_at: ev.attempted_at,
      },
      { onConflict: 'shipment_id,attempt_no', ignoreDuplicates: true }
    );
    if (attErr) throw new Error(`Attempt upsert failed (${ev.ndr_id}): ${attErr.message}`);

    const { data: ndrRow, error: ndrErr } = await this.db
      .from('ndr_events')
      .upsert(
        {
          ndr_id: ev.ndr_id,
          shipment_id: shipment.id,
          reason_code: ev.reason_code,
          courier_remark: ev.courier_remark || null,
          attempt_no: ev.attempt_no || 1,
          attempted_at: ev.attempted_at,
          tms_status: 'open',
          raw_payload: ev,
        },
        { onConflict: 'ndr_id', ignoreDuplicates: true }
      )
      .select('id')
      .maybeSingle();
    if (ndrErr) throw new Error(`NDR upsert failed (${ev.ndr_id}): ${ndrErr.message}`);

    // If ndrRow is null, it already existed (deduplicated)
    if (!ndrRow) {
      return { ndr_id: ev.ndr_id, inserted: false };
    }

    const slaDue = new Date(new Date(ev.attempted_at).getTime() + 30 * 60_000).toISOString();
    const { error: caseErr } = await this.db.from('recovery_cases').upsert(
      {
        ndr_event_id: ndrRow.id,
        shipment_id: shipment.id,
        state: 'NEW',
        sla_due_at: slaDue,
      },
      { onConflict: 'ndr_event_id', ignoreDuplicates: true }
    );
    if (caseErr) throw new Error(`Case insert failed (${ev.ndr_id}): ${caseErr.message}`);

    await this.db.from('shipment_timeline_events').insert({
      shipment_id: shipment.id,
      event_type: 'NDR_CREATED',
      actor: 'tms_sync',
      summary: `Attempt #${ev.attempt_no} failed: ${ev.reason_code}`,
      metadata: { ndr_id: ev.ndr_id, reason_code: ev.reason_code },
      occurred_at: ev.attempted_at,
    });

    return { ndr_id: ev.ndr_id, inserted: true };
  }

  async syncOpenNdrs({ maxPages = null, batchSize = 10 } = {}) {
    let inserted = 0;
    let deduplicated = 0;
    let pagesProcessed = 0;

    let page = 1;
    while (page !== null) {
      const resp = await this.tmsClient.fetchNdrPage({ status: 'open', page, perPage: 50 });
      const rows = Array.isArray(resp.data) ? resp.data : [];
      for (let i = 0; i < rows.length; i += batchSize) {
        const chunk = rows.slice(i, i + batchSize);
        const results = await Promise.all(chunk.map((ev) => this.persistNdrEvent(ev)));
        for (const res of results) {
          if (res.inserted) inserted++;
          else deduplicated++;
        }
      }
      pagesProcessed++;
      if (maxPages && pagesProcessed >= maxPages) break;
      page = resp.next_page ?? null;
    }

    return { pagesProcessed, inserted, deduplicated };
  }
}
