const PINCODE_REGEX = /^[1-9][0-9]{5}$/;

export class PincodeService {
  constructor({ tmsClient, db = null, cacheTtlMs = 24 * 60 * 60 * 1000 } = {}) {
    this.tmsClient = tmsClient;
    this.db = db;
    this.cacheTtlMs = cacheTtlMs;
  }

  isValidFormat(pincode) {
    return PINCODE_REGEX.test(String(pincode || '').trim());
  }

  async checkServiceability(rawPincode) {
    const pincode = String(rawPincode || '').trim();
    if (!this.isValidFormat(pincode)) {
      return {
        pincode,
        valid: false,
        serviceable: false,
        source: 'format_validation',
      };
    }

    if (this.db) {
      const { data: cached } = await this.db
        .from('pincode_serviceability')
        .select('*')
        .eq('pincode', pincode)
        .maybeSingle();

      if (cached && Date.now() - new Date(cached.checked_at).getTime() < this.cacheTtlMs) {
        return {
          pincode,
          valid: cached.valid,
          serviceable: cached.serviceable,
          source: 'cache',
        };
      }
    }

    const resp = await this.tmsClient.checkPincode(pincode);
    const result = {
      pincode,
      valid: Boolean(resp.valid),
      serviceable: Boolean(resp.serviceable),
      source: 'tms',
    };

    if (this.db) {
      await this.db.from('pincode_serviceability').upsert(
        {
          pincode,
          valid: result.valid,
          serviceable: result.serviceable,
          tms_response: resp,
          checked_at: new Date().toISOString(),
        },
        { onConflict: 'pincode' }
      );
    }

    return result;
  }
}
