import { NavLink, Outlet } from 'react-router-dom';
import { LayoutDashboard, PackageSearch, PhoneCall, ShieldCheck, LogOut } from 'lucide-react';

export function Layout({ user, onSignOut }) {
  const navItems = [
    { to: '/', label: 'Dashboard', icon: LayoutDashboard, show: true },
    { to: '/cases', label: 'NDR Cases', icon: PackageSearch, show: true },
    { to: '/voice-calls', label: 'Voice Calls', icon: PhoneCall, show: true },
    { to: '/audit-logs', label: 'Audit Logs', icon: ShieldCheck, show: user?.role === 'admin' },
  ].filter((i) => i.show);

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      <aside className="w-60 shrink-0 border-r border-slate-200 bg-white flex flex-col">
        <div className="px-5 py-4 border-b border-slate-200">
          <h1 className="text-lg font-semibold tracking-tight text-slate-900">ResQShip</h1>
          <p className="text-xs text-slate-500">NDR Rescue Ops Console</p>
        </div>
        <nav className="flex-1 p-3 space-y-1">
          {navItems.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`
              }
            >
              <Icon className="h-4 w-4" />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="p-3 border-t border-slate-200">
          <div className="px-2 py-1.5 mb-2">
            <p className="text-xs font-medium text-slate-800 truncate">{user?.email}</p>
            <p className="text-[11px] uppercase tracking-wide text-slate-500">{user?.role}</p>
          </div>
          <button
            type="button"
            onClick={onSignOut}
            className="w-full flex items-center justify-center gap-2 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 min-w-0 p-6 overflow-y-auto">
        <Outlet />
      </main>
    </div>
  );
}
