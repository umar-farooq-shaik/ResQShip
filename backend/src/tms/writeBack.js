import crypto from 'crypto';

export function buildIdempotencyKey(caseId, actionType, payload) {
  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify(payload || {}))
    .digest('hex')
    .slice(0, 12);
  return `resq_${caseId}_${actionType}_${hash}`;
}

/**
 * Checks GET /v1/shipments/{awb} state to detect if an ambiguous 5xx/timeout write actually succeeded.
 */
export function isWriteReflectedInShipment(shipment, actionType, payload) {
  if (!shipment || typeof shipment !== 'object') return false;
  switch (actionType) {
    case 'reattempt':
      return (
        shipment.next_attempt?.date === payload.date &&
        shipment.next_attempt?.slot === payload.slot
      );
    case 'address':
      return (
        shipment.address?.line1 === payload.line1 &&
        shipment.address?.pincode === payload.pincode
      );
    case 'prepaid':
      return String(shipment.payment_mode || '').toUpperCase().startsWith('PREPAID');
    case 'opt_out':
      return shipment.opted_out === true;
    case 'rto':
      return String(shipment.status).toUpperCase().includes('RTO');
    default:
      return false;
  }
}

export class TmsWriteBackService {
  constructor({ tmsClient, db }) {
    this.tmsClient = tmsClient;
    this.db = db;
  }

  async executeWrite({ caseId, shipmentId, awb, actionType, payload }) {
    const endpointMap = {
      reattempt: `/v1/shipments/${awb}/reattempt`,
      address: `/v1/shipments/${awb}/address`,
      prepaid: `/v1/shipments/${awb}/payment-mode`,
      rto: `/v1/shipments/${awb}/rto`,
      opt_out: `/v1/shipments/${awb}/opt-out`,
    };
    const endpoint = endpointMap[actionType];
    if (!endpoint) throw new Error(`Unsupported TMS write action: ${actionType}`);

    const idempotencyKey = buildIdempotencyKey(caseId, actionType, payload);

    if (this.db) {
      const { data: existing } = await this.db
        .from('tms_write_logs')
        .select('*')
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle();

      if (existing && (existing.status === 'success' || existing.status === 'reconciled')) {
        return { status: existing.status, idempotencyKey, response: existing.response_body, deduped: true };
      }

      if (!existing) {
        await this.db.from('tms_write_logs').insert({
          case_id: caseId,
          awb,
          endpoint,
          idempotency_key: idempotencyKey,
          request_payload: payload,
          status: 'pending',
        });
      }
    }

    try {
      let response;
      if (actionType === 'reattempt') response = await this.tmsClient.postReattempt(awb, payload, idempotencyKey);
      if (actionType === 'address') response = await this.tmsClient.postAddress(awb, payload, idempotencyKey);
      if (actionType === 'prepaid') response = await this.tmsClient.postPaymentMode(awb, payload, idempotencyKey);
      if (actionType === 'rto') response = await this.tmsClient.postRto(awb, payload, idempotencyKey);
      if (actionType === 'opt_out') response = await this.tmsClient.postOptOut(awb, idempotencyKey);

      let verifiedResponse = response;
      if (
        !isWriteReflectedInShipment(response, actionType, payload) &&
        typeof this.tmsClient.getShipment === 'function'
      ) {
        const latestShipment = await this.tmsClient.getShipment(awb);
        if (!isWriteReflectedInShipment(latestShipment, actionType, payload)) {
          const err = new Error(`TMS write for ${actionType} was not reflected on shipment ${awb}.`);
          err.statusCode = 502;
          err.code = 'WRITE_NOT_REFLECTED';
          throw err;
        }
        verifiedResponse = latestShipment;
      }

      if (this.db) {
        await this.db
          .from('tms_write_logs')
          .update({ status: 'success', response_status: 200, response_body: verifiedResponse, updated_at: new Date().toISOString() })
          .eq('idempotency_key', idempotencyKey);

        if (shipmentId) {
          await this.db.from('shipment_timeline_events').insert({
            shipment_id: shipmentId,
            case_id: caseId,
            event_type: `TMS_WRITE_${actionType.toUpperCase()}`,
            actor: 'system',
            summary: `TMS write-back succeeded for ${actionType}`,
            metadata: { idempotency_key: idempotencyKey },
          });
        }
      }

      return { status: 'success', idempotencyKey, response: verifiedResponse, deduped: false };
    } catch (err) {
      // Lost-successful-write reconciliation on 5xx / network timeout
      if (err.statusCode >= 500 && err.code !== 'WRITE_NOT_REFLECTED') {
        try {
          const shipment = await this.tmsClient.getShipment(awb);
          if (isWriteReflectedInShipment(shipment, actionType, payload)) {
            if (this.db) {
              await this.db
                .from('tms_write_logs')
                .update({
                  status: 'reconciled',
                  response_status: 200,
                  response_body: { reconciled_from_shipment: shipment },
                  updated_at: new Date().toISOString(),
                })
                .eq('idempotency_key', idempotencyKey);
            }
            return { status: 'reconciled', idempotencyKey, response: shipment, deduped: false };
          }
        } catch {
          // Reconciliation failed; fall through to mark failed
        }
      }

      if (this.db) {
        await this.db
          .from('tms_write_logs')
          .update({
            status: 'failed',
            response_status: err.statusCode || 500,
            response_body: { error: err.message },
            updated_at: new Date().toISOString(),
          })
          .eq('idempotency_key', idempotencyKey);
      }
      throw err;
    }
  }
}
