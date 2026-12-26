import { useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../lib/api.js';
import { StatusBadge, SimulatedBadge } from '../components/StatusBadge.jsx';

export function ShipmentDetail({ user }) {
  const { awb } = useParams();
  const qc = useQueryClient();
  const canOperate = user?.role === 'ops_agent' || user?.role === 'admin';

  const [opsMsg, setOpsMsg] = useState('');
  const [simCustomerMsg, setSimCustomerMsg] = useState('');
  const simClientMsgIdRef = useRef(null);
  const [actionType, setActionType] = useState('reattempt');
  const [date, setDate] = useState('');
  const [slot, setSlot] = useState('morning');
  const [line1, setLine1] = useState('');
  const [landmark, setLandmark] = useState('');
  const [pincode, setPincode] = useState('');
  const [rtoReason, setRtoReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [feedback, setFeedback] = useState('');

  const { data, isLoading, error } = useQuery({
    queryKey: ['shipment', awb],
    queryFn: () => apiFetch(`/shipments/${awb}`),
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ['shipment', awb] });

  const takeoverMut = useMutation({
    mutationFn: (active) =>
      apiFetch(`/cases/${data.recoveryCase.id}/takeover`, {
        method: 'POST',
        body: JSON.stringify({ active }),
      }),
    onSuccess: () => {
      setFeedback('Takeover state updated.');
      refresh();
    },
    onError: (e) => setFeedback(e.message),
  });

  const opsMsgMut = useMutation({
    mutationFn: () =>
      apiFetch(`/cases/${data.recoveryCase.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body: opsMsg }),
      }),
    onMutate: () => setFeedback(''),
    onSuccess: () => {
      setFeedback('');
      setOpsMsg('');
      refresh();
    },
    onError: (e) => setFeedback(e.message),
  });

  const simReplyMut = useMutation({
    mutationFn: () => {
      if (!simClientMsgIdRef.current) {
        simClientMsgIdRef.current =
          typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : `sim-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      }
      return apiFetch('/simulator/customer-reply', {
        method: 'POST',
        body: JSON.stringify({
          case_id: data.recoveryCase.id,
          message: simCustomerMsg,
          client_message_id: simClientMsgIdRef.current,
        }),
      });
    },
    onMutate: () => setFeedback(''),
    onSuccess: () => {
      setFeedback('');
      simClientMsgIdRef.current = null;
      setSimCustomerMsg('');
      refresh();
    },
    onError: (e) => setFeedback(e.message),
  });

  const voiceMut = useMutation({
    mutationFn: (outcome) =>
      apiFetch(`/cases/${data.recoveryCase.id}/voice-call`, {
        method: 'POST',
        body: JSON.stringify({ simulated_outcome: outcome }),
      }),
    onSuccess: (res) => {
      setFeedback(res.called ? '[SIMULATED] Voice call logged.' : `Voice call skipped (${res.reason || 'duplicate'}).`);
      refresh();
    },
    onError: (e) => setFeedback(e.message),
  });

  const manualMut = useMutation({
    mutationFn: () => {
      const payload =
        actionType === 'reattempt'
          ? { date, slot }
          : actionType === 'address'
            ? { line1, landmark, pincode }
            : actionType === 'rto'
              ? { reason: rtoReason || 'Customer refused' }
              : {};
      return apiFetch(`/cases/${data.recoveryCase.id}/manual-action`, {
        method: 'POST',
        body: JSON.stringify({ action_type: actionType, payload, confirmed }),
      });
    },
    onSuccess: () => {
      setConfirmed(false);
      setFeedback('Manual action submitted to TMS.');
      refresh();
    },
    onError: (e) => setFeedback(e.message),
  });

  if (isLoading) return <p className="text-sm text-slate-500">Loading shipment {awb}...</p>;
  if (error) return <p className="text-sm text-rose-700">{error.message}</p>;

  const { shipment, recoveryCase, messages, timeline, voiceCalls } = data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link to="/cases" className="text-xs text-slate-500 hover:underline">
            ← Back to NDR Cases
          </Link>
          <h2 className="text-xl font-semibold text-slate-900 mt-1">{shipment.awb}</h2>
          <p className="text-xs text-slate-500">
            {shipment.brand} · COD ₹{shipment.cod_amount} · {shipment.customers?.name} ({shipment.customers?.phone_masked})
          </p>
        </div>
        <div className="flex items-center gap-2">
          {recoveryCase && <StatusBadge value={recoveryCase.state} />}
          {canOperate && recoveryCase && (
            <button
              type="button"
              onClick={() => takeoverMut.mutate(!recoveryCase.human_takeover)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium hover:bg-slate-100"
            >
              {recoveryCase.human_takeover ? 'Resume AI Agent' : 'Take Over'}
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* WhatsApp-style Simulated Conversation */}
        <section className="rounded-lg border border-slate-200 bg-white flex flex-col">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
            <span className="text-sm font-semibold">WhatsApp Conversation</span>
            <SimulatedBadge label="SIMULATED" />
          </div>
          <div className="p-4 space-y-2 max-h-96 overflow-y-auto flex-1 bg-slate-50">
            {messages.length === 0 ? (
              <p className="text-xs text-slate-400">No messages yet.</p>
            ) : (
              messages.map((m) => (
                <div
                  key={m.id}
                  className={`max-w-[85%] rounded-lg px-3 py-2 text-xs ${
                    m.sender_type === 'customer'
                      ? 'bg-white border border-slate-200 text-slate-900'
                      : 'ml-auto bg-emerald-600 text-white'
                  }`}
                >
                  <div className="text-[10px] opacity-75 mb-0.5 uppercase">
                    {m.sender_type} · {m.language || 'en'} · SIMULATED
                  </div>
                  <div>{m.body}</div>
                </div>
              ))
            )}
          </div>
          {canOperate && recoveryCase && (
            <div className="p-3 border-t border-slate-200 space-y-2">
              <div className="flex gap-2">
                <input
                  value={simCustomerMsg}
                  onChange={(e) => {
                    simClientMsgIdRef.current = null;
                    setSimCustomerMsg(e.target.value);
                  }}
                  placeholder="Simulate customer WhatsApp reply..."
                  className="flex-1 rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                />
                <button
                  type="button"
                  disabled={!simCustomerMsg.trim() || simReplyMut.isPending}
                  onClick={() => simReplyMut.mutate()}
                  className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  Send as Customer
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  value={opsMsg}
                  onChange={(e) => setOpsMsg(e.target.value)}
                  placeholder="Send ops reply (human takeover)..."
                  className="flex-1 rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                />
                <button
                  type="button"
                  disabled={!opsMsg.trim() || opsMsgMut.isPending}
                  onClick={() => opsMsgMut.mutate()}
                  className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  Send as Ops
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Manual Actions + Voice Simulation */}
        <div className="space-y-4">
          {canOperate && recoveryCase && (
            <section className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
              <h3 className="text-sm font-semibold">Manual Recovery Action</h3>
              <select
                value={actionType}
                onChange={(e) => setActionType(e.target.value)}
                className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
              >
                <option value="reattempt">Re-attempt Delivery</option>
                <option value="address">Update Address</option>
                <option value="prepaid">Switch COD → Prepaid</option>
                <option value="rto">Confirm RTO</option>
                <option value="opt_out">STOP / Opt-Out</option>
              </select>

              {actionType === 'reattempt' && (
                <div className="grid grid-cols-2 gap-2">
                  <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="rounded border border-slate-300 px-2 py-1 text-xs" />
                  <select value={slot} onChange={(e) => setSlot(e.target.value)} className="rounded border border-slate-300 px-2 py-1 text-xs">
                    <option value="morning">morning</option>
                    <option value="afternoon">afternoon</option>
                    <option value="evening">evening</option>
                  </select>
                </div>
              )}

              {actionType === 'address' && (
                <div className="space-y-2">
                  <input placeholder="Line 1 (flat/house no)" value={line1} onChange={(e) => setLine1(e.target.value)} className="w-full rounded border border-slate-300 px-2 py-1 text-xs" />
                  <input placeholder="Landmark" value={landmark} onChange={(e) => setLandmark(e.target.value)} className="w-full rounded border border-slate-300 px-2 py-1 text-xs" />
                  <input placeholder="6-digit Pincode" value={pincode} onChange={(e) => setPincode(e.target.value)} className="w-full rounded border border-slate-300 px-2 py-1 text-xs" />
                </div>
              )}

              {actionType === 'rto' && (
                <input placeholder="RTO reason" value={rtoReason} onChange={(e) => setRtoReason(e.target.value)} className="w-full rounded border border-slate-300 px-2 py-1 text-xs" />
              )}

              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                I confirm this action should be written to Dellivery TMS.
              </label>

              <button
                type="button"
                disabled={(actionType !== 'opt_out' && !confirmed) || manualMut.isPending}
                onClick={() => manualMut.mutate()}
                className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
              >
                Execute Action
              </button>
            </section>
          )}

          <section className="rounded-lg border border-slate-200 bg-white p-4 space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Outbound Voice Call</h3>
              <SimulatedBadge label="SIMULATED" />
            </div>
            {canOperate && recoveryCase && (
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => voiceMut.mutate('no_answer')}
                  className="rounded border border-slate-300 px-2.5 py-1 text-xs hover:bg-slate-50"
                >
                  Simulate No Answer
                </button>
                <button
                  type="button"
                  onClick={() => voiceMut.mutate('completed')}
                  className="rounded border border-slate-300 px-2.5 py-1 text-xs hover:bg-slate-50"
                >
                  Simulate Completed
                </button>
              </div>
            )}
            <div className="text-xs text-slate-600 space-y-1">
              {voiceCalls.length === 0 ? (
                <p className="text-slate-400">No simulated voice calls recorded.</p>
              ) : (
                voiceCalls.map((vc) => (
                  <div key={vc.id} className="rounded border border-slate-100 p-2">
                    <span className="font-medium">{vc.call_status}</span> · {vc.duration_sec}s · SIMULATED
                    <div className="text-[11px] text-slate-400">{vc.transcript_summary}</div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>

      {/* Event Timeline */}
      <section className="rounded-lg border border-slate-200 bg-white p-4">
        <h3 className="text-sm font-semibold mb-3">Shipment Event Timeline</h3>
        <div className="space-y-2">
          {timeline.length === 0 ? (
            <p className="text-xs text-slate-400">No timeline events.</p>
          ) : (
            timeline.map((ev) => (
              <div key={ev.id} className="flex items-start justify-between border-l-2 border-slate-200 pl-3 py-1 text-xs">
                <div>
                  <span className="font-medium text-slate-800">{ev.event_type}</span> — {ev.summary}
                  <div className="text-[11px] text-slate-400">Actor: {ev.actor}</div>
                </div>
                <span className="text-[11px] text-slate-400 shrink-0 ml-4">
                  {new Date(ev.occurred_at).toLocaleString()}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
