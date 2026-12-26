import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../lib/api.js';

export function AuditLogs() {
  const { data, isLoading, error } = useQuery({
    queryKey: ['audit-logs'],
    queryFn: () => apiFetch('/audit-logs'),
  });

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-semibold text-slate-900">Audit Logs</h2>
      <p className="text-xs text-slate-500">Admin-only security and operations audit trail.</p>
      {error && <div className="rounded border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error.message}</div>}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-4 py-3">Action</th>
              <th className="px-4 py-3">Resource</th>
              <th className="px-4 py-3">Details</th>
              <th className="px-4 py-3">Timestamp</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {isLoading ? (
              <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">Loading...</td></tr>
            ) : (data?.items || []).length === 0 ? (
              <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">No audit entries yet.</td></tr>
            ) : (
              data.items.map((row) => (
                <tr key={row.id}>
                  <td className="px-4 py-3 font-medium text-xs">{row.action}</td>
                  <td className="px-4 py-3 text-xs">{row.resource_type}: {row.resource_id}</td>
                  <td className="px-4 py-3 text-[11px] text-slate-500">{JSON.stringify(row.details)}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">{new Date(row.created_at).toLocaleString()}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
