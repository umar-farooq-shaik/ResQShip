const STATE_STYLES = {
  RESCUED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  CONFIRMED_RTO: 'bg-rose-50 text-rose-700 border-rose-200',
  OPTED_OUT: 'bg-slate-100 text-slate-700 border-slate-300',
  ESCALATED_TO_HUMAN: 'bg-amber-50 text-amber-800 border-amber-200',
  AWAITING_CONFIRMATION: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  REMINDER_SENT: 'bg-amber-50 text-amber-700 border-amber-200',
  VOICE_QUEUED: 'bg-purple-50 text-purple-700 border-purple-200',
  VOICE_ATTEMPTED: 'bg-purple-50 text-purple-700 border-purple-200',
  WRITEBACK_PENDING: 'bg-blue-50 text-blue-700 border-blue-200',
  NEW: 'bg-slate-50 text-slate-600 border-slate-200',
};

export function StatusBadge({ value }) {
  const cls = STATE_STYLES[value] || 'bg-slate-50 text-slate-700 border-slate-200';
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${cls}`}>
      {String(value || 'UNKNOWN').replaceAll('_', ' ')}
    </span>
  );
}

export function SimulatedBadge({ label = 'SIMULATED' }) {
  return (
    <span className="inline-flex items-center rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800">
      {label}
    </span>
  );
}
