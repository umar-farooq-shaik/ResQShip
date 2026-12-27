import { useQuery } from '@tanstack/react-query';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { apiFetch } from '../lib/api.js';
import { SimulatedBadge } from '../components/StatusBadge.jsx';

function KpiCard({ label, value, hint }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-slate-900">{value}</p>
      {hint && <p className="mt-1 text-[11px] text-slate-400">{hint}</p>}
    </div>
  );
}

export function Dashboard() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['dashboard-summary'],
    queryFn: () => apiFetch('/dashboard/summary'),
    refetchInterval: 30_000,
  });

  if (isLoading) return <p className="text-sm text-slate-500">Loading live dashboard metrics...</p>;
  if (error) {
    return (
      <div className="rounded-md border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
        {error.message}{' '}
        <button type="button" onClick={() => refetch()} className="underline font-medium">
          Retry
        </button>
      </div>
    );
  }

  const m = data.metrics;
  const reasonData = Object.entries(data.reasonDistribution || {}).map(([name, count]) => ({
    name: name.replaceAll('_', ' '),
    count,
  }));
  const langData = Object.entries(data.languageDistribution || {}).map(([name, count]) => ({
    name,
    count,
  }));

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">Operations Dashboard</h2>
          <p className="text-xs text-slate-500">Live metrics computed directly from Supabase recovery cases.</p>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <SimulatedBadge label="CHAT & VOICE SIMULATED" />
          {data.rateLimiter && (
            <span className="rounded border border-slate-200 bg-white px-2 py-1">
              TMS Limiter: {data.rateLimiter.usedInWindow}/{data.rateLimiter.maxRequests} RPM
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          label="Total NDR Cases"
          value={m.totalCases}
          hint={`Contacted: ${m.contacted ?? 0} · Pending: ${m.pending}`}
        />
        <KpiCard
          label="Rescued Shipments"
          value={m.rescued}
          hint={`Resolved: ${m.resolved ?? m.rescued} · Recovery rate (closed cases): ${m.recoveryRatePct}% · Recovery rate (all cases): ${m.rtoPreventionRatePct ?? 0}%`}
        />
        <KpiCard label="Est. RTO Savings" value={`₹${m.estimatedRtoSavingsInr}`} hint="₹175 midpoint / rescue" />
        <KpiCard
          label="Estimated AI cost / rescued"
          value={`₹${m.costPerRescueInr}`}
          hint={`Target: < ₹10 · Median resolve: ${m.medianTimeToResolveMin ?? 0}m`}
        />
        <KpiCard label="Confirmed RTO" value={m.rto} hint={`Opted out: ${m.optedOut}`} />
        <KpiCard label="Escalated / Takeover" value={`${m.escalated} / ${m.humanTakeover}`} />
        <KpiCard label="SLA Breached (>30m)" value={m.slaBreached} />
        <KpiCard label="Simulated Voice Calls" value={m.voiceCallsCount} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <h3 className="text-sm font-semibold text-slate-800 mb-3">NDR Failure Reasons</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={reasonData} margin={{ left: 0, right: 8, bottom: 20 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-15} textAnchor="end" />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="count" fill="#0f172a" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <h3 className="text-sm font-semibold text-slate-800 mb-3">Customer Language Distribution</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={langData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="count" fill="#4f46e5" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
}
