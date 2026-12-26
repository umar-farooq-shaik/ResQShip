import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../lib/api.js';
import { SimulatedBadge } from '../components/StatusBadge.jsx';

export function VoiceCalls() {
  const { data, isLoading, error } = useQuery({
    queryKey: ['voice-calls'],
    queryFn: () => apiFetch('/voice-calls'),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h2 className="text-xl font-semibold text-slate-900">Voice Call Tracking</h2>
        <SimulatedBadge label="SIMULATED" />
      </div>
      <p className="text-xs text-slate-500">
        All outbound calls use the replaceable SimulatedVoiceProvider adapter (not live PSTN telephony).
      </p>
      {error && <div className="rounded border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error.message}</div>}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-4 py-3">AWB</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Outcome</th>
              <th className="px-4 py-3">Duration</th>
              <th className="px-4 py-3">Mode</th>
              <th className="px-4 py-3">Summary</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {isLoading ? (
              <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">Loading...</td></tr>
            ) : (data?.items || []).length === 0 ? (
              <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">No simulated voice calls yet.</td></tr>
            ) : (
              data.items.map((vc) => (
                <tr key={vc.id}>
                  <td className="px-4 py-3 font-medium">{vc.recovery_cases?.shipments?.awb || vc.case_id}</td>
                  <td className="px-4 py-3">{vc.call_status}</td>
                  <td className="px-4 py-3 text-xs">{vc.outcome || '—'}</td>
                  <td className="px-4 py-3">{vc.duration_sec}s</td>
                  <td className="px-4 py-3"><SimulatedBadge label="SIMULATED" /></td>
                  <td className="px-4 py-3 text-xs text-slate-600">{vc.transcript_summary}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
