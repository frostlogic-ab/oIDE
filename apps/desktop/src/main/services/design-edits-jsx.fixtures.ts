/**
 * React designs as claude.ai and design agents write them (design-edits-jsx.test.ts): a Tailwind
 * landing page with a loop, a TypeScript dashboard with a `cx()` class helper and recharts, and a
 * design styled with inline style objects only.
 */

export const PRICING_JSX = `import React, { useState } from 'react';
import { Check, ArrowRight } from 'lucide-react';

const plans = [
  { name: 'Starter', price: 9, features: ['1 project', 'Email support'] },
  { name: 'Pro', price: 29, featured: true, features: ['10 projects', 'Priority support', 'Analytics'] },
  { name: 'Team', price: 79, features: ['Unlimited projects', 'SSO', 'Audit log'] },
];

export default function PricingPage() {
  const [annual, setAnnual] = useState(false);
  const subtitle = annual ? 'Two months free on every yearly plan.' : 'Start free, upgrade when you grow.';
  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <header className="max-w-6xl mx-auto px-6 py-6 flex items-center justify-between">
        <span className="text-xl font-bold tracking-tight">Acme</span>
        <nav className="hidden md:flex gap-8 text-sm text-slate-400">
          <a href="#features" className="hover:text-white">Features</a>
          <a href="#pricing" className="hover:text-white">Pricing</a>
        </nav>
        <button className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-sm font-medium" onClick={() => setAnnual(!annual)}>
          Sign in
        </button>
      </header>
      <section className="text-center px-6 pt-24 pb-16">
        <h1 className="text-4xl md:text-6xl font-extrabold tracking-tight">Pricing that scales with you</h1>
        <p className="mt-4 text-lg md:text-xl text-slate-400 max-w-2xl mx-auto">{subtitle}</p>
        <div className="p-4 mt-8 inline-flex items-center gap-2 rounded-full bg-slate-900 text-sm">
          Billed {annual ? 'yearly' : 'monthly'} <ArrowRight className="w-4 h-4" />
        </div>
      </section>
      <div className="grid md:grid-cols-3 gap-6 max-w-6xl mx-auto px-6 pb-24">
        {plans.map((plan) => (
          <div key={plan.name} className={\`rounded-2xl p-8 \${plan.featured ? 'bg-indigo-600' : 'bg-slate-900'}\`}>
            <h3 className="text-xl font-semibold">{plan.name}</h3>
            <p className="mt-2 text-4xl font-bold">
              \${plan.price}
              <span className="text-base font-normal text-slate-400">/mo</span>
            </p>
            <ul className="mt-6 space-y-3">
              {plan.features.map((f) => (
                <li key={f} className="flex items-center gap-2 text-sm">
                  <Check className="w-4 h-4 text-emerald-400" />
                  {f}
                </li>
              ))}
            </ul>
            <button className="mt-8 w-full py-3 rounded-xl bg-white text-slate-900 font-semibold">Get started</button>
          </div>
        ))}
      </div>
    </div>
  );
}
`;

export const DASHBOARD_TSX = `import React, { useMemo, useState } from 'react';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { TrendingUp } from 'lucide-react';

type Stat = { label: string; value: string; delta: number };

const cx = (...c: Array<string | false | undefined>) => c.filter(Boolean).join(' ');

const stats: Stat[] = [
  { label: 'Revenue', value: '$48.2k', delta: 12 },
  { label: 'Customers', value: '1,284', delta: 4 },
  { label: 'Churn', value: '2.1%', delta: -1 },
];
const data = [
  { day: 'Mon', value: 120 },
  { day: 'Tue', value: 180 },
  { day: 'Wed', value: 150 },
];

function StatCard({ stat }: { stat: Stat }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <p className="text-sm text-slate-500">{stat.label}</p>
      <p className="mt-1 text-2xl font-semibold text-slate-900">{stat.value}</p>
      <span className={cx('mt-2 inline-flex text-xs font-medium', stat.delta > 0 ? 'text-emerald-600' : 'text-rose-600')}>
        {stat.delta > 0 ? '+' : ''}
        {stat.delta}%
      </span>
    </div>
  );
}

export default function Dashboard() {
  const [range, setRange] = useState<'7d' | '30d'>('7d');
  const total = useMemo(() => data.reduce((s, d) => s + d.value, 0), []);
  return (
    <main className="min-h-screen bg-slate-50 p-8" style={{ fontFamily: 'Inter, sans-serif', color: '#0f172a' }}>
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">
          Overview <TrendingUp className="inline w-5 h-5" />
        </h1>
        <div className="flex gap-2">
          {(['7d', '30d'] as const).map((r) => (
            <button key={r} onClick={() => setRange(r)} className={cx('px-3 py-1.5 rounded-md text-sm', range === r ? 'bg-slate-900 text-white' : 'bg-white text-slate-600')}>
              {r}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-4">
        {stats.map((s) => (
          <StatCard key={s.label} stat={s} />
        ))}
      </div>
      <section className="mt-6 rounded-xl bg-white p-6 shadow-sm">
        <h2 className="text-base font-semibold">{"Revenue this week"}</h2>
        <p className="text-slate-400">Total {total}</p>
        <div style={{ height: 240 }}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data}>
              <XAxis dataKey="day" />
              <YAxis />
              <Tooltip />
              <Line type="monotone" dataKey="value" stroke="#6366f1" strokeWidth={2} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </section>
    </main>
  );
}
`;

export const INLINE_JSX = `export default function App() {
  const styles = { card: { padding: 24, borderRadius: 12, background: '#fff' } };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: 32, background: '#0f172a' }}>
      <h1
        style={{
          fontSize: 32,
          color: 'white',
        }}
      >
        Hello
      </h1>
      <div style={styles.card}>
        <p>Plain text card</p>
      </div>
      <button>Continue</button>
    </div>
  );
}
`;

export const REACT_FIXTURES = { 'App.jsx': PRICING_JSX, 'Dashboard.tsx': DASHBOARD_TSX, 'Inline.jsx': INLINE_JSX } as const;
