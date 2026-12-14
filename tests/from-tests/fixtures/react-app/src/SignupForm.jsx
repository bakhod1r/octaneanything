import { useState } from 'react';
export function SignupForm({ onSubmit, initialName = '', plans = ['free', 'pro'] }) {
  const [name, setName] = useState(initialName);
  const [news, setNews] = useState(false);
  const [plan, setPlan] = useState(plans[0]);
  const [error, setError] = useState('');
  return (
    <form aria-label="Sign up" onSubmit={(e) => { e.preventDefault(); if (!name.trim()) { setError('Name is required'); return; } setError(''); onSubmit?.({ name: name.trim(), news, plan }); }}>
      <label htmlFor="su-name">Name</label>
      <input id="su-name" value={name} maxLength={20} onChange={(e) => setName(e.target.value)} />
      <label><input type="checkbox" checked={news} onChange={(e) => setNews(e.target.checked)} /> Send me the newsletter</label>
      <label htmlFor="su-plan">Plan</label>
      <select id="su-plan" value={plan} onChange={(e) => setPlan(e.target.value)}>
        {plans.map((p) => <option key={p} value={p}>{p.toUpperCase()}</option>)}
      </select>
      {error && <p role="alert">{error}</p>}
      <button type="submit">Create account</button>
    </form>
  );
}
