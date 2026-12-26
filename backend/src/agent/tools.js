import {
  validateReattempt,
  validateAddressUpdate,
  getRecoveryPolicy,
} from '../engine/rules.js';
import { sanitizeShipmentContext } from './redactor.js';

export const AGENT_TOOL_NAMES = Object.freeze([
  'get_shipment_context',
  'check_pincode_serviceability',
  'propose_reattempt',
  'propose_address_update',
  'propose_prepaid_switch',
  'propose_rto',
  'execute_confirmed_writeback',
  'trigger_opt_out',
  'escalate_to_human',
]);

/**
 * Creates deterministic agent tools that delegate all validation to Phase 3 rules.
 * Never duplicates business logic.
 */
export function createAgentTools({ pincodeService, writeBackService = null, nowFn = () => new Date() } = {}) {
  return {
    get_shipment_context: async ({ shipment, ndrEvent }) => {
      return sanitizeShipmentContext(shipment, ndrEvent);
    },

    check_pincode_serviceability: async ({ pincode }) => {
      if (!pincodeService) {
        return { pincode, valid: false, serviceable: false, source: 'missing_service' };
      }
      return pincodeService.checkServiceability(pincode);
    },

    propose_reattempt: async ({ date, slot }) => {
      const check = validateReattempt({ date, slot, now: nowFn() });
      return {
        ...check,
        requires_confirmation: true,
      };
    },

    propose_address_update: async ({ line1, landmark, pincode, city }) => {
      const check = await validateAddressUpdate({
        line1,
        landmark,
        pincode,
        city,
        pincodeService,
      });
      return {
        ...check,
        requires_confirmation: true,
      };
    },

    propose_prepaid_switch: async ({ shipment }) => {
      const isCod = String(shipment?.payment_mode || 'COD').toUpperCase() === 'COD';
      return {
        valid: isCod,
        requires_confirmation: true,
        policy: getRecoveryPolicy('COD_NOT_READY'),
        errors: isCod
          ? []
          : [{ code: 'ALREADY_PREPAID', message: 'Shipment is already prepaid.' }],
      };
    },

    propose_rto: async ({ reason }) => {
      const cleanReason = String(reason || '').trim() || 'Customer refused delivery';
      return {
        valid: true,
        reason: cleanReason,
        requires_confirmation: true,
      };
    },

    execute_confirmed_writeback: async ({
      caseId,
      shipmentId,
      awb,
      actionType,
      payload,
      confirmed,
    }) => {
      if (actionType !== 'opt_out' && !confirmed) {
        return {
          executed: false,
          error: 'CONFIRMATION_REQUIRED',
          message: 'Customer confirmation is required before executing TMS write-back.',
        };
      }
      if (!writeBackService) {
        return {
          executed: false,
          queued: true,
          actionType,
          message: 'Write-back service not attached; action validated and ready.',
        };
      }
      const res = await writeBackService.executeWrite({
        caseId,
        shipmentId,
        awb,
        actionType,
        payload,
      });
      return { executed: true, ...res };
    },

    trigger_opt_out: async ({ caseId, shipmentId, awb }) => {
      if (!writeBackService) {
        return { opted_out: true, executed: false };
      }
      const res = await writeBackService.executeWrite({
        caseId,
        shipmentId,
        awb,
        actionType: 'opt_out',
        payload: {},
      });
      return { opted_out: true, executed: true, ...res };
    },

    escalate_to_human: async ({ reason }) => {
      return {
        escalated: true,
        reason: reason || 'ops_review',
      };
    },
  };
}
