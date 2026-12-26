import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../lib/api.js';
import { StatusBadge } from '../components/StatusBadge.jsx';

const STATES = [
  '', 'NEW', 'AWAITING_CUSTOMER', 'REMINDER_SENT', 'AWAITING_CONFIRMATION',
  'VOICE_QUEUED', 'VOICE_ATTEMPTED', 'ESCALATED_TO_HUMAN', 'RESCUED', 'CONFIRMED_RTO', 'OPTED_OUT',
];

const REASONS = [
  '', 'CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY',
];

const SYNTHETIC_TEST_AWBS = new Set([
  'DLVS0467BB27',
  'DLVSCB6B5C8F',
  'DLVSA815A750',
  'DLVSD9495833',
  'DLVSCF691821',
]);

export function Cases() {
  const [page, setPage] = useState(1);
  const [state, setState] = useState('');
  const [reason, setReason] = useState('');
  const [search, setSearch] = useState('');

  const qs = new URLSearchParams({ page: String(page), per_page: '20' });
  if (state) qs.set('state', state);
  if (reason) qs.set('reason_code', reason);
  if (search.trim()) qs.set('search', search.trim());

  const { data, isLoading, error } = useQuery({
    queryKey: ['cases', page, state, reason, search],
    queryFn: () => apiFetch(`/cases?${qs.toString()}`),
  });

  const totalPages = Math.max(1, Math.ceil((data?.total || 0) / 20));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">NDR Cases</h2>
          <p className="text-xs text-slate-500">
            Showing {data?.items?.length || 0} of {data?.total || 0} live shipments (phones masked).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            placeholder="Search AWB..."
            value={search}
            onChange={(e) => {
              setPage(1);
              setSearch(e.target.value);
            }}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
          <select
            value={state}
            onChange={(e) => {
              setPage(1);
              setState(e.target.value);
            }}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          >
            {STATES.map((s) => (
              <option key={s || 'all'} value={s}>
                {s ? s.replaceAll('_', ' ') : 'All states'}
              </option>
            ))}
          </select>
          <select
            value={reason}
            onChange={(e) => {
              setPage(1);
              setReason(e.target.value);
            }}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          >
            {REASONS.map((r) => (
              <option key={r || 'all'} value={r}>
                {r ? r.replaceAll('_', ' ') : 'All reasons'}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
          {error.message}
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-4 py-3">AWB</th>
              <th className="px-4 py-3">Brand</th>
              <th className="px-4 py-3">Reason</th>
              <th className="px-4 py-3">COD</th>
              <th className="px-4 py-3">Customer</th>
              <th className="px-4 py-3">State</th>
              <th className="px-4 py-3">Lang</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {isLoading ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                  Loading live NDR cases...
                </td>
              </tr>
            ) : (data?.items || []).length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                  No cases match the selected filters.
                </td>
              </tr>
            ) : (
              data.items.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-medium">
                    <Link to={`/shipments/${item.awb}`} className="text-indigo-700 hover:underline">
                      {item.awb}
                    </Link>
                    {SYNTHETIC_TEST_AWBS.has(item.awb) && (
                      <span className="ml-2 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                        Synthetic test
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">{item.brand}</td>
                  <td className="px-4 py-3 text-xs">{item.reason_code?.replaceAll('_', ' ')}</td>
                  <td className="px-4 py-3">₹{item.cod_amount}</td>
                  <td className="px-4 py-3 text-xs">
                    <div>{item.customer_name}</div>
                    <div className="text-slate-400">{item.phone_masked}</div>
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge value={item.state} />
                    {item.human_takeover && (
                      <span className="ml-1 text-[10px] font-semibold text-amber-700">TAKEOVER</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">
                    {item.effective_language || item.preferred_language || 'null'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-xs text-slate-600">
        <span>
          Page {page} of {totalPages}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
            className="rounded border border-slate-300 bg-white px-3 py-1 disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="rounded border border-slate-300 bg-white px-3 py-1 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}
